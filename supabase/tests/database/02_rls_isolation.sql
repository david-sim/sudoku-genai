-- pgTAP: row-level-security isolation + least-privilege exposure (REQ-082/083).
-- Verifies: anon denied everywhere; two authenticated users cannot see or
-- mutate each other's rows (direct SQL or RPCs); app_private unreachable from
-- PostgREST roles; a profile in status 'deleting' can read/write NOTHING even
-- with a valid JWT (§16.10.4 (e)); profile status column unwritable by users;
-- the SA-07 direct-REST write matrix holds (authenticated column grants equal
-- the INVOKER RPC write set — identity/derivation columns refused, cross-owner
-- direct writes still refused by RLS).
-- Runs via `supabase test db` (local stack, post `supabase db reset`).
begin;
create extension if not exists pgtap;
set local search_path = pgtap, public;

-- Test-local impersonation helpers (dropped by the final rollback). These run
-- TEST-ONLY dynamic SQL as anon/authenticated inside the test transaction.
create schema tests;

create or replace function tests.exec_as(p_role text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare
  v_state text;
  v_rec record;
  v_is_select boolean := pg_catalog.lower(pg_catalog.btrim(p_sql)) like 'select%';
begin
  begin
    execute format('set local role %I', p_role);
    if p_sub is not null then
      perform set_config('request.jwt.claims',
        json_build_object('sub', p_sub::text, 'role', p_role, 'aud', 'authenticated')::text, true);
    else
      perform set_config('request.jwt.claims', '', true);
    end if;
    if v_is_select then
      execute 'select * from (' || p_sql || ') as _imp' into v_rec;
    else
      execute p_sql;
    end if;
    execute 'reset role';
    perform set_config('request.jwt.claims', '', true);
    return 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    return v_state;  -- subtransaction rollback restores the outer role/claims
  end;
end
$$;

create or replace function tests.query_as(p_role text, p_sub uuid, p_sql text)
returns jsonb language plpgsql as $$
declare v_res jsonb;
begin
  execute format('set local role %I', p_role);
  if p_sub is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', p_sub::text, 'role', p_role, 'aud', 'authenticated')::text, true);
  else
    perform set_config('request.jwt.claims', '', true);
  end if;
  execute 'select coalesce(to_jsonb(q), ''null''::jsonb) from (' || p_sql || ') q' into v_res;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v_res;
exception when others then
  execute 'reset role';
  return ('{"sqlstate": ' || to_jsonb(sqlstate) || '}')::jsonb;
end
$$;

-- ---------------------------------------------------------------------------
-- Seed two users (A and B) as the test superuser.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'a@example.invalid'),
  ('22222222-2222-4222-8222-222222222222', 'b@example.invalid');

insert into public.profiles (id, google_sub, email) values
  ('11111111-1111-4111-8111-111111111111', 'google-sub-a', 'a@example.invalid'),
  ('22222222-2222-4222-8222-222222222222', 'google-sub-b', 'b@example.invalid');

-- A creates their own session via the RPC; B creates theirs.
select tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111', $q$
  select public.app_create_or_update_session(
    'aaaaaaaa-0000-4000-8000-000000000001'::uuid, 0,
    '{"schemaVersion":2,"size":4,"variant":"classic","variantVersion":1,
      "puzzle":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
      "grid":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
      "elapsedMs":1000,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q$
) as a_created;

select tests.exec_as('authenticated', '22222222-2222-4222-8222-222222222222', $q$
  select public.app_create_or_update_session(
    'bbbbbbbb-0000-4000-8000-000000000002'::uuid, 0,
    '{"schemaVersion":2,"size":4,"variant":"classic","variantVersion":1,
      "puzzle":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
      "grid":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
      "elapsedMs":9999,"timerStatus":"paused","isComplete":false,"moves":[]}'::jsonb)$q$
) as b_created;

select plan(24);

-- 1) anon is denied every public table --------------------------------------
select is(tests.exec_as('anon', null, 'select * from public.profiles'), '42501',
  'anon cannot select profiles');
select is(tests.exec_as('anon', null, 'select * from public.saved_sessions'), '42501',
  'anon cannot select saved_sessions');
select is(tests.exec_as('anon', null, 'select * from public.completed_games'), '42501',
  'anon cannot select completed_games');
select is(tests.exec_as('anon', null, 'select * from public.progress'), '42501',
  'anon cannot select progress');
select is(tests.exec_as('anon', null,
  $q2$select public.app_create_or_update_session('aaaaaaaa-0000-4000-8000-000000000009'::uuid, 0, '{}'::jsonb)$q2$),
  '42501', 'anon cannot execute session RPC');

-- 2) user isolation via SELECT ----------------------------------------------
select is(tests.query_as('authenticated', '11111111-1111-4111-8111-111111111111',
    'select count(*)::int as n from public.saved_sessions') ->> 'n', '1',
  'A sees only own session (B invisible via RLS)');
select is(tests.query_as('authenticated', '22222222-2222-4222-8222-222222222222',
    'select count(*)::int as n from public.profiles') ->> 'n', '1',
  'B sees only own profile');

-- 3) user isolation via direct UPDATE/DELETE (RLS USING filters to 0 rows) --
select is((tests.query_as('authenticated', '11111111-1111-4111-8111-111111111111',
    $q3$with u as (
        update public.saved_sessions set elapsed_ms = 1
         where session_id = 'bbbbbbbb-0000-4000-8000-000000000002'
        returning 1) select count(*)::int as n from u$q3$) ->> 'n')::int, 0,
  'A direct-UPDATE affects 0 of B rows');
