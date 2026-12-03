"""Roof colours from aerial imagery (D-216): each footprint's colour as seen from
above, trees and shade left out; the NAIP source over a local image."""

import json

import numpy as np
import pytest
import rasterio
import shapely
from rasterio.transform import from_origin

from pixelworld_pipeline import plugins
from pixelworld_pipeline.region import RegionError
from pixelworld_pipeline.sources import http, imagery

CRS = "EPSG:26910"
X0, Y0 = 550000.0, 4180000.0  # the image's north-west corner (UTM 10N, San Francisco)


def _image(path):
    """A 100 × 100 image at 1 m: a red-tile roof, a white one under a tree's crown, grass."""
    img = np.zeros((4, 100, 100), dtype=np.uint8)
    img[:] = np.array([90, 140, 80, 200], dtype=np.uint8)[:, None, None]  # grass (NDVI 0.38)
    img[:, 10:30, 10:40] = np.array([170, 80, 60, 70], dtype=np.uint8)[:, None, None]
    img[:, 10:14, 10:40] = np.array([40, 20, 15, 20], dtype=np.uint8)[:, None, None]  # shade
    img[:, 50:80, 50:80] = np.array([220, 222, 225, 200], dtype=np.uint8)[:, None, None]
    img[:, 50:65, 50:80] = np.array([60, 110, 50, 190], dtype=np.uint8)[:, None, None]  # a crown
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=100,
        height=100,
        count=4,
        dtype="uint8",
        crs=CRS,
        transform=from_origin(X0, Y0, 1.0, 1.0),
    ) as ds:
        ds.write(img)


def _box(c0, r0, c1, r1):
    """Pixel columns and rows → a polygon in metres."""
    return shapely.box(X0 + c0, Y0 - r1, X0 + c1, Y0 - r0)


@pytest.fixture
def naip(tmp_path, monkeypatch):
    _image(tmp_path / "naip.tif")
    monkeypatch.setattr(http, "CACHE_ROOT", tmp_path / "cache")
    feats = [
        {
            "id": f"ca_m_test_{year}",
            "geometry": shapely.geometry.mapping(shapely.box(-123, 37, -122, 38)),
            "properties": {"datetime": f"{year}-05-20T16:00:00Z"},
            "assets": {"image": {"href": str(tmp_path / "naip.tif")}},
        }
        for year in (2022, 2024)
    ]
    asked = []

    def fake_get(url, *a, **k):
        asked.append(url)
        return json.dumps({"features": feats, "links": []}).encode()

    monkeypatch.setattr(http, "get", fake_get)
    source = imagery.NAIP(None, {})
    source.overview = None  # the test image has no overviews
    return source, asked


def test_roofs_take_their_colour_without_trees_or_shade(naip):
    source, asked = naip
    tile, white, lawn, tiny = (
        _box(10, 10, 40, 30),
        _box(50, 50, 80, 80),
        _box(85, 85, 99, 99),
        _box(1, 1, 2.5, 2.5),
    )
    got = source.colors([tile, white, lawn, tiny], CRS, inset=1.0)
    # the shaded strip and the crown are left out; grass is all vegetation; the tiny
    # one has too few pixels inside its inset, and too few clear ones outside it
    assert got == ["#aa503c", "#dcdee1", None, None]
    assert source.year == 2024 and source.items == ["ca_m_test_2024"]
    assert "NAIP 2024: 1 images, 2 roofs sampled" == source.summary()
    # the search over the same box is cached: a second run asks nothing
    again = imagery.NAIP(None, {"year": 2022})
    again.overview = None
    assert again.colors([tile, white, lawn, tiny], CRS)[:2] == got[:2] and len(asked) == 1


def test_a_year_the_imagery_hasnt_says_so(naip):
    with pytest.raises(RegionError, match=r"no 2019 imagery here \(2022, 2024\)"):
        imagery.NAIP(None, {"year": 2019}).colors([_box(10, 10, 40, 30)], CRS)


def test_label_colors_keep_the_middle_of_each_roofs_brightness():
    img = np.zeros((4, 1, 10), dtype=np.uint8)
    img[0, 0] = img[1, 0] = img[2, 0] = np.arange(10) * 20  # a ramp of greys
    img[3, 0] = 0
    labels = np.ones((1, 10), dtype=np.int32)
    labels[0, 9] = 2
    # label 1: values 0..160; kept from the 25% to the 90% quantile: 40..140
    assert imagery.label_colors(img, labels, 2) == ["#5a5a5a", None]


def test_it_is_built_in():
    assert plugins.load_source("imagery", "naip") is imagery.NAIP
    assert plugins.attribution({"imagery": {"kind": "naip"}}, "imagery") == [imagery.ATTRIBUTION]
