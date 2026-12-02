"""The record services' pagers (D-209): every feature a server counts, or an error
that says what's missing, whatever the server caps, repeats or loses."""

import json

import pytest
from fake_services import FakeArcGIS, FakeSocrata, FakeWFS

from pixelworld_pipeline.sources import arcgis, http, socrata, wfs

LAYER = "https://example.org/arcgis/rest/services/X/MapServer/0"
BOX = {"where": "1=1", "outFields": "OBJECTID,h", "geometry": "2.2,48.8,2.4,48.9"}


@pytest.fixture
def no_wait(monkeypatch):
    monkeypatch.setattr(arcgis, "RETRY_DELAY", 0.0)


def _ids(rows):
    return [f["properties"]["OBJECTID"] for f in rows]


def test_arcgis_pages_past_pages_the_server_caps(monkeypatch):
    # the layer says 3000 a page; the server gives 700 and flags the rest
    server = FakeArcGIS(2500, cap=700)
    monkeypatch.setattr(http, "get", server)
    rows = arcgis.query(LAYER, BOX, label="test", page_size=2000)
    assert _ids(rows) == list(range(1, 2501))
    assert [q["resultOffset"] for q in server.pages()] == ["0", "700", "1400", "2100"]
    assert {q["resultRecordCount"] for q in server.pages()} == {"2000"}
    assert {q["orderByFields"] for q in server.pages()} == {"OBJECTID"}
    assert {q["outSR"] for q in server.pages()} == {"4326"}
    # the count asked with the query's own filter
    counted = [q for _, q in server.requests if q.get("returnCountOnly") == "true"]
    assert counted[0]["geometry"] == BOX["geometry"] and counted[0]["where"] == "1=1"


def test_arcgis_asks_no_more_a_page_than_the_layer_allows(monkeypatch):
    server = FakeArcGIS(1200, max_records=500)
    monkeypatch.setattr(http, "get", server)
    rows = arcgis.query(LAYER, BOX, label="test", page_size=2000)
    assert len(rows) == 1200
    assert [q["resultRecordCount"] for q in server.pages()] == ["500", "500", "500"]


def test_arcgis_fails_on_fewer_features_than_the_layer_counts(monkeypatch):
    monkeypatch.setattr(http, "get", FakeArcGIS(10, lost=(9, 10)))
    with pytest.raises(http.FetchError, match="read 8 features, but the layer counts 10"):
        arcgis.query(LAYER, BOX, label="APUR test")


def test_arcgis_walks_the_ids_when_the_server_ignores_the_offset(monkeypatch):
    server = FakeArcGIS(25, max_records=10, ignore_offset=True)
    monkeypatch.setattr(http, "get", server)
    rows = arcgis.query(LAYER, BOX, label="test")
    assert _ids(rows) == list(range(1, 26))
    walked = [q["where"] for q in server.pages() if "resultOffset" not in q]
    assert walked == [
        "(1=1) AND OBJECTID >= 1 AND OBJECTID <= 10",
        "(1=1) AND OBJECTID >= 11 AND OBJECTID <= 20",
        "(1=1) AND OBJECTID >= 21 AND OBJECTID <= 25",
    ]


def test_arcgis_walks_the_ids_of_a_layer_without_paging_and_halves_capped_runs(monkeypatch):
    server = FakeArcGIS(1000, max_records=1000, pagination=False, cap=300)
    monkeypatch.setattr(http, "get", server)
    rows = arcgis.query(LAYER, BOX, label="test")
    assert _ids(rows) == list(range(1, 1001))
    assert not any("resultOffset" in q for q in server.pages())
    # 1,000 ids → capped at 300 → halves of 500 → capped → quarters of 250 served whole
    sizes = []
    for q in server.pages():
        lo, hi = (int(v) for v in q["where"].split(">= ")[1].split(" AND OBJECTID <= "))
        sizes.append(hi - lo + 1)
    assert sizes == [1000, 500, 250, 250, 500, 250, 250]


def test_arcgis_reads_the_object_ids_even_when_out_fields_leave_them_out(monkeypatch):
    server = FakeArcGIS(3)
    monkeypatch.setattr(http, "get", server)
    arcgis.query(LAYER, {"where": "1=1", "outFields": "L_QU,C_AR"}, label="test")
    assert {q["outFields"] for q in server.pages()} == {"L_QU,C_AR,OBJECTID"}


def test_arcgis_error_envelopes_say_what_the_server_said(monkeypatch, no_wait):
    err = {"code": 400, "message": "Invalid query parameters", "details": ["'where' is bad"]}
    monkeypatch.setattr(http, "get", FakeArcGIS(3, errors=(err,)))
    with pytest.raises(http.FetchError, match=r"Invalid query parameters \('where' is bad\)"):
        arcgis.query(LAYER, BOX, label="test")