select is(tests.query_as('authenticated', '22222222-2222-4222-8222-222222222222',
    'select elapsed_ms as e from public.saved_sessions where session_id = $$' ||
    'bbbbbbbb-0000-4000-8000-000000000002' || '$$::uuid') ->> 'e', '9999',
  'B row unchanged after A attempt');
select is((tests.query_as('authenticated', '11111111-1111-4111-8111-111111111111',
    $q4$with d as (
        delete from public.saved_sessions
         where session_id = 'bbbbbbbb-0000-4000-8000-000000000002'
        returning 1) select count(*)::int as n from d$q4$) ->> 'n')::int, 0,
  'A direct-DELETE affects 0 of B rows');

-- 4) cross-owner INSERT blocked by policy WITH CHECK -------------------------
select is(tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111', $q5$
  insert into public.saved_sessions
    (owner_id, session_id, schema_version, size, variant, variant_version,
     puzzle, grid, elapsed_ms, timer_status, moves)
  values ('22222222-2222-4222-8222-222222222222',
          'cccccccc-0000-4000-8000-000000000003', 2, 4, 'classic', 1,
          '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb,
          '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb, 1, 'running', '[]'::jsonb)$q5$),
  '42501', 'A cannot direct-insert a row owned by B (RLS with check)');

-- 5) RPCs are owner-bound: B's ids are NOT_FOUND for A (non-disclosure) ------
select is(tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111', $q6$
  select public.app_delete_session('bbbbbbbb-0000-4000-8000-000000000002')$q6$),
  '45004', 'A cannot app_delete_session B (NOT_FOUND, non-disclosure REQ-082)');
select is(tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111', $q7$
  select public.app_complete_session('bbbbbbbb-0000-4000-8000-000000000002', 1, 100, 0, 0)$q7$),
  '45004', 'A cannot app_complete_session B');

-- 6) app_private is unreachable through PostgREST roles ----------------------
select is(tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111',
    'select * from app_private.bff_sessions'), '42501',
  'authenticated cannot read app_private.bff_sessions');
select is(tests.exec_as('anon', null,
    'select * from app_private.idempotency_keys'), '42501',
  'anon cannot read app_private.idempotency_keys');

-- 7) status column not user-writable (only RPC/definer paths) ----------------
select is(tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111',
    $q8$update public.profiles set status = 'active' where id = auth.uid()$q8$),
  '42501', 'authenticated cannot UPDATE profiles.status (no column grant)');

-- 8) SA-07 direct-REST write matrix: column grants equal the RPC write set ---
-- Catalog truth (independent of RLS, which also answers 42501): the client
-- role must NOT hold INSERT/UPDATE on identity/derivation columns.
select is(has_column_privilege('authenticated', 'public.progress', 'owner_id', 'update'), false,
  'SA-07: progress.owner_id has no direct UPDATE grant (re-key impossible)');
select is(has_column_privilege('authenticated', 'public.progress', 'schema_version', 'update'), false,
  'SA-07: progress.schema_version has no direct UPDATE grant');
select is(has_column_privilege('authenticated', 'public.completed_games', 'game_id', 'insert'), false,
  'SA-07: completed_games.game_id has no direct INSERT grant (server-default only)');
-- Behavioural: a GRANTED-column self-write still works inside the RPC set...
select is((tests.query_as('authenticated', '22222222-2222-4222-8222-222222222222',
    $q9a$with u as (
        update public.progress set games_started = 7
         where owner_id = '22222222-2222-4222-8222-222222222222'
        returning 1) select count(*)::int as n from u$q9a$) ->> 'n')::int, 1,
  'SA-07: B can still write own progress within the granted aggregate columns');
-- ...while an explicitly named denied column raises 42501 even on B's own row
-- (the RLS WITH CHECK would pass, so the refusal is the column grant).
select is(tests.exec_as('authenticated', '22222222-2222-4222-8222-222222222222', $q9b$
  insert into public.completed_games (game_id, owner_id, session_id, size, elapsed_ms)
  values (gen_random_uuid(),
          '22222222-2222-4222-8222-222222222222',
          'dddd0000-0000-4000-8000-000000000001', 4, 5)$q9b$),
  '42501', 'SA-07: explicit game_id on own completed_games INSERT refused (no column grant)');
-- Cross-owner direct INSERT naming ONLY granted columns -> the refusal can only
-- come from owner-scoped RLS WITH CHECK (42501), i.e. isolation preserved.
select is(tests.exec_as('authenticated', '22222222-2222-4222-8222-222222222222', $q9c$
  insert into public.progress (owner_id)
  values ('11111111-1111-4111-8111-111111111111')$q9c$),
  '42501', 'SA-07: B cannot direct-insert progress owned by A (RLS with check)');

-- 9) 'deleting' profile: total lockdown with a still-valid JWT ---------------
update public.profiles set status = 'deleting'
 where id = '11111111-1111-4111-8111-111111111111';

select is(tests.query_as('authenticated', '11111111-1111-4111-8111-111111111111',
    'select count(*)::int as n from public.saved_sessions') ->> 'n', '0',
  'deleting profile sees no rows (even own data) — JWT replay blocked at RLS');
select is(tests.exec_as('authenticated', '11111111-1111-4111-8111-111111111111', $q9$
  select public.app_create_or_update_session(
    'aaaaaaaa-0000-4000-8000-000000000004'::uuid, 0,
    '{"schemaVersion":2,"size":4,"puzzle":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "grid":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q9$),
  '42501', 'deleting profile cannot write via RPC (policy exists-check fails)');

select * from finish();
rollback;
