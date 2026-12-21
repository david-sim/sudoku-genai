"""Fail-closed config loader tests (T-003, api/lib/config.py).

Every misconfiguration must refuse startup BEFORE the server accepts traffic
(ARCHITECTURE §4/§6, TECHNICAL_SPEC §16.10.5/§16.10.8). Deterministic, offline.
"""

from __future__ import annotations

import pytest

from lib.config import LIMITS, ConfigError, load_config


def test_valid_production_env(valid_env: dict[str, str]) -> None:
    cfg = load_config(valid_env)
    assert cfg.environment == "production"
    assert cfg.app_origin == "https://sudoku-genai.onrender.com"
    assert cfg.session_key_id == "2"
    assert set(cfg.session_keys) == {"1", "2"}          # rotation ring
    assert len(cfg.ip_hash_key) == 32
    # DSN assembled for the least-privilege role with TLS enforced
    assert cfg.bff_database_url.startswith("postgresql://bff_private:")
    assert "db.pijsryregejdyjwbzeym.supabase.co:5432/postgres" in cfg.bff_database_url
    assert "sslmode=require" in cfg.bff_database_url


def test_valid_dev_env_allows_localhost(dev_env: dict[str, str]) -> None:
    cfg = load_config(dev_env)
    assert cfg.app_origin == "http://localhost:5173"


# --- fail closed on missing / placeholder --------------------------------------

@pytest.mark.parametrize(
    "missing",
    [
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
        "SUPABASE_DB_PASSWORD",
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "SESSION_ENCRYPTION_KEY",
        "IP_HASH_KEY",
        "APP_ORIGIN",
    ],
)
def test_missing_required_var_rejects(valid_env: dict[str, str], missing: str) -> None:
    del valid_env[missing]
    with pytest.raises(ConfigError) as exc:
        load_config(valid_env)
    assert missing in str(exc.value)


@pytest.mark.parametrize("var", ["SESSION_ENCRYPTION_KEY", "IP_HASH_KEY"])
def test_placeholder_values_reject(valid_env: dict[str, str], var: str) -> None:
    valid_env[var] = "<base64-encoded-32-byte-key>"      # .env.example style
    with pytest.raises(ConfigError):
        load_config(valid_env)


def test_template_example_file_is_not_valid_config() -> None:
    """A literal copy of .env.example must FAIL the loader (placeholders)."""
    from pathlib import Path
    from lib.config import _looks_placeholder

    example = Path(__file__).resolve().parents[2] / ".env.example"
    pairs = {}
    for line in example.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        pairs[k.strip()] = v.strip()
    for secret in (
        "SESSION_ENCRYPTION_KEY", "IP_HASH_KEY", "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_PASSWORD",
        "GOOGLE_CLIENT_SECRET", "APP_ORIGIN",
    ):
        assert secret in pairs, f".env.example must document {secret}"
        assert _looks_placeholder(pairs[secret]), f"{secret} must ship as placeholder"


# --- key material validation ------------------------------------------------------

def test_short_key_rejected(valid_env: dict[str, str]) -> None:
    import base64
    valid_env["SESSION_ENCRYPTION_KEY"] = base64.b64encode(b"0" * 16).decode()
    with pytest.raises(ConfigError) as exc:
        load_config(valid_env)
    assert "32 bytes" in str(exc.value)


def test_non_base64_key_rejected(valid_env: dict[str, str]) -> None:
    valid_env["SESSION_ENCRYPTION_KEY"] = "no t!!is base64"
    with pytest.raises(ConfigError):
        load_config(valid_env)


def test_bad_key_id_rejected(valid_env: dict[str, str]) -> None:
    valid_env["SESSION_ENCRYPTION_KEY_ID"] = "V1 key with spaces"
    with pytest.raises(ConfigError):
        load_config(valid_env)


def test_old_keys_collision_with_current_rejected(valid_env: dict[str, str]) -> None:
    valid_env["SESSION_ENCRYPTION_KEY_ID"] = "1"
    valid_env["SESSION_ENCRYPTION_OLD_KEYS"] = "1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
    with pytest.raises(ConfigError) as exc:
        load_config(valid_env)
    assert "current kid" in str(exc.value)


# --- URL / policy rules ------------------------------------------------------------

def test_http_origin_rejected_in_production(valid_env: dict[str, str]) -> None:
    valid_env["APP_ORIGIN"] = "http://sudoku-genai.example"
    with pytest.raises(ConfigError):
        load_config(valid_env)


def test_https_required_for_supabase_url(valid_env: dict[str, str]) -> None:
    valid_env["SUPABASE_URL"] = "http://pijsryregejdyjwbzeym.supabase.co"
    with pytest.raises(ConfigError):
        load_config(valid_env)


