"""DataSF, the City and County of San Francisco's open data (ODC PDDL 1.0): the
assessor's secured property tax roll (year built, storeys, units, use) joined
to parcel polygons, so every building in the city can be typed by its age and
use (building typologies, D-055).

The `datasf` facts source (DataSFFacts) is built in. A region selects it:

    sources:
      facts: { kind: datasf }
      # or with options:
      facts: { kind: datasf, rollYear: "2025", classCodes: true }

Options:
- rollYear: the closed roll year (default: the latest one, asked of DataSF).
- classCodes: give `class` as the property class code (D, F, A5, OC, …; one
  more download, cached) rather than its definition ("Dwelling", "Flats &
  Duplex", …), so `classes:` rules can match codes and their prefixes. The
  definition is kept as `classDefinition`.
- tallBuildings (D-211): the Tall Building Inventory's 180 towers (2018–19):
  where a building stands on one, its year, storeys, height and facade
  material (`material`: glass, concrete, stone, terra cotta, metal or brick,
  the first the inventory names) replace the roll's.
- heights (D-211): the Building Footprints' lidar heights (2010; `hgt_median_m`),
  for buildings the features source gives no height or floors (D-084).

Datasets are read through the Socrata API, paged, checked against the
portal's own count (D-209), and cached in the shared download cache under
datasf/ as gzipped JSON.
"""

from __future__ import annotations

import urllib.parse
from collections import Counter
from typing import Any

import numpy as np
import shapely
from rasterio.warp import transform as transform_points

from pixelworld_pipeline.facts import FactsSource
from pixelworld_pipeline.schema import AnyValue, Bool, Key
from pixelworld_pipeline.sources import http, socrata

BASE = "https://data.sf.gov/resource/"
ASSESSOR = "wv5m-vpq2"  # Assessor Historical Secured Property Tax Rolls
PARCELS = "acdm-wktn"  # Parcels – Active and Retired
FOOTPRINTS = "ynuv-fyni"  # Building Footprints, with lidar heights (2010)
TALL = "5kya-mfst"  # Tall Building Inventory (2018–19)
FOOTPRINTS_VERSION = "2023-09-11"  # its data_as_of: the heights are 2010's, and fixed
TALL_VERSION = "2019-07-11"  # last updated
# the box's margin (degrees): footprints that cross it
PAD_DEG = 0.002
PAGE = 50000
ATTRIBUTION = {
    "name": "DataSF: Assessor Historical Secured Property Tax Rolls, Parcels",
    "license": "ODC PDDL 1.0",
    "url": "https://data.sf.gov/",
}
TALL_ATTRIBUTION = {
    "name": (
        "DataSF: Tall Building Inventory (2018–19; modified: year, storeys, height and "
        "facade material as building facts)"
    ),
    "license": "ODC PDDL 1.0",
    "url": "https://data.sf.gov/d/5kya-mfst",
}
FOOTPRINTS_ATTRIBUTION = {
    "name": (
        "DataSF: Building Footprints (lidar heights, 2010; modified: heights as building facts)"
    ),
    "license": "ODC PDDL 1.0",
    "url": "https://data.sf.gov/d/ynuv-fyni",
}
# a facade's materials, by the words the inventory uses: the first named wins
FACADE_WORDS = (
    ("glass", "glass"),
    ("glazing", "glass"),
    ("terra", "terra cotta"),
    ("granite", "stone"),
    ("garnite", "stone"),
    ("marble", "stone"),
    ("limestone", "stone"),
    ("stone", "stone"),
    ("brick", "brick"),
    ("concrete", "concrete"),
    ("gfrc", "concrete"),
    ("precast", "concrete"),
    ("alumin", "metal"),
    ("metal", "metal"),
    ("steel", "metal"),
)

ASSESSOR_COLUMNS = [
    "block",
    "lot",
    "year_property_built",
    "number_of_stories",
    "number_of_units",
    "use_definition",
    "property_class_code_definition",
    "construction_type",
    "lot_frontage",
    "analysis_neighborhood",
]


