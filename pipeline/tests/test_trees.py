"""Recorded trees (D-214): a city's inventory placed on the drawn streets, each
as its kind, and the rest where recorded; San Francisco's source; and the
DataSF facts the same change added (tall buildings, lidar heights)."""

import json
import urllib.parse

import numpy as np
import shapely
from rasterio.warp import transform as transform_points

from pixelworld_pipeline import objects, plugins
from pixelworld_pipeline.region import Region
from pixelworld_pipeline.sources import datasf, http, trees

SPEC = {
    "id": "t",
    "name": "Test",
    "bounds": [-115.2, 36.0, -115.19, 36.01],
    "metersPerCell": 20,
    "style": "s",
    "start": {"lon": -115.195, "lat": 36.005},
    "sources": {},
    "widths": {"scale": 1.5, "minCells": 0.1},
    "snap": {"roads": {"deviation": 1.0}},
}
SPECIES = [{"group": "tree.palm", "genus": ["Phoenix", "Washingtonia"]}]


def _none(xs, ys):
    return np.zeros(len(xs), dtype=bool)


def _world():
    """A street running north–south 0.2 cells west of its drawn axis (x = 10.5),
    crossed by another at y = 30.5, as in the canopy test (test_objects.py)."""
    region = Region.from_dict(SPEC)
    cx, cy = region.cells
    p = objects.Placement(region, np.zeros((cy, cx), dtype=bool))
    ns = (np.array([10.3, 10.3]), np.array([2.0, 40.0]))
    ew = (np.array([2.0, 30.0]), np.array([30.5, 30.5]))
    streets = [("a", 3, [ns]), ("b", 3, [ew])]
    rows = [{"id": "a", "class": "residential"}, {"id": "b", "class": "residential"}]
    return region, p, objects.DrawnRoads(region, (cy, cx), streets, rows)


def _records(p, cells, species=None):
    """Tree rows (lon/lat) at cell positions, the source's way."""
    x, y = p.from_cells(np.array([c[0] for c in cells]), np.array([c[1] for c in cells]))
    lon, lat = transform_points(p.region.crs, "EPSG:4326", list(x), list(y))
    return [
        {
            "id": str(1000 + i),
            "lon": lo,
            "lat": la,
            "species": (species or {}).get(i, "Lophostemon confertus"),
        }
        for i, (lo, la) in enumerate(zip(lon, lat, strict=True))
    ]


def test_recorded_trees_take_the_row_slots_beside_them_as_their_kind():
    region, p, roads = _world()
    rule = {
        "group": "tree.street",
        "roads": ["residential"],
        "records": True,
        "spacing": 10,
        "search": 5,
        "species": SPECIES,
    }
    # a tree every 10 m on the real west verge of the north–south street, north of y = 20
    # only, the third a palm
    verge = [(10.3 - 0.15, 3.25 + 0.5 * k) for k in range(34)]  # 3 m out, by the real curb
    rows = _records(p, verge, {2: "Phoenix canariensis"})

    def run():
        recs = objects.TreeRecords(rows, region.crs)
        return objects.sidewalk_trees(p, rule, roads, _none, _none, None, records=recs), recs

    out, recs = run()
    assert out == run()[0]  # deterministic
    xs = np.array([i["x"] for i in out])
    ys = np.array([i["y"] for i in out])
    assert len(out) >= 10 and (xs < 10.5).all()  # the west side only: where trees are
    assert (roads.clearance(xs, ys) > 0).all()  # off the drawn asphalt
    assert recs.used.sum() == len(out)  # one tree a slot, each claimed once
    assert [i["g"] for i in out].count("tree.palm") == 1
    palm = next(i for i in out if i["g"] == "tree.palm")
    assert palm["s"] == objects._stable_int("tree|1002") % 2**31  # seeded by the tree's id
    # no records near the street: no trees
    far = objects.TreeRecords(_records(p, [(30.0, 10.0)]), region.crs)
    assert objects.sidewalk_trees(p, rule, roads, _none, _none, None, records=far) == []


