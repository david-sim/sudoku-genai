"""Wires fake db + fake vendor + fake clock into a TestClient."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from lib.config import LIMITS, Config
from lib.crypto import TokenCipher, generate_key_b64
from app.main import create_app
from app.supabase import SupabaseGateway
from .fake_db import FakeDb
from .fake_supabase import SUPABASE_URL, FakeSupabase

APP_ORIGIN = "https://testserver"
START = datetime(2026, 1, 15, 12, 0, 0, tzinfo=timezone.utc)


def state_from_authorize(location: str) -> str:
    """CSRF state carried by a /api/auth/start Location header.

    GoTrue strips a top-level ``state`` param (T-062), so the BFF embeds the
    state inside ``redirect_to``; extract it from there, not from the outer
    authorize query.
    """
    q = parse_qs(urlparse(location).query)
    return parse_qs(urlparse(q["redirect_to"][0]).query)["state"][0]


class FakeClock:
    def __init__(self, now: datetime = START) -> None:
        self._now = now

    def now(self) -> datetime:
        return self._now

    def advance(self, seconds: float) -> None:
        self._now = self._now + timedelta(seconds=seconds)


@dataclass
class Bundle:
    client: TestClient
    app: object
    db: FakeDb
    sb: FakeSupabase
    clock: FakeClock
    config: Config
    cipher: TokenCipher

    @property
    def ctx(self):
        return self.app.state.ctx

    def origin(self) -> str:
        return self.config.app_origin

    def headers(self, csrf: str | None = None, content_type: str = "application/json"):
        h = {"Origin": self.config.app_origin}
        if csrf:
            h["X-CSRF-Token"] = csrf
        if content_type:
            h["Content-Type"] = content_type
        return h

    def login(self, name: str = "alice") -> str:
        """Full S1 sign-in; returns the CSRF token (cookie held by client)."""
        user_id = self.sb.create_user(name)
        resp = self.client.get(
            "/api/auth/start", headers={"Origin": self.config.app_origin},
            follow_redirects=False,
        )
        assert resp.status_code == 302, resp.text
        params = parse_qs(urlparse(resp.headers["location"]).query)
        challenge = params["code_challenge"][0]
        state = state_from_authorize(resp.headers["location"])
        code = self.sb.seed_code(user_id, challenge)
        resp = self.client.get(
            "/api/auth/callback", params={"code": code, "state": state},
            follow_redirects=False,
        )
        assert resp.status_code == 303, resp.text
        assert "__Host-session" in self.client.cookies
        bootstrap = self.client.get("/api/auth/session")
        assert bootstrap.status_code == 200
        body = bootstrap.json()
        assert body["authenticated"] is True
        return body["csrfToken"]


def make_config(**overrides) -> Config:
    values = dict(
        supabase_url=SUPABASE_URL,
        supabase_anon_key="anon-key",
        supabase_service_role_key="service-key",
        google_client_id="google-client.apps.googleusercontent.com",
        google_client_secret="google-secret",
        bff_database_url="postgresql://bff_private@db.test:5432/postgres",
        session_key_id="v1",
        session_keys={"v1": _key()},
        ip_hash_key=_key(),
        app_origin=APP_ORIGIN,
        port=10000,
        environment="test",
    )
    values.update(overrides)
    return Config(**values)


def _key() -> bytes:
    import base64

    return base64.b64decode(generate_key_b64())


def build_bundle(*, static_dir=None, **overrides) -> Bundle:
    """config overrides: app_origin, limits-free; everything else faked.

    ``static_dir`` (T-053): passed through to ``create_app`` for single-service
    SPA tests (Path to a fake dist, or None to keep API-only behaviour).
    """
    clock = FakeClock()
    db = FakeDb()
    sb = FakeSupabase(clock)
    config = make_config(**overrides)
    cipher = TokenCipher(config.session_keys, config.session_key_id)
    db.profile_status = lambda uid: sb.profiles.get(uid, {}).get("status")

    def _on_delete(uid: str) -> None:
        if uid in sb.profiles:
            sb.profiles[uid]["status"] = "deleting"
            sb.profiles[uid]["updated_at"] = clock.now()

    db.on_account_deletion = _on_delete

    gateway = SupabaseGateway(
        url=config.supabase_url,
        anon_key=config.supabase_anon_key,
        service_key=config.supabase_service_role_key,
        transport=sb.transport,
    )
    app = create_app(config=config, db=db, gateway=gateway, cipher=cipher,
                     clock=clock, static_dir=static_dir)
    client = TestClient(app, base_url=APP_ORIGIN)
    return Bundle(client=client, app=app, db=db, sb=sb, clock=clock, config=config,
                  cipher=cipher)
