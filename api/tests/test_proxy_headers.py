"""SA-10 (forged X-Forwarded-For) + SA-03 residual (TrustedHost) regressions.

Covers the SA-10 remediation: client IP for rate buckets resolves only from
the single configured trusted proxy hop (`TRUSTED_PROXY_IP`, fail-closed when
unset/ambiguous), and the right-most XFF entry — never the client-supplied
first entry — can influence a bucket key. Plus the SA-03 residual: a mismatched
``Host`` is rejected with 400 before routing/logging, while the exact-Origin
mutation gate, security-header policy and same-origin/no-CORS posture (no
``access-control-*`` headers) stay unchanged.
"""

from __future__ import annotations

from typing import Optional

from starlette.requests import Request

from app.security import (
    TRUSTED_PROXY_ENV,
    check_trusted_host,
    resolve_client_ip,
    trusted_proxy_peer,
)
from lib.crypto import hmac_sha256_hex
from support.app_factory import APP_ORIGIN, make_config

SPOOFED = "9.9.9.9"           # attacker-chosen first XFF entry
PROXY_SEEN = "203.0.113.7"    # right-most entry: appended by the trusted proxy


def _http_request(
    peer: Optional[tuple[str, int]], headers: dict[str, str]
) -> Request:
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "https",
        "path": "/api/auth/session",
        "raw_path": b"/api/auth/session",
        "query_string": b"",
        "root_path": "",
        "headers": [
            [name.lower().encode("latin-1"), value.encode("latin-1")]
            for name, value in headers.items()
        ],
        "client": peer,
        "server": ("testserver", 443),
    }
    return Request(scope)


def _raw_request_headers(headers: list[tuple[str, str]]) -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/v1/me",
        "query_string": b"",
        "headers": [
            [name.lower().encode("latin-1"), value.encode("latin-1")]
            for name, value in headers
        ],
        "client": ("testclient", 50000),
    }
    return Request(scope)


def _rate_keys(bundle) -> set[str]:
    return {key for (key, _window) in bundle.db.rate}


# ---------------------------------------------------------------------------
# unit: resolve_client_ip (SA-10 trust model)
# ---------------------------------------------------------------------------


def test_first_xff_entry_is_never_trusted_behind_configured_proxy() -> None:
    req = _http_request(("testclient", 5), {"x-forwarded-for": f"{SPOOFED}, {PROXY_SEEN}"})
    assert resolve_client_ip(req, trusted_proxy="testclient") == PROXY_SEEN
    req3 = _http_request(
        ("testclient", 5), {"x-forwarded-for": f"{SPOOFED}, 8.8.8.8, {PROXY_SEEN}"}
    )
    assert resolve_client_ip(req3, trusted_proxy="testclient") == PROXY_SEEN
    # a real provider-proxy socket IP behaves identically
    req4 = _http_request(
        ("203.0.113.1", 443), {"x-forwarded-for": f"{SPOOFED}, 192.0.2.99"}
    )
    assert resolve_client_ip(req4, trusted_proxy="203.0.113.1") == "192.0.2.99"


def test_xff_ignored_when_no_trusted_proxy_configured(monkeypatch) -> None:
    # Fail-closed default: with the knob unset, even a *private* (e.g. loopback)
    # peer must NOT make XFF trustworthy — this was the SA-10 defect.
    monkeypatch.delenv(TRUSTED_PROXY_ENV, raising=False)
    assert trusted_proxy_peer() is None
    req = _http_request(("testclient", 5), {"x-forwarded-for": SPOOFED})
    assert resolve_client_ip(req) == "testclient"
    loop = _http_request(("127.0.0.1", 5), {"x-forwarded-for": SPOOFED})
    assert resolve_client_ip(loop) == "127.0.0.1"


def test_xff_ignored_when_peer_is_not_the_configured_proxy(monkeypatch) -> None:
    monkeypatch.setenv(TRUSTED_PROXY_ENV, "203.0.113.1")
    assert trusted_proxy_peer() == "203.0.113.1"
    req = _http_request(("testclient", 5), {"x-forwarded-for": f"{SPOOFED}, {PROXY_SEEN}"})
    # socket peer came around the proxy: header is attacker-supplied
    assert resolve_client_ip(req) == "testclient"
    public = _http_request(("198.51.100.9", 5), {"x-forwarded-for": SPOOFED})
    assert resolve_client_ip(public) == "198.51.100.9"


def test_ambiguous_or_invalid_trusted_proxy_setting_fails_closed() -> None:
    for bad in (
        "", "   ", "not-an-ip", "<PROXY_IP>", "render", "REPLACE-ME",
        "10.0.0.0/8", "0.0.0.0/0", "*", "any", "203.0.113.1,203.0.113.2",
        "203.0.113.1 203.0.113.2", "203.0.113.999", "fe80::1%eth0",
    ):
        assert trusted_proxy_peer({TRUSTED_PROXY_ENV: bad}) is None, bad
    for good in ("203.0.113.1", " 203.0.113.1 ", "FE80::1", "testclient", "LOCALHOST"):
        assert trusted_proxy_peer({TRUSTED_PROXY_ENV: good}) == good.strip().lower(), good


