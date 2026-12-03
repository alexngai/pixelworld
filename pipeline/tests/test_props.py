"""Recorded props (D-215): a city's records of its benches, lamp posts, bus
shelters and signals, placed where recorded; San Francisco's source."""

import json
import urllib.parse

import numpy as np
import pytest
from rasterio.warp import transform as transform_points
from test_trees import SPEC, _world

from pixelworld_pipeline import api, objects, plugins
from pixelworld_pipeline.region import Region, RegionError
from pixelworld_pipeline.sources import http, props


def _none(xs, ys):
    return np.zeros(len(xs), dtype=bool)


def _rows(p, cells, types):
    """Records (lon/lat) at cell positions, with their (type, subtype)."""
    x, y = p.from_cells(np.array([c[0] for c in cells]), np.array([c[1] for c in cells]))
    lon, lat = transform_points(p.region.crs, "EPSG:4326", list(x), list(y))
    return [
        {"id": str(100 + i), "lon": lo, "lat": la, "type": t, "subtype": st, "street": ""}
        for i, (lo, la, (t, st)) in enumerate(zip(lon, lat, types, strict=True))
    ]


def test_props_stand_where_recorded_where_that_is_clear():
    region, p, roads = _world()
    cells = [(20.5, 10.5), (20.52, 10.5), (25.5, 15.5), (10.3, 15.0), (5.5, 20.5), (6.5, 25.5)]
    kinds = [("Bench", ""), ("Bench", ""), ("Bench", ""), ("Bench", ""), ("Table", "Picnic Table")]
    rows = _rows(p, cells, [*kinds, ("Trash Can", "")])

    def housed(cx, cy):  # a building over (25, 15)
        return (np.abs(cx - 25.5) < 1) & (np.abs(cy - 15.5) < 1)

    rule = {"group": "prop.bench", "layer": "park-assets", "types": ["bench", "picnic table"]}
    placed, left = objects.recorded_props(p, rule, rows, roads, housed, _none, None)
    # the second bench, 0.4 m from the first, is the same bench; one is in a building,
    # one on the street; the picnic table counts by its subtype; the trash can isn't a type
    assert [(round(i["x"], 2), round(i["y"], 2)) for i in placed] == [(20.5, 10.5), (5.5, 20.5)]
    assert left == {"in a building": 1, "on the asphalt": 1, "beside another": 1}
    assert {i["g"] for i in placed} == {"prop.bench"} and all(0 <= i["r"] < 4 for i in placed)
    again, _ = objects.recorded_props(p, rule, rows, roads, housed, _none, None)
    assert again == placed  # by the records' ids, not the order of a run


def test_street_props_move_to_the_verge_and_face_the_street():
    region, p, roads = _world()
    # stops east of the north–south street (drawn at x 10.5): one on its asphalt, one
    # 2.5 cells out, both moved to the kerb; one west of it; one far from any street
    cells = [(10.6, 10.0), (13.0, 12.0), (9.0, 14.0), (25.0, 5.0)]
    rows = _rows(p, cells, [("Shelter", "")] * 3 + [("Shelter", "")])
    rule = {
        "group": "prop.shelter",
        "layer": "transit-stops",
        "types": ["Shelter"],
        "street": True,
        "kerb": 2,
        "reach": 60,
    }
    placed, left = objects.recorded_props(p, rule, rows, roads, _none, _none, None)
    assert left == {"far from a street": 1}
    kerb = roads.clearance(np.array([i["x"] for i in placed]), np.array([i["y"] for i in placed]))
    assert np.allclose(kerb, 2 / p.m, atol=0.02)
    # facing the street: west (r 3) from its east side, east (r 1) from its west
    assert [i["r"] for i in placed] == [3, 3, 1]
    assert placed[0]["x"] > 10.5 > placed[2]["x"]
    assert objects.facing(np.array([0, 1, 0, -1]), np.array([-1, 0, 1, 0])).tolist() == [0, 1, 2, 3]


