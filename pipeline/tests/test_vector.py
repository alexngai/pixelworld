"""The vector readers (D-210): GeoParquet, GeoPackage and GeoJSON, by their bytes,
in lon/lat, against files GDAL and geopandas wrote (tests/data/vector)."""

import gzip
import io
import json
import shutil
import sqlite3
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import shapely
from rasterio.warp import transform_bounds

from pixelworld_pipeline.sources import geoparquet, gpkg, overture, vector

DATA = Path(__file__).parent / "data" / "vector"
# the first row of lots (y0 … y0 + 20 m in UTM 18N), as a lon/lat box
ROW = transform_bounds("EPSG:32618", "EPSG:4326", 582990, 4506990, 583100, 4507010)
FIRST_ROW = ["L00", "L01", "L02", "L03"]


@pytest.fixture
def files(tmp_path):
    """The fixtures, unzipped: (GeoPackage, GeoParquet, GeoJSON)."""
    out = []
    for name in ("lots.gpkg", "lots.parquet"):
        path = tmp_path / name
        path.write_bytes(gzip.decompress((DATA / f"{name}.gz").read_bytes()))
        out.append(path)
    out.append(DATA / "lots.geojson")
    return out


def _lots(features):
    return [p["lot_id"] for p in features.properties]


def test_the_three_formats_read_the_same_lots_in_lon_lat(files):
    gpkg_file, parquet_file, geojson_file = files
    ref = vector.read(geojson_file, ROW)  # GDAL wrote it in lon/lat
    assert _lots(ref) == FIRST_ROW and ref.format == "geojson" and ref.crs == "EPSG:4326"
    for path, kw, fmt in ((gpkg_file, {"layer": "lots"}, "gpkg"), (parquet_file, {}, "geoparquet")):
        got = vector.read(path, ROW, **kw)
        assert got.format == fmt and got.crs == "EPSG:32618" and _lots(got) == FIRST_ROW
        assert [p["yr_built"] for p in got.properties] == [1900, 1910, 1920, 1930]
        assert got.properties[0]["hood"] == "Café Row" and got.properties[0]["floors"] == 1.0
        for a, b in zip(got.geometry, ref.geometry, strict=True):
            assert shapely.hausdorff_distance(a, b) < 1e-9
    # no box: every lot, the courtyard kept as a hole
    every = vector.read(gpkg_file, layer="lots")
    assert len(every) == 12 and len(every.geometry[5].interiors) == 1
    assert every.ids == [str(i) for i in range(1, 13)]  # the GeoPackage's fid


def test_geoparquet_reads_only_the_row_groups_its_covering_box_allows(files):
    _, parquet_file, _ = files
    pf = pq.ParquetFile(parquet_file)
    geo = geoparquet.geo_column(pf, "lots")
    assert geo.covering == ("bbox.xmin", "bbox.ymin", "bbox.xmax", "bbox.ymax") and not geo.native
    assert geoparquet.row_groups(pf, geo, vector.box_in(geo.crs, ROW)) == [0]
    # the ids are rows of the whole file, whichever groups are read
    north = transform_bounds("EPSG:32618", "EPSG:4326", 582990, 4507050, 583100, 4507080)
    assert vector.read(parquet_file, north).ids == [str(i) for i in range(8, 12)]


def test_geopackage_finds_the_box_with_or_without_its_rtree(files, tmp_path):
    gpkg_file = files[0]
    plain = tmp_path / "plain.gpkg"
    shutil.copy(gpkg_file, plain)
    with sqlite3.connect(plain) as con:
        con.execute("DELETE FROM gpkg_extensions WHERE extension_name = 'gpkg_rtree_index'")
    a = vector.read(gpkg_file, ROW, layer="LOTS")  # layer names match without case
    b = vector.read(plain, ROW, layer="lots")
    assert _lots(a) == _lots(b) == FIRST_ROW and a.layer == "lots"
    assert _lots(vector.read(gpkg_file, ROW, layer="lots", columns=["lot_id"])) == FIRST_ROW


def test_geopackage_layers_and_columns_are_named_in_errors(files):
    gpkg_file = files[0]
    with pytest.raises(vector.VectorError, match=r"several feature tables \(hoods, lots\)"):
        vector.read(gpkg_file, ROW)
    with pytest.raises(vector.VectorError, match="no feature table 'blocks'"):
        vector.read(gpkg_file, ROW, layer="blocks")
    with pytest.raises(vector.VectorError, match=r"no column 'year' \(it has lot_id, yr_built"):
        vector.read(gpkg_file, ROW, layer="lots", columns=["year"])
    with pytest.raises(vector.VectorError, match="`layer` is for GeoPackages"):
        vector.read(files[1], ROW, layer="lots")


