"""Recorded street and park furniture (D-215): a city's own records of where its
traffic signals, park benches, lamp posts and bus shelters stand, so props
stand where the city has them rather than wherever a rule spaces them.

A props source is a source of role `props` (plugins.py), selected by
`sources.props`. It has named layers, and gives the records of one in a
lon/lat box:

    layers() -> list[str]
    points(layer, box) -> list[dict], sorted by id, each
        id       str    stable for the record
        lon, lat float  where it stands
        type     str    what it is, in the source's words ("Bench", "SIGNAL", "Shelter")
        subtype  str    a finer kind, if the source has one ("Picnic Table"; "" if not)
        street   str    the street it stands on, if the source says (bus stops; "" if not)

`recordedProps` rules (objects.py) place a group at each record of their
layer whose type or subtype is one of theirs; a `streetProps` rule at
junctions with `records:` puts its props only at junctions with a record.

Built in: `datasf-props`, San Francisco's records on DataSF: `signals` (SFMTA's
traffic signals), `park-assets` (Recreation and Parks' assets: benches,
tables, lamp posts, drinking fountains, play structures, …) and
`transit-stops` (Muni's stops, the type `Shelter` where the stop has one,
else `Stop`).
"""

from __future__ import annotations

import urllib.parse
from typing import Any

from ..plugins import Source
from ..region import RegionError
from ..schema import Key, MapOf, Str
from . import http, socrata

BASE = "https://data.sf.gov/resource/"


def _credit(name: str, dataset: str) -> dict:
    return {
        "name": f"DataSF: {name} (version as fetched, see the build log; modified: drawn as props)",
        "license": "ODC PDDL 1.0",
        "url": f"https://data.sf.gov/d/{dataset}",
    }


# layer → (dataset, the columns read, the credit)
LAYERS: dict[str, tuple[str, str, dict]] = {
    "signals": (
        "ybh5-27n2",
        "objectid,type,street1,street2,shape",
        _credit("Traffic Signals (SFMTA)", "ybh5-27n2"),
    ),
    "park-assets": (
        "e3jj-mbb3",
        "objectid,asset_id,asset_type,asset_subtype,shape",
        _credit("Recreation and Parks Assets", "e3jj-mbb3"),
    ),
    "transit-stops": (
        "i28k-bkz6",
        "objectid,stopid,shelter,onstreet,atstreet,shape",
        _credit("Muni Stops (SFMTA)", "i28k-bkz6"),
    ),
}


class PropsSource(Source):
    """The contract of role `props`: recorded street and park furniture by layer."""

    role = "props"

    def layers(self) -> list[str]:
        """The layers it has."""
        raise NotImplementedError

    def points(self, layer: str, box: tuple[float, float, float, float]) -> list[dict[str, Any]]:
        """The records of `layer` in a lon/lat box (west, south, east, north), sorted by id."""
        raise NotImplementedError


def _text(v: Any) -> str:
    return str(v or "").strip()


def record(layer: str, r: dict[str, Any]) -> dict[str, Any] | None:
    """One DataSF row as a record of `layer`; None without a point."""
    shape = r.get("shape") or {}
    try:
        lon, lat = (float(v) for v in shape["coordinates"][:2])
    except (KeyError, TypeError, ValueError):
        return None
    out = {"id": _text(r.get("objectid")), "lon": lon, "lat": lat, "subtype": "", "street": ""}
    if layer == "signals":
        out["type"] = _text(r.get("type"))
    elif layer == "park-assets":
        out["id"] = _text(r.get("asset_id")) or out["id"]
        out["type"] = _text(r.get("asset_type"))
        out["subtype"] = _text(r.get("asset_subtype"))
    else:
        out["type"] = "Shelter" if _text(r.get("shelter")) == "1" else "Stop"
        out["street"] = _text(r.get("onstreet"))
    return out


class DataSFProps(PropsSource):
    """The `datasf-props` source: San Francisco's signals, park assets and Muni
    stops, read through the Socrata API (counted, D-212) and cached under datasf/."""

    attribution = [credit for _, _, credit in LAYERS.values()]
    options_schema = {
        "versions": Key(
            MapOf(Str(list(LAYERS)), Str(), "mapping of layer → data date"),
            "The data date each layer's download is cached under (its `data_as_of`, e.g. "
            "`2026-03-10`; default: the latest, asked of DataSF). The portal serves only its "
            "current data.",
        )
    }

    @classmethod
    def attribution_for_layers(cls, layers: set[str]) -> list[dict]:
        """The credits of the layers a world's rules read."""
        return [LAYERS[name][2] for name in sorted(layers) if name in LAYERS]

    def __init__(self, region=None, options: dict[str, Any] | None = None):
        super().__init__(region, options)
        self.versions = {k: str(v) for k, v in (self.options.get("versions") or {}).items()}
        self.counts: dict[str, int] = {}

    def layers(self) -> list[str]:
        return list(LAYERS)

    def points(self, layer, box):
        if layer not in LAYERS:
            known = ", ".join(LAYERS)
            raise RegionError(f"sources.props: datasf-props has no layer {layer!r} ({known})")
        dataset, columns, _ = LAYERS[layer]
        w, s, e, n = box
        version = self.versions.get(layer) or latest_version(dataset)
        rows = socrata.cached_rows(
            BASE,
            dataset,
            {"$select": columns, "$where": f"within_box(shape, {n}, {w}, {s}, {e})"},
            cache="datasf",
            name=f"{layer}-{w:.4f}_{s:.4f}_{e:.4f}_{n:.4f}-{version}",
            label=f"DataSF {dataset}",
        )
        self.versions[layer] = version
        out = [p for p in (record(layer, r) for r in rows) if p is not None]
        out.sort(key=lambda p: (len(p["id"]), p["id"]))
        self.counts[layer] = len(out)
        return out

    def summary(self) -> str:
        read = ", ".join(f"{k} {self.versions[k]}: {n}" for k, n in self.counts.items())
        return f"DataSF props ({read or 'none read'})"


def latest_version(dataset: str) -> str:
    """A dataset's latest `data_as_of` (e.g. "2026-03-10")."""
    q = {"$select": "max(data_as_of) AS v"}
    url = BASE + dataset + ".json?" + urllib.parse.urlencode(q)
    return str(http.get_json(url, label=f"DataSF {dataset}")[0]["v"])[:10]
