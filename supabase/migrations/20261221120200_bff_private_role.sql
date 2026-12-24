-- =============================================================================
-- sudoku-genai — Option C platform foundation (T-003)
-- Migration 3/4: `bff_private` least-privilege login role + narrow
-- SECURITY DEFINER helpers over app_private.
--
-- Design authority:
--   docs/ARCHITECTURE.md §2.1 (direct Postgres path), §6.4 (least privilege)
--   docs/harness/TECHNICAL_SPEC.md §16.10.4 (exact privilege list)
-- Requirements: REQ-082 (server-side authz/least privilege), REQ-083 (token
--   storage), REQ-080 (only hashes/PII-free rows), REQ-081 (deletion helper).
--
-- IMPORTANT (no secrets):
--   The role is created WITHOUT a password (`password null`). The operator
--   generates the password out-of-band and sets it directly (e.g. Supabase
--   dashboard / SQL console / `ALTER ROLE bff_private PASSWORD ...`) and
--   stores it ONLY in Render server env. No password ever appears in this
--   repo, migrations, logs or records (§16.10.4).
--
--   The design NEVER substitutes the `postgres`/owner/service-role in BFF app
--   paths. If Supabase rejects custom login roles over the pooler, the BFF
--   must stop and report (projection gate §16.10.4) — not fall back.
--
-- A-13 (accepted material fallback, T-046): Supabase rejects
--   `ALTER FUNCTION ... OWNER TO <dedicated definer-owner role>` with 42501
--   "must be able to SET ROLE" even with the T-044 membership grant, so that
--   non-login definer-owner role — its grants and its helper policies — is
--   removed. The two narrow helpers stay SECURITY DEFINER, owned by the
--   `postgres` role that creates them, with search_path pinned inside the body
--   (ADR-10) and EXECUTE granted only to bff_private. This applies to the two
--   helpers ONLY: BFF application queries still never run as postgres or
--   service_role (they run as bff_private and as the JWT-scoped client roles).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1) bff_private — direct-connection login role for the FastAPI BFF
-- ---------------------------------------------------------------------------
do $role$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'bff_private') then
    create role bff_private
      login
      password null
      nosuperuser
      nocreatedb
      nocreaterole
      noreplication
      nobypassrls
      connection limit 20;
  else
    -- idempotent hardening if the role pre-exists
    alter role bff_private nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end
$role$;

-- Pinned search_path (never mutable by the app session) + cheap guardrails.
alter role bff_private set search_path = '';
alter role bff_private set statement_timeout = '10s';
alter role bff_private set idle_in_transaction_session_timeout = '30s';
alter role bff_private set lock_timeout = '5s';

comment on role bff_private is
  'Least-privilege BFF role: CONNECT; USAGE on app_private only; DML only on bff_sessions/oauth_states/rate_limits/idempotency_keys; EXECUTE only on the two narrow app_private helpers. No privileges on public/auth, no DDL, NOSUPERUSER NOBYPASSRLS, pinned search_path (§16.10.4).';

-- Database connect. (Supabase's default database is named `postgres`.)
grant connect on database postgres to bff_private;

-- Schema usage ONLY on app_private. No USAGE/CREATE on public/auth anywhere;
-- bff_private cannot even see the user-data tables.
grant usage on schema app_private to bff_private;

-- DML only on its four tables (and their sequences — none exist, kept for safety).
grant select, insert, update, delete on table app_private.bff_sessions       to bff_private;
grant select, insert, update, delete on table app_private.oauth_states       to bff_private;
grant select, insert, update, delete on table app_private.rate_limits        to bff_private;
grant select, insert, update, delete on table app_private.idempotency_keys   to bff_private;

-- Explicit belt-and-braces revocations (defaults already deny; never rely on
-- implicit denial alone for the audit trail):
revoke all on schema public from bff_private;
revoke all on all tables in schema public from bff_private;
revoke all on all functions in schema public from bff_private;

-- ---------------------------------------------------------------------------
-- 2) The two narrow SECURITY DEFINER helpers (§16.10.4 point 3) — and ONLY
--    these two DEFINER functions exist in app paths. Static SQL, fully
--    schema-qualified, pinned search_path, no dynamic SQL, no arbitrary
--    parameters, no user data in/out beyond what is stated here.
--
--    Ownership (A-13): both helpers are created by, and left owned by,
--    `postgres`. There is deliberately no dedicated definer-owner role, no
--    grants to such a role, no helper policies on public.profiles and no
--    `ALTER FUNCTION ... OWNER TO` below — Supabase rejects the ownership
--    transfer with 42501 "must be able to SET ROLE". The security boundary is
--    therefore the narrow static body, the single uuid parameter, the pinned
--    path, and EXECUTE granted to bff_private and revoked from everyone else.
-- ---------------------------------------------------------------------------

