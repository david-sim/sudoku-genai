"""sudoku-genai BFF — fail-closed environment configuration loader (T-003).

The single entry point for reading deployment configuration (docs/ARCHITECTURE.md
§4/§6, TECHNICAL_SPEC.md §16.10.5 and §16.10.8). T-010's app factory must call
:func:`load_config` exactly once at startup; because every failure raises
:class:`ConfigError` *before* the server accepts traffic, the BFF can never run
half-configured (e.g. with session tokens going to the DB unencrypted).

Rules encoded here:

* All REQUIRED vars must be present, non-empty, and not example placeholders
  (see ``.env.example``).
* ``SESSION_ENCRYPTION_KEY`` must decode from base64 to exactly 32 bytes and
  have a valid ``SESSION_ENCRYPTION_KEY_ID``; ``SESSION_ENCRYPTION_OLD_KEYS``
  (``kid:b64[,kid:b64...]``) supports the rotation window.
* ``IP_HASH_KEY`` must decode from base64 to exactly 32 bytes (HMAC-SHA256).
* ``SUPABASE_URL`` / ``APP_ORIGIN`` must be https in production (http only for
  localhost dev).
* The direct Postgres DSN for the BFF is assembled with ``sslmode=require``
  whenever the component vars are used.
* ADR-11 pooler fallback (T-056, §6.4 deviation): Supavisor rejects custom-role
  tenant logins, so the DSN authenticates as ``BFF_DB_USER`` (the pooler-
  recognised ``postgres.<ref>`` account) while ``BFF_DB_ROLE`` (default
  ``bff_private``) names the least-privilege role that :mod:`app.db`
  immediately ``SET ROLE``s to on every pooled connection (never ``RESET
  ROLE``). The login user and the assumed role are separate settings.
* Secrets never appear in :attr:`Config.__repr__` output or error messages.
"""

from __future__ import annotations

import base64
import os
import re
from dataclasses import dataclass, field
from urllib.parse import parse_qs, quote, urlparse

# ---------------------------------------------------------------------------
# §16.10.8 "Exact approved parameter defaults" — these constants ARE the
# approved values (D-022 item 6); change only by a recorded approval. The
# session/game payload-and-cap subset is additionally mirrored in SQL triggers
# and CHECKs (supabase/migrations).
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Limits:
    MAX_ACTIVE_SESSIONS = 20          # saved_sessions per owner (RPC + trigger cap)
    MAX_COMPLETED_SESSIONS = 100      # completed_games per owner (pruned FIFO)
    MAX_PAYLOAD_BYTES = 65_536        # request body cap, hard, before parse
    MAX_CLIENT_MOVES = 4_000          # client autosave guidance bound
    MAX_SERVER_MOVES = 5_000          # ≤ 5,000 move entries per payload (DB bound)
    MAX_HISTORY_ENTRIES = 5_000
    # BFF session lifetimes (§16.10.8 rows 1–3): idle expiry 14 days, SLIDING,
    # extended at most once per 10 minutes; absolute expiry 30 days from
    # sign-in, NEVER extended.
    SESSION_IDLE_TTL_SECONDS = 14 * 24 * 3600         # 1,209,600 s
    SESSION_ABSOLUTE_TTL_SECONDS = 30 * 24 * 3600     # 2,592,000 s
    SESSION_SLIDE_MIN_INTERVAL_SECONDS = 10 * 60      # ≤1 sliding extend / 10 min
    # Supabase access-token refresh trigger (§16.10.8 "Access token refresh"):
    # refresh when expired or with < 60 s remaining — consumers must compare
    # STRICTLY: `expires_in_remaining < AUTH_REFRESH_SLACK_SECONDS`.
    AUTH_REFRESH_SLACK_SECONDS = 60
    OAUTH_STATE_TTL_SECONDS = 600                     # 10 min, DB CHECK
    IDEMPOTENCY_TTL_SECONDS = 72 * 3600               # 72 h, DB CHECK
    ACCOUNT_INACTIVITY_PURGE_SECONDS = 705 * 24 * 3600   # 23 months + 15 days
    RETENTION_DAYS = 30                             # explicit purge SLA target
    # Rate buckets (§16.10.3.4 / §16.10.8 "Rate limits"), Postgres-backed
    # app_private.rate_limits; keys = user id / IP hash; 429 + Retry-After.
    RATE_WRITES_PER_MINUTE_PER_USER = 60            # authenticated writes / user
    RATE_READS_PER_MINUTE_PER_USER = 300            # GET /api/v1/* / user
    RATE_SESSION_BOOTSTRAP_PER_MINUTE_PER_IP = 120  # GET /api/auth/session / IP hash
    RATE_AUTH_START_PER_10MIN_PER_IP = 20           # GET /api/auth/start / IP hash
    RATE_AUTH_CALLBACK_PER_10MIN_PER_IP = 10        # GET /api/auth/callback / IP hash
    RATE_AUTH_WINDOW_SECONDS = 10 * 60              # window for the /10-min buckets
    REAUTH_INTENTS = frozenset({"export", "delete"})


