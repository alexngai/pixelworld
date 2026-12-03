"""Roof shapes from lidar (D-219): each footprint's returns, and the shape that
explains them, its light wells, lower wings and trees left out."""

import numpy as np
import pytest
import shapely
from rasterio.warp import transform as transform_points

from pixelworld_pipeline import objects, roofs
from pixelworld_pipeline.sources import lidar

CRS = "EPSG:26910"
X0, Y0 = 550000.0, 4180000.0


def _returns(poly, height, rng, density=1.5, clutter=0.25):
    """Returns over a footprint about `density` a square metre at height(u, v)
    in its own frame, a `clutter` share of them a light well 8 m down or a
    tree's crown 3 m up."""
    centre, eu, ev, _, _ = roofs.frame(poly)
    x0, y0, x1, y1 = poly.bounds
    n = int(poly.area * density * 1.6)
    xy = np.column_stack([rng.uniform(x0, x1, n), rng.uniform(y0, y1, n)])
    xy = xy[shapely.contains_xy(poly, xy[:, 0], xy[:, 1])]
    d = xy - centre
    z = height(d @ eu, d @ ev) + rng.normal(0, 0.06, len(xy))
    k = rng.random(len(xy))
    z[k < clutter * 0.8] -= 8.0
    z[(k >= clutter * 0.8) & (k < clutter)] += 3.0
    return np.column_stack([xy, z])


def _rect(w, h, angle=0.0):
    r = shapely.box(X0, Y0, X0 + w, Y0 + h)
    return shapely.affinity.rotate(r, angle, origin="centroid")


@pytest.mark.parametrize("angle", [0.0, 33.0])
def test_each_shape_is_told_by_its_returns(angle):
    rng = np.random.default_rng(7)
    house = _rect(7, 20, angle)  # a row house: A = 10, B = 3.5
    gabled = roofs.fit_roof(_returns(house, lambda u, v: 103 - 0.8 * np.abs(v), rng), house)
    assert gabled["shape"] == "gabled" and gabled["ridge"] == "long"
    assert gabled["rise"] == pytest.approx(2.8, abs=0.3)
    # the ridge's axis: north, turned with the house
    t = np.radians(angle)
    ax, ay = gabled["axis"]
    assert abs(ax * -np.sin(t) + ay * np.cos(t)) == pytest.approx(1.0, abs=1e-3)
    flat = roofs.fit_roof(_returns(house, lambda u, v: 100.0 + 0.01 * u, rng), house)
    assert flat["shape"] == "flat"
    # a ridge across a wide house, off the middle by a metre
    wide = _rect(12, 18, angle)
    across = roofs.fit_roof(_returns(wide, lambda u, v: 104 - 0.45 * np.abs(u - 1.0), rng), wide)
    assert (across["shape"], across["ridge"]) == ("gabled", "short")
    assert abs(across["axis"][0] * np.cos(t) + across["axis"][1] * np.sin(t)) == pytest.approx(
        1.0, abs=1e-3
    )
    assert "axis" not in flat
    hipped = roofs.fit_roof(
        _returns(wide, lambda u, v: 100 + 0.7 * np.minimum(9 - np.abs(u), 6 - np.abs(v)), rng),
        wide,
    )
    assert hipped["shape"] == "hipped"
    square = _rect(12, 12.5, angle)
    pyramid = roofs.fit_roof(
        _returns(square, lambda u, v: 100 + 0.8 * np.minimum(6.25 - np.abs(u), 6 - np.abs(v)), rng),
        square,
    )
    assert pyramid["shape"] == "pyramidal"
    shed = roofs.fit_roof(_returns(wide, lambda u, v: 100 + 0.35 * v, rng, clutter=0.1), wide)
    assert shed["shape"] == "skillion"


def test_a_ridge_across_the_long_axis_needs_a_clear_margin(monkeypatch):
    rng = np.random.default_rng(9)
    wide = _rect(12, 18)
    pts = _returns(wide, lambda u, v: 104 - 0.45 * np.abs(u - 1.0), rng)
    clear = roofs.fit_roof(pts, wide)
    assert (clear["ridge"], clear["axis"] is not None) == ("short", True)
    # short of the margin: still a gable, its direction left to the generator
    monkeypatch.setattr(roofs, "ACROSS_GAIN", 100.0)
    unsure = roofs.fit_roof(pts, wide)
    assert (unsure["shape"], unsure["ridge"]) == ("gabled", None) and "axis" not in unsure


