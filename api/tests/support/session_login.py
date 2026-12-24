"""Shared multi-identity helpers (second TestClient on the same app/fakes)."""

from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from .app_factory import APP_ORIGIN, state_from_authorize


def second_client(bundle) -> TestClient:
    return TestClient(bundle.app, base_url=APP_ORIGIN)


def login_as(bundle, client: TestClient, name: str):
    """Full S1 sign-in on `client`; returns (user_id, csrf token)."""
    uid = bundle.sb.create_user(name)
    resp = client.get("/api/auth/start", follow_redirects=False)
    assert resp.status_code == 302, resp.text
    q = parse_qs(urlparse(resp.headers["location"]).query)
    code = bundle.sb.seed_code(uid, q["code_challenge"][0])
    cb = client.get(
        "/api/auth/callback",
        params={"code": code, "state": state_from_authorize(resp.headers["location"])},
        follow_redirects=False,
    )
    assert cb.status_code == 303, cb.text
    bootstrap = client.get("/api/auth/session")
    assert bootstrap.status_code == 200
    body = bootstrap.json()
    assert body["authenticated"] is True
    return uid, body["csrfToken"]
