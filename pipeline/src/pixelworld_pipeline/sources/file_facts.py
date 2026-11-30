"""The `file` facts source (D-203): building facts from a file of polygons
(footprints, lots or neighbourhoods) in GeoParquet, GeoPackage or GeoJSON,
its columns mapped to facts in the spec, so a place that publishes its
building records as a file needs no code of its own.

    sources:
      facts:
        kind: file
        path: data/lots.gpkg            # beside the spec (or absolute)
        layer: lots                     # a GeoPackage's table, where it has several
        fields: { year: yr_built, stories: floors, use: use_desc, hood: hood }
        attribution: { name: "City of X, lots (2026)", license: "CC BY 4.0", url: "https://…" }

or a download, pinned by its SHA-256 and kept in the download cache under files/:

        url: https://example.org/lots.parquet
        sha256: 3f1c…

Options:
- path or url: the file (read as what its bytes say it is, sources/vector.py).
- sha256: the file's SHA-256 in hex: required with `url`, so a build reads
  the same file every time; checked when given with `path`.
- layer: a GeoPackage's feature table.
- crs: the file's CRS where it names none (`EPSG:2263`).
- fields: the column each fact is read from (facts.py lists them: year,
  stories, units, use, class, hood, roof, material, height).
- attribution: the manifest's entry for the data, `{name, license, url}` or a
  list of them. Required: the data is only as open as its licence, which is
  checked when the file is chosen (docs/data-sources.md).

A value means nothing, and is left out, where it's empty, not a number for a
number, or not above 0 (a year, storeys, units or a height of 0 is "unknown"
in most records). Facts are looked up by point in polygon; where polygons
overlap, the first in the file wins. Geometries that aren't polygons are left out.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import math
import re
from pathlib import Path
from typing import Any

import numpy as np
import shapely
from rasterio.warp import transform as transform_points

from pixelworld_pipeline.facts import FACT_KEYS, FactsSource, FactsSpecError
from pixelworld_pipeline.schema import Key, ListOf, Map, MapOf, OneOf, Str, is_map
from pixelworld_pipeline.sources import http, vector

# the box's margin (degrees): polygons that cross it
PAD_DEG = 0.002
NUMBERS = ("stories", "units", "height")

ATTRIBUTION = Map(
    {
        "name": Key(
            Str(), "What the data is and who publishes it, with its version.", required=True
        ),
        "license": Key(Str(), "Its licence.", required=True),
        "url": Key(Str(), "Where it is published.", required=True),
    },
    name="attribution",
)


class FileFacts(FactsSource):
    """The `file` facts source: building facts from a file's polygons, by the spec's field map."""

    attribution = None  # the spec's: attribution_for

    options_schema = {
        "path": Key(
            Str(), "The file, relative to the spec's directory: GeoParquet, GeoPackage or GeoJSON."
        ),
        "url": Key(
            Str(pattern=r"https://\S+", pattern_doc="an https URL"),
            "A file to download instead of `path`, pinned by `sha256`.",
        ),
        "sha256": Key(
            Str(pattern=r"[0-9a-fA-F]{64}", pattern_doc="a SHA-256 in hex"),
            "The file's SHA-256: required with `url`, checked with `path` when given.",
        ),
        "layer": Key(Str(), "A GeoPackage's feature table (needed where it has several)."),
        "crs": Key(Str(), "The file's CRS, where it names none (`EPSG:2263`)."),
        "fields": Key(
            MapOf(Str(FACT_KEYS), Str(), name="mapping of fact to column"),
            "The column each fact is read from: year, stories, units, use, class, hood, roof, "
            "material, height.",
            required=True,
        ),
        "attribution": Key(
            OneOf(
                (is_map, ATTRIBUTION),
                (lambda v: isinstance(v, list), ListOf(ATTRIBUTION)),
                name="attribution mapping or list of them",
            ),
            "The manifest's entry for the data: `{name, license, url}`, or a list of them.",
            required=True,
        ),
    }

    @classmethod
    def attribution_for(cls, options: dict[str, Any]) -> dict | list[dict] | None:
        """The data's attribution, from the spec (plugins.attribution)."""
        return options.get("attribution")

    def __init__(self, region, options: dict[str, Any] | None = None):
        super().__init__(region, options)
        fields = self.options.get("fields")
        if not isinstance(fields, dict) or not fields:
            raise FactsSpecError("sources.facts: the file source needs `fields:` (fact: column)")
        unknown = sorted(set(fields) - set(FACT_KEYS))
        if unknown:
            listed = ", ".join(FACT_KEYS)
            raise FactsSpecError(f"sources.facts: unknown fact(s) {', '.join(unknown)} ({listed})")
        if not self.options.get("attribution"):
            raise FactsSpecError("sources.facts: the file source needs `attribution:` for its data")
        self.fields = {str(k): str(v) for k, v in fields.items()}
        self.path = self._file()
        try:
            feats = vector.read(
                self.path,
                region.lonlat_envelope(PAD_DEG),
                layer=self.options.get("layer"),
                crs=self.options.get("crs"),
                columns=sorted(set(self.fields.values())),
            )
        except vector.VectorError as e:
            raise FactsSpecError(f"sources.facts: {e}") from None
        self.features = feats
        polygonal = np.array(
            [g is not None and g.geom_type in ("Polygon", "MultiPolygon") for g in feats.geometry],
            dtype=bool,
        )
        facts = [
            self.facts_of(p) if ok else {}
            for p, ok in zip(feats.properties, polygonal, strict=True)
        ]
        keep = [i for i, f in enumerate(facts) if polygonal[i] and f]
        self.others = int((~polygonal).sum())
        self.empty = int(polygonal.sum()) - len(keep)
        self.facts = [facts[i] for i in keep]

        def project(xy: np.ndarray) -> np.ndarray:
            if not len(xy):
                return xy
            xs, ys = transform_points("EPSG:4326", region.crs, xy[:, 0].tolist(), xy[:, 1].tolist())
            return np.column_stack([xs, ys])

        self.geoms = shapely.transform(feats.geometry[keep], project)
        self.tree = shapely.STRtree(self.geoms)

    def facts_of(self, props: dict[str, Any]) -> dict[str, Any]:
        """A record's facts, each from its column, where its value means something."""
        out: dict[str, Any] = {}
        for key, column in self.fields.items():
            value = fact(key, props.get(column))
            if value is not None:
                out[key] = value
        return out

    def at(self, xs: np.ndarray, ys: np.ndarray) -> list[dict | None]:
        """Facts of the first polygon containing each projected point (None outside every one)."""
        out: list[dict | None] = [None] * len(xs)
        if not len(xs) or not len(self.facts):
            return out
        idx_pt, idx_poly = self.tree.query(shapely.points(xs, ys), predicate="within")
        for i, j in sorted(zip(idx_pt.tolist(), idx_poly.tolist(), strict=True)):
            if out[i] is None:
                out[i] = dict(self.facts[j])
        return out

    def summary(self) -> str:
        f = self.features
        where = f"{self.path.name}" + (f" ({f.layer})" if f.layer else "")
        notes = [
            f"{n} {what}"
            for n, what in ((self.empty, "without facts"), (self.others, "not polygons"))
            if n
        ]
        tail = f"; left out: {', '.join(notes)}" if notes else ""
        return f"{f.format} {where}, {f.crs}: {len(self.facts)} polygons with facts{tail}"

    def _file(self) -> Path:
        """The file to read: the spec's path, or the download, checked against `sha256`."""
        path, url = self.options.get("path"), self.options.get("url")
        want = str(self.options.get("sha256") or "").lower()
        if bool(path) == bool(url):
            raise FactsSpecError("sources.facts: the file source needs one of `path` or `url`")
        if url:
            if not want:
                raise FactsSpecError(
                    f"sources.facts: pin {url} with its `sha256`, so builds repeat"
                )
            suffix = re.sub(r"[^.\w]", "", Path(str(url).split("?")[0]).suffix)[:12]
            cached = http.cache_dir("files") / f"{want}{suffix}"
            if not cached.exists():
                data = http.get(str(url), timeout=300)
                got = hashlib.sha256(data).hexdigest()
                if got != want:
                    raise FactsSpecError(f"sources.facts: {url} has SHA-256 {got}, not {want}")
                cached.write_bytes(data)
            return cached
        p = Path(str(path))
        if not p.is_absolute():
            p = Path(getattr(self.region, "spec_dir", None) or Path.cwd()) / p
        if not p.exists():
            raise FactsSpecError(f"sources.facts: no file at {p}")
        if want:
            got = _sha256(p)
            if got != want:
                raise FactsSpecError(f"sources.facts: {p.name} has SHA-256 {got}, not {want}")
        return p


def fact(key: str, value: Any) -> Any:
    """A column's value as the fact `key`, or None where it means nothing."""
    if value is None:
        return None
    if key == "year":
        if isinstance(value, (dt.date, dt.datetime)):
            return value.year
        m = re.match(r"\s*(\d{4})", value) if isinstance(value, str) else None
        n = int(m.group(1)) if m else _number(value)
        return int(n) if n is not None and n > 0 else None
    if key in NUMBERS:
        n = _number(value)
        return float(n) if n is not None and n > 0 else None
    text = str(value).strip()
    return text or None


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()