-- Reads only the `status` text for one id (used per-request to gate on
-- profiles.status = 'active'). Returns NULL when no profile exists.
--
-- ADR-10 (Supabase deploy fix): NO `set search_path = ''` function attribute.
-- On Supabase a `SET` proconfig on these definer helpers drags in the role-
-- setting machinery (which demands SET ROLE rights the migration session does
-- not have), so the attribute itself was a deploy blocker. The path is pinned
-- by the FIRST statement of the body instead (`is_local => true`), which is
-- security-equivalent: every reference below stays fully schema-qualified and
-- nothing in the body is name-resolved through a caller-controlled
-- search_path before the pin lands.
create or replace function app_private.get_profile_status(p_user_id uuid)
returns text
language sql
stable
security definer
as $$
  select pg_catalog.set_config('search_path', '', true);

  select p.status
    from public.profiles p
   where p.id = p_user_id
$$;

comment on function app_private.get_profile_status(uuid) is
  'Narrow helper: one-profile status read for the BFF auth gate. No other data, no write side effects.';

-- Account-deletion step 1 (REQ-081): atomically mark profile 'deleting' and
-- delete ALL of that user's bff_sessions rows (immediate BFF revocation).
-- Returns the number of revoked sessions. Idempotent. Never accepts a caller-
-- supplied owner other than p_user_id, which the BFF derives only from its
-- own validated session row (never from client input).
--
-- ADR-10: search_path is pinned by the first statement of the block rather
-- than by a `set search_path = ''` attribute, which Supabase rejects for these
-- definer helpers (see the note on app_private.get_profile_status above).
create or replace function app_private.begin_account_deletion(p_user_id uuid)
returns integer
language plpgsql
security definer
as $$
declare
  v_revoked integer;
begin
  perform pg_catalog.set_config('search_path', '', true);

  update public.profiles p
     set status = 'deleting',
         updated_at = now()
   where p.id = p_user_id;

  delete from app_private.bff_sessions s
   where s.user_id = p_user_id;

  get diagnostics v_revoked = row_count;
  return v_revoked;
end
$$;

comment on function app_private.begin_account_deletion(uuid) is
  'Narrow helper: marks profile deleting + revokes all BFF sessions atomically. Supabase Admin API deletes the auth user afterwards (cascade purges owned rows; primary purge immediate on success, ≤30 days via retry per REQ-081). No tombstones/backups (§16.10.6).';

-- A-13: NO `ALTER FUNCTION ... OWNER TO` here — both helpers keep the owner
-- they are created with (`postgres`). `ALTER FUNCTION ... OWNER TO` runs a
-- SET ROLE check against the *executing* migration session; on Supabase that
-- fails with 42501 `must be able to SET ROLE "<new owner>"`, and the T-044
-- membership grant cannot repair it because a session without CREATEROLE cannot
-- add itself to the target role. Ownership transfer is out of the design.
--
-- Residual risk to confirm on the linked project (local vanilla Postgres runs
-- as a superuser `postgres` and cannot reproduce the platform behaviour): if
-- the platform's `postgres` is a plain, non-BYPASSRLS table owner, the FORCEd
-- RLS on public.profiles also applies inside these definer bodies, and the
-- helper's UPDATE/SELECT can be silently filtered to zero rows. Post-deploy
-- smoke test: call app_private.begin_account_deletion as bff_private and verify
-- the profile really flips to 'deleting' and get_profile_status returns it. If
-- RLS filters it, escalate to the architect — the fix is a narrowly-scoped
-- owner policy, not a role transfer.
--
-- EXECUTE strictly to bff_private; nobody else (not even service_role — the
-- BFF performs these via its own least-privilege connection).
revoke all on function app_private.get_profile_status(uuid)     from public, anon, authenticated, service_role;
revoke all on function app_private.begin_account_deletion(uuid) from public, anon, authenticated, service_role;
grant execute on function app_private.get_profile_status(uuid)     to bff_private;
grant execute on function app_private.begin_account_deletion(uuid) to bff_private;