def test_trees_no_row_takes_stand_where_recorded_where_that_is_clear():
    region, p, roads = _world()
    rule = {
        "group": "tree.street",
        "roads": ["residential"],
        "records": True,
        "spacing": 10,
        "kerb": 2,
        "species": SPECIES,
    }
    rows = _records(
        p,
        [
            (25.0, 12.0),  # open ground: stands there
            (25.2, 12.1),  # 4 m from it: too close, left out
            (10.5, 12.0),  # on the drawn asphalt: left out
            (18.0, 20.0),  # in a building: left out
            (25.0, 40.0),  # beside a tree already placed: left out
        ],
        {0: "Washingtonia robusta"},
    )
    recs = objects.TreeRecords(rows, region.crs)
    building = shapely.box(17.0, 19.0, 19.0, 21.0)
    existing = [{"g": "tree", "x": 25.1, "y": 40.0, "s": 1}]

    def in_building(x, y):
        return shapely.contains_xy(building, x, y)

    out, left = objects.free_trees(p, rule, recs, roads, in_building, _none, None, existing)
    assert [(i["g"], round(i["x"]), round(i["y"])) for i in out] == [("tree.palm", 25, 12)]
    assert left == {"in a building": 1, "on the asphalt": 1, "beside another tree": 2}
    assert recs.used.tolist() == [True, False, False, False, False]


def test_tree_records_claim_the_nearest_unclaimed_tree_within_reach():
    region = Region.from_dict(SPEC)
    p = objects.Placement(region, np.zeros(region.cells[::-1], dtype=bool))
    recs = objects.TreeRecords(_records(p, [(5.0, 5.0), (5.1, 5.0), (20.0, 20.0)]), region.crs)
    # three spots beside a line through (4.9, 5) running north, looking east (+x):
    # out to 6 m (0.3 cells) and 5 m along; the trees at x 5.0 and 5.1 are 2 and 4 m out
    bx, by = p.from_cells(np.array([4.9, 4.9, 4.9]), np.array([5.0, 5.0, 5.0]))
    ones, zeros, out = np.ones(3), np.zeros(3), np.full(3, 6.0)
    got = recs.claim_beside(bx, by, ones, zeros, out, 5.0)
    assert got.tolist() == [0, 1, -1]  # the nearest along first, each once
    assert recs.unclaimed().tolist() == [2]
    # looking west, nothing: the trees are on the other side
    fresh = objects.TreeRecords(recs_rows := _records(p, [(5.0, 5.0)]), region.crs)
    assert fresh.claim_beside(bx, by, -ones, zeros, out, 5.0).tolist() == [-1, -1, -1]
    assert len(recs_rows) == 1
    assert recs.group(0, {"group": "tree.street", "species": SPECIES}) == "tree.street"
    empty = objects.TreeRecords([], region.crs)
    assert empty.claim_beside(bx, by, ones, zeros, out, 5.0).tolist() == [-1, -1, -1]


def test_species_names_and_the_datasf_source(tmp_path, monkeypatch):
    assert (
        trees.scientific_name("Platanus x hispanica :: Sycamore, London Plane")
        == "Platanus x hispanica"
    )
    assert trees.scientific_name("Tree(s) ::") == trees.scientific_name(":: To Be Determine") == ""
    data = [
        {
            "treeid": "12",
            "species": "Phoenix canariensis :: Canary Island Date Palm",
            "siteinfo": "Median : Yard",
            "latitude": "37.76",
            "longitude": "-122.42",
        },
        {
            "treeid": "9",
            "species": "Tree(s) ::",
            "siteinfo": "Sidewalk: Curb side : Cutout",
            "latitude": "37.761",
            "longitude": "-122.421",
        },
        {"treeid": "10", "species": "Ginkgo biloba :: Maidenhair Tree", "siteinfo": ":"},
    ]
    asked = []

    def fake_get(url, *args, **kwargs):
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        asked.append(q)
        if q.get("$select", "").startswith("max(data_as_of)"):
            return json.dumps([{"v": "2026-11-26T00:00:00.000"}]).encode()
        if q.get("$select", "").startswith("count(*)"):
            return json.dumps([{"n": "3"}]).encode()
        return json.dumps(data[int(q["$offset"]) :]).encode()

    monkeypatch.setattr(http, "CACHE_ROOT", tmp_path)
    monkeypatch.setattr(http, "get", fake_get)
    source = trees.DataSFTrees(None, {})
    got = source.trees((-122.43, 37.75, -122.41, 37.77))
    assert [t["id"] for t in got] == ["9", "12"]  # by id as a number; no position, left out
    assert got[1] == {
        "id": "12",
        "lon": -122.42,
        "lat": 37.76,
        "species": "Phoenix canariensis",
        "site": "Median",
    }
    assert got[0]["species"] == "" and "2026-11-26: 2 in the box" in source.summary()
    page = next(q for q in asked if "$offset" in q)
    assert (
        page["$where"]
        == "latitude between 37.75 and 37.77 and longitude between -122.43 and -122.41"
    )
    assert (
        tmp_path / "datasf" / "street-trees--122.4300_37.7500_-122.4100_37.7700-2026-11-26.json.gz"
    ).exists()
    assert plugins.load_source("trees", "datasf-trees") is trees.DataSFTrees
    assert plugins.attribution({"trees": {"kind": "datasf-trees"}}, "trees") == [trees.ATTRIBUTION]


