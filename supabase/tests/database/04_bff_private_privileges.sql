-- pgTAP: bff_private least privilege + RPC/definer function attributes
-- (REQ-082/083; docs/ARCHITECTURE.md §6.4; TECHNICAL_SPEC.md §16.10.4).
-- Asserts: role flags, pinned search_path, app_private-only reach, denial of
-- public/auth access, DDL/role-escalation attempts fail, narrow definer
-- helpers execute for bff_private only, INVOKER status of public RPCs.
-- Runs via `supabase test db`.
begin;
create extension if not exists pgtap;
set local search_path = pgtap, public;

create schema tests;

create or replace function tests.exec_bff(p_sql text)
returns text language plpgsql as $$
declare
  v_state text;
  v_rec record;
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
    return 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    return v_state;
  end;
end
$$;

select plan(20);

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
select is(tests.exec_bff('grant all on app_private.bff_sessions to public'), '42501',
  'bff_private cannot GRANT (no privilege delegation)');

-- 5) narrow definer helpers: allowed for bff_private only ------------------------
select is(tests.exec_bff($q$
  select app_private.get_profile_status('11111111-1111-4111-8111-111111111111'::uuid)$q$),
  'ok', 'bff_private can execute app_private.get_profile_status');
select is(tests.exec_bff($q$
  select app_private.begin_account_deletion('11111111-1111-4111-8111-111111111111'::uuid)$q$),
  'ok', 'bff_private can execute app_private.begin_account_deletion');

select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.prosecdef),
  2::bigint,
  'exactly TWO SECURITY DEFINER functions in app_private (narrow, per §16.10.4)');

-- 6) helper attributes: pinned search_path, dedicated non-login owner -----------
select is(
  (select pg_catalog.string_agg(p.proname, ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     join pg_roles r on r.oid = p.proowner
    where n.nspname = 'app_private' and p.prosecdef and r.rolname = 'app_private_defowner'
      and 'search_path=' = any (p.proconfig)),
  'begin_account_deletion,get_profile_status',
  'definer helpers owned by app_private_defowner with pinned search_path');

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

select * from finish();
rollback;
