-- pgTAP: schema v2 structure (T-003 / REQ-050, REQ-059, REQ-091, REQ-081/083).
-- Runs via `supabase test db` against the local stack after `supabase db reset`.
begin;
create extension if not exists pgtap;
set local search_path = pgtap, public;

select plan(29);

-- public tables ------------------------------------------------------------
select has_table('public', 'profiles',        'public.profiles exists');
select has_table('public', 'saved_sessions',   'public.saved_sessions exists');
select has_table('public', 'completed_games',  'public.completed_games exists');
select has_table('public', 'progress',         'public.progress exists');

-- schema v2 variant metadata -----------------------------------------------
select has_column('public', 'saved_sessions',   'variant',         'saved_sessions.variant (schema v2)');
select has_column('public', 'saved_sessions',   'variant_version', 'saved_sessions.variant_version (schema v2)');
select has_column('public', 'completed_games',  'variant',         'completed_games.variant (schema v2)');
select has_column('public', 'completed_games',  'variant_version', 'completed_games.variant_version (schema v2)');
select has_column('public', 'progress',         'by_variant',      'progress.by_variant (per-variant aggregates §16.10.7)');
select has_column('public', 'saved_sessions',   'schema_version',  'saved_sessions.schema_version (v1/v2 allowlist)');
select has_column('public', 'profiles',         'google_sub',      'profiles keyed by verified google_sub');
select has_column('public', 'profiles',         'last_active_at',  'profiles.last_active_at (24-month retention anchor REQ-081)');

select has_check('public', 'saved_sessions', 'saved_sessions has check constraints');

select is(
  (select count(*) from pg_constraint c
     join pg_namespace n on n.oid = c.connamespace
    where n.nspname = 'public' and c.contype = 'c'
      and pg_get_constraintdef(c.oid) like '%anti_knight%'),
  2::bigint, 'anti_knight size checks exist on saved_sessions + completed_games');

-- app_private tables + S1 storage (REQ-083) ----------------------------------
select has_table('app_private', 'bff_sessions',     'app_private.bff_sessions exists');
select has_table('app_private', 'oauth_states',     'app_private.oauth_states exists');
select has_table('app_private', 'rate_limits',      'app_private.rate_limits exists');
select has_table('app_private', 'idempotency_keys', 'app_private.idempotency_keys exists');

select has_column('app_private', 'bff_sessions', 'refresh_token_ciphertext', 'refresh token stored as ciphertext only');
select has_column('app_private', 'bff_sessions', 'refresh_token_key_id',     'encryption key id stored for rotation');
select has_column('app_private', 'bff_sessions', 'access_token_ciphertext',  'access token stored as ciphertext only');
select has_column('app_private', 'bff_sessions', 'csrf_token_hash',          'CSRF stored as hash only');

-- no tombstone/backup machinery (REQ-081 amended / §16.10.6) ------------------
select ok(not (select exists(
  select 1 from pg_tables where schemaname = 'app_private' and tablename = 'deletion_tombstones'
)), 'no app_private.deletion_tombstones (backup requirement removed)');
select ok(not (select exists(
  select 1 from pg_tables where tablename in ('deletion_tombstones', 'restore_markers')
)), 'no tombstone/restore tables anywhere');

-- RLS enabled + forced on every public table (REQ-082) ------------------------
select is(
  (select count(*) from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('profiles','saved_sessions','completed_games','progress')
      and c.relrowsecurity and c.relforcerowsecurity),
  4::bigint, 'RLS enabled+forced on all 4 public tables');

-- C2: Supabase default privileges must not silently re-grant anon/authenticated
-- on objects created AFTER the migrations (behavioral probe; rolled back with
-- the test transaction).
create table public.zz_default_probe (id int);
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.zz_default_probe', 'select')
  and not pg_catalog.has_table_privilege('authenticated', 'public.zz_default_probe', 'select')
  and not pg_catalog.has_column_privilege('authenticated', 'public.zz_default_probe', 'id', 'insert'),
  'C2: anon/authenticated gain no default privileges on future public tables');
drop table public.zz_default_probe;

-- bff_private least privilege (REQ-082/083) -----------------------------------
select ok(exists(select 1 from pg_roles where rolname = 'bff_private'), 'bff_private role exists');
select is(
  (select (rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication)
     from pg_roles where rolname = 'bff_private'),
  (false, false, false, false, false),
  'bff_private NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION');
select ok(
  (select exists(
     select 1 from pg_db_role_setting s
       join pg_roles r on r.oid = s.setrole
      where r.rolname = 'bff_private'
        and 'search_path=' = any (s.setconfig))),
  'bff_private search_path pinned');

select * from finish();
rollback;
