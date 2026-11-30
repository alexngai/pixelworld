"""GeoParquet, and Parquet with a GEOMETRY column, for `vector.read` (D-203).

The geometry column is the `geo` metadata's primary column (GeoParquet 1.x),
else the first column of Parquet's GEOMETRY logical type, else a binary column
named `geometry`, `geom`, `wkb_geometry`, `geometry_wkb`, `geom_wkb` or `wkb`
(after GeoLibre's order, apps/geolibre-desktop/src/lib/duckdb-geometry.ts).
Only WKB encodings are read, and only planar edges.

Row groups that can't meet the box asked for aren't read. Each group's box
comes from, in order:
1. the statistics of the bounding-box columns the `geo` metadata's
   `covering.bbox` names (GeoParquet 1.1: Overture's `bbox.xmin`, …);
2. a GEOMETRY column's geospatial statistics;
3. nothing: the group is read, and its features filtered by their own boxes.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import shapely
from rasterio.crs import CRS

from .vector import (
    LONLAT,
    Features,
    VectorError,
    box_in,
    check_columns,
    choose_crs,
    finish,
    parse_crs,
)

GEOMETRY_NAMES = ("geometry", "geom", "wkb_geometry", "geometry_wkb", "geom_wkb", "wkb")
Box = tuple[float, float, float, float]


@dataclass
class GeoColumn:
    """A file's geometry column: its name, its CRS (None: unknown), the
    bounding-box columns covering it, and whether it is a GEOMETRY column."""

    name: str
    crs: CRS | None
    covering: tuple[str, str, str, str] | None
    native: bool


def geo_column(pf: pq.ParquetFile, where: str) -> GeoColumn:
    """The file's geometry column, from its `geo` metadata or its schema."""
    natives = _native_columns(pf)
    geo = _geo_metadata(pf)
    columns = geo.get("columns") if isinstance(geo, dict) else None
    if isinstance(columns, dict) and columns:
        primary = geo.get("primary_column")
        name = primary if primary in columns else next(iter(columns))
        col = columns[name] if isinstance(columns[name], dict) else {}
        encoding = str(col.get("encoding") or "WKB")
        if encoding.upper() != "WKB":
            raise VectorError(f"{where}: geometry encoded as {encoding} isn't read yet (WKB is)")
        if str(col.get("edges") or "planar").lower() == "spherical":
            raise VectorError(f"{where}: spherical edges aren't read (planar are)")
        crs = (
            LONLAT if "crs" not in col else (None if col["crs"] is None else parse_crs(col["crs"]))
        )
        return GeoColumn(name, crs, _covering(col.get("covering"), pf), name in natives)
    if natives:
        name = next(iter(natives))
        return GeoColumn(name, natives[name], None, True)
    names = pf.schema_arrow.names
    for candidate in GEOMETRY_NAMES:
        for name in names:
            kind = pf.schema_arrow.field(name).type
            binary = pa.types.is_binary(kind) or pa.types.is_large_binary(kind)
            if name.lower() == candidate and binary:
                return GeoColumn(name, None, None, False)
    raise VectorError(
        f"{where} has no geometry column: no `geo` metadata, no GEOMETRY column and no WKB "
        f"column named {', '.join(GEOMETRY_NAMES)} (it has {', '.join(names)})"
    )


def row_group_boxes(md: pq.FileMetaData, columns: tuple[str, str, str, str]) -> list[Box | None]:
    """Each row group's box (xmin, ymin, xmax, ymax) from the min/max statistics
    of four bounding-box columns (by their paths, `bbox.xmin`, …); None for a
    group whose statistics are missing (never pruned)."""
    if md.num_row_groups == 0:
        return []
    rg0 = md.row_group(0)
    index = {rg0.column(i).path_in_schema: i for i in range(rg0.num_columns)}
    if any(c not in index for c in columns):
        return [None] * md.num_row_groups
    out: list[Box | None] = []
    for g in range(md.num_row_groups):
        rg = md.row_group(g)
        stats = [rg.column(index[c]).statistics for c in columns]
        if any(s is None or not s.has_min_max for s in stats):
            out.append(None)
        else:
            out.append((stats[0].min, stats[1].min, stats[2].max, stats[3].max))
    return out


def geometry_boxes(md: pq.FileMetaData, column: str) -> list[Box | None]:
    """Each row group's box from a GEOMETRY column's geospatial statistics."""
    out: list[Box | None] = []
    for g in range(md.num_row_groups):
        rg = md.row_group(g)
        chunk = next(
            (rg.column(i) for i in range(rg.num_columns) if rg.column(i).path_in_schema == column),
            None,
        )
        s = chunk.geo_statistics if chunk is not None and chunk.is_geo_stats_set else None
        box = None if s is None else (s.xmin, s.ymin, s.xmax, s.ymax)
        # missing, or wrapping the antimeridian (xmin > xmax): read the group
        if box is None or any(v is None for v in box) or box[0] > box[2]:
            out.append(None)
        else:
            out.append(box)  # type: ignore[arg-type]
    return out


