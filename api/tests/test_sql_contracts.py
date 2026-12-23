"""Static contract tests for T-003 deliverables (SQL / render.yaml / .env.example).

These run with NO database, NO Docker and NO external services: they assert the
security-critical invariants that the migrations and deployment descriptors must
keep (RLS force-enabled, role attributes, SECURITY (IN)DEFINER placement,
payload/cap constants, no tombstones, no secret material, /api/* rewrite order).
Behavioural proof lives in supabase/tests/ (pgTAP + local integration runner).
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


# --- role boundary (§16.10.4) --------------------------------------------------------


def test_bff_private_role_attributes(migration_files: dict[str, str]) -> None:
    role = migration_files["20261221120200_bff_private_role.sql"].lower()
    assert "nologin" in role
    assert "nosuperuser" in role
    assert "nobypassrls" in role
    assert "noreplication" in role
    assert "nocreatedb" in role
    assert "alter role bff_private set search_path = ''" in role
    # password NEVER embedded
    assert not re.search(r"identified by|password\s+'", role), "role password in repo"


def code_only(text: str) -> str:
    """Strip ``--`` line comments so counts reflect executable SQL only."""
    return "\n".join(line.split("--")[0] for line in text.splitlines()).lower()


def test_definer_helpers_are_exactly_two(migration_files: dict[str, str]) -> None:
    role = code_only(migration_files["20261221120200_bff_private_role.sql"])
    assert role.count("security definer") == 2
    assert "app_private.get_profile_status" in role
    assert "app_private.begin_account_deletion" in role
    # both definer functions pin search_path and only exist for the helper owner role
    assert role.count("set search_path = ''") >= 2
    assert "owner to app_private_defowner" in role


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
        "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
        "SESSION_ENCRYPTION_KEY", "SESSION_ENCRYPTION_KEY_ID",
        "SESSION_ENCRYPTION_OLD_KEYS", "IP_HASH_KEY", "SUPABASE_PROJECT_REF",
    ):
        assert var in documented, var
    # loader var-name parity: config.py must read the same names
    cfg_src = (REPO_ROOT / "api" / "lib" / "config.py").read_text(encoding="utf-8")
    for var in ("BFF_DB_HOST", "BFF_DB_PORT", "BFF_DB_USER", "BFF_DB_NAME",
                "SESSION_ENCRYPTION_OLD_KEYS", "IP_HASH_KEY"):
        assert var in cfg_src, var


# --- render.yaml ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def render_raw() -> str:
    return (REPO_ROOT / "render.yaml").read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def render(render_raw: str) -> dict:
    return yaml.safe_load(render_raw)


def test_render_services_and_cron_jobs(render: dict) -> None:
    services = render["services"]
    by_name = {s["name"]: s for s in services}
    assert set(by_name) == {
        "sudoku-genai-api", "sudoku-genai",
        "sudoku-genai-maintenance-cleanup",
        "sudoku-genai-maintenance-retry-deletions",
        "sudoku-genai-maintenance-cleanup-inactive",
    }
    assert [s["type"] for s in services if s["type"] == "cron"] == ["cron"] * 3
    api, static = by_name["sudoku-genai-api"], by_name["sudoku-genai"]
    assert api["runtime"] == "python" and api["type"] == "web"
    assert api.get("region") == static.get("region", "frankfurt") == "frankfurt"
    assert static["runtime"] == "static"
    assert static["staticPublishPath"] == "./dist"
    assert render.get("databases") == []          # no Render Postgres (Option C)


def test_render_api_rewrite_precedes_spa_fallback(render: dict) -> None:
    static = next(s for s in render["services"] if s["name"] == "sudoku-genai")
    rewrites = [r for r in static["routes"] if r.get("type") == "rewrite"]
    api_rules = [i for i, r in enumerate(rewrites) if r["source"] == "/api/*"]
    spa_rules = [i for i, r in enumerate(rewrites) if r["destination"] == "/index.html"]
    assert api_rules and spa_rules
    assert api_rules[0] < spa_rules[0], "/api/* rewrite must come first (first-match wins)"
    dest = rewrites[api_rules[0]]["destination"]
    assert dest == "https://sudoku-genai-api.onrender.com/api/*"
    assert "*" in dest  # subpath passthrough


def test_render_single_service_fallback_documented(render_raw: str) -> None:
    assert "SINGLE-SERVICE FALLBACK" in render_raw
    assert "16.10.2" in render_raw


def test_render_secrets_sync_false(render: dict) -> None:
    api = next(s for s in render["services"] if s["name"] == "sudoku-genai-api")
    env = {e["key"]: e for e in api["envVars"]}
    secret_keys = {
        "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_PASSWORD",
        "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SESSION_ENCRYPTION_KEY",
        "IP_HASH_KEY",
    }
    for key in secret_keys:
        assert key in env, key
        assert env[key].get("sync") is False, f"{key} must be prompted, not stored"
        assert "value" not in env[key]
    for key, entry in env.items():
        if "value" in entry:
            assert not entry.get("sync"), f"{key}: sync only applies to secrets"
            assert key not in secret_keys


def test_render_security_headers(render: dict) -> None:
    static = next(s for s in render["services"] if s["name"] == "sudoku-genai")
    headers = {h["name"]: h["value"] for h in static["headers"]}
    csp = headers["Content-Security-Policy"]
    assert "unsafe-inline" not in csp and "unsafe-eval" not in csp
    assert "default-src 'self'" in csp and "frame-ancestors 'none'" in csp
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert "max-age=31536000" in headers["Strict-Transport-Security"]
    assert headers["X-Frame-Options"] == "DENY"
    idx = [h for h in static["headers"] if h["path"] == "/index.html"
           and h["name"] == "Cache-Control"]
    assert idx and idx[0]["value"] == "no-cache"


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
    role = flat(migration_files["20261221120200_bff_private_role.sql"])
    assert "with check (status = 'deleting');" in role
    assert "in ('active', 'deleting')" not in role, \
        "defowner profiles UPDATE must allow only the 'deleting' transition"


def test_r4_ciphertext_lower_bound(migration_files: dict[str, str]) -> None:
    private = migration_files["20261221120100_app_private.sql"]
    assert "between 28 and 16384" not in private
    assert "between 28 and 4096" not in private
    assert private.count("between 31 and 16384") == 2      # access + refresh token
    assert private.count("between 31 and 4096") == 1       # PKCE verifier


# --- SA-11 (T-036): retention maintenance must actually run on a schedule ---


def test_render_cron_maintenance_contract(render: dict) -> None:
    api = next(s for s in render["services"] if s["name"] == "sudoku-genai-api")
    crons = [s for s in render["services"] if s["type"] == "cron"]
    assert {c["name"] for c in crons} == {
        "sudoku-genai-maintenance-cleanup",
        "sudoku-genai-maintenance-retry-deletions",
        "sudoku-genai-maintenance-cleanup-inactive",
    }
    schedules = {
        "python -m maintenance cleanup": "0 3 * * *",          # daily 03:00 UTC
        "python -m maintenance retry-deletions": "30 3 * * *",  # daily 03:30 UTC
        "python -m maintenance cleanup-inactive": "0 4 * * 0",  # Sun 04:00 UTC
    }
    secret_keys = {
        "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY",
        "SUPABASE_DB_PASSWORD", "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET", "SESSION_ENCRYPTION_KEY", "IP_HASH_KEY",
    }
    for cron in crons:
        assert cron["command"] in schedules, cron["name"]
        assert cron["schedule"] == schedules[cron["command"]], cron["name"]
        assert re.fullmatch(r"[\d*,/ ]+", cron["schedule"]), cron["name"]
        assert cron["runtime"] == "python"
        assert cron["region"] == api["region"] == "frankfurt"
        assert cron["rootDir"] == "api"
        # SA-06 parity: identical hash-locked install; no test tooling in prod
        assert cron["buildCommand"] == api["buildCommand"]
        assert cron["buildCommand"].startswith(
            "python -m pip install --require-hashes")
        # the fail-closed loader needs the full environment; secrets are
        # dashboard-prompted (sync: false), never literal values
        env = {e["key"]: e for e in cron["envVars"]}
        assert set(env) == {e["key"] for e in api["envVars"]}
        for key, entry in env.items():
            if key in secret_keys:
                assert entry.get("sync") is False and "value" not in entry, key
            else:
                assert "sync" not in entry, key
        assert env["BFF_DB_USER"]["value"] == "bff_private"  # least privilege
    assert render.get("databases") == []


def test_render_cron_commands_carry_no_secrets(render: dict) -> None:
    for cron in (s for s in render["services"] if s["type"] == "cron"):
        cmd = cron["command"]
        assert cmd.startswith("python -m maintenance "), cmd
        # commands are fixed module invocations: no inline credentials,
        # no DSN material, no extra flags
        assert "://" not in cmd and "@" not in cmd and "--" not in cmd, cmd