def test_hoops_face_down_their_courts():
    region, p, roads = _world()
    # (20 m cells) two full courts side by side along x, 26 m long and 15 m apart;
    # one court along y; a lone hoop
    cells = [(18, 15), (19.3, 15), (18, 15.75), (19.3, 15.75), (5.5, 20.5), (5.5, 21.8), (25, 5)]
    rows = _rows(p, cells, [("Athletic Accessories", "Basketball Hoop")] * len(cells))
    rule = {"group": "prop.hoop", "layer": "park-assets", "types": ["Basketball Hoop"]}
    seeded, _ = objects.recorded_props(p, rule, rows, roads, _none, _none, None)
    placed, left = objects.recorded_props(
        p, {**rule, "faceOthers": 35}, rows, roads, _none, _none, None
    )
    assert left == {} and len(placed) == 7
    # east, west, east, west (down the courts, not across); south, north; the lone one by its seed
    assert [i["r"] for i in placed[:6]] == [1, 3, 1, 3, 2, 0]
    assert placed[6]["r"] == seeded[6]["r"]


def _segment(sid, a, b, ca, cb):
    return {
        "id": sid,
        "class": "residential",
        "geometry": f"LINESTRING ({a[0]} {a[1]}, {b[0]} {b[1]})",
        "connectors": [{"connector_id": ca, "at": 0.0}, {"connector_id": cb, "at": 1.0}],
    }


def test_signals_stand_only_at_junctions_with_a_recorded_signal():
    region = Region.from_dict(SPEC)
    cx, cy = region.cells
    p = objects.Placement(region, np.zeros((cy, cx), dtype=bool))
    # a street north with two crossings, at 36.003 and 36.007
    x0, lats = -115.195, [36.001, 36.003, 36.007, 36.009]
    rows = [
        _segment(f"n{k}", (x0, lats[k]), (x0, lats[k + 1]), f"c{k}", f"c{k + 1}") for k in range(3)
    ]
    for k in (1, 2):
        rows.append(_segment(f"w{k}", (x0 - 0.002, lats[k]), (x0, lats[k]), f"e{k}", f"c{k}"))
    rule = {"group": "prop.signal", "roads": ["residential"], "at": "junctions", "offset": 10}
    every = objects.junction_props(p, rule, rows, _none)
    assert len(every) == 4  # two corners at each crossing
    sx, sy = transform_points("EPSG:4326", region.crs, [x0 + 0.0001], [36.0071])
    near = (np.asarray(sx), np.asarray(sy))  # recorded 14 m from the second crossing
    signals = objects.junction_props(p, rule, rows, _none, near=near)
    assert len(signals) == 2 and min(s["y"] for s in signals) < min(s["y"] for s in every) + 1e-6
    far = objects.junction_props(p, rule | {"search": 5}, rows, _none, near=near)
    assert far == []


def test_types_and_the_datasf_source(tmp_path, monkeypatch):
    rows = [{"type": "Bench", "subtype": ""}, {"type": "Table", "subtype": "Picnic Table"}]
    assert objects.of_types(rows, ["picnic table"]) == rows[1:]
    assert objects.of_types(rows, None) == rows
    data = {
        "e3jj-mbb3": [
            {
                "objectid": "7",
                "asset_id": "31",
                "asset_type": "Bench",
                "shape": _pt(-122.42, 37.76),
            },
            {"objectid": "8", "asset_id": "4", "asset_type": "Table", "asset_subtype": "Picnic"},
        ],
        "i28k-bkz6": [
            {"objectid": "2", "shelter": "1", "onstreet": "FULTON ST", "shape": _pt(-122.4, 37.7)},
            {"objectid": "10", "onstreet": "HAYES ST", "shape": _pt(-122.41, 37.71)},
        ],
    }
    asked = []

    def fake_get(url, *args, **kwargs):
        parts = urllib.parse.urlsplit(url)
        dataset = parts.path.rsplit("/", 1)[1].removesuffix(".json")
        q = dict(urllib.parse.parse_qsl(parts.query))
        asked.append(q)
        if q.get("$select", "").startswith("max(data_as_of)"):
            return json.dumps([{"v": "2026-03-10T22:25:27.000"}]).encode()
        if q.get("$select", "").startswith("count(*)"):
            return json.dumps([{"n": str(len(data[dataset]))}]).encode()
        return json.dumps(data[dataset][int(q["$offset"]) :]).encode()

    monkeypatch.setattr(http, "CACHE_ROOT", tmp_path)
    monkeypatch.setattr(http, "get", fake_get)
    source = props.DataSFProps(None, {"versions": {"transit-stops": "2026-04-08"}})
    box = (-122.43, 37.75, -122.41, 37.77)
    assert source.points("park-assets", box) == [
        {"id": "31", "lon": -122.42, "lat": 37.76, "type": "Bench", "subtype": "", "street": ""}
    ]  # the table has no point: left out
    page = next(q for q in asked if "$offset" in q)
    assert page["$where"] == "within_box(shape, 37.77, -122.43, 37.75, -122.41)"
    stops = source.points("transit-stops", box)
    assert [(s["id"], s["type"], s["street"]) for s in stops] == [
        ("2", "Shelter", "FULTON ST"),
        ("10", "Stop", "HAYES ST"),
    ]
    assert (
        tmp_path / "datasf" / "park-assets--122.4300_37.7500_-122.4100_37.7700-2026-03-10.json.gz"
    ).exists()
    assert (
        tmp_path / "datasf" / "transit-stops--122.4300_37.7500_-122.4100_37.7700-2026-04-08.json.gz"
    ).exists()
    assert "park-assets 2026-03-10: 1, transit-stops 2026-04-08: 2" in source.summary()
    with pytest.raises(RegionError, match="no layer 'benches'"):
        source.points("benches", box)
    assert plugins.load_source("props", "datasf-props") is props.DataSFProps
    spec = {"props": {"kind": "datasf-props"}}
    assert len(plugins.attribution(spec, "props")) == 3
    credits = plugins.attribution(spec, "props", {"signals", "transit-stops"})
    assert [c["url"].rsplit("/", 1)[1] for c in credits] == ["ybh5-27n2", "i28k-bkz6"]


