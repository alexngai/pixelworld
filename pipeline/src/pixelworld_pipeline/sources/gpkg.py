"""GeoPackage feature tables for `vector.read` (D-203), with the standard library's
sqlite3 and no GDAL.

A GeoPackage is a SQLite database. Its feature tables are listed in
`gpkg_contents` (data_type `features`) with their geometry column and `srs_id`
in `gpkg_geometry_columns`, the CRSs in `gpkg_spatial_ref_sys`. A geometry is
a blob: a header (`GP`, a version byte, a flags byte, the int32 `srs_id`, and
an envelope of 0, 32, 48 or 64 bytes as flag bits 1–3 say) followed by WKB.
Where `gpkg_extensions` lists `gpkg_rtree_index` for the table, the features
meeting the box are found in its R-tree, `rtree_<table>_<column>`, whose
float32 boxes are rounded outward, so they're filtered again by their own
boxes. The file is opened read-only and immutable, so reading never writes
a journal beside it.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import numpy as np
import shapely
from rasterio.crs import CRS

from .vector import Features, VectorError, box_in, check_columns, choose_crs, finish, parse_crs

# envelope sizes by flag bits 1–3: none, xy, xyz, xym, xyzm
ENVELOPE_BYTES = (0, 32, 48, 48, 64)


def wkb_of(blob: bytes | None) -> bytes | None:
    """The WKB of a GeoPackage geometry blob (None for an empty geometry).
    A blob without the `GP` header is taken to be WKB already."""
    if blob is None:
        return None
    blob = bytes(blob)
    if blob[:2] != b"GP":
        return blob
    flags = blob[3]
    if flags & 0x20:
        raise VectorError("an extended GeoPackage geometry (flag bit 5) isn't read")
    if flags & 0x10:
        return None
    envelope = (flags >> 1) & 0x07
    if envelope >= len(ENVELOPE_BYTES):
        raise VectorError(f"a GeoPackage geometry with envelope code {envelope}")
    return blob[8 + ENVELOPE_BYTES[envelope] :]


def layers(con: sqlite3.Connection) -> list[tuple[str, str, int]]:
    """(table, geometry column, srs_id) of every feature table, by name."""
    try:
        rows = con.execute(
            "SELECT c.table_name, g.column_name, g.srs_id FROM gpkg_contents c "
            "JOIN gpkg_geometry_columns g ON lower(g.table_name) = lower(c.table_name) "
            "WHERE c.data_type = 'features' ORDER BY c.table_name"
        ).fetchall()
    except sqlite3.DatabaseError as e:
        raise VectorError(f"not a GeoPackage of features ({e})") from None
    return [(str(t), str(c), int(s)) for t, c, s in rows]


def srs(con: sqlite3.Connection, srs_id: int) -> CRS | None:
    """A layer's CRS (None for the undefined 0 and -1, or one the file doesn't define)."""
    if srs_id in (0, -1):
        return None
    row = con.execute(
        "SELECT organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys "
        "WHERE srs_id = ?",
        (srs_id,),
    ).fetchone()
    if row is None:
        return None
    org, code, definition = row
    if str(org or "").upper() == "EPSG" and code is not None:
        return parse_crs(f"EPSG:{int(code)}")
    if definition and str(definition).strip().lower() != "undefined":
        return parse_crs(str(definition))
    return None


def read(
    path: Path,
    bbox: tuple[float, float, float, float] | None,
    *,
    layer: str | None = None,
    crs: CRS | None = None,
    columns: list[str] | None = None,
) -> Features:
    con = sqlite3.connect(f"file:{path.resolve()}?mode=ro&immutable=1", uri=True)
    con.text_factory = lambda b: b.decode("utf-8", "replace")
    try:
        return _read(con, path.name, bbox, layer, crs, columns)
    finally:
        con.close()


def _read(con, name, bbox, layer, crs, columns) -> Features:
    found = layers(con)
    if not found:
        raise VectorError(f"{name} has no feature tables")
    if layer is None:
        if len(found) > 1:
            listed = ", ".join(t for t, _, _ in found)
            raise VectorError(f"{name} has several feature tables ({listed}): give `layer`")
        table, geom, srs_id = found[0]
    else:
        match = [f for f in found if f[0].lower() == layer.lower()]
        if not match:
            listed = ", ".join(t for t, _, _ in found)
            raise VectorError(f"{name} has no feature table {layer!r} (it has {listed})")
        table, geom, srs_id = match[0]
    where = f"{name} ({table})"
    chosen = choose_crs(srs(con, srs_id), crs, where)

    info = con.execute(f"PRAGMA table_info({_q(table)})").fetchall()
    pk = next((str(r[1]) for r in sorted(info, key=lambda r: r[5]) if r[5]), "rowid")
    blobs = {str(r[1]) for r in info if str(r[2]).upper() == "BLOB"}
    available = [str(r[1]) for r in info if str(r[1]) not in (geom, pk) and str(r[1]) not in blobs]
    keep = check_columns(columns, available, where)

    file_box = box_in(chosen, bbox) if bbox else None
    key = "rowid" if pk == "rowid" else _q(pk)  # a quoted name SQLite can't find reads as text
    select = ", ".join([key, *(_q(c) for c in (geom, *keep))])
    sql = f"SELECT {select} FROM {_q(table)}"
    args: tuple = ()
    rtree = f"rtree_{table}_{geom}"
    if file_box is not None and _has_rtree(con, table, geom, rtree):
        w, s, e, n = file_box
        boxes = (
            f"SELECT id FROM {_q(rtree)} WHERE maxx >= ? AND minx <= ? AND maxy >= ? AND miny <= ?"
        )
        sql += f" WHERE {key} IN ({boxes})"
        args = (w, e, s, n)
    rows = con.execute(f"{sql} ORDER BY {key}", args).fetchall()

    wkb = [wkb_of(r[1]) for r in rows]
    geoms = shapely.from_wkb(np.array(wkb, dtype=object)) if rows else np.array([], dtype=object)
    props = [dict(zip(keep, r[2:], strict=True)) for r in rows]
    ids = [str(r[0]) for r in rows]
    return finish(
        np.asarray(geoms, dtype=object),
        props,
        ids,
        crs=chosen,
        bbox_in_crs=file_box,
        format="gpkg",
        layer=table,
        columns=available,
    )


def _has_rtree(con, table: str, geom: str, rtree: str) -> bool:
    try:
        listed = con.execute(
            "SELECT 1 FROM gpkg_extensions WHERE lower(table_name) = lower(?) AND "
            "lower(column_name) = lower(?) AND extension_name = 'gpkg_rtree_index'",
            (table, geom),
        ).fetchone()
    except sqlite3.OperationalError:
        return False  # no gpkg_extensions table: no extensions
    exists = con.execute(
        "SELECT 1 FROM sqlite_master WHERE name = ? AND type = 'table'", (rtree,)
    ).fetchone()
    return bool(listed and exists)


def _q(name: str) -> str:
    """A quoted SQL identifier."""
    return '"' + name.replace('"', '""') + '"'
