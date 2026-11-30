"""The `file` facts source (D-203): building facts from a file's polygons, by the
spec's field map, from any of the formats the vector readers know."""

import dataclasses
import gzip
import hashlib
import json
from pathlib import Path

import pytest
import shapely
from rasterio.warp import transform as transform_points

from pixelworld_pipeline import api, facts, plugins
from pixelworld_pipeline.region import Region, load_region
from pixelworld_pipeline.sources import file_facts, http

DATA = Path(__file__).parent / "data" / "vector"
SPEC = {
    "id": "lots-test",
    "name": "Lots test",
    "bounds": [-74.02, 40.705, -74.012, 40.715],
    "metersPerCell": 10,
    "style": "s",
    "start": {"lon": -74.016, "lat": 40.71},
    "sources": {},
}
# the same, complete enough for the schema (`pixelworld check`)
CHECKED = SPEC | {
    "style": "new-york",
    "sources": {
        "dem": {"kind": "usgs-3dep-13arcsec"},
        "landcover": {"kind": "esa-worldcover-2021"},
        "features": {"kind": "overture", "release": "2026-10-21.0"},
        "roads": {"classes": ["primary"]},
    },
}
FIELDS = {"year": "yr_built", "stories": "floors", "use": "use_desc", "hood": "hood"}
CREDIT = {"name": "Test lots (2026)", "license": "CC0 1.0", "url": "https://example.org/lots"}


@pytest.fixture
def region(tmp_path):
    """A region whose spec stands in tmp_path, beside the fixtures, unzipped."""
    for name in ("lots.gpkg", "lots.parquet"):
        (tmp_path / name).write_bytes(gzip.decompress((DATA / f"{name}.gz").read_bytes()))
    (tmp_path / "lots.geojson").write_bytes((DATA / "lots.geojson").read_bytes())
    return dataclasses.replace(Region.from_dict(SPEC), spec_dir=str(tmp_path))


def _open(region, **options):
    return file_facts.FileFacts(region, {"fields": FIELDS, "attribution": CREDIT, **options})


def _at(source, utm):
    """Facts at points given in UTM 18N, the fixtures' CRS."""
    xs, ys = transform_points(
        "EPSG:32618", source.region.crs, [p[0] for p in utm], [p[1] for p in utm]
    )
    return source.at(xs, ys)


LOT_0, LOT_11 = (583010, 4507010), (583085, 4507060)
COURTYARD = (583035, 4507035)  # in lot 5's hole
OUTSIDE = (583200, 4507200)


@pytest.mark.parametrize(
    "path, layer", [("lots.gpkg", "lots"), ("lots.parquet", None), ("lots.geojson", None)]
)
def test_facts_come_from_the_columns_the_spec_names(region, path, layer):
    source = _open(region, path=path, **({"layer": layer} if layer else {}))
    first, last, hole, out = _at(source, [LOT_0, LOT_11, COURTYARD, OUTSIDE])
    assert first == {"year": 1900, "stories": 1.0, "use": "Residential", "hood": "Café Row"}
    assert last == {"year": 2010, "stories": 2.0, "use": "Mixed", "hood": "North"}
    assert hole is None and out is None
    assert len(source.facts) == 12 and "12 polygons with facts" in source.summary()