def test_an_undefined_geopackage_crs_needs_one_from_the_spec(files, tmp_path):
    undefined = tmp_path / "undefined.gpkg"
    shutil.copy(files[0], undefined)
    with sqlite3.connect(undefined) as con:
        con.execute("UPDATE gpkg_geometry_columns SET srs_id = -1")
    with pytest.raises(vector.VectorError, match="names no CRS: give one"):
        vector.read(undefined, ROW, layer="lots")
    assert _lots(vector.read(undefined, ROW, layer="lots", crs="EPSG:32618")) == FIRST_ROW
    with pytest.raises(vector.VectorError, match="says its CRS is EPSG:32618, not EPSG:2263"):
        vector.read(files[0], ROW, layer="lots", crs="EPSG:2263")


def test_geopackage_geometry_blobs():
    wkb = shapely.to_wkb(shapely.Point(1, 2))
    assert gpkg.wkb_of(b"GP\x00\x01" + (4326).to_bytes(4, "little") + wkb) == wkb
    envelope = bytes(32)  # flag bits 1-3 = 1: minx, maxx, miny, maxy
    assert gpkg.wkb_of(b"GP\x00\x03" + (4326).to_bytes(4, "little") + envelope + wkb) == wkb
    assert gpkg.wkb_of(b"GP\x00\x11" + bytes(4) + wkb) is None  # bit 4: empty
    assert gpkg.wkb_of(wkb) == wkb  # bare WKB, as some writers store it
    with pytest.raises(vector.VectorError, match="extended"):
        gpkg.wkb_of(b"GP\x00\x21" + bytes(4) + wkb)


def _parquet(tmp_path, columns: dict, geo: dict | None, name="t.parquet", **kw) -> Path:
    table = pa.table(columns)
    if geo is not None:
        table = table.replace_schema_metadata({b"geo": json.dumps(geo).encode()})
    path = tmp_path / name
    pq.write_table(table, path, **kw)
    return path


def _squares(n, x0=0.0, y0=0.0):
    return shapely.to_wkb(
        [shapely.box(x0 + i, y0, x0 + i + 0.5, y0 + 0.5) for i in range(n)]
    ).tolist()


def test_geoparquet_crs_absent_means_lon_lat_and_null_means_unknown(tmp_path):
    cols = {"geometry": pa.array(_squares(3, -74.0, 40.7), pa.binary()), "n": [0, 1, 2]}
    lonlat = _parquet(
        tmp_path,
        cols,
        {
            "version": "1.1.0",
            "primary_column": "geometry",
            "columns": {"geometry": {"encoding": "WKB"}},
        },
    )
    got = vector.read(lonlat, (-74.1, 40.6, -72.9, 40.8))
    assert got.crs == "EPSG:4326" and [p["n"] for p in got.properties] == [0, 1]
    unknown = _parquet(
        tmp_path,
        cols,
        {"primary_column": "geometry", "columns": {"geometry": {"encoding": "WKB", "crs": None}}},
        name="u.parquet",
    )
    with pytest.raises(vector.VectorError, match="names no CRS"):
        vector.read(unknown, (-74.1, 40.6, -72.9, 40.8))
    assert len(vector.read(unknown, (-74.1, 40.6, -72.9, 40.8), crs="OGC:CRS84")) == 2


def test_geoparquet_refuses_what_it_cant_read(tmp_path):
    cols = {"geometry": pa.array(_squares(1), pa.binary())}
    for col, msg in (
        ({"encoding": "point"}, "encoded as point isn't read yet"),
        ({"encoding": "WKB", "edges": "spherical"}, "spherical edges"),
    ):
        path = _parquet(
            tmp_path, cols, {"primary_column": "geometry", "columns": {"geometry": col}}
        )
        with pytest.raises(vector.VectorError, match=msg):
            vector.read(path)
    nothing = _parquet(
        tmp_path, {"shape": pa.array(_squares(1), pa.binary())}, None, name="n.parquet"
    )
    with pytest.raises(vector.VectorError, match="has no geometry column"):
        vector.read(nothing)


def test_plain_parquet_with_a_wkb_column_reads_in_the_crs_given(tmp_path):
    path = _parquet(tmp_path, {"id": ["a", "b"], "geom": pa.array(_squares(2), pa.binary())}, None)
    with pytest.raises(vector.VectorError, match="names no CRS"):
        vector.read(path)
    got = vector.read(path, crs="EPSG:4326")
    assert [p["id"] for p in got.properties] == ["a", "b"] and got.columns == ["id"]