def test_a_roof_nothing_explains_has_no_shape():
    rng = np.random.default_rng(3)
    house = _rect(7, 20)
    # a jumble: no plane or ridge explains much of it
    jumble = _returns(house, lambda u, v: 100 + rng.uniform(0, 5, len(u)), rng, clutter=0)
    assert roofs.fit_roof(jumble, house) is None
    # too few returns
    assert (
        roofs.fit_roof(_returns(_rect(2, 3), lambda u, v: 100.0 + 0 * u, rng), _rect(2, 3)) is None
    )
    # a low pitch is a flat roof, not a gable (under a metre of rise)
    low = roofs.fit_roof(_returns(house, lambda u, v: 101 - 0.2 * np.abs(v), rng), house)
    assert low["shape"] == "flat"


def test_roof_points_take_each_footprints_own_returns(monkeypatch):
    a = shapely.box(X0, Y0, X0 + 10, Y0 + 10)
    b = shapely.box(X0 + 12, Y0, X0 + 22, Y0 + 10)
    xs, ys = np.meshgrid(np.arange(X0 - 3, X0 + 25, 0.5), np.arange(Y0 - 3, Y0 + 13, 0.5))
    xs, ys = xs.ravel(), ys.ravel()
    z = np.where(xs < X0 + 11, 110.0, 120.0)
    ground = np.round((xs - X0) * 2) % 4 == 0  # every fourth column (even metres)
    cls = np.where(ground, 2.0, 1.0)
    mx, my = transform_points(CRS, "EPSG:3857", xs, ys)
    pts = np.column_stack([mx, my, z, cls])
    monkeypatch.setattr(lidar, "nodes", lambda project, box, depth: ["0-0-0-0", "1-0-0-0"])
    monkeypatch.setattr(
        lidar, "read_node_laz", lambda project, key: pts if key == "0-0-0-0" else pts[:0]
    )
    got = lidar.roof_points("P", (-123, 37, -122, 38), CRS, [a, b], 6, 0.75)
    assert [len(g) > 0 for g in got] == [True, True]
    assert set(got[0][:, 2]) == {110.0} and set(got[1][:, 2]) == {120.0}
    for poly, g in zip([a, b], got, strict=True):
        inner = poly.buffer(-0.75)
        # inside each one's inset, its ground returns left out
        assert shapely.contains_xy(inner.buffer(0.5), g[:, 0], g[:, 1]).all()
        assert not (np.round((g[:, 0] - X0) * 2) % 4 == 0).any()


def test_shapes_fill_only_roofs_records_leave_open(monkeypatch):
    rng = np.random.default_rng(5)
    polys = [_rect(7, 20), shapely.affinity.translate(_rect(7, 20), 10, 0)]
    gable = _returns(polys[0], lambda u, v: 103 - 0.8 * np.abs(v), rng)
    flat = _returns(polys[1], lambda u, v: 100 + 0 * u, rng)

    class Heights:
        asked = []

        def roof_points(self, box, crs, polygons, depth, inset):
            self.asked.append((len(polygons), depth, inset))
            return [gable if p.equals(polys[0]) else flat for p in polygons]

        def summary(self):
            return "test lidar"

    heights = Heights()
    monkeypatch.setattr(objects.plugins, "source", lambda region, role: heights)

    class Region:
        crs = CRS

    found = [{"g": "building.house"}, {"g": "building.house", "rs": "dome"}]

    def to_cells(xs, ys, shift=True):
        return (np.asarray(xs) - X0) / 10, (Y0 + 100 - np.asarray(ys)) / 10

    out = objects.lidar_roof_shapes(
        Region(), found, polys, [(-123, 37, -122, 38)], {"depth": 7}, to_cells=to_cells
    )
    # the second keeps the shape its record gives; only the first is read
    assert [f.get("rs") for f in out] == ["gabled", "dome"]
    assert heights.asked == [(1, 7, 0.75)]
    assert out[0]["_rsl"] is True
    # its ridge runs north-south, along the world's y (D-220)
    assert out[0]["rd"] == 2 and "rd" not in out[1]


def test_ridge_turns_count_45_degree_steps_from_x_with_y_south():
    def to_cells(xs, ys, shift=True):
        return np.asarray(xs) / 10, -np.asarray(ys) / 10

    s = np.sqrt(0.5)
    axes = np.array([[1, 0], [0, 1], [s, s], [s, -s], [-1, 0], [0.98, 0.2]])
    got = objects.ridge_turns(to_cells, np.zeros((len(axes), 2)), axes)
    # east, north, north-east (up and right: 135°), south-east, west (a ridge has no front), ~east
    assert got.tolist() == [0, 2, 3, 1, 0, 0]
    assert objects.ridge_turns(to_cells, np.zeros((0, 2)), np.zeros((0, 2))).tolist() == []