def test_arcgis_tries_a_transient_error_again(monkeypatch, no_wait):
    busy = {"code": 400, "message": "Unable to perform query. Please check your parameters."}
    server = FakeArcGIS(3, errors=(busy, {"code": 503, "message": "busy"}))
    monkeypatch.setattr(http, "get", server)
    assert len(arcgis.query(LAYER, BOX, label="test")) == 3
    # three times is the most: the third transient error is the build's
    monkeypatch.setattr(http, "get", FakeArcGIS(3, errors=(busy, busy, busy)))
    with pytest.raises(http.FetchError, match="Unable to perform query"):
        arcgis.query(LAYER, BOX, label="test")


def test_arcgis_knows_the_object_id_field_from_the_fields():
    assert arcgis.oid_field({"fields": [{"name": "FID", "type": "esriFieldTypeOID"}]}, "t") == "FID"
    with pytest.raises(http.FetchError, match="names no object-id field"):
        arcgis.oid_field({"fields": [{"name": "x", "type": "esriFieldTypeString"}]}, "t")


def test_wfs_pages_past_pages_the_server_caps(monkeypatch):
    server = FakeWFS(8, count_default=3)
    rows = _wfs(monkeypatch, server, page_size=5)
    assert len(rows) == 8 and [q["STARTINDEX"] for q in server.requests] == ["0", "3", "6"]
    assert {q["COUNT"] for q in server.requests} == {"5"}


def test_wfs_without_a_count_reads_to_an_empty_page(monkeypatch):
    server = FakeWFS(8, count_default=3, matched=False)
    assert len(_wfs(monkeypatch, server, page_size=5)) == 8
    assert [q["STARTINDEX"] for q in server.requests] == ["0", "3", "6", "8"]


def test_wfs_fails_on_fewer_features_than_the_server_counts(monkeypatch):
    with pytest.raises(http.FetchError, match="read 6 features, but the server counts 8"):
        _wfs(monkeypatch, FakeWFS(8, lost=2), page_size=5)


def test_wfs_fails_when_the_server_ignores_the_start_index(monkeypatch):
    with pytest.raises(http.FetchError, match="more than once"):
        _wfs(monkeypatch, FakeWFS(8, ignore_start=True), page_size=5)


def test_wfs_reads_its_count_as_geoserver_writes_it():
    assert wfs.number_matched({"numberMatched": 12}) == 12
    assert wfs.number_matched({"numberMatched": "unknown", "totalFeatures": 12}) == 12
    assert wfs.number_matched({"numberMatched": "unknown"}) is None
    assert wfs.number_matched({}) is None


def _wfs(monkeypatch, server, page_size):
    monkeypatch.setattr(http, "get", server)
    q = {"TYPENAMES": "t", "SORTBY": "cleabs", "outputFormat": "application/json"}
    return wfs.features("https://example.org/wfs?", q, label="test", page_size=page_size)


BASE = "https://data.example.org/resource/"


def test_socrata_counts_with_the_query_filter_and_pages_past_capped_pages(monkeypatch):
    server = FakeSocrata(23, cap=4)
    monkeypatch.setattr(http, "get", server)
    where = "within_box(the_geom, 40.7, -74.0, 40.6, -73.9)"
    rows = socrata.rows(BASE, "abcd-1234", {"$where": where}, label="test", page=10)
    assert [r["i"] for r in rows] == [str(i) for i in range(23)]
    assert server.counts() == [{"$select": "count(*) AS n", "$where": where}]
    assert [q["$offset"] for q in server.pages()] == ["0", "4", "8", "12", "16", "20"]
    assert {q["$order"] for q in server.pages()} == {":id"}


def test_socrata_fails_on_fewer_rows_than_the_portal_counts(monkeypatch):
    monkeypatch.setattr(http, "get", FakeSocrata(12, lost=2))
    with pytest.raises(http.FetchError, match="read 10 rows, but the portal counts 12"):
        socrata.rows(BASE, "abcd-1234", {}, label="test", page=5)


def test_socrata_asks_for_no_page_of_an_empty_query(monkeypatch):
    server = FakeSocrata(0)
    monkeypatch.setattr(http, "get", server)
    assert socrata.rows(BASE, "abcd-1234", {"$where": "x = 1"}, label="test") == []
    assert server.pages() == [] and len(server.counts()) == 1


def test_socrata_says_when_the_count_is_missing(monkeypatch):
    monkeypatch.setattr(http, "get", lambda url, *a, **k: json.dumps({"message": "?"}).encode())
    with pytest.raises(http.FetchError, match=r"no count in the answer to count\(\*\)"):
        socrata.count(BASE, "abcd-1234", None, label="test")
