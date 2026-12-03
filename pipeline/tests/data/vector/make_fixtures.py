"""Writes the vector fixtures the readers are tested on (D-213), with the tools
that write such files in the wild: GDAL (through pyogrio) for the GeoPackage
and the GeoJSON, geopandas for the GeoParquet. They aren't pipeline
dependencies, so run it in a throwaway environment, from pipeline/:

    uv run --no-project --with geopandas --with pyogrio --with pyarrow \\
        python tests/data/vector/make_fixtures.py tests/data/vector

Twelve 20 m lots in a 4 × 3 grid in UTM zone 18N (by the Hudson), one with a
courtyard, and two neighbourhoods; the GeoParquet in row groups of four lots,
one row of the grid each. Committed: lots.gpkg.gz, lots.parquet.gz, lots.geojson.
"""

import gzip
import sys
from pathlib import Path

import geopandas as gpd
import pyogrio
from shapely.geometry import box

out = Path(sys.argv[1])
x0, y0 = 583000.0, 4507000.0
rows = []
for i in range(12):
    cx, cy = x0 + (i % 4) * 25, y0 + (i // 4) * 25
    g = box(cx, cy, cx + 20, cy + 20)
    if i == 5:
        g = g.difference(box(cx + 6, cy + 6, cx + 14, cy + 14))
    rows.append(
        {
            "lot_id": f"L{i:02d}",
            "yr_built": 1900 + i * 10,
            "floors": float(i % 5 + 1),
            "use_desc": ["Residential", "Commercial", "Mixed"][i % 3],
            "hood": "Café Row" if i < 6 else "North",
            "geometry": g,
        }
    )
lots = gpd.GeoDataFrame(rows, crs="EPSG:32618")
hoods = gpd.GeoDataFrame(
    [
        {"name": "Café Row", "geometry": box(x0 - 5, y0 - 5, x0 + 100, y0 + 45)},
        {"name": "North", "geometry": box(x0 - 5, y0 + 45, x0 + 100, y0 + 80)},
    ],
    crs="EPSG:32618",
)
gpkg = out / "lots.gpkg"
pyogrio.write_dataframe(lots, gpkg, layer="lots", driver="GPKG")
pyogrio.write_dataframe(hoods, gpkg, layer="hoods", driver="GPKG")
parquet = out / "lots.parquet"
lots.to_parquet(parquet, write_covering_bbox=True, row_group_size=4)
lots.to_crs("EPSG:4326").to_file(out / "lots.geojson", driver="GeoJSON")
for f in (gpkg, parquet):
    f.with_name(f.name + ".gz").write_bytes(gzip.compress(f.read_bytes(), 9, mtime=0))
    f.unlink()
gdal = pyogrio.__gdal_version_string__
print(f"geopandas {gpd.__version__}, pyogrio {pyogrio.__version__}, GDAL {gdal}")
