"""Aerial imagery for colours (D-216): a roof's colour as seen from above, for
buildings whose records name none (`objects.buildings.roofColors`). The bake
draws each such roof in the ramp, of those its asset allows, nearest the
colour (`rc`, packages/generators assets.ts).

An imagery source is a source of role `imagery` (plugins.py), selected by
`sources.imagery`. Its one method samples polygons:

    colors(polygons, crs, inset) -> list[str | None]
        polygons  shapely polygons in `crs` (projected metres)
        inset     metres to keep off each polygon's edge (eaves, walls, shadows)
        → for each, "#rrggbb", or None where the imagery has too few clear pixels

Built in: `naip`, the USDA's National Agriculture Imagery Program (60 cm,
red, green, blue and near-infrared, public domain), read as cloud-optimised
GeoTIFFs from Microsoft's Planetary Computer, found through its STAC API.
"""

from __future__ import annotations

import hashlib
import json
import urllib.parse
from typing import Any

import numpy as np
import shapely

from ..plugins import Source
from ..region import RegionError
from ..schema import Key, Num
from . import http

STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
ATTRIBUTION = {
    "name": (
        "USDA Farm Service Agency: National Agriculture Imagery Program (NAIP), via Microsoft "
        "Planetary Computer (modified: roof colours sampled per footprint)"
    ),
    "license": "Public domain",
    "url": "https://naip-usdaonline.hub.arcgis.com/",
}
# a pixel this green (NDVI) is a tree over the roof, not the roof
NDVI_MAX = 0.12
# the pixels kept per roof: between these brightness quantiles (shade and glare out)
LOW, HIGH = 0.25, 0.9
MIN_PIXELS = 4


class ImagerySource(Source):
    """The contract of role `imagery`: colours of polygons seen from above."""

    role = "imagery"

    def colors(self, polygons: list, crs, inset: float = 1.0) -> list[str | None]:
        raise NotImplementedError


def hex_color(rgb) -> str:
    return "#" + "".join(f"{int(round(min(255, max(0, v)))):02x}" for v in rgb)


def label_colors(img: np.ndarray, labels: np.ndarray, n: int) -> list[str | None]:
    """The colour of each label 1..n in a (4, rows, cols) red, green, blue, NIR
    image: the mean of its pixels that aren't vegetation, between the LOW and
    HIGH brightness quantiles; None with fewer than MIN_PIXELS of them."""
    r, g, b, nir = (img[k].astype(np.float64) for k in range(4))
    ndvi = (nir - r) / np.maximum(nir + r, 1.0)
    keep = (labels > 0) & (ndvi < NDVI_MAX)
    lab = labels[keep]
    rgb = np.column_stack([r[keep], g[keep], b[keep]])
    out: list[str | None] = [None] * n
    if not len(lab):
        return out
    lum = rgb @ np.array([0.299, 0.587, 0.114])
    order = np.lexsort((lum, lab))
    lab, rgb = lab[order], rgb[order]
    starts = np.searchsorted(lab, np.arange(1, n + 2))
    for k in range(n):
        a, b_ = int(starts[k]), int(starts[k + 1])
        m = b_ - a
        if m < MIN_PIXELS:
            continue
        lo, hi = a + int(m * LOW), a + max(int(m * LOW) + 1, int(m * HIGH))
        out[k] = hex_color(rgb[lo:hi].mean(axis=0))
    return out


