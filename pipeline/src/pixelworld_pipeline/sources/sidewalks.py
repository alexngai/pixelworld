"""Recorded sidewalk widths (D-218): a city's survey of how wide its sidewalks
are, block side by block side, so a downtown sidewalk is drawn wider than a
residential one instead of every sidewalk at its class's width.

A sidewalks source is a source of role `sidewalks` (plugins.py), selected by
`sources.sidewalks`. Its one method gives the records in a lon/lat box:

    widths(box) -> list[dict], sorted by id, each
        id     str                  stable for the record
        line   list[(lon, lat)]     the street's centre line along the block
        side   str                  the side it measures ("N", "SE", …), "" for both
        width  float                the sidewalk's width, metres

The build (`sidewalk_widths`) gives each Overture sidewalk the width of the
record beside it: one whose street runs parallel to it, on its side.

Built in: `datasf-sidewalks`, San Francisco's sidewalk widths (SFMTA; AECOM's
2014 survey, on the city's street centre lines).
"""

from __future__ import annotations

import math
import urllib.parse
from typing import Any

import numpy as np
import shapely

from ..plugins import Source
from ..schema import Key, Str
from . import http, socrata

BASE = "https://data.sf.gov/resource/"
SIDEWALKS = "4g86-grxu"  # Sidewalk Widths (2014), SFMTA
FOOT = 0.3048
ATTRIBUTION = {
    "name": (
        "DataSF: Sidewalk Widths (2014) (SFMTA; version as fetched, see the build log; "
        "modified: widths given to the sidewalks beside each block)"
    ),
    "license": "ODC PDDL 1.0",
    "url": "https://data.sf.gov/d/4g86-grxu",
}
# a side's direction (east, north)
SIDES = {
    "N": (0.0, 1.0),
    "NE": (math.sqrt(0.5), math.sqrt(0.5)),
    "E": (1.0, 0.0),
    "SE": (math.sqrt(0.5), -math.sqrt(0.5)),
    "S": (0.0, -1.0),
    "SW": (-math.sqrt(0.5), -math.sqrt(0.5)),
    "W": (-1.0, 0.0),
    "NW": (-math.sqrt(0.5), math.sqrt(0.5)),
}


class SidewalksSource(Source):
    """The contract of role `sidewalks`: sidewalk widths along blocks."""

    role = "sidewalks"

    def widths(self, box: tuple[float, float, float, float]) -> list[dict[str, Any]]:
        raise NotImplementedError


def side(text: Any) -> str:
    """DataSF's side ("Both", "N", "STH", …) as a key of SIDES, or "" for both."""
    t = str(text or "").strip().upper()
    t = {"NTH": "N", "STH": "S", "EST": "E", "WST": "W"}.get(t, t)
    return t if t in SIDES else ""


class DataSFSidewalks(SidewalksSource):
    """The `datasf-sidewalks` source: SFMTA's sidewalk widths (feet, as built:
    `sidewalk_f`, from a 2014 survey), read through the Socrata API (counted,
    D-212) and cached under datasf/. A width of 0 or less is a code (unknown, or
    one that varies), not a width: left out."""

    attribution = ATTRIBUTION
    options_schema = {
        "version": Key(
            Str(),
            "The data date the download is cached under (its `data_as_of`; default: the "
            "latest, asked of DataSF).",
        )
    }

    def __init__(self, region=None, options: dict[str, Any] | None = None):
        super().__init__(region, options)
        self.version = str(self.options.get("version") or "")
        self.count = 0

    def widths(self, box):
        w, s, e, n = box
        version = self.version or latest_version()
        rows = socrata.cached_rows(
            BASE,
            SIDEWALKS,
            {
                "$select": "objectid,side,sidewalk_f,shape",
                # (sidewalk_f is text on the server: widths of 0 or less are left out below)
                "$where": f"within_box(shape, {n}, {w}, {s}, {e})",
            },
            cache="datasf",
            name=f"sidewalks-{w:.4f}_{s:.4f}_{e:.4f}_{n:.4f}-{version}",
            label=f"DataSF {SIDEWALKS}",
        )
        self.version = version
        out = []
        for r in rows:
            try:
                width = float(r["sidewalk_f"]) * FOOT
                coords = [(float(x), float(y)) for x, y in (r["shape"]["coordinates"])]
            except (KeyError, TypeError, ValueError):
                continue
            if width <= 0 or len(coords) < 2:
                continue
            out.append(
                {
                    "id": str(r.get("objectid") or ""),
                    "line": coords,
                    "side": side(r.get("side")),
                    "width": width,
                }
            )
        out.sort(key=lambda r: (len(r["id"]), r["id"]))
        self.count = len(out)
        return out

    def summary(self) -> str:
        return f"DataSF sidewalk widths, {self.version}: {self.count} block sides in the box"


def latest_version() -> str:
    q = {"$select": "max(data_as_of) AS v"}
    url = BASE + SIDEWALKS + ".json?" + urllib.parse.urlencode(q)
    return str(http.get_json(url, label=f"DataSF {SIDEWALKS}")[0]["v"])[:10]


def sidewalk_widths(
    sidewalks: list,
    records: list[dict],
    crs,
    *,
    near: float = 25.0,
    turn: float = 25.0,
) -> dict[str, float]:
    """Widths (metres) for sidewalk lines, by their id: `sidewalks` are (id,
    projected line); each takes the width of the record whose street is nearest
    its middle, within `near` metres, running within `turn` degrees of it, and
    on the side the record measures (any side for a record of both)."""
    from rasterio.warp import transform as transform_points

    if not sidewalks or not records:
        return {}
    lines = []
    for r in records:
        xs, ys = transform_points(
            "EPSG:4326", crs, [p[0] for p in r["line"]], [p[1] for p in r["line"]]
        )
        lines.append(shapely.LineString(np.column_stack([xs, ys])))
    tree = shapely.STRtree(lines)
    cos_turn = math.cos(math.radians(turn))
    out: dict[str, float] = {}
    for sid, line in sidewalks:
        if line.length <= 0:
            continue
        mid = line.interpolate(0.5, normalized=True)
        a = line.interpolate(max(0.0, 0.5 * line.length - 2.0))
        b = line.interpolate(min(line.length, 0.5 * line.length + 2.0))
        d = np.array([b.x - a.x, b.y - a.y])
        d /= max(float(np.hypot(*d)), 1e-9)
        best, best_dist = None, math.inf
        for k in tree.query(mid, predicate="dwithin", distance=near):
            street = lines[int(k)]
            at = street.line_locate_point(mid)
            q = street.interpolate(at)
            q0 = street.interpolate(max(0.0, at - 2.0))
            q1 = street.interpolate(min(street.length, at + 2.0))
            e = np.array([q1.x - q0.x, q1.y - q0.y])
            e /= max(float(np.hypot(*e)), 1e-9)
            if abs(float(d @ e)) < cos_turn:
                continue
            off = np.array([mid.x - q.x, mid.y - q.y])
            facing = records[int(k)]["side"]
            if facing and float(off @ np.array(SIDES[facing])) <= 0:
                continue
            # a record of this side before one of both sides, on the same street
            dist = float(np.hypot(*off)) - (0.5 if facing else 0.0)
            if dist < best_dist:
                best, best_dist = int(k), dist
        if best is not None:
            out[sid] = float(records[best]["width"])
    return out