def _soql(dataset: str, params: dict[str, str], name: str) -> list[dict]:
    """Every row of a SoQL query, paged and counted (D-209); cached by name."""
    return socrata.cached_rows(
        BASE, dataset, params, cache="datasf", name=name, label=f"DataSF {dataset}", page=PAGE
    )


def latest_roll_year() -> str:
    url = (
        BASE
        + ASSESSOR
        + ".json?"
        + urllib.parse.urlencode({"$select": "max(closed_roll_year) as y"})
    )
    return http.get_json(url, label=f"DataSF {ASSESSOR}")[0]["y"]


def assessor_roll(year: str) -> list[dict]:
    return _soql(
        ASSESSOR,
        {"$select": ",".join(ASSESSOR_COLUMNS), "$where": f"closed_roll_year='{year}'"},
        f"assessor-{year}-v2",
    )


def class_codes(year: str) -> dict[str, str]:
    """The property class code per block and lot ("0010001" → "C1"), the most
    common where a lot has several records."""
    rows = _soql(
        ASSESSOR,
        {"$select": "block,lot,property_class_code", "$where": f"closed_roll_year='{year}'"},
        f"assessor-{year}-class-codes",
    )
    by_lot: dict[str, Counter] = {}
    for r in rows:
        key = f"{r.get('block', '')}{r.get('lot', '')}"
        by_lot.setdefault(key, Counter())[r.get("property_class_code") or ""] += 1
    return {k: c.most_common(1)[0][0] for k, c in by_lot.items()}


def parcels() -> list[dict]:
    return _soql(
        PARCELS,
        {"$select": "blklot,mapblklot,shape", "$where": "active=true"},
        "parcels-active",
    )


def tall_buildings() -> list[dict]:
    return _soql(
        TALL,
        {
            "$select": "name,date,completion_date,height_ft,stories_above_grade,"
            "facade_material,structural_material,polygon"
        },
        f"tall-buildings-{TALL_VERSION}",
    )


def footprint_heights(bounds: tuple[float, float, float, float]) -> list[dict]:
    w, s, e, n = bounds
    return _soql(
        FOOTPRINTS,
        {"$select": "hgt_median_m,shape", "$where": f"within_box(shape, {n}, {w}, {s}, {e})"},
        f"footprint-heights-{w:.4f}_{s:.4f}_{e:.4f}_{n:.4f}-{FOOTPRINTS_VERSION}",
    )


def facade(text: str | None) -> str:
    """The material a facade is named first by ("concrete and glass" → concrete)."""
    low = str(text or "").casefold()
    hits = [(low.find(word), material) for word, material in FACADE_WORDS if word in low]
    return min(hits)[1] if hits else ""


def tall_facts(r: dict) -> dict[str, Any]:
    """A tall building's facts: year, storeys, height (m), facade material, structure."""
    out: dict[str, Any] = {}
    year = str(r.get("date") or r.get("completion_date") or "")[:4]
    if year.isdigit():
        out["year"] = int(year)
    if _num(r.get("stories_above_grade")) > 0:
        out["stories"] = _num(r.get("stories_above_grade"))
    if _num(r.get("height_ft")) > 0:
        out["height"] = round(_num(r.get("height_ft")) * 0.3048, 1)
    if facade(r.get("facade_material")):
        out["material"] = facade(r.get("facade_material"))
    if r.get("structural_material"):
        out["structure"] = str(r["structural_material"]).strip().casefold()
    return out


