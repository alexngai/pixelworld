"""Recorded sidewalk widths (D-218): each sidewalk the width of the block side
beside it; San Francisco's source."""

import json
import urllib.parse

import shapely
from rasterio.warp import transform as transform_points

from pixelworld_pipeline import plugins
from pixelworld_pipeline.sources import http, sidewalks

CRS = "EPSG:32610"


def _xy(lon, lat):
    (x,), (y,) = transform_points("EPSG:4326", CRS, [lon], [lat])
    return x, y


def _line(*lonlat):
    return shapely.LineString([_xy(*p) for p in lonlat])


def test_each_sidewalk_takes_the_width_of_its_block_side():
    # an east–west street along 37.78 and a north–south one along -122.42
    ew = [(-122.425, 37.78), (-122.421, 37.78)]
    ns = [(-122.42, 37.775), (-122.42, 37.779)]
    records = [
        {"id": "1", "line": ew, "side": "", "width": 3.0},
        {"id": "2", "line": ew, "side": "N", "width": 4.6},
        {"id": "3", "line": ns, "side": "W", "width": 2.4},
    ]
    dy, dx = 8 / 111_000, 8 / 88_000  # about 8 m
    walks = [
        ("north", _line((-122.424, 37.78 + dy), (-122.422, 37.78 + dy))),
        ("south", _line((-122.424, 37.78 - dy), (-122.422, 37.78 - dy))),
        ("west", _line((-122.42 - dx, 37.776), (-122.42 - dx, 37.778))),
        ("east", _line((-122.42 + dx, 37.776), (-122.42 + dx, 37.778))),
        # across the east–west street, not along it: no record runs its way
        ("crossing", _line((-122.423, 37.78 - dy), (-122.423, 37.78 + dy))),
        ("far", _line((-122.424, 37.79), (-122.422, 37.79))),
    ]
    got = sidewalks.sidewalk_widths(walks, records, CRS)
    # the north side's own record before the record of both; the south side takes
    # both's; the west side its own; the east side none (only the west is recorded)
    assert got == {"north": 4.6, "south": 3.0, "west": 2.4}


def test_sides_and_the_datasf_source(tmp_path, monkeypatch):
    assert [sidewalks.side(v) for v in ("Both", "N", "sth", "", None, "X")] == [
        "",
        "N",
        "S",
        "",
        "",
        "",
    ]
    data = [
        {
            "objectid": "9",
            "side": "Both",
            "sidewalk_f": "15",
            "shape": {"type": "LineString", "coordinates": [[-122.42, 37.78], [-122.41, 37.78]]},
        },
        {
            "objectid": "12",
            "side": "SE",
            "sidewalk_f": "10",
            "shape": {"type": "LineString", "coordinates": [[-122.42, 37.77], [-122.41, 37.77]]},
        },
        {"objectid": "13", "side": "N", "sidewalk_f": "12"},
        {
            "objectid": "14",
            "side": "Both",
            "sidewalk_f": "0",  # a code, not a width
            "shape": {"type": "LineString", "coordinates": [[-122.42, 37.76], [-122.41, 37.76]]},
        },
    ]
    asked = []

    def fake_get(url, *a, **k):
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        asked.append(q)
        if q.get("$select", "").startswith("max(data_as_of)"):
            return json.dumps([{"v": "2024-06-17T10:06:33.830"}]).encode()
        if q.get("$select", "").startswith("count(*)"):
            return json.dumps([{"n": "4"}]).encode()
        return json.dumps(data[int(q["$offset"]) :]).encode()

    monkeypatch.setattr(http, "CACHE_ROOT", tmp_path)
    monkeypatch.setattr(http, "get", fake_get)
    source = sidewalks.DataSFSidewalks(None, {})
    got = source.widths((-122.43, 37.76, -122.40, 37.79))
    assert [(r["id"], r["side"], round(r["width"], 3)) for r in got] == [
        ("9", "", 4.572),
        ("12", "SE", 3.048),
    ]
    page = next(q for q in asked if "$offset" in q)
    # the width is text on the server: a numeric filter there is refused (HTTP 400)
    assert page["$where"].startswith("within_box(") and "sidewalk_f" not in page["$where"]
    assert "2024-06-17: 2 block sides" in source.summary()
    assert plugins.load_source("sidewalks", "datasf-sidewalks") is sidewalks.DataSFSidewalks
    assert plugins.attribution({"sidewalks": {"kind": "datasf-sidewalks"}}, "sidewalks") == [
        sidewalks.ATTRIBUTION
    ]