# numpy's OpenBLAS threads count as threads to Python's fork warning; they reset
# themselves across a fork (roofs._fork checks for Python threads)
@pytest.mark.filterwarnings("ignore:This process .* is multi-threaded:DeprecationWarning")
def test_fitting_on_several_processes_gives_the_same_roofs(monkeypatch):
    rng = np.random.default_rng(11)
    polys, points = [], []
    for k in range(12):
        poly = shapely.affinity.translate(_rect(7 + k % 3, 18, 10.0 * k), 30 * k, 0)
        shape = k % 3
        h = [
            lambda u, v: 103 - 0.8 * np.abs(v),
            lambda u, v: 100.0 + 0 * u,
            lambda u, v: 100 + 0.35 * v,
        ][shape]
        polys.append(poly)
        points.append(_returns(poly, h, rng))
    monkeypatch.setattr(roofs, "PARALLEL_MIN", 4)
    serial = roofs.fit_roofs(points, polys, workers=1)
    assert [f["shape"] for f in serial[:3]] == ["gabled", "flat", "skillion"]
    # forked where that's safe (on Linux, no other thread running)
    pooled = []
    real = roofs.ProcessPoolExecutor

    def pool(*args, **kwargs):
        pooled.append(kwargs["mp_context"].get_start_method())
        return real(*args, **kwargs)

    monkeypatch.setattr(roofs, "ProcessPoolExecutor", pool)
    monkeypatch.setattr(roofs, "_fork", lambda: roofs.multiprocessing.get_context("fork"))
    assert roofs.fit_roofs(points, polys, workers=2) == serial
    assert pooled == ["fork"] and roofs._JOB is None
    # elsewhere, or with another thread running, in this process
    monkeypatch.setattr(roofs, "_fork", lambda: None)
    assert roofs.fit_roofs(points, polys, workers=2) == serial and len(pooled) == 1


def test_a_broken_pool_falls_back_to_this_process(monkeypatch):
    rng = np.random.default_rng(2)
    polys = [shapely.affinity.translate(_rect(7, 18), 30 * k, 0) for k in range(5)]
    points = [_returns(q, lambda u, v: 103 - 0.8 * np.abs(v), rng) for q in polys]

    class Broken:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            raise roofs.BrokenProcessPool("a worker died")

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(roofs, "PARALLEL_MIN", 2)
    monkeypatch.setattr(roofs, "ProcessPoolExecutor", Broken)
    monkeypatch.setattr(roofs, "_fork", lambda: roofs.multiprocessing.get_context("fork"))
    assert roofs.fit_roofs(points, polys, workers=2) == roofs.fit_roofs(points, polys, workers=1)
    assert roofs._JOB is None


def test_nodes_fetch_a_subtrees_counts_only_to_go_deeper(monkeypatch):
    # a root cube 0..8 m; node 1-0-0-0 (x, y 0..4) keeps its subtree in its own file
    files = {
        "ept.json": {"bounds": [0, 0, 0, 8, 8, 8]},
        "ept-hierarchy/0-0-0-0.json": {"0-0-0-0": 10, "1-0-0-0": -1, "1-1-1-0": 5},
        "ept-hierarchy/1-0-0-0.json": {"1-0-0-0": 7, "2-0-0-0": 3},
    }
    asked = []

    def fake_json(project, name):
        asked.append(name)
        return files[name]

    monkeypatch.setattr(lidar, "_json", fake_json)
    assert lidar.nodes("P", (0, 0, 8, 8), 1) == ["0-0-0-0", "1-0-0-0", "1-1-1-0"]
    assert "ept-hierarchy/1-0-0-0.json" not in asked
    assert lidar.nodes("P", (0, 0, 8, 8), 2) == ["0-0-0-0", "1-0-0-0", "1-1-1-0", "2-0-0-0"]
    assert "ept-hierarchy/1-0-0-0.json" in asked
    # a node outside the box is neither kept nor opened
    asked.clear()
    assert lidar.nodes("P", (5, 5, 8, 8), 2) == ["0-0-0-0", "1-1-1-0"]
    assert "ept-hierarchy/1-0-0-0.json" not in asked
