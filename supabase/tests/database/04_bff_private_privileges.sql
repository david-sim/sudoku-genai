-- pgTAP: bff_private least privilege + RPC/definer function attributes
-- (REQ-082/083; docs/ARCHITECTURE.md §6.4; TECHNICAL_SPEC.md §16.10.4).
-- Asserts: role flags, pinned search_path, app_private-only reach, denial of
-- public/auth access, DDL/role-escalation attempts fail, narrow definer
-- helpers execute for bff_private only, INVOKER status of public RPCs.
--
-- A-13 (postgres-owned fallback, supersedes the dedicated-defowner design):
-- Supabase rejects `ALTER FUNCTION ... OWNER TO <definer-owner role>` with
-- 42501 "must be able to SET ROLE" even after the T-044 membership grant, so
-- the dedicated non-login owner role, its grants and its helper policies are
-- gone and the two helpers stay owned by their creator, `postgres`. Tests
-- 6a-6c assert that approved shape — SECURITY DEFINER, owned by postgres,
-- proconfig IS NULL, path pinned by the FIRST body statement — 6d pins the
-- A-13 cleanup plus the retained FORCE RLS mitigation, and section 8 is the
-- behavioural guard that the pinned bodies still work (active -> deleting, and
-- NULL for a missing id).
-- Runs via `supabase test db`.
begin;
create extension if not exists pgtap;
set local search_path = pgtap, public;

create schema tests;

-- Runs p_sql as bff_private and reports 'ok' or the SQLSTATE.
--
-- ADR-10 hygiene (required, not cosmetic): the definer helpers now pin the path
-- with `pg_catalog.set_config('search_path', '', true)` — is_local => true lives
-- until the end of the transaction (a subtransaction commit does NOT undo it),
-- unlike the old function-level `SET` attribute that was undone at function
-- exit. Left alone, the first helper call would leave this test transaction with
-- an empty search_path and break every unqualified pgTAP call after it. So the
-- sandbox saves and restores the caller's search_path around the call; the
-- exception path needs nothing extra (subtransaction abort reverts GUC changes).
create or replace function tests.exec_bff(p_sql text)
returns text language plpgsql as $$
declare
  v_state text;
  v_rec record;
  v_path text := pg_catalog.current_setting('search_path', true);
  v_is_select boolean := pg_catalog.lower(pg_catalog.btrim(p_sql)) like 'select%';
begin
  begin
    set local role bff_private;
    if v_is_select then
      execute 'select * from (' || p_sql || ') as _imp' into v_rec;
    else
      execute p_sql;
    end if;
    reset role;
    perform pg_catalog.set_config('search_path', v_path, true);
    return 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    return v_state;
  end;
end
$$;

-- Evaluate a scalar expression (as the test superuser) and return it as text,
-- RESTORING the session search_path afterwards. Required because the ADR-10 pin
-- is `pg_catalog.set_config('search_path', '', true)` — is_local => true means
-- the change lives until the end of the transaction (a function-level SET
-- attribute would have been undone at function exit). Without the restore, the
-- unqualified pgTAP calls further down this file would stop resolving once a
-- helper has been executed.
create or replace function tests.pin_probe(p_expr text)
returns text language plpgsql as $$
declare
  v_save text := pg_catalog.current_setting('search_path', true);
  v_val  text;
begin
  begin
    execute 'select (' || p_expr || ')::text' into v_val;
  exception when others then
    get stacked diagnostics v_val = returned_sqlstate;
    v_val := 'SQLSTATE ' || v_val;
  end;
  perform pg_catalog.set_config('search_path', v_save, true);
  return v_val;
end
$$;

select plan(32);

-- 1) role attributes -----------------------------------------------------------
select is(
  (select row(rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolcanlogin)
     from pg_roles where rolname = 'bff_private'),
  (false, false, false, false, false, true),
  'bff_private: LOGIN, NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION');

select ok(
  (select exists(
     select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
      where r.rolname = 'bff_private' and 'search_path=' = any (s.setconfig))),
  'bff_private search_path pinned to empty');

-- 2) own tables reachable ------------------------------------------------------
select is(tests.exec_bff($q$
  insert into app_private.rate_limits (key_hash, window_start, count)
  values ('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', now(), 1)$q$),
  'ok', 'bff_private can INSERT app_private.rate_limits');
select is(tests.exec_bff('select count(*) from app_private.bff_sessions'), 'ok',
  'bff_private can SELECT app_private.bff_sessions');
select is(tests.exec_bff('select count(*) from app_private.oauth_states'), 'ok',
  'bff_private can SELECT app_private.oauth_states');
select is(tests.exec_bff('select count(*) from app_private.idempotency_keys'), 'ok',
  'bff_private can SELECT app_private.idempotency_keys');

-- 3) public/auth/PostgREST surface unreachable ---------------------------------
select is(tests.exec_bff('select count(*) from public.saved_sessions'), '42501',
  'bff_private CANNOT read public.saved_sessions (user data goes via RLS/JWT only)');