def test_explicit_dsn_needs_sslmode_in_production(valid_env: dict[str, str]) -> None:
    del valid_env["SUPABASE_DB_PASSWORD"]
    valid_env["BFF_DATABASE_URL"] = (
        "postgresql://bff_private:pw@db.example:5432/postgres"
    )
    with pytest.raises(ConfigError) as exc:
        load_config(valid_env)
    assert "sslmode" in str(exc.value)


def test_explicit_dsn_with_sslmode_ok(valid_env: dict[str, str]) -> None:
    del valid_env["SUPABASE_DB_PASSWORD"]
    valid_env["BFF_DATABASE_URL"] = (
        "postgresql://bff_private:pw@db.example:5432/postgres?sslmode=require"
    )
    cfg = load_config(valid_env)
    assert cfg.bff_database_url.endswith("sslmode=require")


def test_invalid_port_rejected(valid_env: dict[str, str]) -> None:
    valid_env["PORT"] = "70000"
    with pytest.raises(ConfigError):
        load_config(valid_env)


# --- secret hygiene -------------------------------------------------------------------

def test_repr_and_summary_redact_secrets(valid_env: dict[str, str]) -> None:
    cfg = load_config(valid_env)
    rendered = repr(cfg) + cfg.redacted_summary()
    for secret in (
        valid_env["SESSION_ENCRYPTION_KEY"],
        valid_env["SUPABASE_DB_PASSWORD"],
        valid_env["GOOGLE_CLIENT_SECRET"],
        valid_env["IP_HASH_KEY"],
        "str0ng-out-of-band-password",
    ):
        assert secret not in rendered


def test_error_messages_never_echo_values(valid_env: dict[str, str]) -> None:
    valid_env["SESSION_ENCRYPTION_KEY"] = "definitely-broken-key-value"
    with pytest.raises(ConfigError) as exc:
        load_config(valid_env)
    assert "definitely-broken-key-value" not in str(exc.value)


# --- §16.10.8 limits mirrored -----------------------------------------------------------


def test_platform_limits_constants() -> None:
    assert LIMITS.MAX_ACTIVE_SESSIONS == 20
    assert LIMITS.MAX_COMPLETED_SESSIONS == 100
    assert LIMITS.MAX_PAYLOAD_BYTES == 65_536
    assert LIMITS.MAX_CLIENT_MOVES == 4_000
    assert LIMITS.MAX_SERVER_MOVES == 5_000
    # §16.10.8 exact approved defaults
    assert LIMITS.SESSION_IDLE_TTL_SECONDS == 1_209_600 == 14 * 24 * 3600
    assert LIMITS.SESSION_ABSOLUTE_TTL_SECONDS == 2_592_000 == 30 * 24 * 3600
    assert LIMITS.SESSION_ABSOLUTE_TTL_SECONDS > LIMITS.SESSION_IDLE_TTL_SECONDS
    assert LIMITS.SESSION_SLIDE_MIN_INTERVAL_SECONDS == 600  # extend ≤1x/10 min
    assert LIMITS.AUTH_REFRESH_SLACK_SECONDS == 60  # strict "<": refresh at <60 s left
    assert LIMITS.RATE_WRITES_PER_MINUTE_PER_USER == 60
    assert LIMITS.RATE_READS_PER_MINUTE_PER_USER == 300
    assert LIMITS.RATE_SESSION_BOOTSTRAP_PER_MINUTE_PER_IP == 120
    assert LIMITS.RATE_AUTH_START_PER_10MIN_PER_IP == 20
    assert LIMITS.RATE_AUTH_CALLBACK_PER_10MIN_PER_IP == 10
    assert LIMITS.RATE_AUTH_WINDOW_SECONDS == 600
    assert LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS == 705 * 24 * 3600
    assert 23 * 30 * 24 * 3600 < LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS <= 24 * 30 * 24 * 3600
    assert LIMITS.OAUTH_STATE_TTL_SECONDS == 600
    assert LIMITS.IDEMPOTENCY_TTL_SECONDS == 72 * 3600
    assert LIMITS.REAUTH_INTENTS == {"export", "delete"}


def test_no_stale_limit_constants() -> None:
    """C4: the pre-correction constants (30/min IP, 120/min account, single
    30-day rolling TTL, 300 s refresh slack) must not silently come back."""
    for gone in ("SESSION_TTL_SECONDS", "RATE_LIMIT_IP_PER_MINUTE",
                 "RATE_LIMIT_ACCOUNT_PER_MINUTE"):
        assert not hasattr(LIMITS, gone), gone
