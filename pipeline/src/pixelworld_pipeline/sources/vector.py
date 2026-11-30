"""Vector features from files (D-203): GeoParquet, GeoPackage and GeoJSON, read
as what their bytes say they are (not their names), limited to a lon/lat box,
and given back in lon/lat.

`read(path, bbox)` gives `Features`: 2D shapely geometries in lon/lat, each
feature's properties, and an id stable for the file (a GeoPackage's primary
key, a GeoParquet row's place in the file, a GeoJSON feature's `id` or place).
Features are kept in the file's order, and a feature is kept when its bounding
box meets the box asked for.

CRS rules, after GeoLibre's readers (opengeos/GeoLibre,
apps/geolibre-desktop/src/lib/geoparquet-metadata.ts, gpkg-reader.ts):
- GeoParquet: a column's `crs` that is absent means OGC:CRS84 (lon/lat); an
  explicit null means unknown. A Parquet GEOMETRY column without `geo`
  metadata names its CRS in its logical type, OGC:CRS84 where it names none.
- GeoPackage: the layer's `srs_id` in `gpkg_spatial_ref_sys`; 0 and -1 are
  undefined.
- GeoJSON: lon/lat (RFC 7946), or the legacy `crs` member's name.
- A CRS the file doesn't give, or gives as unknown, comes from the caller
  (`crs=`); a caller's CRS that contradicts the file's is an error.

Formats are recognised by their first bytes: `PAR1` (Parquet), `SQLite format 3`
(GeoPackage) and `{` or `[` (GeoJSON). Others are named in the error.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import shapely
from rasterio.crs import CRS
from rasterio.errors import CRSError
from rasterio.warp import transform, transform_bounds

LONLAT = CRS.from_epsg(4326)
_LONLAT_NAMES = {"OGC:CRS84", "CRS84", "OGC:84", "EPSG:4326", "URN:OGC:DEF:CRS:OGC:1.3:CRS84"}


class VectorError(ValueError):
    """A file that can't be read as asked: its format, its CRS, its columns."""


@dataclass
class Features:
    """Features read from a file: geometries (lon/lat, 2D), properties and ids, in file order."""

    geometry: np.ndarray
    properties: list[dict[str, Any]]
    ids: list[str]
    format: str
    crs: str  # the file's CRS, as read
    layer: str | None = None
    columns: list[str] = field(default_factory=list)  # every property column the file has

    def __len__(self) -> int:
        return len(self.ids)


def sniff(head: bytes) -> str:
    """The format a file's first bytes say it is: geoparquet, gpkg or geojson."""
    if head.startswith(b"PAR1"):
        return "geoparquet"
    if head.startswith(b"SQLite format 3\x00"):
        return "gpkg"
    text = head.removeprefix(b"\xef\xbb\xbf").lstrip()
    if text.startswith((b"{", b"[")):
        return "geojson"
    known = {
        b"fgb\x03": "FlatGeobuf",
        b"PK\x03\x04": "a zip archive (a zipped shapefile?)",
        b"\x00\x00\x27\x0a": "a shapefile",
        b"\x1f\x8b": "gzip",
    }
    for magic, name in known.items():
        if head.startswith(magic):
            raise VectorError(f"the file is {name}, which isn't read yet")
    raise VectorError("the file isn't GeoParquet, GeoPackage or GeoJSON")


def read(
    path: str | Path,
    bbox: tuple[float, float, float, float] | None = None,
    *,
    layer: str | None = None,
    crs: str | None = None,
    columns: list[str] | None = None,
) -> Features:
    """The features of a file meeting `bbox` (lon/lat: west, south, east, north;
    None: all), with the properties in `columns` (None: all)."""
    path = Path(path)
    try:
        with path.open("rb") as f:
            head = f.read(64)
    except OSError as e:
        raise VectorError(f"can't read {path}: {e.strerror or e}") from None
    kind = sniff(head)
    if layer is not None and kind != "gpkg":
        raise VectorError(f"`layer` is for GeoPackages; {path.name} is {kind}")
    given = parse_crs(crs) if crs else None
    if kind == "geoparquet":
        from . import geoparquet

        return geoparquet.read(path, bbox, crs=given, columns=columns)
    if kind == "gpkg":
        from . import gpkg

        return gpkg.read(path, bbox, layer=layer, crs=given, columns=columns)
    return read_geojson(path, bbox, crs=given, columns=columns)


# ---- CRS ---------------------------------------------------------------------


def parse_crs(value: Any) -> CRS:
    """A CRS from what files and specs write: `EPSG:2263`, `OGC:CRS84`, a URN,
    WKT, or PROJJSON (a dict or its text), by its `id` where it has one."""
    if isinstance(value, CRS):
        return value
    if isinstance(value, dict):
        ident = value.get("id") or {}
        if isinstance(ident, dict) and ident.get("authority") and ident.get("code") is not None:
            return parse_crs(f"{ident['authority']}:{ident['code']}")
        value = json.dumps(value)
    text = str(value).strip()
    m = re.fullmatch(r"(?i)urn:ogc:def:crs:(\w+):[\d.]*:(\w+)", text)
    if m:
        text = f"{m.group(1)}:{m.group(2)}"
    if text.upper() in _LONLAT_NAMES:
        return LONLAT
    try:
        return CRS.from_user_input(text)
    except (CRSError, ValueError):  # rasterio raises ValueError for `EPSG:<not a number>`
        raise VectorError(f"can't read the CRS {text[:120]!r}") from None


