-- =============================================================================
-- Local-test-only Supabase role stubs.
--
-- NOT a migration. This file is loaded ONLY by the Docker fallback runner
-- (supabase/tests/local/run_local_docker.*) before the migrations, because a
-- vanilla postgres:16 image does not have Supabase's anon / authenticated /
-- service_role roles. `supabase test db` provides the real roles itself and
-- must NOT use this file.
--
-- The stubs mirror production semantics that the migrations assume:
--   * anon / authenticated  -> NOBYPASSRLS, no login
--   * service_role          -> genuine BYPASSRLS (as Supabase ships it today),
--                              no login; used for migrations/admin in this
--                              harness, never for browser traffic
--   * auth schema + auth.uid() reading request.jwt.claims, like Supabase Auth
-- =============================================================================

create schema if not exists auth;

-- Minimal auth.users stub: the migrations FK-reference auth.users(id) with
-- ON DELETE CASCADE (profiles, app_private.bff_sessions, idempotency_keys).
-- In production Supabase owns this table; the Admin API deletes rows on
-- account deletion. For local RLS/purge assertions we only need the table,
-- its PK and the cascade behaviour.
create table if not exists auth.users (
  id         uuid primary key default pg_catalog.gen_random_uuid(),
  email      text unique,
  created_at timestamptz not null default now()
);

create or replace function auth.uid() returns uuid
language sql stable
as $$
  select nullif(
    current_setting('request.jwt.claims', true)::jsonb->>'sub',
    ''
  )::uuid
$$;

create or replace function auth.role() returns text
language sql stable
as $$
  select coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', 'anon')
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

grant usage on schema public, auth to anon, authenticated, service_role;

-- Emulate the Supabase bootstrap default privileges: real instances run
-- ALTER DEFAULT PRIVILEGES ... GRANT ... TO anon, authenticated, service_role
-- for schema public, so every NEW table/function/sequence is auto-granted to
-- client roles at creation time. The local suite must start from the same
-- pre-condition; migration 1 is then exercised against it — its explicit
-- REVOKEs strip the grants on the four app tables, and its C2 default-
-- privilege REVOKEs ensure objects created afterwards stay invisible.
alter default privileges in schema public grant all on tables    to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