def row_groups(pf: pq.ParquetFile, geo: GeoColumn, bbox: tuple[float, ...] | None) -> list[int]:
    """The row groups that may hold features meeting `bbox` (in the file's CRS)."""
    md = pf.metadata
    every = list(range(md.num_row_groups))
    if bbox is None:
        return every
    if geo.covering:
        boxes = row_group_boxes(md, geo.covering)
    elif geo.native:
        boxes = geometry_boxes(md, geo.name)
    else:
        return every
    w, s, e, n = bbox
    return [
        g
        for g, b in zip(every, boxes, strict=True)
        if b is None or not (b[2] < w or b[0] > e or b[3] < s or b[1] > n)
    ]


def read(
    path: Path,
    bbox: Box | None,
    *,
    crs: CRS | None = None,
    columns: list[str] | None = None,
) -> Features:
    pf = pq.ParquetFile(path)
    geo = geo_column(pf, path.name)
    chosen = choose_crs(geo.crs, crs, path.name)
    cover_roots = {c.split(".")[0] for c in geo.covering or ()}
    available = [n for n in pf.schema_arrow.names if n != geo.name and n not in cover_roots]
    keep = check_columns(columns, available, path.name)
    file_box = box_in(chosen, bbox) if bbox else None
    groups = row_groups(pf, geo, file_box)
    md = pf.metadata
    starts = np.concatenate(
        [[0], np.cumsum([md.row_group(g).num_rows for g in range(md.num_row_groups)])]
    )
    ids = [str(i) for g in groups for i in range(int(starts[g]), int(starts[g + 1]))]
    if groups:
        table = pf.read_row_groups(groups, columns=[geo.name, *keep])
        wkb = _wkb(table.column(geo.name))
        props = table.select(keep).to_pylist() if keep else [{} for _ in ids]
    else:
        wkb, props = [], []
    geoms = shapely.from_wkb(np.array(wkb, dtype=object)) if wkb else np.array([], dtype=object)
    return finish(
        np.asarray(geoms, dtype=object),
        props,
        ids,
        crs=chosen,
        bbox_in_crs=file_box,
        format="geoparquet",
        columns=available,
    )


def _geo_metadata(pf: pq.ParquetFile) -> dict | None:
    raw = (pf.metadata.metadata or {}).get(b"geo")
    if not raw:
        return None
    try:
        geo = json.loads(raw)
    except ValueError:
        return None  # not GeoParquet after all: read as plain Parquet
    return geo if isinstance(geo, dict) else None


def _native_columns(pf: pq.ParquetFile) -> dict[str, CRS | None]:
    """Top-level GEOMETRY columns, with the CRS each names (OGC:CRS84 by default).
    A GEOGRAPHY column (spherical edges) is refused."""
    out: dict[str, CRS | None] = {}
    kv = pf.metadata.metadata or {}
    for i in range(len(pf.schema)):
        col = pf.schema.column(i)
        kind = col.logical_type.type
        if kind not in ("GEOMETRY", "GEOGRAPHY") or "." in col.path:
            continue
        if kind == "GEOGRAPHY":
            raise VectorError(f"column {col.path} is GEOGRAPHY (spherical edges), which isn't read")
        crs_text = str(json.loads(col.logical_type.to_json()).get("crs") or "")
        out[col.path] = _logical_crs(crs_text, kv)
    return out


def _logical_crs(text: str, kv: dict[bytes, bytes]) -> CRS | None:
    """A GEOMETRY type's `crs`: empty (OGC:CRS84), `projjson:<key>` (PROJJSON in
    the file's metadata), `srid:<n>`, or the CRS itself."""
    if not text:
        return LONLAT
    if text.startswith("projjson:"):
        value = kv.get(text.removeprefix("projjson:").encode())
        return parse_crs(json.loads(value)) if value else None
    if text.startswith("srid:"):
        srid = text.removeprefix("srid:")
        return None if srid in ("", "0") else parse_crs(f"EPSG:{srid}")
    return parse_crs(text)


def _covering(cov, pf: pq.ParquetFile) -> tuple[str, str, str, str] | None:
    """The column paths of a GeoParquet 1.1 `covering.bbox` (all four in the file), or None."""
    bbox = cov.get("bbox") if isinstance(cov, dict) else None
    if not isinstance(bbox, dict):
        return None
    paths = []
    for k in ("xmin", "ymin", "xmax", "ymax"):
        p = bbox.get(k)
        if not (isinstance(p, list) and p and all(isinstance(x, str) for x in p)):
            return None
        paths.append(".".join(p))
    present = {pf.schema.column(i).path for i in range(len(pf.schema))}
    return tuple(paths) if all(p in present for p in paths) else None  # type: ignore[return-value]


def _wkb(column: pa.ChunkedArray) -> list[bytes | None]:
    """A geometry column's WKB values (a GEOMETRY extension column by its storage)."""
    out: list[bytes | None] = []
    for chunk in column.chunks:
        if isinstance(chunk, pa.ExtensionArray):
            chunk = chunk.storage
        if not (pa.types.is_binary(chunk.type) or pa.types.is_large_binary(chunk.type)):
            raise VectorError(f"the geometry column is {chunk.type}, not WKB")
        out += chunk.to_pylist()
    return out