def test_the_first_polygon_in_the_file_wins_where_they_overlap(region, tmp_path):
    utm = [
        shapely.box(583000, 4507000, 583050, 4507050),
        shapely.box(583000, 4507000, 583100, 4507100),
    ]
    feats = [
        {"type": "Feature", "properties": {"h": name}, "geometry": shapely.geometry.mapping(g)}
        for name, g in zip(("Inner", "Outer"), utm, strict=True)
    ]
    crs = {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::32618"}}
    (tmp_path / "hoods.json").write_text(
        json.dumps({"type": "FeatureCollection", "crs": crs, "features": feats})
    )
    source = _open(region, path="hoods.json", fields={"hood": "h"})
    assert [f["hood"] for f in _at(source, [(583010, 4507010), (583080, 4507080)])] == [
        "Inner",
        "Outer",
    ]


def test_a_download_is_pinned_by_its_sha256_and_cached(region, tmp_path, monkeypatch):
    data = (tmp_path / "lots.parquet").read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    fetched = []

    def fake_get(url, *args, **kwargs):
        fetched.append(url)
        return data

    monkeypatch.setattr(http, "CACHE_ROOT", tmp_path / "cache")
    monkeypatch.setattr(http, "get", fake_get)
    url = "https://example.org/lots.parquet?v=1"
    with pytest.raises(facts.FactsSpecError, match="pin .* with its `sha256`"):
        _open(region, url=url)
    with pytest.raises(facts.FactsSpecError, match=f"has SHA-256 {digest}, not 0000"):
        _open(region, url=url, sha256="0" * 64)
    source = _open(region, url=url, sha256=digest)
    assert source.path == tmp_path / "cache" / "files" / f"{digest}.parquet" and len(fetched) == 2
    assert _open(region, url=url, sha256=digest.upper()).facts == source.facts and len(fetched) == 2


def test_a_local_file_is_checked_against_its_sha256_when_given(region):
    with pytest.raises(facts.FactsSpecError, match="lots.gpkg has SHA-256"):
        _open(region, path="lots.gpkg", layer="lots", sha256="f" * 64)


def test_values_that_mean_nothing_are_left_out():
    assert [
        file_facts.fact("year", v) for v in (1925, 1925.0, "1925", "1925-06-01", 0, "", "n/a", None)
    ] == [1925, 1925, 1925, 1925, None, None, None, None]
    assert [file_facts.fact("stories", v) for v in (3, "2.5", 0, -1, float("nan"), True, "x")] == [
        3.0,
        2.5,
        None,
        None,
        None,
        None,
        None,
    ]
    assert [file_facts.fact("use", v) for v in (" Mixed ", "", 7)] == ["Mixed", None, "7"]


@pytest.mark.parametrize(
    "options, msg",
    [
        ({"fields": FIELDS, "attribution": CREDIT}, "one of `path` or `url`"),
        (
            {"path": "lots.parquet", "url": "https://x/y", "fields": FIELDS, "attribution": CREDIT},
            "one of",
        ),
        ({"path": "lots.parquet", "attribution": CREDIT}, "needs `fields:`"),
        (
            {"path": "lots.parquet", "fields": {"age": "yr_built"}, "attribution": CREDIT},
            "unknown fact",
        ),
        ({"path": "lots.parquet", "fields": FIELDS}, "needs `attribution:`"),
        ({"path": "nowhere.gpkg", "fields": FIELDS, "attribution": CREDIT}, "no file at"),
        (
            {"path": "lots.parquet", "fields": {"year": "built"}, "attribution": CREDIT},
            "no column 'built'",
        ),
        ({"path": "lots.gpkg", "fields": FIELDS, "attribution": CREDIT}, "several feature tables"),
    ],
)
def test_options_that_dont_make_sense_say_so(region, options, msg):
    with pytest.raises(facts.FactsSpecError, match=msg):
        file_facts.FileFacts(region, options)


def test_it_is_built_in_and_its_attribution_is_the_specs():
    assert plugins.load_source("facts", "file") is file_facts.FileFacts
    assert plugins.available()["file"].origin == "builtin"
    spec = {"facts": {"kind": "file", "path": "x.gpkg", "fields": FIELDS, "attribution": CREDIT}}
    assert plugins.attribution(spec, "facts") == [CREDIT]
    spec["facts"]["attribution"] = [CREDIT, CREDIT | {"name": "Another"}]
    assert [a["name"] for a in plugins.attribution(spec, "facts")] == [
        "Test lots (2026)",
        "Another",
    ]
    assert issubclass(file_facts.FileFacts, facts.FactsSource)


def _with_facts(block):
    return CHECKED | {"sources": CHECKED["sources"] | {"facts": block}}


def test_pixelworld_check_reads_its_options(tmp_path):
    ok = {"kind": "file", "path": "lots.gpkg", "fields": FIELDS, "attribution": CREDIT}
    bad = {
        "kind": "file",
        "url": "http://insecure.example/x.gpkg",
        "fields": {"age": "yr_built"},
        "attribution": {"name": "x"},
    }
    region, issues = api.check(_with_facts(ok), base_dir=tmp_path)
    assert region is not None and not [i for i in issues if i.level == "error"]
    _, issues = api.check(_with_facts(bad), base_dir=tmp_path)
    errors = " | ".join(str(i) for i in issues if i.level == "error")
    assert "isn't an https URL" in errors and "unknown value 'age'" in errors
    assert "attribution.license" in errors and "is missing" in errors


def test_a_spec_knows_its_directory_and_it_isnt_part_of_the_digest(tmp_path):
    region, _, _ = load_region(CHECKED, tmp_path)
    assert region.spec_dir == str(tmp_path.resolve())
    assert region.digest() == dataclasses.replace(region, spec_dir=None).digest()
    assert region.digest() == Region.from_dict(CHECKED).digest()


def test_the_pipeline_opens_it_from_the_spec(region):
    block = {"kind": "file", "path": "lots.parquet", "fields": FIELDS, "attribution": CREDIT}
    region = dataclasses.replace(region, sources={"facts": block})
    source = facts.open_facts(region)
    assert isinstance(source, file_facts.FileFacts)
    assert facts.describe(source) == "geoparquet lots.parquet, EPSG:32618: 12 polygons with facts"
