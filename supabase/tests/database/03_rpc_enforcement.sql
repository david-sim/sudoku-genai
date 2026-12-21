-- pgTAP: SECURITY INVOKER RPC enforcement (REQ-050/055/056/059/084/091).
-- Caps (20 active / 100 completed), optimistic versioning, payload ≤65,536 B,
-- moves ≤5,000, schemaVersion/variant allowlists, duplicate-completion
-- idempotency + unique constraint, oldest-completed pruning, active rows never
-- complete. Runs via `supabase test db`.
begin;
create extension if not exists pgtap;
set local search_path = pgtap, public;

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
    return v_state;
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

create table tests.notes(kind text, val text);

-- Seed user C ---------------------------------------------------------------
insert into auth.users (id, email) values
  ('33333333-3333-4333-8333-333333333333', 'c@example.invalid');
insert into public.profiles (id, google_sub, email) values
  ('33333333-3333-4333-8333-333333333333', 'google-sub-c', 'c@example.invalid');

select plan(17);

-- 1-3) optimistic versioning --------------------------------------------------
select is(
  tests.query_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
    select (public.app_create_or_update_session(
      'dddddddd-0000-4000-8000-000000000001'::uuid, 0,
      '{"schemaVersion":2,"size":4,"variant":"classic","variantVersion":1,
        "puzzle":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
        "grid":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
        "elapsedMs":10,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb
    ) ->> 'version') as v$q$)::text, '1',
  'create returns version 1');

select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  select public.app_create_or_update_session(
    'dddddddd-0000-4000-8000-000000000001'::uuid, 0,
    '{"schemaVersion":2,"size":4,"puzzle":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
      "grid":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
      "elapsedMs":20,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q$),
  '45002', 'stale expectedVersion 0 on existing row -> VERSION_CONFLICT');

select is(
  tests.query_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
    select (public.app_create_or_update_session(
      'dddddddd-0000-4000-8000-000000000001'::uuid, 1,
      '{"schemaVersion":2,"size":4,"puzzle":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
        "grid":[[1,2,3,4],[3,4,0,0],[1,2,0,0],[3,4,0,0]],
        "elapsedMs":20,"timerStatus":"paused","isComplete":false,"moves":[]}'::jsonb
    ) ->> 'version') as v$q$)::text, '2',
  'correct expectedVersion bumps to 2');

-- 4-6) schemaVersion / variant allowlists (REQ-059/091) ------------------------
select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  select public.app_create_or_update_session(
    'dddddddd-0000-4000-8000-000000000005'::uuid, 0,
    '{"schemaVersion":3,"size":4,"puzzle":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "grid":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q$),
  '45006', 'unknown schemaVersion rejected (UNSUPPORTED_SCHEMA_VERSION, no reinterpretation)');

select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  select public.app_create_or_update_session(
    'dddddddd-0000-4000-8000-000000000006'::uuid, 0,
    '{"schemaVersion":2,"size":9,"variant":"diagonal","variantVersion":1,
      "puzzle":[[1,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
                [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
                [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0]],
      "grid":[[1,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
              [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
              [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0]],
      "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q$),
  '45008', 'unknown variant rejected (UNSUPPORTED_VARIANT)');

select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  select public.app_create_or_update_session(
    'dddddddd-0000-4000-8000-000000000007'::uuid, 0,
    '{"schemaVersion":2,"size":4,"variant":"anti_knight","variantVersion":1,
      "puzzle":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "grid":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q$),
  '45008', 'Anti-Knight on 4x4 rejected (only 9x9/12x12 allowed, REQ-091)');

-- 7) payload cap (REQ-084) -----------------------------------------------------
select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', format(
  $q$select public.app_create_or_update_session(
    'dddddddd-0000-4000-8000-000000000008'::uuid, 0,
    ('{"schemaVersion":2,"size":4,"puzzle":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "grid":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":' ||
     '[' || repeat('[0,0,0,1],', 8000) || '[0,0,0,1]]}')::jsonb)$q$)),
  '45007', 'payload > 65,536 B rejected PAYLOAD_TOO_LARGE (checked first)');

-- 8) moves bound 5,000 ---------------------------------------------------------
select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333',
  $q$select public.app_create_or_update_session(
    'dddddddd-0000-4000-8000-000000000009'::uuid, 0,
    ('{"schemaVersion":2,"size":4,"puzzle":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "grid":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
      "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":' ||
     '[' || repeat('[0,0,0,1],', 5000) || '[0,0,0,1]]}')::jsonb)$q$),
  '45003', 'more than 5,000 moves rejected INVALID_MOVE_HISTORY');

-- 9-10) 20-active cap via RPC (fill up, then reject) ----------------------------
do $$
declare
  v_ok integer := 0;
  v_last text := 'ok';
  v_i integer;
