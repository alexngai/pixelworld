"""Every feature of an ArcGIS REST query, checked against the layer's own count
(D-209).

A server returns at most its layer's `maxRecordCount` features a request, and
may return fewer (setting `exceededTransferLimit`), so a short page is no sign
of the end. `query` asks the layer how many features the query matches, pages
until it has read that many, and fails unless it has, each feature once:

1. The layer's metadata (`?f=json`) gives its object-id field, its
   `maxRecordCount` and whether it pages (`supportsPagination`).
2. `returnCountOnly` gives the total.
3. Pages by `resultOffset` in object-id order; a server that ignores the offset
   answers each page with the first, which shows as an id read twice.
4. Without paging (or when the offset is ignored), the ids themselves:
   `returnIdsOnly`, then runs of them by `where <oid> >= a AND <oid> <= b`,
   a run halved when the server caps it.

An error envelope (HTTP 200 with `{"error": …}`) is a FetchError with its
message and details; the transient ones are tried again first. After the
methods GeoLibre's ArcGIS layer uses (opengeos/GeoLibre,
packages/plugins/src/plugins/arcgis-layer.ts).
"""

from __future__ import annotations

import time
import urllib.parse
from typing import Any

from . import http

# requests in one query at most: a loop that runs past it is a bug, not a big layer
MAX_REQUESTS = 10_000
# ArcGIS's maxRecordCount where a layer doesn't say
DEFAULT_MAX_RECORDS = 1000
# error envelopes tried again (twice), after RETRY_DELAY seconds, doubled
RETRIES = 2
RETRY_DELAY = 5.0
TRANSIENT_CODES = (408, 429, 500, 502, 503, 504)


def query(
    layer_url: str, params: dict[str, str], *, label: str, page_size: int | None = None
) -> list[dict]:
    """Every feature of a query of a FeatureServer or MapServer layer, as GeoJSON
    in lon/lat, in object-id order.

    `params` are the query's own (`where`, `geometry`, `outFields`, …); paging,
    the output format and `outSR` are added. `page_size` asks for fewer features
    a page than the layer allows (a big page can time out)."""
    info = call(layer_url, {"f": "json"}, label=label)
    oid = oid_field(info, label)
    limit = int(info.get("maxRecordCount") or DEFAULT_MAX_RECORDS)
    size = max(1, min(page_size or limit, limit))
    params = {**params, "outFields": _with_field(params.get("outFields", "*"), oid)}
    total = count(layer_url, params, label=label)
    rows = None
    if (info.get("advancedQueryCapabilities") or {}).get("supportsPagination"):
        rows = _by_offset(layer_url, params, oid, size, total, label)
    if rows is None:
        rows = _by_ids(layer_url, params, oid, size, label)
    ids = [object_id(f, oid) for f in rows]
    if None in ids:
        raise http.FetchError(f"{label}: some features came without their {oid}")
    if len(set(ids)) != len(ids):
        raise http.FetchError(f"{label}: the server returned some features more than once")
    if len(rows) != total:
        raise http.FetchError(
            f"{label}: read {len(rows)} features, but the layer counts {total} for the query"
        )
    return sorted(rows, key=lambda f: object_id(f, oid))


def call(url: str, params: dict[str, str], *, label: str) -> Any:
    """One request, as JSON. An error envelope is a FetchError, after trying a
    transient one again."""
    for attempt in range(RETRIES + 1):
        body = http.get_json(url + "?" + urllib.parse.urlencode(params), label=label, timeout=300)
        err = body.get("error") if isinstance(body, dict) else None
        if not err:
            return body
        if attempt < RETRIES and _transient(err):
            time.sleep(RETRY_DELAY * 2**attempt)
            continue
        raise http.FetchError(f"{label}: {_describe(err)}")
    raise RuntimeError("unreachable")


def count(layer_url: str, params: dict[str, str], *, label: str) -> int:
    """How many features the layer has for the query."""
    body = call(
        layer_url + "/query", {**params, "returnCountOnly": "true", "f": "json"}, label=label
    )
    if not isinstance(body.get("count"), int):
        raise http.FetchError(f"{label}: no count in the answer to returnCountOnly: {body}")
    return body["count"]


