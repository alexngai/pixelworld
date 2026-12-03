"""Fake web services for the record sources' tests (D-212): each is a stand-in
for `http.get` that answers the way the real service does, including the ways
it can cut a result short."""

from __future__ import annotations

import json
import re
import urllib.parse


def _query(url: str) -> tuple[str, dict[str, str]]:
    parts = urllib.parse.urlsplit(url)
    return parts.path, {k: v[0] for k, v in urllib.parse.parse_qs(parts.query).items()}


def _point(i: int) -> dict:
    return {"type": "Point", "coordinates": [2.33 + i * 1e-6, 48.85]}


class FakeArcGIS:
    """An ArcGIS REST layer of `n` features with object ids 1…n.

    - max_records: the layer's maxRecordCount; pagination: supportsPagination.
    - cap: features a page at most whatever is asked (exceededTransferLimit set).
    - ignore_offset: every page starts at the first feature.
    - lost: ids the layer counts but never serves.
    - errors: error envelopes answered first, one a request.
    """

    def __init__(
        self,
        n: int,
        *,
        max_records: int = 3000,
        pagination: bool = True,
        cap: int | None = None,
        ignore_offset: bool = False,
        lost: tuple[int, ...] = (),
        errors: tuple[dict, ...] = (),
        oid: str = "OBJECTID",
    ):
        self.oid = oid
        self.features = [
            {"type": "Feature", "id": i, "properties": {oid: i, "h": i % 7}, "geometry": _point(i)}
            for i in range(1, n + 1)
        ]
        self.max_records, self.pagination, self.cap = max_records, pagination, cap
        self.ignore_offset, self.lost, self.errors = ignore_offset, set(lost), list(errors)
        self.requests: list[tuple[str, dict[str, str]]] = []

    def pages(self) -> list[dict[str, str]]:
        """The feature-page requests, in order."""
        return [q for p, q in self.requests if q.get("f") == "geojson"]

    def __call__(self, url: str, *args, **kwargs) -> bytes:
        path, q = _query(url)
        self.requests.append((path, q))
        if self.errors:
            return json.dumps({"error": self.errors.pop(0)}).encode()
        if not path.endswith("/query"):
            caps = {"supportsPagination": self.pagination}
            meta = {
                "objectIdField": self.oid,
                "maxRecordCount": self.max_records,
                "advancedQueryCapabilities": caps,
            }
            return json.dumps(meta).encode()
        if q.get("returnCountOnly") == "true":
            return json.dumps({"count": len(self.features)}).encode()
        served = [f for f in self.features if f["id"] not in self.lost]
        if q.get("returnIdsOnly") == "true":
            ids = [f["id"] for f in self.features][::-1]  # in no order, as servers give them
            return json.dumps({"objectIdFieldName": self.oid, "objectIds": ids}).encode()
        m = re.search(rf"{self.oid} >= (\d+) AND {self.oid} <= (\d+)", q.get("where", ""))
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
            served = [f for f in served if lo <= f["id"] <= hi]
        limit = min(int(q.get("resultRecordCount", self.max_records)), self.max_records)
        limit = min(limit, self.cap or limit)
        start = 0 if self.ignore_offset else int(q.get("resultOffset", 0))
        page = served[start : start + limit]
        body: dict = {"type": "FeatureCollection", "features": page}
        if start + limit < len(served):
            body["properties"] = {"exceededTransferLimit": True}
        return json.dumps(body).encode()


class FakeWFS:
    """A WFS 2.0 feature type of `n` features with GeoJSON output.

    - count_default: features a page at most whatever COUNT asks.
    - matched: whether answers carry numberMatched.
    - ignore_start: every page starts at the first feature.
    - lost: how many of the last features the server counts but never serves.
    """

    def __init__(
        self,
        n: int,
        *,
        count_default: int | None = None,
        matched: bool = True,
        ignore_start: bool = False,
        lost: int = 0,
    ):
        self.n = n
        self.features = [
            {"type": "Feature", "id": f"batiment.{i}", "properties": {"cleabs": f"B{i:06d}"}}
            for i in range(n - lost)
        ]
        self.count_default, self.matched, self.ignore_start = count_default, matched, ignore_start
        self.requests: list[dict[str, str]] = []

    def __call__(self, url: str, *args, **kwargs) -> bytes:
        _, q = _query(url)
        self.requests.append(q)
        start = 0 if self.ignore_start else int(q["STARTINDEX"])
        count = min(int(q["COUNT"]), self.count_default or int(q["COUNT"]))
        page = self.features[start : start + count]
        body: dict = {"type": "FeatureCollection", "features": page}
        if self.matched:
            body |= {"numberMatched": self.n, "numberReturned": len(page)}
        return json.dumps(body).encode()


class FakeSocrata:
    """A Socrata dataset of `n` rows.

    - cap: rows a page at most whatever $limit asks.
    - lost: how many of the last rows the portal counts but never serves.
    """

    def __init__(self, n: int, *, cap: int | None = None, lost: int = 0, key: str = "i"):
        self.n = n
        self.rows = [{key: str(i)} for i in range(n - lost)]
        self.cap = cap
        self.requests: list[dict[str, str]] = []

    def counts(self) -> list[dict[str, str]]:
        return [q for q in self.requests if q.get("$select", "").startswith("count(*)")]

    def pages(self) -> list[dict[str, str]]:
        return [q for q in self.requests if "$offset" in q]

    def __call__(self, url: str, *args, **kwargs) -> bytes:
        _, q = _query(url)
        self.requests.append(q)
        if q.get("$select", "").startswith("count(*)"):
            return json.dumps([{"n": str(self.n)}]).encode()
        offset, limit = int(q["$offset"]), int(q["$limit"])
        limit = min(limit, self.cap or limit)
        return json.dumps(self.rows[offset : offset + limit]).encode()
