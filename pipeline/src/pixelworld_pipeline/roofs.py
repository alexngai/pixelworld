"""Roof shapes from lidar (D-219): a footprint's roof as flat, gabled, hipped or
pyramidal, from the survey's returns off it, for buildings whose records name
no shape (`objects.buildings.roofShapes`).

Each footprint's returns are taken in its own frame: the long axis (u) and the
short axis (v) of its least rotated rectangle, half-lengths A >= B. Only the
main roof counts: returns within a steep roof's drop of the top (MIN_DROP to
MAX_DROP), not a light well, a lower rear wing (a house stepping down its
slope) or a yard the footprint takes in. Simple models of the roof's height
are fitted to those, each robustly (least trimmed squares: a tree's crown, a
chimney or a second, lower level left out):

    flat       z = c + a u + b v                (a plane, gentler than SKILLION_SLOPE)
    skillion   z = c + a u + b v                (one plane, steeper)
    gabled     z = c + s |v - o|  or  c + s |u - o|
                                                (a ridge along the long or the short
                                                 axis, o its offset from the middle)
    hipped     z = c + s min(A - |u|, B - |v|)  (rising from every edge)
    pyramidal  hipped, on a near square

and each is scored by its consensus: the returns within TOL of it. A pitched
shape is taken where it explains clearly more of the roof than a plane does
(PITCH_GAIN), rises MIN_RISE metres or more from eaves to ridge and pitches
between MIN_PITCH and MAX_PITCH; hipped where it explains more than the better
gable (HIP_GAIN). A gable's ridge runs along the long axis unless one across it
explains ACROSS_GAIN times as much (most roofs run that way, D-220); where the
fit isn't that sure, it gives no direction. A roof no model explains MIN_SHARE
of (a stepped or broken one, a footprint the lidar doesn't match) gets no
shape: the generator's own choice stands.
"""

from __future__ import annotations

import math
import multiprocessing
import os
import sys
import threading
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from typing import Any

import numpy as np
import shapely

MIN_POINTS = 12
MIN_DROP, MAX_DROP = 2.5, 6.0  # metres below its top a roof's returns may lie
MAIN_SHARE = 0.4  # the main roof's least share of a footprint's returns
CORE = 0.6  # the share of the returns each model is fitted to
TOL = 0.4  # metres: a return this near a model is explained by it
MIN_SHARE = 0.45  # the least share of the main roof a shape must explain
PITCH_GAIN = 1.3  # a pitched shape explains at least this many times the plane's
HIP_GAIN = 1.1  # a hipped one this many times the better gable's
SKILLION_SLOPE = 0.15  # rise over run: a plane steeper than this is a shed roof
RIDGE_OFFSET = 0.4  # a ridge as far as this share of the half-width off the middle
MIN_RISE = 1.0  # metres, eaves to ridge
MIN_PITCH, MAX_PITCH = 0.15, 1.7  # rise over run of a pitched roof: 8.5 to 60 degrees
SQUARE = 1.2  # A / B under this: a hipped roof is pyramidal
ACROSS_GAIN = 1.25  # a ridge across the long axis explains this many times one along it
PARALLEL_MIN = 2000  # roofs: fewer are fitted in this process
MAX_WORKERS = 8


def frame(poly) -> tuple[np.ndarray, np.ndarray, np.ndarray, float, float]:
    """(centre, u, v, A, B): a polygon's least rotated rectangle as a centre,
    unit long and short axes and their half-lengths (A >= B)."""
    rect = shapely.minimum_rotated_rectangle(poly)
    c = np.asarray(rect.exterior.coords)[:4]
    e1, e2 = c[1] - c[0], c[2] - c[1]
    l1, l2 = float(np.hypot(*e1)), float(np.hypot(*e2))
    if l1 < l2:
        e1, e2, l1, l2 = e2, e1, l2, l1
    centre = c.mean(axis=0)
    return centre, e1 / max(l1, 1e-9), e2 / max(l2, 1e-9), l1 / 2, l2 / 2


def _fit(cols: np.ndarray, z: np.ndarray, steps: int = 8) -> tuple[np.ndarray, int]:
    """Least trimmed squares, z ~ cols: the fit to the CORE share of the returns
    it explains best, by concentration steps from a fit to those near their
    median, then refitted to the returns within TOL. (coefficients, how many
    returns lie within TOL of it.)"""
    h = max(MIN_POINTS, int(len(z) * CORE))
    keep = np.abs(z - np.median(z)) <= 2.5
    if keep.sum() < cols.shape[1] + 1:
        keep = np.ones(len(z), dtype=bool)
    coef = np.zeros(cols.shape[1])
    for _ in range(steps):
        coef, *_ = np.linalg.lstsq(cols[keep], z[keep], rcond=None)
        r = np.abs(z - cols @ coef)
        nxt = np.zeros(len(z), dtype=bool)
        nxt[np.argsort(r, kind="stable")[:h]] = True
        if (nxt == keep).all():
            break
        keep = nxt
    inl = np.abs(z - cols @ coef) <= TOL
    if inl.sum() > cols.shape[1]:
        coef, *_ = np.linalg.lstsq(cols[inl], z[inl], rcond=None)
    return coef, int((np.abs(z - cols @ coef) <= TOL).sum())