def name_of(crs: CRS) -> str:
    """A CRS's short name: its authority code where it has one."""
    if crs == LONLAT:
        return "EPSG:4326"
    epsg = crs.to_epsg()
    return f"EPSG:{epsg}" if epsg else (crs.to_string()[:60] or "unnamed")


def choose_crs(found: CRS | None, given: CRS | None, where: str) -> CRS:
    """The file's CRS, else the caller's; an error when there is neither, or
    when they disagree."""
    if found is None and given is None:
        raise VectorError(f"{where} names no CRS: give one (`crs:`, e.g. `EPSG:2263`)")
    if found is not None and given is not None and found != given:
        raise VectorError(
            f"{where} says its CRS is {name_of(found)}, not {name_of(given)}: leave `crs` out"
        )
    return found if found is not None else given  # type: ignore[return-value]


def is_lonlat(crs: CRS) -> bool:
    return crs == LONLAT


def box_in(crs: CRS, bbox: tuple[float, float, float, float]) -> tuple[float, ...]:
    """A lon/lat box in `crs`: the box around the whole box's outline there."""
    if is_lonlat(crs):
        return tuple(bbox)
    return tuple(transform_bounds(LONLAT, crs, *bbox, densify_pts=21))


def to_lonlat(geoms: np.ndarray, crs: CRS) -> np.ndarray:
    """Geometries from `crs` to lon/lat."""
    if is_lonlat(crs) or len(geoms) == 0:
        return geoms

    def fn(xy: np.ndarray) -> np.ndarray:
        if not len(xy):
            return xy
        xs, ys = transform(crs, LONLAT, xy[:, 0].tolist(), xy[:, 1].tolist())
        return np.column_stack([xs, ys])

    return shapely.transform(geoms, fn)


def meets(geoms: np.ndarray, bbox: tuple[float, ...] | None) -> np.ndarray:
    """Which geometries' bounding boxes meet `bbox` (all, without one; never an empty one)."""
    ok = ~shapely.is_missing(geoms) & ~shapely.is_empty(geoms)
    if bbox is None:
        return ok
    b = shapely.bounds(geoms)
    w, s, e, n = bbox
    return ok & (b[:, 2] >= w) & (b[:, 0] <= e) & (b[:, 3] >= s) & (b[:, 1] <= n)


def finish(
    geoms: np.ndarray,
    properties: list[dict[str, Any]],
    ids: list[str],
    *,
    crs: CRS,
    bbox_in_crs: tuple[float, ...] | None,
    format: str,
    layer: str | None = None,
    columns: list[str] | None = None,
) -> Features:
    """Features meeting the box, in 2D and lon/lat."""
    keep = meets(geoms, bbox_in_crs)
    idx = np.flatnonzero(keep)
    geoms = to_lonlat(shapely.force_2d(geoms[idx]), crs)
    return Features(
        geometry=geoms,
        properties=[properties[i] for i in idx],
        ids=[ids[i] for i in idx],
        format=format,
        crs=name_of(crs),
        layer=layer,
        columns=list(columns or []),
    )


def check_columns(wanted: list[str] | None, available: list[str], where: str) -> list[str]:
    """`wanted` (None: every column), each checked to be among `available`."""
    if wanted is None:
        return list(available)
    missing = [c for c in wanted if c not in available]
    if missing:
        listed = ", ".join(available) or "none"
        raise VectorError(
            f"{where} has no column {', '.join(map(repr, missing))} (it has {listed})"
        )
    return list(dict.fromkeys(wanted))


# ---- GeoJSON -----------------------------------------------------------------


def read_geojson(
    path: Path,
    bbox: tuple[float, float, float, float] | None,
    *,
    crs: CRS | None = None,
    columns: list[str] | None = None,
) -> Features:
    """A GeoJSON FeatureCollection (or a list of features)."""
    try:
        doc = json.loads(path.read_bytes().removeprefix(b"\xef\xbb\xbf"))
    except ValueError as e:
        raise VectorError(f"{path.name} isn't JSON: {e}") from None
    feats = doc.get("features") if isinstance(doc, dict) else doc
    if not isinstance(feats, list):
        raise VectorError(f"{path.name} isn't a GeoJSON FeatureCollection")
    legacy = (
        ((doc.get("crs") or {}).get("properties") or {}).get("name")
        if isinstance(doc, dict)
        else None
    )
    found = parse_crs(legacy) if legacy else LONLAT
    chosen = choose_crs(found, crs, path.name)
    available = sorted({k for f in feats for k in (f.get("properties") or {})})
    keep = check_columns(columns, available, path.name)
    geoms = np.array(
        [shapely.geometry.shape(f["geometry"]) if f.get("geometry") else None for f in feats],
        dtype=object,
    )
    props = [{k: (f.get("properties") or {}).get(k) for k in keep} for f in feats]
    ids = [str(f["id"]) if f.get("id") is not None else str(i) for i, f in enumerate(feats)]
    return finish(
        geoms,
        props,
        ids,
        crs=chosen,
        bbox_in_crs=box_in(chosen, bbox) if bbox else None,
        format="geojson",
        columns=available,
    )