select is(tests.exec_bff('select count(*) from public.profiles'), '42501',
  'bff_private CANNOT read public.profiles directly');
select is(tests.exec_bff($q$select public.app_create_or_update_session(
    'aaaaaaaa-0000-4000-8000-0000000000aa'::uuid, 0, '{}'::jsonb)$q$),
  '42501', 'bff_private cannot execute user RPCs (no public usage/execute)');
select is(tests.exec_bff('select count(*) from auth.users'), '42501',
  'bff_private CANNOT read auth schema');

-- 4) no DDL / no role escalation -----------------------------------------------
select is(tests.exec_bff('create table app_private.sneaky (x int)'), '42501',
  'bff_private cannot CREATE TABLE (no DDL)');
select is(tests.exec_bff('create schema sneaky'), '42501',
  'bff_private cannot CREATE SCHEMA');
select is(tests.exec_bff('set role service_role'), '42501',
  'bff_private cannot SET ROLE to privileged roles');
-- Membership check pinned in the catalog. This is the assertion that actually
-- holds in production, where the BFF logs in AS bff_private (session user =
-- bff_private). Behaviourally it cannot be reproduced by this suite, because
-- `SET ROLE` is authorized against the *session* user and `supabase test db`
-- / the local runner both connect as the superuser `postgres`.
select ok(
  (select count(*) = 0 from pg_auth_members m
     join pg_roles r on r.oid = m.member
    where r.rolname = 'bff_private'),
  'bff_private has no role memberships (nothing to SET ROLE to as a direct login)');
select is(tests.exec_bff('grant all on app_private.bff_sessions to public'), '42501',
  'bff_private cannot GRANT (no privilege delegation)');

-- 5) narrow definer helpers: allowed for bff_private only ------------------------
-- (tests.exec_bff above restores the search_path that the ADR-10 in-body pin
-- leaves behind, so the unqualified pgTAP calls below keep resolving.)
select is(tests.exec_bff($q$
  select app_private.get_profile_status('11111111-1111-4111-8111-111111111111'::uuid)$q$),
  'ok', 'bff_private can execute app_private.get_profile_status');
select is(tests.exec_bff($q$
  select app_private.begin_account_deletion('11111111-1111-4111-8111-111111111111'::uuid)$q$),
  'ok', 'bff_private can execute app_private.begin_account_deletion');

-- 5b) the same boundary pinned in the catalog (not just behaviourally): EXECUTE
--     belongs to bff_private and to no client role, definer or otherwise.
select is(
  (select pg_catalog.has_function_privilege('bff_private', 'app_private.get_profile_status(uuid)', 'execute')
        and pg_catalog.has_function_privilege('bff_private', 'app_private.begin_account_deletion(uuid)', 'execute')),
  true, 'bff_private holds EXECUTE on both definer helpers');

select is(
  (select pg_catalog.has_function_privilege('anon', 'app_private.get_profile_status(uuid)', 'execute')
       or pg_catalog.has_function_privilege('authenticated', 'app_private.get_profile_status(uuid)', 'execute')
       or pg_catalog.has_function_privilege('service_role', 'app_private.get_profile_status(uuid)', 'execute')
       or pg_catalog.has_function_privilege('anon', 'app_private.begin_account_deletion(uuid)', 'execute')
       or pg_catalog.has_function_privilege('authenticated', 'app_private.begin_account_deletion(uuid)', 'execute')
       or pg_catalog.has_function_privilege('service_role', 'app_private.begin_account_deletion(uuid)', 'execute')),
  false, 'no client role (anon/authenticated/service_role) has EXECUTE on the helpers');

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.prosecdef),
  2::bigint,
  'exactly TWO SECURITY DEFINER functions in app_private (narrow, per §16.10.4)');