LIMITS = Limits()

# ---------------------------------------------------------------------------
# validation helpers
# ---------------------------------------------------------------------------

_KEY_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
# ADR-11 (T-056): the role assumed via SET ROLE on every pooled connection.
# Must be a plain PostgreSQL identifier: letters/digits/_/$, first character a
# letter or underscore. db.py embeds it (quoted) in `SET ROLE`, so anything
# else must fail closed at load time.
DEFAULT_BFF_DB_ROLE = "bff_private"
PG_ROLE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_$]*$")
_PLACEHOLDER_MARKERS = (
    "replace-me", "replace_me", "replace-me-", "changeme", "change-me",
    "your-", "your_", "xxxx", "todo", "fixme", "dummy",
)


class ConfigError(Exception):
    """Configuration invalid/missing. Message lists problems, never values."""


def _looks_placeholder(value: str) -> bool:
    lowered = value.strip().lower()
    if not lowered:
        return True
    if lowered.startswith("<") and lowered.endswith(">"):
        return True  # .env.example style <PLACEHOLDER>
    return any(marker in lowered for marker in _PLACEHOLDER_MARKERS)


def _require(env: dict[str, str], name: str, problems: list[str]) -> str | None:
    value = (env.get(name) or "").strip()
    if not value:
        problems.append(f"{name}: missing or empty")
        return None
    if _looks_placeholder(value):
        problems.append(f"{name}: placeholder value detected — set a real secret")
        return None
    return value


def _require_b64_32(
    env: dict[str, str], name: str, problems: list[str]
) -> bytes | None:
    value = _require(env, name, problems)
    if value is None:
        return None
    try:
        raw = base64.b64decode(value, validate=True)
    except Exception:
        problems.append(f"{name}: not valid base64")
        return None
    if len(raw) != 32:
        problems.append(f"{name}: must decode to exactly 32 bytes")
        return None
    return raw


def _require_https_url(
    env: dict[str, str], name: str, problems: list[str], *, production: bool
) -> str | None:
    value = _require(env, name, problems)
    if value is None:
        return None
    parsed = urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        problems.append(f"{name}: not an absolute http(s) URL")
        return None
    if parsed.scheme != "https":
        localhost = parsed.hostname in ("localhost", "127.0.0.1", "::1")
        if production or not localhost:
            problems.append(f"{name}: must be https (http allowed only for localhost dev)")
            return None
    if parsed.path not in ("", "/"):
        problems.append(f"{name}: must not carry a path")
        return None
    return value.rstrip("/")