def test_missing_or_unparseable_xff_falls_back_to_peer() -> None:
    for xff in (None, "", " , , ", f"9.9.9.9, not-an-ip", "::gg"):
        headers = {} if xff is None else {"x-forwarded-for": xff}
        req = _http_request(("testclient", 5), headers)
        assert resolve_client_ip(req, trusted_proxy="testclient") == "testclient", xff


def test_absent_socket_peer_resolves_unknown() -> None:
    req = _http_request(None, {"x-forwarded-for": SPOOFED})
    assert resolve_client_ip(req, trusted_proxy="testclient") == "unknown"
    monkeyless = _http_request(None, {})
    assert resolve_client_ip(monkeyless) == "unknown"


# ---------------------------------------------------------------------------
# unit: check_trusted_host (SA-03 residual)
# ---------------------------------------------------------------------------


def test_host_must_match_the_single_approved_authority() -> None:
    cfg = make_config()  # app_origin = https://testserver
    for ok in ("testserver", "TESTSERVER", "testserver:443", "testserver."):
        assert check_trusted_host(_raw_request_headers([("host", ok)]), cfg) is None, ok
    for bad in (
        "evil.example", "testserver.evil.example", "evil.testserver", "testserver:8443",
        "testserver:80", "user@testserver", "testserver/", "testserver /",
        "testserver:443.evil", "", "   ", "t" * 254, "[::1]", "127.0.0.1",
    ):
        assert check_trusted_host(_raw_request_headers([("host", bad)]), cfg) == "HOST", bad


def test_missing_or_duplicated_host_header_rejected() -> None:
    cfg = make_config()
    assert check_trusted_host(_raw_request_headers([]), cfg) == "HOST"
    dup = _raw_request_headers([("host", "testserver"), ("host", "testserver")])
    assert check_trusted_host(dup, cfg) == "HOST"


def test_origin_with_explicit_port_requires_that_port() -> None:
    cfg = make_config(app_origin="http://localhost:5173")
    assert check_trusted_host(_raw_request_headers([("host", "localhost:5173")]), cfg) is None
    for bad in ("localhost", "localhost:80", "127.0.0.1:5173"):
        assert check_trusted_host(_raw_request_headers([("host", bad)]), cfg) == "HOST", bad
    cfg2 = make_config(app_origin="https://app.example:8443")
    assert check_trusted_host(_raw_request_headers([("host", "app.example:8443")]), cfg2) is None
    assert check_trusted_host(_raw_request_headers([("host", "app.example")]), cfg2) == "HOST"


def test_host_gate_fails_closed_without_usable_origin() -> None:
    for origin in ("", "not a url", "ftp://testserver", "https://", "http://"):
        cfg = make_config(app_origin=origin)
        assert check_trusted_host(_raw_request_headers([("host", "testserver")]), cfg) == "HOST"


# ---------------------------------------------------------------------------
# integration: bucket keys via the real limiter path (deps -> RateLimiter)
# ---------------------------------------------------------------------------


def test_xff_first_entry_spoof_does_not_change_bucket_key(bundle, monkeypatch) -> None:
    monkeypatch.setenv(TRUSTED_PROXY_ENV, "testclient")
    bundle.client.get("/api/auth/session", headers={"X-Forwarded-For": f"9.9.9.1, {PROXY_SEEN}"})
    bundle.client.get("/api/auth/session", headers={"X-Forwarded-For": f"9.9.9.2, {PROXY_SEEN}"})
    keys = _rate_keys(bundle)
    assert len(keys) == 1  # rotating the forged first entry does not fork buckets
    expected = hmac_sha256_hex(bundle.config.ip_hash_key, f"session-ip:{PROXY_SEEN}")
    assert keys == {expected}  # keyed by the trusted (right-most) entry only
    bundle.client.get("/api/auth/session", headers={"X-Forwarded-For": "203.0.113.8"})
    assert len(_rate_keys(bundle)) == 2  # a genuinely different client does fork


def test_forged_first_entries_cannot_bypass_the_ip_limit(bundle, monkeypatch) -> None:
    monkeypatch.setenv(TRUSTED_PROXY_ENV, "testclient")
    for i in range(120):  # LIMITS.RATE_SESSION_BOOTSTRAP_PER_MINUTE_PER_IP
        resp = bundle.client.get(
            "/api/auth/session", headers={"X-Forwarded-For": f"9.9.9.{i + 1}, {PROXY_SEEN}"}
        )
        assert resp.status_code == 200, i
    resp = bundle.client.get(
        "/api/auth/session", headers={"X-Forwarded-For": f"9.9.9.121, {PROXY_SEEN}"}
    )
    assert resp.status_code == 429
    assert resp.json()["error"]["code"] == "RATE_LIMITED"