class ShapeFacts:
    """Facts per polygon (lon/lat GeoJSON), looked up by projected point; where
    polygons overlap, the first wins."""

    def __init__(self, crs, shapes: list[dict], facts: list[dict]):
        def project(xy: np.ndarray) -> np.ndarray:
            if not len(xy):
                return xy
            xs, ys = transform_points("EPSG:4326", crs, xy[:, 0].tolist(), xy[:, 1].tolist())
            return np.column_stack([xs, ys])

        geoms = np.array([shapely.geometry.shape(g) for g in shapes], dtype=object)
        self.geoms = shapely.transform(geoms, project) if len(geoms) else geoms
        self.facts = facts
        self.tree = shapely.STRtree(self.geoms) if len(geoms) else None

    def __len__(self) -> int:
        return len(self.facts)

    def at(self, xs: np.ndarray, ys: np.ndarray) -> list[dict | None]:
        out: list[dict | None] = [None] * len(xs)
        if self.tree is None or not len(xs):
            return out
        idx_pt, idx_poly = self.tree.query(shapely.points(xs, ys), predicate="within")
        for i, j in sorted(zip(idx_pt.tolist(), idx_poly.tolist(), strict=True)):
            if out[i] is None:
                out[i] = self.facts[j]
        return out


def _num(v: Any) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def aggregate(records: list[dict]) -> dict[str, Any]:
    """One map lot's facts from its assessor records (condominium units share a lot).

    year: the earliest plausible year built; stories: the most; units: the sum;
    use: the most common use (by records); class: the most common property
    class (its code where the records carry one, else its definition)."""
    if not records:
        return {
            "year": None,
            "stories": 0.0,
            "units": 0.0,
            "use": "",
            "class": "",
            "construction": "",
            "hood": "",
        }
    years = [int(_num(r.get("year_property_built"))) for r in records]
    years = [y for y in years if 1840 <= y <= 2100]
    uses = Counter(r.get("use_definition") or "" for r in records)
    classes = Counter(r.get("property_class_code_definition") or "" for r in records)
    out = {
        "year": min(years) if years else None,
        "stories": max((_num(r.get("number_of_stories")) for r in records), default=0.0),
        "units": sum(_num(r.get("number_of_units")) for r in records),
        "use": uses.most_common(1)[0][0] if uses else "",
        "class": classes.most_common(1)[0][0] if classes else "",
        "construction": Counter(r.get("construction_type") or "" for r in records).most_common(1)[
            0
        ][0],
        "hood": Counter(r.get("analysis_neighborhood") or "" for r in records).most_common(1)[0][0],
    }
    if any("property_class_code" in r for r in records):
        codes = Counter(r.get("property_class_code") or "" for r in records)
        out["classDefinition"] = out["class"]
        out["class"] = codes.most_common(1)[0][0]
    return out


class ParcelFacts:
    """Assessor facts per map lot, looked up by projected point."""

    def __init__(self, crs, year: str | None = None, with_class_codes: bool = False):
        year = str(year) if year else latest_roll_year()
        self.year = year
        codes = class_codes(year) if with_class_codes else None
        by_lot: dict[str, list[dict]] = {}
        for r in assessor_roll(year):
            key = f"{r.get('block', '')}{r.get('lot', '')}"
            if codes is not None:
                r = {**r, "property_class_code": codes.get(key, "")}
            by_lot.setdefault(key, []).append(r)
        lots: dict[str, dict] = {}  # mapblklot → geometry
        members: dict[str, list[str]] = {}
        for p in parcels():
            m = p.get("mapblklot") or p.get("blklot")
            if not m or not p.get("shape"):
                continue
            lots.setdefault(m, p["shape"])
            members.setdefault(m, []).append(p.get("blklot") or m)
        keys = sorted(lots)
        geoms = np.array([shapely.geometry.shape(lots[k]) for k in keys], dtype=object)

        def project(xy: np.ndarray) -> np.ndarray:
            if not len(xy):
                return xy
            xs, ys = transform_points("EPSG:4326", crs, xy[:, 0].tolist(), xy[:, 1].tolist())
            return np.column_stack([xs, ys])

        self.geoms = shapely.transform(geoms, project)
        self.facts = [aggregate([r for b in members[k] for r in by_lot.get(b, [])]) for k in keys]
        self.keys = keys
        self.tree = shapely.STRtree(self.geoms)

    def at(self, xs: np.ndarray, ys: np.ndarray) -> list[dict | None]:
        """Facts of the lot containing each projected point (None outside every lot)."""
        pts = shapely.points(xs, ys)
        out: list[dict | None] = [None] * len(pts)
        idx_pt, idx_lot = self.tree.query(pts, predicate="within")
        for i, j in zip(idx_pt.tolist(), idx_lot.tolist(), strict=True):
            if out[i] is None or (self.facts[j]["year"] and not out[i].get("year")):
                out[i] = self.facts[j]
        return out


