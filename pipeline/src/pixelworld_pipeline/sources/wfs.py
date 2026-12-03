"""Every feature of a WFS 2.0 GetFeature query, as GeoJSON, checked against the
server's own count (D-212).

A server may cap a page below the COUNT asked for (its own CountDefault), so a
short page is no sign of the end. `features` pages by STARTINDEX until it has
read the `numberMatched` the server reports, or a page comes back empty when it
reports none, and fails on fewer than it counted or a feature read twice (a
server that ignores STARTINDEX answers every page with the first).
"""

from __future__ import annotations

import urllib.parse

from . import http

# requests in one query at most: a loop that runs past it is a bug, not a big layer
MAX_REQUESTS = 10_000


def features(url: str, params: dict[str, str], *, label: str, page_size: int) -> list[dict]:
    """Every feature of a GetFeature query with a GeoJSON outputFormat. `params`
    should sort (SORTBY) so pages follow one order; COUNT and STARTINDEX are added."""
    sep = "" if url.endswith(("?", "&")) else ("&" if "?" in url else "?")
    rows: list[dict] = []
    seen: set = set()
    matched: int | None = None
    for i in range(MAX_REQUESTS):
        q = {**params, "COUNT": str(page_size), "STARTINDEX": str(len(rows))}
        page = http.get_json(url + sep + urllib.parse.urlencode(q), label=label, timeout=300)
        if not isinstance(page, dict):
            raise http.FetchError(
                f"{label}: expected a GeoJSON FeatureCollection, got {page!r:.200}"
            )
        if i == 0:
            matched = number_matched(page)
        feats = list(page.get("features") or [])
        if not feats:
            break
        ids = [f.get("id") for f in feats if f.get("id") is not None]
        if seen.intersection(ids) or len(set(ids)) < len(ids):
            raise http.FetchError(
                f"{label}: the server returned features more than once (does it ignore STARTINDEX?)"
            )
        seen.update(ids)
        rows += feats
        if matched is not None and len(rows) >= matched:
            break
    else:
        raise http.FetchError(f"{label}: more than {MAX_REQUESTS} pages; stopped")
    if matched is not None and len(rows) != matched:
        raise http.FetchError(
            f"{label}: read {len(rows)} features, but the server counts {matched} for the query"
        )
    return rows


def number_matched(page: dict) -> int | None:
    """The server's count of the query's features (`numberMatched`, or GeoServer's
    `totalFeatures`), or None where it gives none ("unknown")."""
    for key in ("numberMatched", "totalFeatures"):
        v = page.get(key)
        if isinstance(v, bool):
            continue
        if isinstance(v, int):
            return v
        if isinstance(v, str) and v.isdigit():
            return int(v)
    return None
