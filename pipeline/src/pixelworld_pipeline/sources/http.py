"""HTTP helpers: a descriptive User-Agent, retries, JSON that is checked to be
JSON, range-read file objects that check the server honoured the range, and the
download cache."""

from __future__ import annotations

import html
import io
import json
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from http.client import HTTPException
from pathlib import Path
from typing import Any

import certifi

USER_AGENT = "pixelworld-pipeline/0.1 (+https://github.com/alexngai/pixelworld)"
# Mozilla's roots (certifi), not the OS file: macOS's /etc/ssl/cert.pem, which a
# standalone Python reads, lacks roots some portals use (GlobalSign Root R46: Socrata)
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
REPO = Path(__file__).resolve().parents[4]


def _cache_root() -> Path:
    """$PIXELWORLD_CACHE; else pipeline/.cache in a checkout of the repository;
    else (an installed package) the user's cache directory."""
    if os.environ.get("PIXELWORLD_CACHE"):
        return Path(os.environ["PIXELWORLD_CACHE"])
    if (REPO / "pipeline" / "pyproject.toml").is_file():
        return REPO / "pipeline" / ".cache"
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "pixelworld"


CACHE_ROOT = _cache_root()


def cache_dir(name: str) -> Path:
    """A source's directory in the shared download cache (made on first use).
    Plugins keep their downloads here, so every checkout and worktree that
    links the cache shares them."""
    path = CACHE_ROOT / name
    path.mkdir(parents=True, exist_ok=True)
    return path


class FetchError(RuntimeError):
    """A server's answer that isn't what was asked for: an HTML or XML page where
    JSON was expected, an error envelope, a range it ignored, or fewer records
    than it counts for the query (D-212)."""


# client errors worth trying again: a request timeout and too many requests (5xx always are)
RETRY_STATUS = (408, 429)


def _fetch(
    url: str,
    headers: dict[str, str] | None,
    timeout: float,
    tries: int,
    data: bytes | None,
) -> tuple[int, bytes]:
    """(status, body) of a GET (or a POST of `data`), with exponential backoff on
    transient errors."""
    h = {"User-Agent": USER_AGENT, **(headers or {})}
    delay = 2.0
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(
                urllib.request.Request(url, data=data, headers=h),
                timeout=timeout,
                context=SSL_CONTEXT,
            ) as r:
                return r.status, r.read()
        # HTTPException: a body cut off (IncompleteRead), a connection closed early
        except (urllib.error.URLError, TimeoutError, ConnectionError, HTTPException) as e:
            code = getattr(e, "code", None)
            if code is not None and code < 500 and code not in RETRY_STATUS:
                raise
            if attempt == tries - 1:
                raise
            time.sleep(delay)
            delay *= 2
    raise RuntimeError("unreachable")


def get(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: float = 120,
    tries: int = 4,
    data: bytes | None = None,
) -> bytes:
    """GET (or POST `data`) with a project User-Agent and exponential backoff on
    transient errors."""
    return _fetch(url, headers, timeout, tries, data)[1]


def get_json(
    url: str,
    *,
    label: str,
    headers: dict[str, str] | None = None,
    timeout: float = 120,
    tries: int = 4,
    data: bytes | None = None,
) -> Any:
    """`get`, parsed as JSON. An HTML page (a portal's error or login page) or an
    XML document (an OGC exception report) where JSON was expected is a
    FetchError naming `label`, with the server's own message where it gives one."""
    return parse_json(get(url, headers, timeout, tries, data), url=url, label=label)


_OGC_EXCEPTION = re.compile(r"<(?:\w+:)?(?:ExceptionText|ServiceException)\b[^>]*>(.*?)</", re.S)


def parse_json(body: bytes, *, url: str, label: str) -> Any:
    """A body parsed as JSON (after any UTF-8 byte-order mark, which json refuses),
    or a FetchError that says what came instead."""
    body = body.removeprefix(b"\xef\xbb\xbf")
    head = body[:512].lstrip().lower()
    if head.startswith(b"<"):
        if head.startswith((b"<!doctype html", b"<html")) or b"<html" in head[:200]:
            raise FetchError(f"{label}: the server answered with an HTML page, not JSON ({url})")
        m = _OGC_EXCEPTION.search(body.decode("utf-8", "replace"))
        what = html.unescape(" ".join(m.group(1).split())) if m else "an XML document"
        raise FetchError(f"{label}: the server answered with XML, not JSON: {what} ({url})")
    try:
        return json.loads(body)
    except ValueError as e:
        raise FetchError(f"{label}: the answer isn't JSON ({e}): {body[:120]!r} ({url})") from None


def get_range(url: str, start: int, length: int, timeout: float = 120, tries: int = 4) -> bytes:
    """`length` bytes of a file from `start`, by an HTTP range request. A server
    that ignores the range answers 200 with the whole file, which would read as
    the slice asked for; that, and a short answer, are FetchErrors (D-212)."""
    end = start + length - 1
    status, body = _fetch(url, {"Range": f"bytes={start}-{end}"}, timeout, tries, None)
    whole = status == 200 and start == 0 and len(body) == length
    if status != 206 and not whole:
        raise FetchError(
            f"{url}: asked for bytes {start}-{end} and got HTTP {status} with {len(body)} "
            "bytes: the server ignored the range"
        )
    if len(body) != length:
        raise FetchError(f"{url}: asked for bytes {start}-{end} and got {len(body)} bytes")
    return body


class HttpRangeFile(io.RawIOBase):
    """Seekable, read-only file over HTTP range requests (for Parquet footers/row groups)."""

    def __init__(self, url: str, size: int):
        self.url = url
        self.size = size
        self.pos = 0
        self.bytes_fetched = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.pos

    def seek(self, offset: int, whence: int = 0) -> int:
        if whence == 0:
            self.pos = offset
        elif whence == 1:
            self.pos += offset
        else:
            self.pos = self.size + offset
        return self.pos

    def read(self, n: int = -1) -> bytes:
        if n < 0:
            n = self.size - self.pos
        n = min(n, self.size - self.pos)
        if n <= 0:
            return b""
        data = get_range(self.url, self.pos, n)
        self.pos += len(data)
        self.bytes_fetched += len(data)
        return data

    def readinto(self, b) -> int:  # type: ignore[override]
        data = self.read(len(b))
        b[: len(data)] = data
        return len(data)