# ---------------------------------------------------------------------------
# config object
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Config:
    # supabase (REST) + auth providers
    supabase_url: str
    supabase_anon_key: str = field(repr=False)
    supabase_service_role_key: str = field(repr=False)
    google_client_id: str
    google_client_secret: str = field(repr=False)
    # direct DB identity: login user lives in the assembled DSN (BFF_DB_USER),
    # the least-privilege role assumed on every pooled connection (ADR-11).
    bff_database_url: str = field(repr=False)
    # crypto
    session_key_id: str = ""
    session_keys: dict[str, bytes] = field(default_factory=dict, repr=False)
    ip_hash_key: bytes = field(default=None, repr=False)  # type: ignore[assignment]
    # app
    app_origin: str = ""
    port: int = 10000
    environment: str = "development"
    # role name is configuration, not secret material, but it stays out of the
    # custom __repr__ below (belt-and-braces for any future repr changes).
    bff_db_role: str = DEFAULT_BFF_DB_ROLE

    def __repr__(self) -> str:  # secrets never appear in repr/logs
        return (
            f"Config(environment={self.environment!r}, port={self.port}, "
            f"app_origin={self.app_origin!r}, supabase_url={self.supabase_url!r}, "
            f"google_client_id={self.google_client_id!r}, "
            f"session_key_id={self.session_key_id!r}, "
            f"key_ring={sorted(self.session_keys)!r}, secrets=redacted)"
        )

    @property
    def cipher_key_ids(self) -> list[str]:
        return sorted(self.session_keys)

    def redacted_summary(self) -> str:
        """Safe one-liner for startup logs — never contains secrets."""
        return (
            f"env={self.environment} port={self.port} origin={self.app_origin} "
            f"supabase_host={urlparse(self.supabase_url).netloc} "
            f"encryption_keys={self.cipher_key_ids} current={self.session_key_id} "
            f"db=sslmode=require/{self.bff_db_role}"
        )


def _split_host_from_supabase_url(supabase_url: str) -> str:
    """https://<ref>.supabase.co -> db.<ref>.supabase.co (Supabase convention)."""
    host = urlparse(supabase_url).hostname or ""
    if host.endswith(".supabase.co"):
        return "db." + host
    return host  # self-hosted / custom domain: DB host == API host


def _parse_old_keys(raw: str, problems: list[str]) -> dict[str, bytes]:
    keys: dict[str, bytes] = {}
    if not raw.strip():
        return keys
    for pair in raw.split(","):
        pair = pair.strip()
        if not pair:
            continue
        if ":" not in pair:
            problems.append("SESSION_ENCRYPTION_OLD_KEYS: entries must be kid:base64")
            continue
        kid, _, value = pair.partition(":")
        kid = kid.strip()
        if not _KEY_ID_RE.match(kid):
            problems.append(f"SESSION_ENCRYPTION_OLD_KEYS: invalid kid {kid!r}")
            continue
        try:
            material = base64.b64decode(value.strip(), validate=True)
        except Exception:
            problems.append(f"SESSION_ENCRYPTION_OLD_KEYS: kid {kid!r} not valid base64")
            continue
        if len(material) != 32:
            problems.append(
                f"SESSION_ENCRYPTION_OLD_KEYS: kid {kid!r} must decode to 32 bytes"
            )
            continue
        keys[kid] = material
    return keys