class NAIP(ImagerySource):
    """The `naip` source. Option `year`: the survey year (default: the latest
    that has imagery over the polygons)."""

    attribution = ATTRIBUTION
    options_schema = {
        "year": Key(
            Num(2003, 2100, integer=True), "The NAIP survey year (default: the latest there is)."
        )
    }

    def __init__(self, region=None, options: dict[str, Any] | None = None):
        super().__init__(region, options)
        self.year = int(self.options["year"]) if self.options.get("year") else None
        self.items: list[str] = []
        self.overview: int | None = 0
        self.sampled = 0

    def colors(self, polygons, crs, inset=1.0):
        from rasterio.warp import transform_bounds

        if not polygons:
            return []
        w, s, e, n = transform_bounds(crs, "EPSG:4326", *shapely.total_bounds(polygons))
        items = self._items((w, s, e, n))
        if not items:
            return [None] * len(polygons)
        out: list[str | None] = [None] * len(polygons)
        # each polygon from the image its centre falls in (the first, by id, of overlaps)
        centres = shapely.centroid(np.asarray(polygons, dtype=object))
        todo = np.arange(len(polygons))
        for item in items:
            if not len(todo):
                break
            mine = self._covers(item, centres[todo], crs)
            if not mine.any():
                continue
            k = todo[mine]
            for i, c in zip(
                k, self._sample(item, [polygons[j] for j in k], crs, inset), strict=True
            ):
                out[i] = c
            todo = todo[~mine]
            self.items.append(item["id"])
        self.sampled = sum(c is not None for c in out)
        return out

    def _items(self, box) -> list[dict]:
        """The STAC items over a lon/lat box of the chosen year, by id (cached)."""
        w, s, e, n = box
        tag = f"{w:.4f}_{s:.4f}_{e:.4f}_{n:.4f}"
        path = http.CACHE_ROOT / "naip" / f"stac-{tag}.json"
        if path.exists():
            feats = json.loads(path.read_text())
        else:
            feats, url = (
                [],
                STAC
                + "?"
                + urllib.parse.urlencode(
                    {"collections": "naip", "bbox": f"{w},{s},{e},{n}", "limit": 250}
                ),
            )
            while url:
                page = http.get_json(url, label="Planetary Computer STAC (NAIP)")
                feats += page.get("features") or []
                url = next(
                    (ln["href"] for ln in page.get("links") or [] if ln.get("rel") == "next"), None
                )
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(feats))
        years = sorted({int(str(f["properties"]["datetime"])[:4]) for f in feats})
        if not years:
            return []
        if self.year is None:
            self.year = years[-1]
        elif self.year not in years:
            have = ", ".join(map(str, years))
            raise RegionError(f"sources.imagery: NAIP has no {self.year} imagery here ({have})")
        chosen = [f for f in feats if int(str(f["properties"]["datetime"])[:4]) == self.year]
        return sorted(chosen, key=lambda f: f["id"])

    @staticmethod
    def _covers(item: dict, centres, crs) -> np.ndarray:
        from rasterio.warp import transform_geom

        footprint = shapely.geometry.shape(transform_geom("EPSG:4326", crs, item["geometry"]))
        return shapely.contains(footprint, centres)

    def _sample(self, item: dict, polys: list, crs, inset: float) -> list[str | None]:
        import rasterio
        from rasterio import features
        from rasterio.warp import transform_geom
        from rasterio.windows import Window, from_bounds

        from .rasters import GDAL_ENV, _gdal_path

        href = item["assets"]["image"]["href"]
        # the first overview, 1.2 m: a 7 m by 20 m row house is a hundred pixels
        level = {"overview_level": self.overview} if self.overview is not None else {}
        with rasterio.Env(**GDAL_ENV), rasterio.open(_gdal_path(href), **level) as ds:
            geoms = [
                shapely.geometry.shape(transform_geom(crs, ds.crs, shapely.geometry.mapping(g)))
                for g in polys
            ]
            win = from_bounds(*shapely.total_bounds(geoms), ds.transform)
            c0, r0 = int(np.floor(win.col_off)), int(np.floor(win.row_off))
            win = Window(
                c0,
                r0,
                int(np.ceil(win.col_off + win.width)) - c0,
                int(np.ceil(win.row_off + win.height)) - r0,
            )
            win = win.intersection(Window(0, 0, ds.width, ds.height))
            img = self._read(ds, item["id"], win)
            tr = ds.window_transform(win)
        pixel = abs(tr.a * tr.e)
        shapes = []
        # small ones last, so a house beside a big roof keeps its own pixels
        for k in sorted(range(len(geoms)), key=lambda k: -geoms[k].area):
            inner = geoms[k].buffer(-inset)
            keep = inner if not inner.is_empty and inner.area >= MIN_PIXELS * pixel else geoms[k]
            shapes.append((shapely.geometry.mapping(keep), k + 1))
        labels = features.rasterize(
            shapes, out_shape=img.shape[1:], transform=tr, fill=0, dtype="int32"
        )
        return label_colors(img, labels, len(polys))

    @staticmethod
    def _read(ds, item_id: str, win) -> np.ndarray:
        key = hashlib.sha256(f"{item_id}|{win}".encode()).hexdigest()[:16]
        path = http.CACHE_ROOT / "naip" / f"{item_id}-{key}.npz"
        if path.exists():
            return np.load(path)["img"]
        img = ds.read(window=win)
        path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(path, img=img)
        return img

    def summary(self) -> str:
        return f"NAIP {self.year}: {len(self.items)} images, {self.sampled} roofs sampled"