def fit_roof(points: np.ndarray, poly) -> dict[str, Any] | None:
    """A roof's shape from its returns: points (n, 3) x, y, z in the polygon's
    projected metres. {"shape", "ridge" ("long" or "short" for a gable: the axis
    its ridge runs along; None where a ridge across the long axis explains less
    than ACROSS_GAIN times the best along it, at any pitch), "axis" (that ridge
    as a unit vector (x, y) in those metres), "rise" (m), "share" (of the main roof explained), "n"
    (returns on the main roof)}, or None."""
    if len(points) < MIN_POINTS:
        return None
    centre, eu, ev, A, B = frame(poly)
    z = points[:, 2].astype(np.float64)
    top = float(np.percentile(z, 95))
    main = z >= top - min(MAX_DROP, max(MIN_DROP, B + 0.5))
    if main.sum() < MIN_POINTS or main.mean() < MAIN_SHARE:
        return None
    z = z[main]
    d = points[main, :2] - centre
    u, v = d @ eu, d @ ev
    n = len(z)
    one = np.ones(n)
    plane, plane_in = _fit(np.column_stack([one, u, v]), z)
    slope = math.hypot(plane[1], plane[2])
    # gables: the ridge high, the eaves low (a negative slope off it), where it
    # fits best of a few offsets from the middle (a roof narrower than its
    # footprint, a dormer on one side)
    gables = []
    ridged = {
        "long": 0,
        "short": 0,
    }  # the most returns a ridge along each axis explains, at any pitch
    for ridge, across, half in (("long", v, B), ("short", u, A)):
        for off in np.linspace(-RIDGE_OFFSET * half, RIDGE_OFFSET * half, 5):
            coef, inl = _fit(np.column_stack([one, np.abs(across - off)]), z)
            pitch = -float(coef[1])
            if pitch > 0:
                ridged[ridge] = max(ridged[ridge], inl)
            if MIN_PITCH <= pitch <= MAX_PITCH and pitch * half >= MIN_RISE:
                gables.append((inl, ridge, pitch * half))
    if gables:
        g_in, ridge, rise = max(gables, key=lambda g: g[0])
        if g_in >= MIN_SHARE * n and g_in >= PITCH_GAIN * plane_in:
            edge = np.minimum(A - np.abs(u), B - np.abs(v))
            hip, hip_in = _fit(np.column_stack([one, edge]), z)
            pitch = float(hip[1])
            if (
                MIN_PITCH <= pitch <= MAX_PITCH
                and pitch * B >= MIN_RISE
                and hip_in >= HIP_GAIN * g_in
            ):
                shape = "pyramidal" if A / max(B, 1e-9) < SQUARE else "hipped"
                return _out(shape, None, pitch * B, hip_in / n, n)
            # a ridge across the long axis, against the run of roofs, only where it is
            # clearly so (D-220); else the gable's direction is left to the generator
            if ridge == "short" and g_in < ACROSS_GAIN * ridged["long"]:
                return _out("gabled", None, rise, g_in / n, n)
            out = _out("gabled", ridge, rise, g_in / n, n)
            out["axis"] = tuple(round(float(c), 4) for c in (eu if ridge == "long" else ev))
            return out
    if plane_in >= MIN_SHARE * n:
        if slope < SKILLION_SLOPE:
            return _out("flat", None, 0.0, plane_in / n, n)
        if not gables or plane_in >= PITCH_GAIN * max(g[0] for g in gables):
            return _out("skillion", None, slope * 2 * B, plane_in / n, n)
    return None


def _out(shape: str, ridge: str | None, rise: float, share: float, n: int) -> dict[str, Any]:
    return {
        "shape": shape,
        "ridge": ridge,
        "rise": round(float(rise), 2),
        "share": round(float(share), 2),
        "n": n,
    }


def _fit_chunk(chunk: tuple[list[np.ndarray], list]) -> list[dict[str, Any] | None]:
    points, polys = chunk
    return [fit_roof(p, q) for p, q in zip(points, polys, strict=True)]


# the roofs a pool of forked workers fits, by index: inherited, not pickled
_JOB: tuple[list[np.ndarray], list] | None = None


def _fit_range(span: tuple[int, int]) -> list[dict[str, Any] | None]:
    assert _JOB is not None
    points, polys = _JOB
    return [fit_roof(points[i], polys[i]) for i in range(*span)]


def _cores() -> int:
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:  # not on Linux
        return os.cpu_count() or 1


def _fork():
    """A context that forks workers, where that is safe: on Linux, with no
    other Python thread running (one could hold a lock the workers then wait
    on; native pools, such as OpenBLAS's, reset themselves across a fork).
    Forked, they share the returns (nothing pickled) and don't run the main
    module again, as spawned ones would (a script calling the pipeline without
    a `__main__` guard). None elsewhere."""
    if sys.platform != "linux" or threading.active_count() > 1:
        return None
    return multiprocessing.get_context("fork")


def fit_roofs(
    points: list[np.ndarray], polys: list, workers: int = 0
) -> list[dict[str, Any] | None]:
    """fit_roof over many footprints, their results in order. On `workers`
    forked processes (0: one a core, at most MAX_WORKERS), in chunks; in this
    one for fewer than PARALLEL_MIN roofs, where forking isn't safe (_fork) or
    if the pool breaks. Each roof's fit is its own, so the results are the same
    either way (about 2 ms a roof on one core)."""
    global _JOB
    n = len(points)
    if workers <= 0:
        workers = min(MAX_WORKERS, _cores())
    ctx = _fork() if workers > 1 and n >= PARALLEL_MIN else None
    if ctx is None:
        return _fit_chunk((points, polys))
    size = max(64, -(-n // (workers * 4)))
    _JOB = (points, polys)
    try:
        out: list[dict[str, Any] | None] = []
        with ProcessPoolExecutor(workers, mp_context=ctx) as ex:
            for part in ex.map(_fit_range, [(i, min(n, i + size)) for i in range(0, n, size)]):
                out.extend(part)
        return out
    except BrokenProcessPool:
        return _fit_chunk((points, polys))
    finally:
        _JOB = None