OPTIONS = ("rollYear", "classCodes", "tallBuildings", "heights")


class DataSFFacts(FactsSource):
    """The `datasf` facts source: San Francisco's secured roll, per map lot."""

    options_schema = {
        "rollYear": Key(AnyValue("a year"), "The closed roll year (default: the latest)."),
        "classCodes": Key(Bool(), "Facts carry the property class code (for `classes:` rules)."),
        "tallBuildings": Key(
            Bool(),
            "The Tall Building Inventory's year, storeys, height and facade material for the "
            "180 towers it lists (D-211).",
        ),
        "heights": Key(
            Bool(),
            "The Building Footprints' lidar heights (2010) for buildings the features source "
            "gives no height or floors (D-211).",
        ),
    }

    attribution = ATTRIBUTION

    @classmethod
    def attribution_for(cls, options: dict[str, Any]) -> list[dict]:
        """The roll and parcels, and the datasets the options turn on (D-210)."""
        out = [ATTRIBUTION]
        if options.get("tallBuildings"):
            out.append(TALL_ATTRIBUTION)
        if options.get("heights"):
            out.append(FOOTPRINTS_ATTRIBUTION)
        return out

    def __init__(self, region, options: dict[str, Any] | None = None):
        super().__init__(region, options)
        unknown = sorted(set(self.options) - set(OPTIONS))
        if unknown:
            raise ValueError(
                f"datasf facts: unknown option(s) {', '.join(unknown)} "
                f"(it takes {', '.join(OPTIONS)})"
            )
        self.parcels = ParcelFacts(
            region.crs, self.options.get("rollYear"), bool(self.options.get("classCodes"))
        )
        self.tall = self.heights = None
        if self.options.get("tallBuildings"):
            rows = [r for r in tall_buildings() if r.get("polygon")]
            self.tall = ShapeFacts(
                region.crs, [r["polygon"] for r in rows], [tall_facts(r) for r in rows]
            )
        if self.options.get("heights"):
            rows = [
                r
                for r in footprint_heights(region.lonlat_envelope(PAD_DEG))
                if r.get("shape") and _num(r.get("hgt_median_m")) >= 2
            ]
            self.heights = ShapeFacts(
                region.crs,
                [r["shape"] for r in rows],
                [{"height": round(_num(r["hgt_median_m"]), 1)} for r in rows],
            )

    def at(self, xs: np.ndarray, ys: np.ndarray) -> list[dict | None]:
        """The roll's facts per lot; a tall building's replace them where one
        stands (D-211); a footprint's lidar height where they give none."""
        out = self.parcels.at(xs, ys)
        if self.tall is not None:
            for i, f in enumerate(self.tall.at(xs, ys)):
                if f:
                    out[i] = {**(out[i] or {}), **f}
        if self.heights is not None:
            for i, f in enumerate(self.heights.at(xs, ys)):
                if f and not (out[i] or {}).get("height"):
                    out[i] = {**(out[i] or {}), **f}
        return out

    def summary(self) -> str:
        parts = [f"DataSF assessor roll {self.parcels.year}"]
        if self.tall is not None:
            parts.append(f"{len(self.tall)} tall buildings ({TALL_VERSION})")
        if self.heights is not None:
            parts.append(f"{len(self.heights)} footprint heights ({FOOTPRINTS_VERSION})")
        return ", ".join(parts)
