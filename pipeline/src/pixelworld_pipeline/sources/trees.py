"""Recorded trees (D-214): a city's own inventory of its trees, each where it
stands with its species, for `streetTrees` rules with `records: true`
(objects.py), so trees stand where the city has them and are drawn as their
kind (a palm where there is a palm) rather than wherever the canopy map
shows a crown.

A trees source is a source of role `trees` (plugins.py), selected by
`sources.trees`. Its one method gives the trees in a lon/lat box:

    trees(box) -> list[dict], sorted by id, each
        id       str    stable for the tree
        lon, lat float  where it stands
        species  str    its scientific name ("Platanus x hispanica"; "" if unknown)
        site     str    where it stands, in the source's words ("Median", "Sidewalk", …)

Built in: `datasf-trees`, San Francisco's Street Tree Inventory.
"""

from __future__ import annotations

import urllib.parse
from typing import Any

from ..plugins import Source
from ..schema import Key, Str
from . import http, socrata

BASE = "https://data.sf.gov/resource/"
STREET_TREES = "tkzw-k3nq"  # San Francisco Street Tree Inventory (Public Works)
ATTRIBUTION = {
    "name": (
        "DataSF: San Francisco Street Tree Inventory (Public Works; version as fetched, see "
        "the build log; modified: trees placed on the drawn streets, species as tree kinds)"
    ),
    "license": "ODC PDDL 1.0",
    "url": "https://data.sf.gov/d/tkzw-k3nq",
}


class TreesSource(Source):
    """The contract of role `trees`: recorded trees, each with its species."""

    role = "trees"

    def trees(self, box: tuple[float, float, float, float]) -> list[dict[str, Any]]:
        """The trees in a lon/lat box (west, south, east, north), sorted by id."""
        raise NotImplementedError


def scientific_name(species: str | None) -> str:
    """DataSF's "Platanus x hispanica :: Sycamore, London Plane" → "Platanus x
    hispanica"; "" for an unknown one ("Tree(s) ::", ":: To Be Determine")."""
    name = str(species or "").split("::")[0].strip()
    return "" if name.casefold().startswith("tree(s)") else name


class DataSFTrees(TreesSource):
    """The `datasf-trees` source: San Francisco's Street Tree Inventory, read
    through the Socrata API (counted, D-212) and cached under datasf/."""

    attribution = ATTRIBUTION
    options_schema = {
        "version": Key(
            Str(),
            "The data date the download is cached under (its `data_as_of`, e.g. `2026-09-30`; "
            "default: the latest, asked of DataSF). The portal serves only its current data.",
        )
    }

    def __init__(self, region=None, options: dict[str, Any] | None = None):
        super().__init__(region, options)
        self.version = str(self.options.get("version") or "")
        self.count = 0

    def trees(self, box):
        w, s, e, n = box
        version = self.version or latest_version()
        rows = socrata.cached_rows(
            BASE,
            STREET_TREES,
            {
                "$select": "treeid,species,siteinfo,latitude,longitude",
                "$where": f"latitude between {s} and {n} and longitude between {w} and {e}",
            },
            cache="datasf",
            name=f"street-trees-{w:.4f}_{s:.4f}_{e:.4f}_{n:.4f}-{version}",
            label=f"DataSF {STREET_TREES}",
        )
        self.version = version
        out = []
        for r in rows:
            try:
                lon, lat = float(r["longitude"]), float(r["latitude"])
            except (KeyError, TypeError, ValueError):
                continue
            out.append(
                {
                    "id": str(r.get("treeid") or ""),
                    "lon": lon,
                    "lat": lat,
                    "species": scientific_name(r.get("species")),
                    "site": str(r.get("siteinfo") or "").split(":")[0].strip(),
                }
            )
        out.sort(key=lambda t: (len(t["id"]), t["id"]))
        self.count = len(out)
        return out

    def summary(self) -> str:
        return f"DataSF street trees, {self.version}: {self.count} in the box"


def latest_version() -> str:
    """The inventory's latest `data_as_of` (e.g. "2026-11-26")."""
    q = {"$select": "max(data_as_of) AS v"}
    url = BASE + STREET_TREES + ".json?" + urllib.parse.urlencode(q)
    return str(http.get_json(url, label=f"DataSF {STREET_TREES}")[0]["v"])[:10]
