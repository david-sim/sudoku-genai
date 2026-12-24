"""Static contract tests for T-003 deliverables (SQL / render.yaml / .env.example).

These run with NO database, NO Docker and NO external services: they assert the
security-critical invariants that the migrations and deployment descriptors must
keep (RLS force-enabled, role attributes, SECURITY (IN)DEFINER placement,
payload/cap constants, no tombstones, no secret material, single-service
blueprint topology since T-053). Behavioural proof lives in supabase/tests/
(pgTAP + local integration runner).
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = REPO_ROOT / "supabase" / "migrations"
TESTS_DB = REPO_ROOT / "supabase" / "tests" / "database"

PUBLIC_TABLES = ["profiles", "saved_sessions", "completed_games", "progress"]


@pytest.fixture(scope="module")
def migration_files() -> dict[str, str]:
    files = sorted(MIGRATIONS.glob("*.sql"))
    assert [f.name for f in files] == [
        "20261221120000_schema_v2_public.sql",
        "20261221120100_app_private.sql",
        "20261221120200_bff_private_role.sql",
        "20261221120300_rpc_invoker.sql",
    ], "migration set/order changed — update T-003 contract tests deliberately"
    return {f.name: f.read_text(encoding="utf-8") for f in files}


@pytest.fixture(scope="module")
def all_sql(migration_files: dict[str, str]) -> str:
    parts = list(migration_files.values())
    parts += [p.read_text(encoding="utf-8") for p in sorted(TESTS_DB.glob("*.sql"))]
    parts.append((REPO_ROOT / "supabase" / "rollback" / "0001_revert_all.sql").read_text())
    return "\n".join(parts)


# --- RLS ---------------------------------------------------------------------------


def test_all_public_tables_rls(migration_files: dict[str, str]) -> None:
    pub = re.sub(r"\s+", " ",
                 migration_files["20261221120000_schema_v2_public.sql"].lower())
    for table in PUBLIC_TABLES:
        assert f"alter table public.{table} enable row level security" in pub, table
        assert f"alter table public.{table} force row level security" in pub, table


def test_anon_has_no_function_grants(migration_files: dict[str, str]) -> None:
    for name, sql in migration_files.items():
        for line in sql.splitlines():
            low = line.strip().lower()
            if low.startswith("grant") and " on function " in low:
                assert " to anon" not in low and " to public" not in low, (name, line)


def test_no_anon_table_grants(migration_files: dict[str, str]) -> None:
    pub = migration_files["20261221120000_schema_v2_public.sql"]
    for line in pub.splitlines():
        low = line.strip().lower()
        if low.startswith("grant") and " on table " in low:
            assert " to anon" not in low, line


# --- role boundary (§16.10.4, A-13 as merged by T-046) ------------------------


def test_bff_private_role_attributes(migration_files: dict[str, str]) -> None:
    """A-13 (T-046): bff_private IS the BFF's direct-connection role, so it is
    created `login` with `password null` (secret set out-of-band); the
    least-privilege attributes and the role-level search_path pin stand."""
    role = migration_files["20261221120200_bff_private_role.sql"].lower()
    assert "login" in role
    assert "password null" in role
    assert "nosuperuser" in role
    assert "nobypassrls" in role
    assert "noreplication" in role
    assert "nocreatedb" in role
    assert "nocreaterole" in role
    assert "alter role bff_private set search_path = ''" in role
    # password NEVER embedded
    assert not re.search(r"identified by|password\s+'", role), "role password in repo"


def code_only(text: str) -> str:
    """Strip ``--`` line comments so counts reflect executable SQL only."""
    return "\n".join(line.split("--")[0] for line in text.splitlines()).lower()


def test_definer_helpers_are_exactly_two(migration_files: dict[str, str]) -> None:
    """ADR-10/A-13 (T-042/T-046): the defowner role and ownership transfer are
    gone (Supabase 42501); both helpers stay SECURITY DEFINER owned by
    `postgres`, with the search_path pin moved INTO the bodies
    (set_config('search_path','',true)) — EXECUTE only to bff_private."""
    role = code_only(migration_files["20261221120200_bff_private_role.sql"])
    assert role.count("security definer") == 2
    assert "app_private.get_profile_status" in role
    assert "app_private.begin_account_deletion" in role
    # role-level pin stands (one) + body-level pins replace the two function
    # attributes (ADR-10): set_config('search_path', '', true) exactly twice.
    assert "alter role bff_private set search_path = ''" in role
    assert role.count("set_config('search_path', '', true)") == 2
    # A-13: no ownership transfer, no dedicated defowner role anywhere.
    assert "owner to" not in role, "A-13 removed ownership transfer"
    assert "app_private_defowner" not in role, "defowner role was removed (A-13)"


def test_rpc_functions_are_invoker_pinned(migration_files: dict[str, str]) -> None:
    code = code_only(migration_files["20261221120300_rpc_invoker.sql"])
    assert "security definer" not in code
    blocks = re.split(r"create or replace function", code)
    app_fns = [b for b in blocks[1:] if b.lstrip().startswith("public.app_")]
    assert len(app_fns) == 5, [b.split("(")[0].strip() for b in app_fns]
    for block in app_fns:
        # definition clause = up to the start of the function body
        head = block.split("$fn$")[0].split("$$")[0]
        assert "security invoker" in head, block.split("(")[0]
        assert "set search_path = ''" in head, block.split("(")[0]
    for fn in (
        "app_create_or_update_session",
        "app_complete_session",
        "app_delete_session",
        "app_update_display_name",
        "app_touch_activity",
    ):
        assert f"public.{fn}" in code, fn


def test_rpc_owner_never_a_parameter(migration_files: dict[str, str]) -> None:
    """Owner identity must come from auth.uid() inside the function only."""
    rpc = migration_files["20261221120300_rpc_invoker.sql"]
    sigs = re.findall(r"create or replace function public\.app_[a-z_]+\((.*?)\)\s*\n\s*returns",
                      rpc, re.S | re.I)
    for sig in sigs:
        assert "p_owner" not in sig and "owner_id uuid" not in sig.lower()
    assert "v_owner      uuid := auth.uid();" in rpc or "v_owner uuid := auth.uid();" in rpc


# --- encoded caps (REQ-050/055/056/084/091, §16.10.8) --------------------------------


def test_caps_and_bounds_present(migration_files: dict[str, str]) -> None:
    pub = migration_files["20261221120000_schema_v2_public.sql"]
    rpc = migration_files["20261221120300_rpc_invoker.sql"]
    private = migration_files["20261221120100_app_private.sql"]
    joined = pub + rpc

    assert "65536" in pub and "65536" in rpc          # payload cap, both layers
    assert ">= 20" in joined                          # 20 active sessions
    assert re.search(r"count\(\*\).*100", pub, re.S)  # 100 completed prune
    assert "<= 5000" in pub                           # server-side moves bound
    assert "interval '72 hours'" in private           # idempotency TTL
    assert "interval '10 minutes'" in private         # oauth state TTL
    assert "size in (4, 6, 9, 12)" in pub
    assert "anti_knight" in pub and "variant_version" in pub


def test_sqlstate_contract(migration_files: dict[str, str]) -> None:
    joined = "\n".join(migration_files.values())
    for code, label in {
        "42501": "AUTH_REQUIRED",
        "45001": "SESSION_LIMIT",
        "45002": "VERSION_CONFLICT",
        "45003": "VALIDATION_FAILED",
        "45004": "NOT_FOUND",
        "45005": "IDEMPOTENCY_CONFLICT",
        "45006": "UNSUPPORTED_SCHEMA_VERSION",
        "45007": "PAYLOAD_TOO_LARGE",
        "45008": "UNSUPPORTED_VARIANT",
    }.items():
        assert code in joined, code
        assert label in joined, label


# --- retention / no tombstones / no PITR claims (REQ-081, §16.10.6) ------------------


def test_no_tombstone_tables_or_backup_promises(migration_files: dict[str, str]) -> None:
    joined = "\n".join(migration_files.values()).lower()
    code = code_only(joined)
    assert not re.search(r"create table[^;]*tombstone", code)
    assert not re.search(r"create table[^;]*deleted_(at|marker|record)", code)
    assert "alter system" not in code                  # no server-level retention knobs
    assert "restore point" not in code
    # deletion is hard: on delete cascade present, status gate present
    assert "on delete cascade" in code
    assert "'deleting'" in code


def test_inactivity_anchor_present(migration_files: dict[str, str]) -> None:
    pub = migration_files["20261221120000_schema_v2_public.sql"]
    assert "last_active_at" in pub
    assert "23 months" in pub and "24" in pub               # 23m15d start, ≤24m bound


# --- app_private isolation -------------------------------------------------------------


def test_app_private_schema_locked(migration_files: dict[str, str]) -> None:
    private = migration_files["20261221120100_app_private.sql"].lower()
    assert "revoke all on schema app_private from public, anon, authenticated, service_role" in private
    assert "alter default privileges in schema app_private revoke" in private


# --- secret material scan -----------------------------------------------------------------

SECRET_PATTERNS = [
    re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.eyJ"),             # JWTs (real keys are JWTs)
    re.compile(r"sb_secret_[A-Za-z0-9]{8,}"),              # Supabase secret keys
    re.compile(r"sb_publishable_[A-Za-z0-9]{16,}"),        # Supabase publishable keys
    re.compile(r"AIza[0-9A-Za-z_-]{30,}"),                  # Google API keys
    re.compile(r"GOCSPX-[0-9A-Za-z_-]{10,}"),               # Google OAuth client secrets
    re.compile(r"postgres(ql)?://[^:\s]+:(?!\*)[^$<@\s][^@\s]*@", re.I),  # DSN with real password
]


def test_no_secret_material_in_repo_deliverables() -> None:
    targets: list[Path] = []
    targets += list(MIGRATIONS.glob("*.sql"))
    targets += (REPO_ROOT / "supabase" / "tests").rglob("*.sql")
    targets += list((REPO_ROOT / "supabase" / "rollback").glob("*.sql"))
    targets.append(REPO_ROOT / "render.yaml")
    targets.append(REPO_ROOT / ".env.example")
    targets += (REPO_ROOT / "api" / "lib").glob("*.py")
    targets.append(REPO_ROOT / "api" / "requirements.txt")
    for path in targets:
        text = path.read_text(encoding="utf-8")
        for pattern in SECRET_PATTERNS:
            assert not pattern.search(text), f"{path.name}: pattern {pattern.pattern}"


# --- .env.example -------------------------------------------------------------------------


def test_env_example_documents_every_required_var() -> None:
    text = (REPO_ROOT / ".env.example").read_text(encoding="utf-8")
    documented = set(re.findall(r"^#?\s*([A-Z][A-Z0-9_]+)=", text, re.M))
    for var in (
        "APP_ORIGIN", "SUPABASE_URL", "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_PASSWORD",
        "BFF_DB_HOST", "BFF_DB_PORT", "BFF_DB_NAME", "BFF_DB_USER",
        "BFF_DB_ROLE",
        "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
        "SESSION_ENCRYPTION_KEY", "SESSION_ENCRYPTION_KEY_ID",
        "SESSION_ENCRYPTION_OLD_KEYS", "IP_HASH_KEY", "SUPABASE_PROJECT_REF",
    ):
        assert var in documented, var
    # loader var-name parity: config.py must read the same names
    cfg_src = (REPO_ROOT / "api" / "lib" / "config.py").read_text(encoding="utf-8")
    for var in ("BFF_DB_HOST", "BFF_DB_PORT", "BFF_DB_USER", "BFF_DB_NAME",
                "BFF_DB_ROLE",
                "SESSION_ENCRYPTION_OLD_KEYS", "IP_HASH_KEY"):
        assert var in cfg_src, var


# --- render.yaml ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def render_raw() -> str:
    return (REPO_ROOT / "render.yaml").read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def render(render_raw: str) -> dict:
    return yaml.safe_load(render_raw)


def test_render_single_service_topology(render: dict) -> None:
    """T-053: exactly ONE web service; the static site, rewrite routes and CDN
    header rules are removed (SA-13), and the SA-11-deferred cron jobs are
    absent from the blueprint."""
    services = render["services"]
    assert [s["name"] for s in services] == ["sudoku-genai-api"]
    api = services[0]
    assert api["type"] == "web" and api["runtime"] == "python"
    assert api["region"] == "frankfurt" and api["plan"] == "free"
    assert not [s for s in services if s.get("runtime") == "static"]
    assert not [s for s in services if s.get("type") == "cron"]
    assert "rootDir" not in api          # repo root: npm build + api/ install
    for removed in ("routes", "headers", "staticPublishPath"):
        assert removed not in api, removed
    assert render.get("databases") == []  # no Render Postgres (Option C)


def test_render_no_rewrite_routes_fallback_is_app_level(render: dict) -> None:
    """SA-13: the rewrite proxy is gone; the same-origin invariant now lives
    inside the app (api/app/static.py mount + main.py 404 handler), which the
    blueprint must not duplicate."""
    for svc in render["services"]:
        assert "routes" not in svc, svc["name"]
    assert (REPO_ROOT / "api" / "app" / "static.py").is_file()
    main_src = (REPO_ROOT / "api" / "app" / "main.py").read_text(encoding="utf-8")
    assert "resolve_dist_dir" in main_src and "mount_spa" in main_src
    api = render["services"][0]
    env = {e["key"]: e.get("value") for e in api["envVars"]}
    # one origin serves SPA + /api: APP_ORIGIN IS this service's deployed host
    assert env["APP_ORIGIN"] == "https://sudoku-genai.onrender.com"
    assert api["startCommand"] == (
        "uvicorn app.main:app --app-dir api --host 0.0.0.0 --port ${PORT}"
    )
    assert api["buildCommand"] == (
        "npm ci && npm run build && cd api && python -m pip install "
        "--require-hashes -r requirements.lock"
    )


def test_render_single_service_fallback_documented(render_raw: str) -> None:
    assert "SINGLE-SERVICE" in render_raw.upper()
    assert "16.10.2" in render_raw


def test_render_secrets_sync_false(render: dict) -> None:
    api = next(s for s in render["services"] if s["name"] == "sudoku-genai-api")
    env = {e["key"]: e for e in api["envVars"]}
    secret_keys = {
        "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_PASSWORD",
        "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SESSION_ENCRYPTION_KEY",
        "IP_HASH_KEY",
    }
    non_secret_keys = {
        "APP_ENV", "APP_ORIGIN", "SUPABASE_URL", "SUPABASE_PROJECT_REF",
        "SESSION_ENCRYPTION_KEY_ID", "BFF_DB_HOST", "BFF_DB_PORT",
        "BFF_DB_NAME", "BFF_DB_USER", "BFF_DB_ROLE", "PYTHON_VERSION",
    }
    assert set(env) == secret_keys | non_secret_keys  # no silent env drift
    for key in secret_keys:
        assert key in env, key
        assert env[key].get("sync") is False, f"{key} must be prompted, not stored"
        assert "value" not in env[key]
    for key, entry in env.items():
        if "value" in entry:
            assert not entry.get("sync"), f"{key}: sync only applies to secrets"
            assert key not in secret_keys


def test_render_header_policy_is_app_owned(render: dict) -> None:
    """Single service (T-053): no CDN header rules exist anymore — api_guard
    applies §6.5 + the cache classes in-app. The cache-class VALUES are
    pinned via the new app.security constants here; per-response behaviour is
    pinned in test_spa_serving.py cases 1/2/5."""
    for svc in render["services"]:
        assert "headers" not in svc, svc["name"]
    from app.security import SPA_ASSET_CACHE_CONTROL, SPA_DOC_CACHE_CONTROL
    assert SPA_DOC_CACHE_CONTROL == "no-cache"          # ex /index.html rule
    assert SPA_ASSET_CACHE_CONTROL == (                 # ex /assets/* rule
        "public, max-age=31536000, immutable"
    )
    csp_src = (REPO_ROOT / "api" / "app" / "security.py").read_text(encoding="utf-8")
    assert "unsafe-inline" not in csp_src and "unsafe-eval" not in csp_src
    assert "default-src 'self'" in csp_src and "frame-ancestors 'none'" in csp_src


def test_pytap_suites_exist_with_plans() -> None:
    files = sorted(TESTS_DB.glob("*.sql"))
    assert len(files) == 4, "expected pgTAP suites 01..04"
    for f in files:
        text = f.read_text(encoding="utf-8")
        m = re.search(r"select plan\((\d+)\)", text)
        assert m, f"{f.name}: missing plan()"
        assert text.count("perform") + text.count("\nselect ") >= 1


# --- correction round 1: architect conditions C1/C2 + recommendations R1/R2/R4 --


def flat(text: str) -> str:
    return re.sub(r"\s+", " ", text.lower())


def test_c1_active_profile_gate(migration_files: dict[str, str]) -> None:
    """C1: every owner-DML policy carries the active-profile exists() gate."""
    pub = flat(migration_files["20261221120000_schema_v2_public.sql"])
    m = re.search(r"create policy completed_games_owner_delete on .*?;", pub, re.S)
    assert m and "pr.status = 'active'" in m.group(0), \
        "completed_games_owner_delete needs the exists() gate"
    m = re.search(r"create policy progress_owner_update on .*?;", pub, re.S)
    assert m, "progress_owner_update not found"
    body = m.group(0)
    using_part = body.split("with check", 1)[0]
    assert "pr.status = 'active'" in using_part
    assert body.count("pr.status = 'active'") == 2, \
        "gate required on BOTH USING and WITH CHECK"


def test_c2_default_privileges_revoked(migration_files: dict[str, str]) -> None:
    """C2: Supabase-style silent re-grants must be revoked + asserted in test 01."""
    pub = flat(migration_files["20261221120000_schema_v2_public.sql"])
    for kind in ("tables", "functions", "sequences"):
        needle = ("alter default privileges in schema public revoke all on "
                  f"{kind} from anon, authenticated;")
        assert needle in pub, kind
    t1 = (TESTS_DB / "01_schema_v2.sql").read_text(encoding="utf-8")
    assert "zz_default_probe" in t1 and "has_table_privilege" in t1
    assert "select plan(29)" in t1, "test 01 plan must include the C2 assertion"
    stub = (REPO_ROOT / "supabase" / "tests" / "local" / "roles_stub.sql").read_text(
        encoding="utf-8")
    assert ("alter default privileges in schema public grant all on tables "
            "to anon, authenticated") in flat(stub), \
        "roles_stub must emulate the Supabase default-privilege bootstrap"


def test_c3_header_documents_load_bearing_assumption(migration_files: dict[str, str]) -> None:
    """C3: the migration-1 header documents the INVOKER-grant rationale."""
    pub = migration_files["20261221120000_schema_v2_public.sql"]
    for token in ("ADR-8", "42501", "§4.5", "self-integrity", "SECURITY INVOKER"):
        assert token in pub, token


def test_r1_saved_sessions_update_is_column_narrow(migration_files: dict[str, str]) -> None:
    """R1: client UPDATE grant excludes identity/puzzle/completion/created_at;
    version stays (RPC requirement) but is pinned to old+1 by the trigger."""
    pub = flat(migration_files["20261221120000_schema_v2_public.sql"])
    m = re.search(
        r"grant update \(([^)]*)\) on table public\.saved_sessions to authenticated;", pub)
    assert m, "saved_sessions UPDATE must be column-narrowed"
    cols = {c.strip() for c in m.group(1).split(",")}
    assert not ({"owner_id", "session_id", "puzzle", "is_complete", "created_at"} & cols)
    assert {"version", "grid", "updated_at"} <= cols
    assert "grant insert, update, delete on table public.saved_sessions" not in pub
    assert "new.version is distinct from old.version + 1" in pub, \
        "version=old+1 trigger guard missing"


def test_r2_helper_update_deleting_only(migration_files: dict[str, str]) -> None:
    """R2 (re-pinned T-053 for A-13/T-046): with the defowner role and its
    profiles policies removed, the 'deleting' gate lives in the helper body
    itself — the ONLY profile write in this migration sets status='deleting',
    and no helper-side policy/WITH-CHECK machinery remains anywhere."""
    role = flat(migration_files["20261221120200_bff_private_role.sql"])
    assert "set status = 'deleting'," in role
    assert "update public.profiles" in role
    assert "create policy" not in role, "A-13: no helper policies in this migration"
    assert "with check" not in role
    assert "in ('active', 'deleting')" not in role, \
        "no broader status transition is writable from app paths"


def test_r4_ciphertext_lower_bound(migration_files: dict[str, str]) -> None:
    private = migration_files["20261221120100_app_private.sql"]
    assert "between 28 and 16384" not in private
    assert "between 28 and 4096" not in private
    assert private.count("between 31 and 16384") == 2      # access + refresh token
    assert private.count("between 31 and 4096") == 1       # PKCE verifier


# --- SA-11 (T-036, deferred T-048; single-service layout T-053) -----------------


def test_render_crons_absent_bff_env_pins(render: dict) -> None:
    """SA-11 deferral stands after the single-service cutover: no cron
    services in the blueprint (documented in the render.yaml header), the
    maintenance CLI stays in-repo, and the one web service keeps the
    least-privilege + fail-closed environment pins."""
    crons = [s for s in render["services"] if s.get("type") == "cron"]
    assert crons == [], "maintenance scheduling was deferred (SA-11, T-048)"
    assert "SA-11" in (REPO_ROOT / "render.yaml").read_text(encoding="utf-8")
    assert (REPO_ROOT / "api" / "maintenance").is_dir()  # CLI retained

    api = render["services"][0]
    env = {e["key"]: e.get("value") for e in api["envVars"]}
    # ADR-11 (T-056): login is the pooler-recognised postgres tenant; the
    # least-privilege guarantee moved to the immediate SET ROLE of bff_private
    # on every pooled connection (api/app/db.py pool setup; never RESET ROLE).
    assert env["BFF_DB_USER"] == "postgres.pijsryregejdyjwbzeym"
    assert env["BFF_DB_ROLE"] == "bff_private"
    assert env["APP_ENV"] == "production"
    assert env["SESSION_ENCRYPTION_KEY_ID"] == "1"
    assert env["PYTHON_VERSION"] == "3.12"
    assert env["BFF_DB_PORT"] == "5432"
    assert env["BFF_DB_NAME"] == "postgres"
    # T-058/T-060: BFF_DB_HOST is the IPv4 session pooler (Supavisor), reachable
    # from Render (no IPv6 egress); it is NOT the IPv6-only direct db.<ref> host.
    assert env["BFF_DB_HOST"].endswith(".pooler.supabase.com"), \
        "T-058/T-060: BFF_DB_HOST must be the IPv4 session pooler, not the IPv6 direct db.* host"
    assert env["SUPABASE_URL"].startswith("https://")
    assert api["autoDeployTrigger"] == "off"


def test_render_commands_carry_no_secrets(render: dict) -> None:
    """Every service command is a fixed install/serve invocation: no inline
    credentials, no DSN material, no secret-shaped values."""
    for svc in render["services"]:
        for key in ("buildCommand", "startCommand", "command"):
            cmd = svc.get(key) or ""
            assert "://" not in cmd, (svc["name"], key)
            assert "@" not in cmd, (svc["name"], key)
            assert "password" not in cmd.lower(), (svc["name"], key)


# --- ADR-11 pooler fallback (T-056): postgres login + SET ROLE bff_private ------
#
# Supavisor rejects custom-role tenant logins, so least privilege is restored
# in-process: asyncpg's per-acquire pool `setup` callback must run
# `SET ROLE <bff_db_role>` on EVERY pooled connection (fresh or reused, plain
# statements and inside transaction()) and the code must NEVER issue
# `RESET ROLE`. Deterministic: the asyncpg pool is faked; no driver, no DB.


class _RoleRecordingConn:
    """Fake asyncpg connection recording every `execute` statement."""

    def __init__(self) -> None:
        self.executed: list[str] = []

    async def execute(self, sql: str, *args: object) -> str:
        self.executed.append(sql)
        return "SET" if sql.upper().startswith("SET ") else "SELECT 0"

    async def fetch(self, sql: str, *args: object) -> list:
        self.executed.append(sql)
        return []

    async def fetchrow(self, sql: str, *args: object):
        self.executed.append(sql)
        return None


class _Adr11MockPool:
    """Mimics the asyncpg 0.30 Pool semantics ADR-11 depends on: the pool-level
    `setup` coroutine runs on EVERY acquire() before the connection (new or
    reused) is handed to the caller; release() does not re-run it."""

    def __init__(self, pool_kwargs: dict) -> None:
        self.kwargs = pool_kwargs
        self.acquired: list[_RoleRecordingConn] = []

    async def acquire(self) -> _RoleRecordingConn:
        conn = _RoleRecordingConn()
        self.acquired.append(conn)
        setup = self.kwargs.get("setup")
        assert callable(setup), "T-056: pool must be created with a setup callback"
        await setup(conn)  # raises AssertionError inside if setup is broken
        return conn

    async def release(self, connection: _RoleRecordingConn) -> None:
        return None

    async def close(self) -> None:
        return None


def _build_adr11_db(**ctor_kwargs):
    from app.db import AsyncpgAppPrivateDb

    pools: list[_Adr11MockPool] = []

    async def _pool_factory(**kwargs):
        pool = _Adr11MockPool(kwargs)
        pools.append(pool)
        return pool

    db = AsyncpgAppPrivateDb(
        "postgresql://postgres.pijsryregejdyjwbzeym:pw"
        "@db.example:5432/postgres?sslmode=require",
        pool_factory=_pool_factory,
        **ctor_kwargs,
    )
    return db, pools


def test_pool_setup_sets_bff_private_on_every_connection() -> None:
    import asyncio

    db, pools = _build_adr11_db(role="bff_private")

    async def drive():
        await db.get_session("somehash")
        await db.count_session_rows()
        await db.close()

    asyncio.run(drive())

    assert len(pools) == 1
    pool = pools[0]
    kwargs = pool.kwargs
    assert kwargs["min_size"] == 1 and kwargs["max_size"] == 5
    assert kwargs["ssl"] == "require"
    assert "sslmode=" not in kwargs["dsn"]          # consumed into ssl kwarg
    assert kwargs["dsn"].startswith("postgresql://postgres.")  # login is BFF_DB_USER
    assert len(pool.acquired) == 2                  # one connection per acquire
    for conn in pool.acquired:
        assert conn.executed[0] == 'SET ROLE "bff_private"', conn.executed
    all_sql = " ; ".join(s for c in pool.acquired for s in c.executed).lower()
    assert "reset role" not in all_sql


def test_transaction_connection_reestablishes_role_before_begin() -> None:
    """SA-08 path: a connection newly acquired inside transaction() is fenced
    by setup() BEFORE `begin`, and joins it for inner statements."""
    import asyncio

    db, pools = _build_adr11_db(role="bff_private")

    async def drive():
        async with db.transaction():
            await db.get_session("somehash")     # bound conn: no second acquire
        await db.close()

    asyncio.run(drive())

    assert len(pools[0].acquired) == 1
    conn = pools[0].acquired[0]
    assert conn.executed[0] == 'SET ROLE "bff_private"'
    assert conn.executed[1] == "begin"            # role is live before the tx
    assert "commit" in conn.executed
    assert not [s for s in conn.executed if "reset" in s.lower()]


def test_db_role_falls_back_to_env_then_default(monkeypatch) -> None:
    import asyncio

    monkeypatch.delenv("BFF_DB_ROLE", raising=False)
    db, pools = _build_adr11_db()                 # no explicit role arg

    async def drive():
        await db.get_session("h")
        await db.close()

    asyncio.run(drive())
    assert pools[0].acquired[0].executed[0] == 'SET ROLE "bff_private"'

    monkeypatch.setenv("BFF_DB_ROLE", "bff_operator")
    db2, pools2 = _build_adr11_db()

    async def drive2():
        await db2.get_session("h")
        await db2.close()

    asyncio.run(drive2())
    assert pools2[0].acquired[0].executed[0] == 'SET ROLE "bff_operator"'


@pytest.mark.parametrize(
    "bad", ["bff private", "2bad", 'q"uote', "$lead", "semi;colon", "-dashed"]
)
def test_invalid_db_role_fails_closed(bad: str) -> None:
    from app.db import AsyncpgAppPrivateDb, DbUnavailable

    with pytest.raises(DbUnavailable):
        AsyncpgAppPrivateDb("postgresql://u@h/db", role=bad)


def test_config_bff_db_role_default_override_and_validation(
    valid_env: dict[str, str],
) -> None:
    from lib.config import ConfigError, load_config

    cfg = load_config(dict(valid_env))
    assert cfg.bff_db_role == "bff_private"       # documented default
    assert "bff_private" not in repr(cfg)         # repr-safe/redacted

    env = dict(
        valid_env,
        BFF_DB_USER="postgres.pijsryregejdyjwbzeym",
        BFF_DB_ROLE="bff_operator",
    )
    cfg = load_config(env)
    assert cfg.bff_db_role == "bff_operator"
    # ADR-11: the DSN user stays BFF_DB_USER; the role is a separate setting.
    assert cfg.bff_database_url.startswith("postgresql://postgres.pijsryregejdyjwbzeym:")
    assert "bff_operator" not in cfg.bff_database_url
    assert "bff_operator" not in repr(cfg)

    assert load_config(dict(valid_env, BFF_DB_ROLE="")).bff_db_role == "bff_private"
    for bad in ("2bad", "two words", 'q"uote'):
        with pytest.raises(ConfigError) as excinfo:
            load_config(dict(valid_env, BFF_DB_ROLE=bad))
        assert "BFF_DB_ROLE" in str(excinfo.value)
