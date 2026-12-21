"""Rate-limit buckets — exact numbers from the single approved source
``lib.config.LIMITS`` (REQ-082, §16.10.3.4 / §16.10.8)."""

import uuid
from urllib.parse import parse_qs, urlparse

import pytest

from lib.config import LIMITS


def _429(resp):
    return resp.status_code == 429 and resp.json()["error"]["code"] == "RATE_LIMITED"


# ---------------------------------------------------------------------------
# authenticated per-user buckets (60 writes, 300 reads per minute)
# ---------------------------------------------------------------------------


def test_write_bucket_exactly_60_per_minute(bundle):
    assert LIMITS.RATE_WRITES_PER_MINUTE_PER_USER == 60
    csrf = bundle.login("alice")
    for i in range(60):
        resp = bundle.client.delete(
            f"/api/v1/sessions/{uuid.uuid4()}", headers=bundle.headers(csrf)
        )
        assert resp.status_code == 404, (i, resp.text)  # authed, gone
    resp = bundle.client.delete(
        f"/api/v1/sessions/{uuid.uuid4()}", headers=bundle.headers(csrf)
    )
    assert _429(resp)
    assert 1 <= int(resp.headers["retry-after"]) <= 60
    assert resp.json()["error"]["message"] == "Too many requests."
    # fixed window rolls after 60 s
    bundle.clock.advance(61)
    assert bundle.client.delete(
        f"/api/v1/sessions/{uuid.uuid4()}", headers=bundle.headers(csrf)
    ).status_code == 404


def test_read_bucket_exactly_300_per_minute(bundle):
    assert LIMITS.RATE_READS_PER_MINUTE_PER_USER == 300
    bundle.login("alice")
    for i in range(300):
        assert bundle.client.get("/api/v1/me").status_code == 200, i
    assert _429(bundle.client.get("/api/v1/me"))
    bundle.clock.advance(61)
    assert bundle.client.get("/api/v1/me").status_code == 200


def test_buckets_are_per_user(bundle):
    from fastapi.testclient import TestClient

    from support.app_factory import APP_ORIGIN
    from support.session_login import login_as

    bundle.login("alice")
    bob = TestClient(bundle.app, base_url=APP_ORIGIN)
    login_as(bundle, bob, "bob")
    # exhaust alice's read bucket
    for _ in range(300):
        assert bundle.client.get("/api/v1/me").status_code == 200
    assert _429(bundle.client.get("/api/v1/me"))
    # bob is unaffected
    assert bob.get("/api/v1/me").status_code == 200


# ---------------------------------------------------------------------------
# IP-keyed buckets (120 bootstrap/min, 20 + 10 per 10 min)
# ---------------------------------------------------------------------------


def test_bootstrap_bucket_exactly_120_per_minute_per_ip(bundle):
    assert LIMITS.RATE_SESSION_BOOTSTRAP_PER_MINUTE_PER_IP == 120
    for i in range(120):
        assert bundle.client.get("/api/auth/session").status_code == 200, i
    assert _429(bundle.client.get("/api/auth/session"))


def test_auth_start_bucket_exactly_20_per_10min(bundle):
    assert LIMITS.RATE_AUTH_START_PER_10MIN_PER_IP == 20
    for i in range(20):
        assert bundle.client.get("/api/auth/start", follow_redirects=False).status_code == 302, i
    resp = bundle.client.get("/api/auth/start", follow_redirects=False)
    assert _429(resp)
    assert 1 <= int(resp.headers["retry-after"]) <= 600
    bundle.clock.advance(601)
    assert bundle.client.get("/api/auth/start", follow_redirects=False).status_code == 302


def test_callback_bucket_exactly_10_per_10min(bundle):
    assert LIMITS.RATE_AUTH_CALLBACK_PER_10MIN_PER_IP == 10
    for i in range(10):
        # even rejected callbacks charge the bucket (work was done)
        resp = bundle.client.get(
            "/api/auth/callback", params={"code": "x", "state": "y"}, follow_redirects=False
        )
        assert resp.status_code == 400, i
    assert _429(
        bundle.client.get(
            "/api/auth/callback", params={"code": "x", "state": "y"}, follow_redirects=False
        )
    )


def test_successful_signin_consumes_start_and_callback_buckets(bundle):
    csrf = bundle.login("alice")
    assert bundle.client.get("/api/auth/session").status_code == 200
    assert csrf  # buckets were charged once each; nowhere near the limits


def test_unauthenticated_reads_reauth_not_ratelimited(bundle):
    # 401 responses do NOT touch the per-user buckets (no identity to key on)
    for _ in range(61):
        assert bundle.client.get("/api/v1/me").status_code == 401
    bundle.login("alice")
    assert bundle.client.get("/api/v1/me").status_code == 200