def oid_field(info: dict, label: str) -> str:
    """The layer's object-id field, from its metadata."""
    if info.get("objectIdField"):
        return str(info["objectIdField"])
    for f in info.get("fields") or []:
        if f.get("type") == "esriFieldTypeOID":
            return str(f["name"])
    raise http.FetchError(f"{label}: the layer's metadata names no object-id field")


def object_id(feature: dict, oid: str) -> Any:
    """A feature's object id: its property, else the GeoJSON id ArcGIS sets to it."""
    value = (feature.get("properties") or {}).get(oid)
    return feature.get("id") if value is None else value


def _with_field(out_fields: str, field: str) -> str:
    """outFields with `field` in it (the ids are read from the features)."""
    names = [n.strip() for n in out_fields.split(",") if n.strip()]
    if "*" in names or field.lower() in {n.lower() for n in names}:
        return ",".join(names)
    return ",".join([*names, field])


def _exceeded(page: dict) -> bool:
    """Whether the server capped the page (f=geojson puts the flag at the top or in properties)."""
    return bool(
        page.get("exceededTransferLimit")
        or (page.get("properties") or {}).get("exceededTransferLimit")
    )


def _page(layer_url: str, params: dict[str, str], label: str) -> tuple[list[dict], bool]:
    page = call(layer_url + "/query", {**params, "outSR": "4326", "f": "geojson"}, label=label)
    return list(page.get("features") or []), _exceeded(page)


def _by_offset(
    layer_url: str, params: dict[str, str], oid: str, size: int, total: int, label: str
) -> list[dict] | None:
    """Pages by resultOffset until `total` are read (or a page is empty); None
    when the server answers a page with features already read, ignoring the offset."""
    rows: list[dict] = []
    seen: set = set()
    for _ in range(MAX_REQUESTS):
        if len(rows) >= total:
            return rows
        q = {
            **params,
            "orderByFields": oid,
            "resultOffset": str(len(rows)),
            "resultRecordCount": str(size),
        }
        feats, _ = _page(layer_url, q, label)
        if not feats:
            return rows
        ids = {object_id(f, oid) for f in feats}
        if ids & seen or len(ids) < len(feats):
            return None
        seen |= ids
        rows += feats
    raise http.FetchError(f"{label}: more than {MAX_REQUESTS} pages; stopped")


def _by_ids(layer_url: str, params: dict[str, str], oid: str, size: int, label: str) -> list[dict]:
    """Every feature by runs of object ids, a run the server caps halved and asked again."""
    body = call(layer_url + "/query", {**params, "returnIdsOnly": "true", "f": "json"}, label=label)
    ids = sorted(body.get("objectIds") or [])
    where = params.get("where") or "1=1"
    runs = [ids[i : i + size] for i in range(0, len(ids), size)][::-1]
    rows: list[dict] = []
    for _ in range(MAX_REQUESTS):
        if not runs:
            return rows
        run = runs.pop()
        q = {
            **params,
            "where": f"({where}) AND {oid} >= {run[0]} AND {oid} <= {run[-1]}",
            "orderByFields": oid,
        }
        feats, capped = _page(layer_url, q, label)
        if capped and len(feats) < len(run) and len(run) > 1:
            half = len(run) // 2
            runs += [run[half:], run[:half]]
            continue
        rows += feats
    raise http.FetchError(f"{label}: more than {MAX_REQUESTS} requests; stopped")


def _transient(err: dict) -> bool:
    code = err.get("code")
    message = str(err.get("message") or "")
    return code in TRANSIENT_CODES or (code == 400 and "Unable to perform query" in message)


def _describe(err: dict) -> str:
    """An error envelope's message, its details and its code."""
    parts = [str(err.get("message") or "error")]
    details = [str(d) for d in err.get("details") or [] if str(d) and str(d) not in parts]
    if details:
        parts.append("(" + "; ".join(details) + ")")
    if err.get("code") is not None:
        parts.append(f"[code {err['code']}]")
    return " ".join(parts)