begin
  for v_i in 1..25 loop
    v_last := tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333',
      format($q$select public.app_create_or_update_session(
        ('00000000-0000-4000-8000-' || lpad(to_hex(v_i), 12, '0'))::uuid, 0,
        '{"schemaVersion":2,"size":4,"puzzle":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
          "grid":[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]],
          "elapsedMs":0,"timerStatus":"running","isComplete":false,"moves":[]}'::jsonb)$q$));
    exit when v_last <> 'ok';
    v_ok := v_ok + 1;
  end loop;
  insert into tests.notes values ('cap_ok', v_ok::text);   -- 19 more after the 1 existing
  insert into tests.notes values ('cap_stop', v_last);
end
$$;

select is((select val from tests.notes where kind = 'cap_stop'), '45001',
  'RPC enforces 20-active cap (SESSION_LIMIT_REACHED)');
select is((select count(*)::int from public.saved_sessions
           where owner_id = '33333333-3333-4333-8333-333333333333'), 20,
  'exactly 20 active rows stored');

-- 11) trigger backstop: direct insert beyond cap (bypasses the RPC) -------------
select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  insert into public.saved_sessions
    (owner_id, session_id, schema_version, size, variant, variant_version,
     puzzle, grid, elapsed_ms, timer_status, moves)
  values ('33333333-3333-4333-8333-333333333333',
          'eeeeeeee-0000-4000-8000-000000000001', 2, 4, 'classic', 1,
          '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb,
          '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb, 1, 'running', '[]'::jsonb)$q$),
  '45001', 'cap trigger blocks even a direct (non-RPC) 21st insert');

-- 12) is_complete=false table check via direct write (after freeing capacity) ----
-- Free capacity for fresh tests: delete C's active rows first (RPC path).
do $$
declare r record;
begin
  for r in select session_id from public.saved_sessions
            where owner_id = '33333333-3333-4333-8333-333333333333' loop
    perform tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333',
      format('select public.app_delete_session(%L::uuid)', r.session_id));
  end loop;
end
$$;

select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  insert into public.saved_sessions
    (owner_id, session_id, schema_version, size, is_complete,
     puzzle, grid, elapsed_ms, timer_status, moves)
  values ('33333333-3333-4333-8333-333333333333',
          'eeeeeeee-0000-4000-8000-000000000002', 2, 4, true,
          '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb,
          '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb, 1, 'complete', '[]'::jsonb)$q$),
  '23514', 'active sessions table rejects is_complete=true (completion lives in completed_games)');

-- 13-16) Anti-Knight completion pipeline + by_variant + dedupe -------------------
select is(tests.exec_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
  select public.app_create_or_update_session(
    'ffffffff-0000-4000-8000-000000000010'::uuid, 0,
    '{"schemaVersion":2,"size":9,"difficulty":"easy","variant":"anti_knight","variantVersion":1,
      "puzzle":[[1,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
                [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
                [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0]],
      "grid":[[1,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
              [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],
              [0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0]],
      "elapsedMs":500,"timerStatus":"complete","isComplete":false,
      "moves":[[0,1,0,2]]}'::jsonb)$q$),
  'ok', 'anti_knight 9x9 v2 session stores (variant metadata accepted, REQ-091(7))');

select is(
  tests.query_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
    select public.app_complete_session(
      'ffffffff-0000-4000-8000-000000000010'::uuid, 1, 600, 0, 0, 'key-1') as res$q$)
      -> 'progress' -> 'byVariant' -> 'anti_knight' ->> 'gamesCompleted', '1',
  'completion updates byVariant.anti_knight.gamesCompleted (§16.10.7)');

select is(
  tests.query_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
    select variant as v, variant_version as vv
      from public.completed_games
     where session_id = 'ffffffff-0000-4000-8000-000000000010'$q$) ->> 'v',
  'anti_knight', 'completed_games carries variant (schema v2 fields propagated)');

select is(
  tests.query_as('authenticated', '33333333-3333-4333-8333-333333333333', $q$
    select (public.app_complete_session(
      'ffffffff-0000-4000-8000-000000000010'::uuid, 1, 600, 0, 0) ->> 'alreadyCompleted') as a$q$)::text,
  'true', 'duplicate completion is idempotent (returns existing, unique owner+session)');

-- 17) completed pruning to 100 (oldest dropped; trigger fires for any writer) ----
insert into public.completed_games (owner_id, session_id, size, elapsed_ms, completed_at)
select '33333333-3333-4333-8333-333333333333',
       ('e0000000-0000-4000-8000-' || lpad(to_hex(i), 12, '0'))::uuid,
       4, i * 100, now() - make_interval(days => i)
  from generate_series(1, 105) as i;

select is((select count(*)::int from public.completed_games
           where owner_id = '33333333-3333-4333-8333-333333333333'), 100,
  'completed summaries pruned to max 100 (oldest first, §16.10.8)');

select * from finish();
rollback;