def _pt(lon, lat):
    return {"type": "Point", "coordinates": [lon, lat]}


def test_pixelworld_check_reads_the_rules():
    from test_file_facts import CHECKED

    def objects_spec(block):
        return CHECKED | {
            "sources": CHECKED["sources"] | {"props": {"kind": "datasf-props"}},
            "objects": block,
        }

    ok = {
        "streetProps": [
            {"group": "prop.signal", "roads": ["primary"], "at": "junctions", "records": "signals"}
        ],
        "recordedProps": [
            {
                "group": "prop.shelter",
                "layer": "transit-stops",
                "types": ["Shelter"],
                "street": True,
            }
        ],
    }
    _, issues = api.check(objects_spec(ok))
    assert not [i for i in issues if i.level == "error"], issues
    bad = {
        "streetProps": [
            {"group": "prop.light", "roads": ["primary"], "spacing": 30, "records": "signals"}
        ],
        "recordedProps": [{"group": "prop.bench", "layer": "park-assets", "kerb": 2}],
    }
    _, issues = api.check(objects_spec(bad))
    errors = " | ".join(str(i) for i in issues if i.level == "error")
    assert "applies with `at: junctions`" in errors
    assert "only applies with `street: true`" in errors and "types" in errors


def test_stairways_go_in_flights_along_their_lines():
    region = Region.from_dict(SPEC)
    cx, cy = region.cells
    p = objects.Placement(region, np.zeros((cy, cx), dtype=bool))
    # a stairway about 44 m north, and one outside the rule's box
    rows = [
        {"id": "s1", "geometry": "LINESTRING (-115.195 36.003, -115.195 36.0034)"},
        {"id": "s0", "geometry": "LINESTRING (-115.199 36.009, -115.199 36.0092)"},
    ]
    rule = {"group": "prop.stairs", "segmentMeters": 10, "width": 4}
    flights = objects.stair_flights(p, rule, rows)
    ours = [f for f in flights if f["s"] == objects._stable_int("stairs|s1|0|0") % 2**31]
    assert len(ours) == 1 and len(flights) == 5 + 3  # ⌈44.4 / 10⌉ and ⌈22.2 / 10⌉
    f = ours[0]
    ax, ay, bx, by = f["ln"]
    # 10 m pieces along the line (cells of 20 m), 2 m either side of it
    assert abs(np.hypot(bx - ax, by - ay) - 44.4 / 5 / 20) < 0.01 and f["lw"] == 0.1
    assert len(f["fp"]) == 4 and abs(f["fp"][0][0] - ax) == pytest.approx(0.1, abs=1e-3)
    boxed = objects.stair_flights(p, rule | {"bounds": [-115.196, 36.0, -115.194, 36.005]}, rows)
    assert len(boxed) == 5