def test_tall_buildings_and_footprint_heights_join_the_rolls_facts(monkeypatch):
    assert [
        datasf.facade(t)
        for t in (
            "Concrete and glass",
            "glass and aluminium",
            "aluminum and glass",
            "Terra-cotta tile and brick",
            "garnite panel",
            "",
        )
    ] == ["concrete", "glass", "metal", "terra cotta", "stone", ""]
    assert datasf.tall_facts(
        {
            "date": "2018",
            "height_ft": "1070",
            "stories_above_grade": "61",
            "facade_material": "Glass",
            "structural_material": "Steel",
        }
    ) == {"year": 2018, "stories": 61.0, "height": 326.1, "material": "glass", "structure": "steel"}

    region = Region.from_dict(
        SPEC
        | {"bounds": [-122.42, 37.78, -122.40, 37.79], "start": {"lon": -122.41, "lat": 37.785}}
    )

    def square(lon, lat, d=0.0004):
        return shapely.geometry.mapping(shapely.box(lon, lat, lon + d, lat + d))

    class Roll:
        year = "2025"

        def __init__(self, *args):
            pass

        def at(self, xs, ys):
            return [{"year": 1968, "use": "commercial"}, None, None]

    monkeypatch.setattr(datasf, "ParcelFacts", Roll)
    monkeypatch.setattr(
        datasf,
        "tall_buildings",
        lambda: [
            {
                "polygon": square(-122.41, 37.785),
                "date": "1972",
                "facade_material": "glass",
                "height_ft": "300",
            }
        ],
    )
    monkeypatch.setattr(
        datasf,
        "footprint_heights",
        lambda bounds: [
            {"shape": square(-122.41, 37.785), "hgt_median_m": "88.0"},
            {"shape": square(-122.405, 37.782), "hgt_median_m": "9.4"},
            {"shape": square(-122.415, 37.781), "hgt_median_m": "1.2"},  # under 2 m: none
        ],
    )
    source = datasf.DataSFFacts(region, {"tallBuildings": True, "heights": True})
    lon = np.array([-122.4098, -122.4048, -122.4148])
    lat = np.array([37.7852, 37.7822, 37.7812])
    xs, ys = transform_points("EPSG:4326", region.crs, list(lon), list(lat))
    tower, house, shed = source.at(np.array(xs), np.array(ys))
    # the inventory's year and material over the roll's, its height over the lidar's
    assert tower == {"year": 1972, "use": "commercial", "material": "glass", "height": 91.4}
    assert house == {"height": 9.4} and shed is None
    assert "1 tall buildings" in source.summary() and "2 footprint heights" in source.summary()
    assert plugins.attribution({"facts": {"kind": "datasf"}}, "facts") == [datasf.ATTRIBUTION]
    assert plugins.attribution(
        {"facts": {"kind": "datasf", "tallBuildings": True, "heights": True}}, "facts"
    ) == [datasf.ATTRIBUTION, datasf.TALL_ATTRIBUTION, datasf.FOOTPRINTS_ATTRIBUTION]


def test_a_rule_takes_trees_from_records_or_the_canopy_not_both():
    from pixelworld_pipeline import api

    spec = {
        "id": "t",
        "name": "T",
        "bounds": [-115.2, 36.0, -115.19, 36.01],
        "metersPerCell": 20,
        "style": "desert-southwest",
        "start": {"lon": -115.195, "lat": 36.005},
        "sources": {
            "dem": {"kind": "usgs-3dep-1arcsec"},
            "landcover": {"kind": "esa-worldcover-2021"},
            "features": {"kind": "overture", "release": "2026-10-21.0"},
            "roads": {"classes": ["primary"]},
            "trees": {"kind": "datasf-trees"},
        },
        "objects": {
            "streetTrees": [
                {
                    "group": "tree.street",
                    "roads": ["residential"],
                    "records": True,
                    "canopy": 3,
                    "species": [{"group": "tree.palm"}],
                }
            ]
        },
    }
    _, issues = api.check(spec)
    errors = " | ".join(str(i) for i in issues if i.level == "error")
    assert "records or the canopy map, not both" in errors and "genus" in errors