def test_forged_xff_without_trusted_proxy_setting_keys_on_socket_peer(bundle, monkeypatch) -> None:
    monkeypatch.delenv(TRUSTED_PROXY_ENV, raising=False)
    for i in range(120):
        resp = bundle.client.get("/api/auth/session", headers={"X-Forwarded-For": f"9.9.9.{i + 1}"})
        assert resp.status_code == 200, i
    resp = bundle.client.get("/api/auth/session", headers={"X-Forwarded-For": "9.9.9.121"})
    assert resp.status_code == 429  # spoofs ignored -> one shared, unrotatable bucket
    assert _rate_keys(bundle) == {
        hmac_sha256_hex(bundle.config.ip_hash_key, "session-ip:testclient")
    }


# ---------------------------------------------------------------------------
# integration: TrustedHost gate through the middleware
# ---------------------------------------------------------------------------


def test_host_mismatch_rejected_with_safe_400_envelope(bundle) -> None:
    resp = bundle.client.get("/api/v1/me", headers={"Host": "evil.example"})
    assert resp.status_code == 400, resp.text
    body = resp.json()["error"]
    assert body["code"] == "VALIDATION_FAILED"
    assert body["detail"] == "HOST"
    assert body["message"] == "Request validation failed."
    assert "evil.example" not in resp.text
    assert resp.headers.get("x-request-id")


def test_host_gate_runs_before_body_handling(bundle) -> None:
    resp = bundle.client.post(
        "/api/v1/sessions",
        json={"bogus": True},
        headers={
            "Host": "evil.example",
            "Origin": APP_ORIGIN,
            "Content-Type": "application/json",
        },
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "HOST"
    # unknown routes are gated too (400 before 404)
    resp = bundle.client.get("/api/nope", headers={"Host": "evil.example"})
    assert resp.status_code == 400
    assert resp.json()["error"]["detail"] == "HOST"


def test_approved_host_and_origin_still_pass(bundle) -> None:
    csrf = bundle.login("alice")
    for host in ("testserver", "TESTSERVER", "testserver:443"):
        resp = bundle.client.get("/api/v1/me", headers={"Host": host})
        assert resp.status_code == 200, (host, resp.text)
    import uuid

    resp = bundle.client.delete(
        f"/api/v1/sessions/{uuid.uuid4()}", headers=bundle.headers(csrf)
    )
    assert resp.status_code == 404  # full auth + CSRF + mutation flow intact
    # an unknown route with the approved host still reaches the 404 handler
    assert bundle.client.get("/api/nope").status_code == 404


def test_spoofed_xff_and_good_host_still_works_end_to_end(bundle, monkeypatch) -> None:
    monkeypatch.setenv(TRUSTED_PROXY_ENV, "testclient")
    bundle.client.headers["X-Forwarded-For"] = f"{SPOOFED}, {PROXY_SEEN}"
    try:
        csrf = bundle.login("alice")
        assert bundle.client.get("/api/v1/me").status_code == 200
        assert csrf
    finally:
        del bundle.client.headers["X-Forwarded-For"]


def test_exact_origin_and_csrf_gate_unchanged(bundle) -> None:
    csrf = bundle.login("alice")
    for bad_origin in (None, "https://evil.example", APP_ORIGIN + "/", "https://testserver:443"):
        headers = {"Origin": bad_origin, "X-CSRF-Token": csrf, "Content-Type": "application/json"} if bad_origin else {
            "X-CSRF-Token": csrf, "Content-Type": "application/json"
        }
        import uuid

        resp = bundle.client.delete(f"/api/v1/sessions/{uuid.uuid4()}", headers=headers)
        assert resp.status_code == 403, bad_origin  # not 400: host gate passed
        assert resp.json()["error"]["code"] == "CSRF_FAILED"
        assert resp.json()["error"]["detail"] == "ORIGIN", bad_origin


def test_no_cors_headers_and_security_posture_preserved(bundle) -> None:
    rejected = bundle.client.get("/api/v1/me", headers={"Host": "evil.example"})
    allowed = bundle.client.get("/api/v1/me")  # 401 unauthenticated, gate passed
    for resp in (rejected, allowed):
        assert not [k for k in resp.headers if k.lower().startswith("access-control-")]
        assert resp.headers["content-security-policy"]
        assert resp.headers["x-frame-options"] == "DENY"
        assert resp.headers["cache-control"] == "no-store"
        assert resp.headers["cross-origin-opener-policy"] == "same-origin"
        assert resp.headers["cross-origin-resource-policy"] == "same-origin"