def load_config(env: dict[str, str] | None = None) -> Config:
    """Build :class:`Config` from an environment mapping (default os.environ).

    Raises :class:`ConfigError` listing EVERY problem found (values redacted).
    """
    if env is None:
        env = dict(os.environ)

    problems: list[str] = []

    environment = (env.get("APP_ENV") or "development").strip().lower()
    if environment not in ("development", "test", "production"):
        problems.append(f"APP_ENV: must be development|test|production (got {environment!r})")
        environment = "development"
    production = environment == "production"

    supabase_url = _require_https_url(env, "SUPABASE_URL", problems, production=production)
    anon_key = _require(env, "SUPABASE_ANON_KEY", problems)
    service_role_key = _require(env, "SUPABASE_SERVICE_ROLE_KEY", problems)
    google_client_id = _require(env, "GOOGLE_CLIENT_ID", problems)
    google_client_secret = _require(env, "GOOGLE_CLIENT_SECRET", problems)
    app_origin = _require_https_url(env, "APP_ORIGIN", problems, production=production)

    current_kid = (env.get("SESSION_ENCRYPTION_KEY_ID") or "v1").strip()
    if not _KEY_ID_RE.match(current_kid):
        problems.append("SESSION_ENCRYPTION_KEY_ID: must match ^[a-z0-9][a-z0-9._-]{0,63}$")

    session_keys: dict[str, bytes] = {}
    current_material = _require_b64_32(env, "SESSION_ENCRYPTION_KEY", problems)
    if current_material is not None and _KEY_ID_RE.match(current_kid):
        session_keys[current_kid] = current_material

    old_keys = _parse_old_keys(
        "" if _looks_placeholder(env.get("SESSION_ENCRYPTION_OLD_KEYS", ""))
        else env.get("SESSION_ENCRYPTION_OLD_KEYS", ""),
        problems,
    )
    if current_kid in old_keys:
        problems.append("SESSION_ENCRYPTION_OLD_KEYS: must not redefine the current kid")
    else:
        session_keys.update(old_keys)

    ip_hash_key = _require_b64_32(env, "IP_HASH_KEY", problems)

    # --- direct DB DSN + SET ROLE (ADR-11 fallback, T-056) --------------------
    bff_db_role = (env.get("BFF_DB_ROLE") or "").strip() or DEFAULT_BFF_DB_ROLE
    if not PG_ROLE_RE.match(bff_db_role):
        problems.append(
            "BFF_DB_ROLE: must be a non-empty PostgreSQL identifier "
            "(letters/digits/_/$, not starting with a digit or $)"
        )
    bff_database_url: str | None = None
    explicit_dsn = (env.get("BFF_DATABASE_URL") or "").strip()
    db_password = (env.get("SUPABASE_DB_PASSWORD") or "").strip()
    if explicit_dsn and not _looks_placeholder(explicit_dsn):
        parsed = urlparse(explicit_dsn)
        sslmode = (parse_qs(parsed.query).get("sslmode") or [""])[0]
        if parsed.scheme not in ("postgres", "postgresql"):
            problems.append("BFF_DATABASE_URL: scheme must be postgresql")
        elif production and sslmode not in ("require", "verify-ca", "verify-full"):
            problems.append("BFF_DATABASE_URL: production requires sslmode=require (or stronger)")
        else:
            bff_database_url = explicit_dsn
    elif db_password and not _looks_placeholder(db_password):
        if supabase_url is None:
            problems.append("SUPABASE_URL required to assemble BFF_DATABASE_URL")
        else:
            # Login identity = BFF_DB_USER (render.yaml sets the pooler account
            # `postgres.<ref>`; the bff_private default remains for direct
            # self-hosted dev). The assumed role is BFF_DB_ROLE — separate.
            db_user = (env.get("BFF_DB_USER") or "bff_private").strip()
            db_name = (env.get("BFF_DB_NAME") or "postgres").strip()
            db_host = (env.get("BFF_DB_HOST") or "").strip() or _split_host_from_supabase_url(supabase_url)
            db_port = (env.get("BFF_DB_PORT") or "5432").strip()
            bff_database_url = (
                f"postgresql://{quote(db_user)}:{quote(db_password)}"
                f"@{db_host}:{db_port}/{quote(db_name)}?sslmode=require"
            )
    else:
        problems.append(
            "BFF_DATABASE_URL or SUPABASE_DB_PASSWORD: one is required "
            "(direct-Postgres DSN: login BFF_DB_USER + SET ROLE BFF_DB_ROLE)"
        )

    port_raw = (env.get("PORT") or "10000").strip()
    try:
        port = int(port_raw)
        if not 1 <= port <= 65535:
            raise ValueError
    except ValueError:
        problems.append("PORT: must be an integer 1..65535")
        port = 10000

    if problems:
        raise ConfigError(
            "BFF configuration invalid (fail-closed, refusing to start):\n  - "
            + "\n  - ".join(problems)
        )

    assert None not in (
        supabase_url, anon_key, service_role_key, google_client_id,
        google_client_secret, app_origin, bff_database_url, ip_hash_key,
    )  # problems empty ⇒ every required value resolved
    return Config(
        supabase_url=supabase_url,
        supabase_anon_key=anon_key,
        supabase_service_role_key=service_role_key,
        google_client_id=google_client_id,
        google_client_secret=google_client_secret,
        bff_database_url=bff_database_url,
        session_key_id=current_kid,
        session_keys=session_keys,
        ip_hash_key=ip_hash_key,
        app_origin=app_origin,
        port=port,
        environment=environment,
        bff_db_role=bff_db_role,
    )
