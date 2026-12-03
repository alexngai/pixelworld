"""Every row of a Socrata (SODA) query, paged and checked against the portal's
own count (D-212), for the city sources that read open data portals (`pluto`,
`datasf`).

`rows` asks the portal how many rows the query's `$where` matches
(`$select=count(*)`), then pages by `$offset` in `:id` order, a stable order, until
it has read that many, and fails unless it has. `cached_rows` keeps the result
in the shared download cache by name.
"""

from __future__ import annotations

import gzip
import json
import urllib.parse

from . import http

PAGE = 50000
# requests in one query at most: a loop that runs past it is a bug, not a big dataset
MAX_REQUESTS = 10_000


def rows(
    base: str, dataset: str, params: dict[str, str], *, label: str, page: int = PAGE
) -> list[dict]:
    """Every row of a SoQL query of `dataset` on the portal at `base` (…/resource/)."""
    url = base + dataset + ".json?"
    total = count(base, dataset, params.get("$where"), label=label)
    out: list[dict] = []
    for _ in range(MAX_REQUESTS):
        if len(out) >= total:
            break
        q = {**params, "$limit": str(page), "$offset": str(len(out)), "$order": ":id"}
        batch = http.get_json(url + urllib.parse.urlencode(q), label=label, timeout=300)
        if not isinstance(batch, list):
            raise http.FetchError(f"{label}: expected a list of rows, got {batch!r:.200}")
        if not batch:
            break
        out += batch
    else:
        raise http.FetchError(f"{label}: more than {MAX_REQUESTS} pages; stopped")
    if len(out) != total:
        raise http.FetchError(
            f"{label}: read {len(out)} rows, but the portal counts {total} for the query"
        )
    return out


def count(base: str, dataset: str, where: str | None, *, label: str) -> int:
    """How many rows of `dataset` match `where` (all of them without one)."""
    q = {"$select": "count(*) AS n", **({"$where": where} if where else {})}
    body = http.get_json(
        base + dataset + ".json?" + urllib.parse.urlencode(q), label=label, timeout=300
    )
    try:
        return int(body[0]["n"])
    except (TypeError, KeyError, IndexError, ValueError):
        raise http.FetchError(
            f"{label}: no count in the answer to count(*): {body!r:.200}"
        ) from None


def cached_rows(
    base: str,
    dataset: str,
    params: dict[str, str],
    *,
    cache: str,
    name: str,
    label: str,
    page: int = PAGE,
) -> list[dict]:
    """`rows`, kept as gzipped JSON in the download cache's `cache`/ by name."""
    path = http.cache_dir(cache) / f"{name}.json.gz"
    if path.exists():
        return json.loads(gzip.decompress(path.read_bytes()))
    out = rows(base, dataset, params, label=label, page=page)
    path.write_bytes(gzip.compress(json.dumps(out).encode()))
    return out
