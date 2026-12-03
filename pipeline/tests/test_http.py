"""The HTTP helpers (D-212): JSON that is JSON, retries, and range reads that
check the server honoured the range."""

import http.client as http_client
import io
import urllib.error

import pytest

from pixelworld_pipeline.sources import http


def test_json_where_a_portal_answers_with_a_page_or_an_exception_report():
    url = "https://example.org/x"
    with pytest.raises(http.FetchError, match="test: the server answered with an HTML page"):
        http.parse_json(b"<!DOCTYPE html><html><body>Sign in</body></html>", url=url, label="test")
    report = (
        b'<?xml version="1.0"?><ows:ExceptionReport><ows:Exception exceptionCode="x">'
        b"<ows:ExceptionText>Illegal  value for &quot;COUNT&quot;</ows:ExceptionText>"
        b"</ows:Exception></ows:ExceptionReport>"
    )
    with pytest.raises(http.FetchError, match='XML, not JSON: Illegal value for "COUNT"'):
        http.parse_json(report, url=url, label="test")
    with pytest.raises(http.FetchError, match="the answer isn't JSON"):
        http.parse_json(b"Service Unavailable", url=url, label="test")
    assert http.parse_json(b'\xef\xbb\xbf{"a": 1}', url=url, label="t") == {"a": 1}
    assert http.parse_json(b' [{"n": "3"}]', url=url, label="t") == [{"n": "3"}]


class _Answer(io.BytesIO):
    def __init__(self, status, body):
        super().__init__(body)
        self.status = status


def _server(monkeypatch, answers):
    """urlopen answering each request with the next of `answers`: (status, body) or an error."""
    seen = []

    def urlopen(req, timeout, context):
        seen.append(dict(req.header_items()))
        a = answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return _Answer(*a)

    monkeypatch.setattr(http.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(http.time, "sleep", lambda s: None)
    return seen


def _status(code):
    return urllib.error.HTTPError("https://example.org/x", code, "x", {}, None)


def test_a_request_timeout_and_too_many_requests_are_tried_again(monkeypatch):
    _server(monkeypatch, [_status(408), _status(429), (200, b"ok")])
    assert http.get("https://example.org/x") == b"ok"
    _server(monkeypatch, [_status(404)])
    with pytest.raises(urllib.error.HTTPError):
        http.get("https://example.org/x")


def test_a_body_cut_off_is_tried_again(monkeypatch):
    class Cut(_Answer):
        def read(self, *a):
            raise http_client.IncompleteRead(b"ab", 10)

    answers = [Cut(200, b""), (200, b"whole")]

    def urlopen(req, timeout, context):
        a = answers.pop(0)
        return a if isinstance(a, _Answer) else _Answer(*a)

    monkeypatch.setattr(http.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(http.time, "sleep", lambda s: None)
    assert http.get("https://example.org/x") == b"whole"


def test_a_range_read_checks_the_server_honoured_the_range(monkeypatch):
    seen = _server(monkeypatch, [(206, b"cdef")])
    assert http.get_range("https://example.org/f", 2, 4) == b"cdef"
    assert seen[0]["Range"] == "bytes=2-5"
    # a server that ignores Range sends the whole file, which would read as the slice
    _server(monkeypatch, [(200, b"abcdefgh")])
    with pytest.raises(http.FetchError, match="ignored the range"):
        http.get_range("https://example.org/f", 2, 4)
    _server(monkeypatch, [(206, b"cd")])
    with pytest.raises(http.FetchError, match="got 2 bytes"):
        http.get_range("https://example.org/f", 2, 4)
    # the whole file asked for, and given whole, is that range
    _server(monkeypatch, [(200, b"abcdefgh")])
    assert http.get_range("https://example.org/f", 0, 8) == b"abcdefgh"


def test_the_range_file_reads_through_checked_ranges(monkeypatch):
    data = bytes(range(64))

    def fetch(url, headers, timeout, tries, body):
        lo, hi = (int(v) for v in headers["Range"].removeprefix("bytes=").split("-"))
        return 206, data[lo : hi + 1]

    monkeypatch.setattr(http, "_fetch", fetch)
    f = http.HttpRangeFile("https://example.org/f", len(data))
    f.seek(-8, 2)
    assert f.read() == data[-8:] and f.bytes_fetched == 8
    f.seek(10)
    assert f.read(4) == data[10:14]
    monkeypatch.setattr(http, "_fetch", lambda *a: (200, data))
    f.seek(10)
    with pytest.raises(http.FetchError, match="ignored the range"):
        f.read(4)
