"""Shared fixtures for T-003 Python tests (deterministic, no network/DB)."""

from __future__ import annotations

import base64
import hashlib
import sys
from pathlib import Path

import pytest

API_DIR = Path(__file__).resolve().parents[1]          # <repo>/api
REPO_ROOT = API_DIR.parent
if str(API_DIR) not in sys.path:                        # import `lib.*`, `app.*`, `rules.*`
    sys.path.insert(0, str(API_DIR))
if str(API_DIR / "tests") not in sys.path:              # import `support.*`
    sys.path.insert(0, str(API_DIR / "tests"))


@pytest.fixture()
def bundle():
    """Fresh BFF TestClient + fakes for every T-005 test (T-005 owns this)."""
    from support.app_factory import build_bundle

    return build_bundle()


def _key_b64(seed: int) -> str:
    """Deterministic valid 32-byte key (test-only; real keys use CSPRNG)."""
    return base64.b64encode(hashlib.sha256(str(seed).encode()).digest()).decode()


@pytest.fixture()
def valid_env() -> dict[str, str]:
    """A complete, production-valid environment mapping."""
    return {
        "APP_ENV": "production",
        "APP_ORIGIN": "https://sudoku-genai.onrender.com",
        "SUPABASE_URL": "https://pijsryregejdyjwbzeym.supabase.co",
        "SUPABASE_ANON_KEY": "sb_publishable_test-value-not-a-real-key",  # dummy
        "SUPABASE_SERVICE_ROLE_KEY": "sb_secret_test-value-not-a-real-key",  # dummy
        "SUPABASE_DB_PASSWORD": "str0ng-out-of-band-password",
        "BFF_DB_HOST": "db.pijsryregejdyjwbzeym.supabase.co",
        "GOOGLE_CLIENT_ID": "1234567890-abcdef.apps.googleusercontent.com",
        "GOOGLE_CLIENT_SECRET": "GOCSPX-test-secret",  # dummy
        "SESSION_ENCRYPTION_KEY": _key_b64(1),
        "SESSION_ENCRYPTION_KEY_ID": "2",
        "SESSION_ENCRYPTION_OLD_KEYS": f"1:{_key_b64(0)}",
        "IP_HASH_KEY": _key_b64(7),
    }


@pytest.fixture()
def dev_env(valid_env: dict[str, str]) -> dict[str, str]:
    env = dict(valid_env)
    env["APP_ENV"] = "development"
    env["APP_ORIGIN"] = "http://localhost:5173"
    return env