-- 6) helper attributes (A-13): owned by the creating superuser role `postgres`,
--    NO function-level SET attribute, search_path pinned inside the body ------
-- 6a) both helpers are SECURITY DEFINER functions owned by postgres, i.e. the
--     dedicated definer-owner role and the ALTER FUNCTION ... OWNER TO transfer
--     are gone (that transfer is what Supabase rejected with 42501).
select is(
  (select pg_catalog.string_agg(p.proname, ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.prosecdef
      and pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'),
  'begin_account_deletion,get_profile_status',
  'definer helpers are SECURITY DEFINER owned by postgres (no owner transfer, per A-13)');

-- 6b) the Supabase 42501 trigger is gone: no SET proconfig on either helper.
select is(
  (select count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.prosecdef
      and p.proconfig is null),
  2::bigint,
  'definer helpers have NULL proconfig (no SET search_path attribute)');

-- 6c) ...and the path is still pinned, as the FIRST statement of each body
--     (whitespace flattened, optional plpgsql/SQL prologue stripped; note
--     PostgreSQL AREs have no `\b` word boundary, hence the literal spaces).
select is(
  (select count(*)
     from (
       select pg_catalog.btrim(
                pg_catalog.split_part(
                  pg_catalog.regexp_replace(
                    pg_catalog.regexp_replace(p.prosrc, '\s+', ' ', 'g'),
                    '^\s*(begin atomic |declare .*?begin |begin )?', '', 'i'),
                  ';', 1)) as first_stmt
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.prosecdef
     ) h
    where h.first_stmt ~*
          '^(select|perform)\s+pg_catalog\.set_config\(\s*''search_path''\s*,\s*''''\s*,\s*true\s*\)$'),
  2::bigint,
  'both definer helpers open with pg_catalog.set_config(''search_path'', '''', true) as their first statement');

-- 6d) A-13 cleanup pinned in the catalog: the dedicated definer-owner role and
--     its two helper policies must not exist any more, while the table-level
--     mitigation (FORCE RLS, kept from §16.10) still does.
select ok(
  (select not exists(select 1 from pg_roles where rolname = 'app_private_defowner')),
  'no app_private_defowner role exists (A-13 dropped the dedicated definer owner)');

select ok(
  (select count(*) = 0 from pg_policies
    where schemaname = 'public' and tablename = 'profiles'
      and policyname in ('app_helpers_profiles_select', 'app_helpers_profiles_update')),
  'no app_helpers_profiles_* policies remain on public.profiles (A-13 cleanup)');

select ok(
  (select c.relforcerowsecurity
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'profiles'),
  'public.profiles still has FORCE ROW LEVEL SECURITY (mitigation retained)');

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('app_create_or_update_session','app_complete_session',
                        'app_delete_session','app_update_display_name','app_touch_activity')
      and not p.prosecdef and 'search_path=' = any (p.proconfig)),
  5::bigint,
  'all five user RPCs are SECURITY INVOKER with pinned search_path=""');

-- 7) anon/authenticated have zero definer reach ---------------------------------
-- (already covered by the schema-usage denials; the two definer helpers are the
-- ONLY SECURITY DEFINER surface in app paths, asserted in 5/6 above.)

select ok(
  (select count(*) = 0 from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private'
      and p.prosecdef
      and p.proname not in ('get_profile_status', 'begin_account_deletion')),
  'no other SECURITY DEFINER functions exist in app_private');

-- 8) behavioural guard (A-13): the body-pinned, postgres-owned definer context
--    really works — begin_account_deletion marks the seeded row 'deleting' and
--    get_profile_status reads it back -----------------------------------------
-- Seed one profile in the shape the BFF provisioning uses (test superuser is
-- the table owner; profiles.id FKs auth.users.id). Gone with the rollback.
insert into auth.users (id, email)
  values ('33333333-3333-4333-8333-333333333333', 'helper@example.invalid')
  on conflict (id) do nothing;

insert into public.profiles (id, google_sub, email)
  values ('33333333-3333-4333-8333-333333333333', 'google-sub-helper',
          'helper@example.invalid')
  on conflict (id) do nothing;

-- 8a) read path through the pinned body.
select is(tests.pin_probe(
    $q8$app_private.get_profile_status('33333333-3333-4333-8333-333333333333'::uuid)$q8$),
  'active', 'get_profile_status returns active BEFORE deletion (search_path pinned in body)');

-- 8b/8c) write path: the helper is idempotent, takes only a uuid, and its ONLY
--         effect on profiles is status -> 'deleting' (REQ-081).
select is(tests.exec_bff($q$
  select app_private.begin_account_deletion('33333333-3333-4333-8333-333333333333'::uuid)$q$),
  'ok', 'begin_account_deletion runs for bff_private against a real profile row');

select is(tests.pin_probe(
    $q8$app_private.get_profile_status('33333333-3333-4333-8333-333333333333'::uuid)$q8$),
  'deleting', 'begin_account_deletion set status = deleting (helper is idempotent)');

-- 8d) missing id -> NULL, not an error and not a leaked row.
select ok(tests.pin_probe(
      $q8$app_private.get_profile_status('99999999-9999-4999-8999-999999999999'::uuid)$q8$) is null,
  'get_profile_status returns NULL for a missing profile id');

-- Removed with A-13 (do not re-add without an architecture decision): the old
-- 8a/8e pair ran raw SQL *as the dedicated definer-owner role* to prove the R2
-- WITH CHECK guard (only -> 'deleting') held inside the definer context. That
-- role no longer exists, and the helpers now execute in the `postgres` owner
-- context — a superuser on the local vanilla image, where RLS is bypassed — so
-- those probes can no longer express the design. What still constrains the
-- write path: the static helper body (status='deleting' for p_user_id only),
-- EXECUTE restricted to bff_private, and FORCE RLS on every direct access.
-- The platform-side behaviour of the postgres-owned definer context is listed
-- as residual risk in supabase/migrations/20261221120200_bff_private_role.sql.

select * from finish();
rollback;