class _WKB(pa.ExtensionType):
    """geoarrow.wkb, which pyarrow writes as Parquet's GEOMETRY type."""

    def __init__(self, crs=""):
        self.crs = crs
        super().__init__(pa.binary(), "geoarrow.wkb")

    def __arrow_ext_serialize__(self):
        return json.dumps({"crs": self.crs} if self.crs else {}).encode()

    @classmethod
    def __arrow_ext_deserialize__(cls, storage_type, serialized):
        return cls(json.loads(serialized or b"{}").get("crs", ""))


def test_a_geometry_column_prunes_by_its_geospatial_statistics(tmp_path):
    pa.register_extension_type(_WKB())
    try:
        wkb = _squares(9, -74.0, 40.7)
        geoms = pa.ExtensionArray.from_storage(_WKB(), pa.array(wkb, pa.binary()))
        path = _parquet(tmp_path, {"g": geoms, "n": list(range(9))}, None, row_group_size=3)
    finally:
        pa.unregister_extension_type("geoarrow.wkb")
    pf = pq.ParquetFile(path)
    geo = geoparquet.geo_column(pf, "t")
    assert geo.native and geo.crs == vector.LONLAT  # a GEOMETRY type naming no CRS: CRS84
    box = (-74.1, 40.6, -72.9, 40.8)  # the first two squares
    assert geoparquet.row_groups(pf, geo, box) == [0]
    assert [p["n"] for p in vector.read(path, box).properties] == [0, 1]


def test_overture_indexes_row_groups_as_before(monkeypatch):
    bbox = pa.array(
        [{"xmin": i * 1.0, "ymin": 0.0, "xmax": i + 0.5, "ymax": 0.5} for i in range(5)]
    )
    for stats in (True, False):
        buf = io.BytesIO()
        pq.write_table(pa.table({"bbox": bbox}), buf, row_group_size=2, write_statistics=stats)
        md = pq.ParquetFile(io.BytesIO(buf.getvalue())).metadata
        boxes = geoparquet.row_group_boxes(md, overture.BBOX_COLS)
        if stats:
            assert boxes == [(0.0, 0.0, 1.5, 0.5), (2.0, 0.0, 3.5, 0.5), (4.0, 0.0, 4.5, 0.5)]
        else:
            assert boxes == [None, None, None]  # never pruned


def test_geojson_reads_its_legacy_crs_and_its_ids(tmp_path):
    doc = {
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::32618"}},
        "features": [
            {
                "type": "Feature",
                "id": "lot-7",
                "properties": {"a": 1},
                "geometry": shapely.geometry.mapping(shapely.box(583000, 4507000, 583020, 4507020)),
            },
            {"type": "Feature", "properties": {"a": 2}, "geometry": None},
        ],
    }
    path = tmp_path / "x.json"
    path.write_text(json.dumps(doc))
    got = vector.read(path)
    assert got.crs == "EPSG:32618" and got.ids == ["lot-7"]  # a feature without geometry left out
    lon, lat = shapely.get_coordinates(got.geometry[0])[0]
    assert -74.1 < lon < -73.9 and 40.6 < lat < 40.8


def test_files_are_known_by_their_bytes(tmp_path):
    for magic, msg in (
        (b"fgb\x03fgb\x00", "FlatGeobuf"),
        (b"PK\x03\x04", "zip"),
        (b"\x00\x00\x27\x0a", "shapefile"),
        (b"id,lon,lat\n", "isn't GeoParquet"),
    ):
        path = tmp_path / "data.geojson"  # the name says nothing
        path.write_bytes(magic + bytes(60))
        with pytest.raises(vector.VectorError, match=msg):
            vector.read(path)


def test_crs_names():
    assert vector.parse_crs("OGC:CRS84") == vector.LONLAT
    assert vector.parse_crs("urn:ogc:def:crs:OGC:1.3:CRS84") == vector.LONLAT
    assert vector.parse_crs({"id": {"authority": "EPSG", "code": 2263}}).to_epsg() == 2263
    assert vector.name_of(vector.parse_crs("urn:ogc:def:crs:EPSG::32618")) == "EPSG:32618"
    with pytest.raises(vector.VectorError, match="can't read the CRS"):
        vector.parse_crs("EPSG:not-a-code")
    assert np.all(
        vector.meets(np.array([None, shapely.Point()], dtype=object), None) == [False, False]
    )
