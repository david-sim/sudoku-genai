-- =============================================================================
-- T-003 plain-SQL integration assertions (no pgTAP dependency).
--
-- Verifies REAL behaviour of supabase/migrations against a genuine PostgreSQL
-- 16 server: RLS isolation, SECURITY INVOKER RPC enforcement, session caps,
-- auth.users cascade purge and the bff_private privilege boundary. Fallback
-- for environments without the Supabase CLI (which `supabase test db` needs
-- for the pgTAP suites in supabase/tests/database/).
--
-- Run via supabase/tests/local/run_local_docker.ps1 (or .sh): throwaway
-- postgres:16-alpine container, roles_stub.sql, migrations in order, then
-- THIS file; container destroyed afterwards. Nothing touches the real project.
--
-- Semantics mirrored from the migrations (do not "fix" this file by relaxing
-- these; fix the migration instead and re-run):
--   app_create_or_update_session(uuid, expected_version, payload, idem?) -> jsonb
--   app_complete_session(uuid, expected_version, elapsed_ms, mistakes, hints, idem?) -> jsonb
--   app_delete_session(uuid, kind='active') -> jsonb | 45004
--   45001 SESSION_LIMIT | 45002 VERSION_CONFLICT | 45003 VALIDATION |
--   45004 NOT_FOUND     | 45007 PAYLOAD_TOO_LARGE | 45008 UNSUPPORTED_VARIANT
--   app_private.get_profile_status(uuid) / begin_account_deletion(uuid)
--
-- Each bff_private section (5) runs inside an explicit transaction that is
-- ROLLED BACK; client-role sections commit as psql autocommit statements
-- against this throwaway container, which is destroyed by the runner.
-- =============================================================================

\set ON_ERROR_STOP on
set client_min_messages = notice;

-- =========================================================================
-- 0. Seed identities the way the BFF's service_role provisioning would
--    (superuser here == table owner; profiles.google_sub is server-set, so no
--    client role may insert — exactly the boundary we want).
-- =========================================================================
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'alice@example.invalid'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'bob@example.invalid'),
  ('cccccccc-0000-4000-8000-000000000003', 'carol@example.invalid');

insert into public.profiles (id, google_sub, email) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'google-alice-sub', 'alice@example.invalid'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'google-bob-sub',   'bob@example.invalid'),
  ('cccccccc-0000-4000-8000-000000000003', 'google-carol-sub', 'carol@example.invalid');

-- =========================================================================
-- 1. Stub roles cannot bypass RLS
-- =========================================================================
do $$
begin
  if exists (select 1 from pg_roles
              where rolname in ('anon', 'authenticated') and rolbypassrls) then
    raise exception 'ASSERTION FAILED: client stub role has BYPASSRLS';
  end if;
  if not exists (select 1 from pg_roles
                  where rolname = 'service_role' and rolbypassrls) then
    raise exception 'ASSERTION FAILED: service_role stub missing/not BYPASSRLS';
  end if;
  raise notice 'ok - 1 stub role bypass flags';
end $$;

-- =========================================================================
-- 2. Alice creates + updates her session through the INVOKER RPCs
-- =========================================================================
do $$
declare res jsonb;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000001"}';

  select public.app_create_or_update_session(
    'aaaaaaaa-0000-4000-8000-0000000000a1'::uuid, 0,
    $j${
      "sessionId": "aaaaaaaa-0000-4000-8000-0000000000a1",
      "schemaVersion": 2, "size": 4,
      "variant": "classic", "variantVersion": 1,
      "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
      "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
      "moves": [], "elapsedMs": 1000, "timerStatus": "running"
    }$j$::jsonb
  ) into res;
  if res->>'version' <> '1' then
    raise exception 'ASSERTION FAILED: create returned %', res;
  end if;

  -- optimistic concurrency: stale version must 45002
  begin
    perform public.app_create_or_update_session(
      'aaaaaaaa-0000-4000-8000-0000000000a1'::uuid, 0,
      $j${
        "schemaVersion": 2, "size": 4, "variant": "classic", "variantVersion": 1,
        "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "moves": [], "elapsedMs": 2000, "timerStatus": "running"
      }$j$::jsonb);
    raise exception 'ASSERTION FAILED: stale expected_version accepted';
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45002' then
        raise exception 'ASSERTION FAILED: stale update gave %', sqlstate;
      end if;
  end;

  -- unsupported variant must 45008 (never reinterpreted)
  begin
    perform public.app_create_or_update_session(
      'aaaaaaaa-0000-4000-8000-0000000000a2'::uuid, 0,
      $j${
        "schemaVersion": 2, "size": 4, "variant": "diagonal_sudoku", "variantVersion": 1,
        "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "moves": [], "elapsedMs": 1, "timerStatus": "running"
      }$j$::jsonb);
    raise exception 'ASSERTION FAILED: unknown variant accepted';
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45008' then
        raise exception 'ASSERTION FAILED: unknown variant gave %', sqlstate;
      end if;
  end;

  -- oversized payload must 45007 (build a >65,536 B grid array)
  begin
    perform public.app_create_or_update_session(
      'aaaaaaaa-0000-4000-8000-0000000000a3'::uuid, 0,
      jsonb_build_object(
        'schemaVersion', 2, 'size', 4, 'variant', 'classic', 'variantVersion', 1,
        'puzzle', '[[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]]'::jsonb,
        'grid',   '[[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]]'::jsonb,
        'moves', (select jsonb_agg(jsonb_build_object('pad', md5(i::text), 'move', '[1,1,1,1]'::jsonb))
                    from generate_series(1, 1200) i),
        'elapsedMs', 1, 'timerStatus', 'running'));
    raise exception 'ASSERTION FAILED: 65,536-byte payload cap not enforced';
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45007' then
        raise exception 'ASSERTION FAILED: oversized payload gave %', sqlstate;
      end if;
  end;

  raise notice 'ok - 2 create / version-conflict / variant / payload caps';
end $$;

-- =========================================================================
-- 3. Bob cannot see or touch alice's row (real RLS, non-disclosure errors)
-- =========================================================================
do $$
declare n int; res jsonb;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-000000000002"}';

  select count(*) into n from public.saved_sessions;
  if n <> 0 then
    raise exception 'ASSERTION FAILED: bob sees % saved_sessions rows', n;
  end if;

  select count(*) into n from public.profiles;
  if n <> 1 then
    raise exception 'ASSERTION FAILED: bob sees % profiles rows (expect only his own)', n;
  end if;

  begin
    select public.app_delete_session('aaaaaaaa-0000-4000-8000-0000000000a1'::uuid) into res;
    raise exception 'ASSERTION FAILED: bob deleted alice session (%)', res;
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45004' then
        raise exception 'ASSERTION FAILED: bob delete gave % / %', sqlstate, sqlerrm;
      end if;
  end;

  -- bob cannot even update the row directly (RLS USING makes it invisible)
  begin
    update public.saved_sessions set elapsed_ms = 0
     where session_id = 'aaaaaaaa-0000-4000-8000-0000000000a1';
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'ASSERTION FAILED: bob updated % of alice rows', n; end if;
  exception
    when insufficient_privilege then null; -- also acceptable
  end;

  raise notice 'ok - 3 cross-owner isolation through RLS + 45004';
end $$;

-- =========================================================================
-- 4. Alice completes: active row moves to completed_games, progress +
--    by_variant recomputed atomically
-- =========================================================================
do $$
declare res jsonb; n int; completed text;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000001"}';

  select public.app_complete_session(
    'aaaaaaaa-0000-4000-8000-0000000000a1'::uuid, 1, 5000, 2, 3
  ) into res;
  if res ? 'gameId' then null; else
    raise exception 'ASSERTION FAILED: complete returned %', res;
  end if;

  completed := res #>> '{progress,byVariant,classic,gamesCompleted}';
  if completed is distinct from '1' then
    raise exception 'ASSERTION FAILED: byVariant.classic.gamesCompleted = %',
      coalesce(completed, 'null');
  end if;
  if res #>> '{progress,currentStreak}' is distinct from '1' then
    raise exception 'ASSERTION FAILED: currentStreak = %', res #>> '{progress,currentStreak}';
  end if;

  select count(*) into n from public.saved_sessions;
  if n <> 0 then raise exception 'ASSERTION FAILED: active row survived completion'; end if;
  select count(*) into n from public.completed_games;
  if n <> 1 then raise exception 'ASSERTION FAILED: completed_games rows = %', n; end if;

  -- completing twice must NOT duplicate (unique (owner_id, session_id))
  begin
    select public.app_complete_session(
      'aaaaaaaa-0000-4000-8000-0000000000a1'::uuid, 1, 5000, 2, 3
    ) into res;
    if (res->>'alreadyCompleted')::boolean then
      null; -- dedupe acknowledged
    else
      raise exception 'ASSERTION FAILED: double complete returned %', res;
    end if;
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45004' then
        raise exception 'ASSERTION FAILED: double complete gave % / %', sqlstate, sqlerrm;
      end if; -- NOT_FOUND: active row gone — also correct
  end;

  raise notice 'ok - 4 completion: move, byVariant, streak, dedupe';
end $$;

-- =========================================================================
-- 5. bff_private privilege boundary (SET ROLE as superuser; temp LOGIN is NOT
--    required — SET ROLE ignores the LOGIN attribute)
-- =========================================================================
begin;
set role bff_private;

do $$
begin
  perform count(*) from app_private.bff_sessions;
  perform count(*) from app_private.oauth_states;
  perform count(*) from app_private.rate_limits;
  perform count(*) from app_private.idempotency_keys;
  raise notice 'ok - 5a bff_private reads app_private tables';
end $$;

do $$
begin
  perform count(*) from public.profiles;
  raise exception 'ASSERTION FAILED: bff_private could SELECT public.profiles';
exception
  when insufficient_privilege then
    raise notice 'ok - 5b bff_private public access -> 42501';
end $$;

do $$
begin
  execute 'insert into public.saved_sessions (owner_id, session_id, size, puzzle, grid, elapsed_ms, timer_status, moves)
           values (gen_random_uuid(), gen_random_uuid(), 4, ''[]''::jsonb, ''[]''::jsonb, 0, ''running'', ''[]''::jsonb)';
  raise exception 'ASSERTION FAILED: bff_private could INSERT public.saved_sessions';
exception
  when insufficient_privilege then
    null; -- expected
end $$;

do $$
declare st text; revoked int;
begin
  st := app_private.get_profile_status('aaaaaaaa-0000-4000-8000-000000000001');
  if st is distinct from 'active' then
    raise exception 'ASSERTION FAILED: get_profile_status = %', st;
  end if;
  revoked := app_private.begin_account_deletion('bbbbbbbb-0000-4000-8000-000000000002');
  if app_private.get_profile_status('bbbbbbbb-0000-4000-8000-000000000002') <> 'deleting' then
    raise exception 'ASSERTION FAILED: begin_account_deletion did not flip status';
  end if;
  raise notice 'ok - 5c definer helpers work (revoked % sessions)', revoked;
end $$;

reset role;
rollback;

-- =========================================================================
-- 6. account-deletion cascade: removing auth.users purges EVERYTHING owned
--    (profiles / saved / completed / progress / app_private rows) — this is
--    what the Supabase Admin API user-delete triggers (REQ-081, no tombstones)
-- =========================================================================
-- give bob one active row first (as himself, through the RPC):
do $$
declare res jsonb;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-000000000002"}';
  select public.app_create_or_update_session(
    'bbbbbbbb-0000-4000-8000-0000000000b1'::uuid, 0,
    $j${
      "schemaVersion": 2, "size": 4, "variant": "classic", "variantVersion": 1,
      "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
      "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
      "moves": [], "elapsedMs": 1, "timerStatus": "running"
    }$j$::jsonb) into res;
end $$;

-- re-activate bob's profile first: section 5's begin_account_deletion was
-- rolled back, so bob is still 'active'. Now the actual auth.users cascade:
delete from auth.users where id = 'bbbbbbbb-0000-4000-8000-000000000002';

do $$
declare n int;
begin
  select count(*) into n from public.profiles        where id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if n <> 0 then raise exception 'ASSERTION FAILED: profile survived cascade'; end if;
  select count(*) into n from public.saved_sessions where owner_id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if n <> 0 then raise exception 'ASSERTION FAILED: saved_sessions survived cascade'; end if;
  select count(*) into n from public.completed_games where owner_id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if n <> 0 then raise exception 'ASSERTION FAILED: completed_games survived cascade'; end if;
  select count(*) into n from public.progress        where owner_id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if n <> 0 then raise exception 'ASSERTION FAILED: progress survived cascade'; end if;
  select count(*) into n from app_private.bff_sessions s where s.user_id = 'bbbbbbbb-0000-4000-8000-000000000002';
  if n <> 0 then raise exception 'ASSERTION FAILED: bff_sessions survived cascade'; end if;
  raise notice 'ok - 6 auth.users cascade purges all owned rows';
end $$;

-- =========================================================================
-- 7. active-session cap: 20 accepted, 21st -> 45001 (Carol)
-- =========================================================================
do $$
declare i int; res jsonb;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"cccccccc-0000-4000-8000-000000000003"}';
  for i in 1..20 loop
    select public.app_create_or_update_session(
      ('cccccccc-0000-4000-8000-' || lpad(to_hex(i), 12, '0'))::uuid, 0,
      $j${
        "schemaVersion": 2, "size": 4, "variant": "classic", "variantVersion": 1,
        "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "moves": [], "elapsedMs": 1, "timerStatus": "running"
      }$j$::jsonb) into res;
    if res->>'version' <> '1' then
      raise exception 'ASSERTION FAILED: creating session % returned %', i, res;
    end if;
  end loop;
  begin
    select public.app_create_or_update_session(
      'cccccccc-0000-4000-8000-000000000021'::uuid, 0,
      $j${
        "schemaVersion": 2, "size": 4, "variant": "classic", "variantVersion": 1,
        "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
        "moves": [], "elapsedMs": 1, "timerStatus": "running"
      }$j$::jsonb) into res;
    raise exception 'ASSERTION FAILED: 21st active session accepted (%)', res;
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45001' then
        raise exception 'ASSERTION FAILED: 21st session gave % / %', sqlstate, sqlerrm;
      end if;
  end;
  raise notice 'ok - 7 active-session cap 20';
end $$;

-- completing one frees a slot (active rows leave saved_sessions on completion)
do $$
declare res jsonb;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"cccccccc-0000-4000-8000-000000000003"}';
  select public.app_complete_session(
    'cccccccc-0000-4000-8000-000000000001'::uuid, 1, 9000, 0, 0) into res;
  select public.app_create_or_update_session(
    'cccccccc-0000-4000-8000-000000000021'::uuid, 0,
    $j${
      "schemaVersion": 2, "size": 4, "variant": "classic", "variantVersion": 1,
      "puzzle": [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
      "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]],
      "moves": [], "elapsedMs": 1, "timerStatus": "running"
    }$j$::jsonb) into res;
  if res->>'version' <> '1' then
    raise exception 'ASSERTION FAILED: post-completion create returned %', res;
  end if;
  raise notice 'ok - 7b completion frees an active slot';
end $$;

-- =========================================================================
-- 8. column-level grant: display_name writable, google_sub immutable to client
-- =========================================================================
do $$
declare n int;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"cccccccc-0000-4000-8000-000000000003"}';

  update public.profiles set display_name = 'Carole'
   where id = 'cccccccc-0000-4000-8000-000000000003';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'ASSERTION FAILED: display_name update affected % rows', n; end if;

  begin
    update public.profiles set google_sub = 'attacker-sub'
     where id = 'cccccccc-0000-4000-8000-000000000003';
    raise exception 'ASSERTION FAILED: client rewrote google_sub';
  exception
    when insufficient_privilege then
      raise notice 'ok - 8 display_name OK / google_sub -> 42501';
  end;
end $$;

-- =========================================================================
-- 9. C1: profile 'deleting' -> completed_games DELETE and progress UPDATE are
--    blocked (uniform active-profile gate on owner DML policies). The real
--    flow flips status via app_private.begin_account_deletion; superuser
--    simulates the flip here. Restoring 'active' must un-block (gate is
--    status-specific, not data loss).
-- =========================================================================
update public.profiles set status = 'deleting'
 where id = 'cccccccc-0000-4000-8000-000000000003';

do $$
declare n int; v_before integer; v_after integer;
begin
  select games_started into v_before from public.progress
   where owner_id = 'cccccccc-0000-4000-8000-000000000003';

  set local role authenticated;
  set local request.jwt.claims = '{"sub":"cccccccc-0000-4000-8000-000000000003"}';

  delete from public.completed_games
   where owner_id = 'cccccccc-0000-4000-8000-000000000003';
  get diagnostics n = row_count;
  if n <> 0 then
    raise exception 'ASSERTION FAILED: deleting profile deleted % completed rows', n;
  end if;

  update public.progress set games_started = 999999
   where owner_id = 'cccccccc-0000-4000-8000-000000000003';
  get diagnostics n = row_count;
  if n <> 0 then
    raise exception 'ASSERTION FAILED: deleting profile updated % progress rows', n;
  end if;

  reset role;  -- superuser re-activates the profile (simulates rollback of the deletion)
  update public.profiles set status = 'active'
   where id = 'cccccccc-0000-4000-8000-000000000003';

  set local role authenticated;
  set local request.jwt.claims = '{"sub":"cccccccc-0000-4000-8000-000000000003"}';
  update public.progress set games_started = games_started
   where owner_id = 'cccccccc-0000-4000-8000-000000000003';
  get diagnostics n = row_count;
  if n <> 1 then
    raise exception 'ASSERTION FAILED: active profile progress update affected % rows', n;
  end if;

  reset role;
  select count(*) into n from public.completed_games
   where owner_id = 'cccccccc-0000-4000-8000-000000000003';
  if n <> 1 then raise exception 'ASSERTION FAILED: completed_games rows = % (want 1)', n; end if;
  select games_started into v_after from public.progress
   where owner_id = 'cccccccc-0000-4000-8000-000000000003';
  if v_after is distinct from v_before then
    raise exception 'ASSERTION FAILED: progress overwritten (% -> %)', v_before, v_after;
  end if;
  raise notice 'ok - 9 C1 deleting-profile gate blocks + un-blocks correctly';
end $$;

-- =========================================================================
-- 10. R1: direct saved_sessions UPDATE is column-narrowed to the RPC write
--     set; excluded columns raise 42501; version may only advance exactly +1
--     (trigger guard), so REST cannot skip or roll back optimistic versions.
-- =========================================================================
do $$
declare n int;
begin
  set local role authenticated;
  set local request.jwt.claims = '{"sub":"cccccccc-0000-4000-8000-000000000003"}';

  -- allowed: RPC column set with version exactly +1
  update public.saved_sessions
     set elapsed_ms = 1234, version = version + 1, updated_at = now()
   where session_id = 'cccccccc-0000-4000-8000-000000000021';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'ASSERTION FAILED: narrow update affected %', n; end if;

  -- excluded by the column grant -> 42501
  begin
    update public.saved_sessions set is_complete = true
     where session_id = 'cccccccc-0000-4000-8000-000000000021';
    raise exception 'ASSERTION FAILED: client flipped is_complete directly';
  exception
    when insufficient_privilege then null;
  end;
  begin
    update public.saved_sessions
       set puzzle = '[[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]'::jsonb
     where session_id = 'cccccccc-0000-4000-8000-000000000021';
    raise exception 'ASSERTION FAILED: client rewrote puzzle directly';
  exception
    when insufficient_privilege then null;
  end;

  -- trigger guard: version jump rejected even for granted columns
  begin
    update public.saved_sessions set version = version + 5
     where session_id = 'cccccccc-0000-4000-8000-000000000021';
    raise exception 'ASSERTION FAILED: version jumped by 5';
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45003' then
        raise exception 'ASSERTION FAILED: version jump gave % / %', sqlstate, sqlerrm;
      end if;
  end;
  begin
    update public.saved_sessions set version = version - 1
     where session_id = 'cccccccc-0000-4000-8000-000000000021';
    raise exception 'ASSERTION FAILED: version rolled back';
  exception
    when others then
      if sqlerrm like 'ASSERTION FAILED%' then raise; end if;
      if sqlstate <> '45003' then
        raise exception 'ASSERTION FAILED: version rollback gave % / %', sqlstate, sqlerrm;
      end if;
  end;
  raise notice 'ok - 10 R1 column grant + version=old+1 guard';
end $$;

-- =========================================================================
-- 11. C2: Supabase-style default privileges (emulated in roles_stub.sql)
--     must be revoked by migration 1 — objects created afterwards are
--     invisible to anon/authenticated. Includes a control grant proving the
--     probe is not vacuous.
-- =========================================================================
do $$
begin
  -- control: re-grant a fresh default mid-suite, prove the probe detects it
  execute 'alter default privileges in schema public grant select on tables to anon';
  create table public.zz_default_probe_control (id int);
  if not pg_catalog.has_table_privilege('anon', 'public.zz_default_probe_control', 'select') then
    raise exception 'ASSERTION FAILED: control probe got no auto-grant — probe cannot detect re-grants';
  end if;
  drop table public.zz_default_probe_control;
  execute 'alter default privileges in schema public revoke all on tables from anon';

  -- actual post-migration state (same role that ran the migrations):
  create table public.zz_default_probe (id int);
  if pg_catalog.has_table_privilege('anon', 'public.zz_default_probe', 'select')
     or pg_catalog.has_table_privilege('authenticated', 'public.zz_default_probe', 'select')
     or pg_catalog.has_table_privilege('authenticated', 'public.zz_default_probe', 'insert') then
    raise exception 'ASSERTION FAILED: future public tables still default-granted to client roles';
  end if;
  drop table public.zz_default_probe;
  raise notice 'ok - 11 C2 default privileges revoked (control + probe)';
end $$;

-- =========================================================================
-- 12. R2 + R4 tightening visible in the live catalog, and the R4 boundary
--     behaviourally enforced (30-byte blob rejected, 31-byte accepted).
-- =========================================================================
do $$
declare w text; n bigint;
begin
  select with_check into w from pg_policies
   where schemaname = 'public' and tablename = 'profiles'
     and policyname = 'app_helpers_profiles_update';
  if w is null or w not like '%''deleting''%' or w like '%''active''%' then
    raise exception 'ASSERTION FAILED: app_helpers_profiles_update with_check = %', coalesce(w, 'null');
  end if;

  select count(*) into n from pg_constraint c
    join pg_namespace nn on nn.oid = c.connamespace
   where nn.nspname = 'app_private' and c.contype = 'c'
     and (pg_get_constraintdef(c.oid) like '%>= 28%'
          or pg_get_constraintdef(c.oid) like '%between 28%');
  if n <> 0 then
    raise exception 'ASSERTION FAILED: % ciphertext checks still allow <31-byte blobs', n;
  end if;
  select count(*) into n from pg_constraint c
    join pg_namespace nn on nn.oid = c.connamespace
   where nn.nspname = 'app_private' and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%octet_length%'
     and (pg_get_constraintdef(c.oid) like '%>= 31%'
          or pg_get_constraintdef(c.oid) like '%between 31%');
  if n <> 3 then
    raise exception 'ASSERTION FAILED: expected 3 31-byte-bounded ciphertext checks, found %', n;
  end if;
  raise notice 'ok - 12a R2 helper policy + R4 blob bounds in catalog';
end $$;

do $$
begin
  begin
    insert into app_private.bff_sessions (
      id_hash, user_id,
      access_token_ciphertext, access_token_key_id, access_token_expires_at,
      refresh_token_ciphertext, refresh_token_key_id,
      csrf_token_hash, idle_expires_at, absolute_expires_at
    ) values (
      repeat('a', 64), 'aaaaaaaa-0000-4000-8000-000000000001',
      decode(repeat('00', 30), 'hex'), 'v1', now() + interval '1 hour',
      decode(repeat('00', 30), 'hex'), 'v1',
      repeat('b', 64), now() + interval '1 day', now() + interval '2 days'
    );
    raise exception 'ASSERTION FAILED: 30-byte ciphertext blob accepted (R4 bound missing)';
  exception
    when check_violation then null;
  end;

  insert into app_private.bff_sessions (
    id_hash, user_id,
    access_token_ciphertext, access_token_key_id, access_token_expires_at,
    refresh_token_ciphertext, refresh_token_key_id,
    csrf_token_hash, idle_expires_at, absolute_expires_at
  ) values (
    repeat('a', 64), 'aaaaaaaa-0000-4000-8000-000000000001',
    decode(repeat('00', 31), 'hex'), 'v1', now() + interval '1 hour',
    decode(repeat('00', 31), 'hex'), 'v1',
    repeat('b', 64), now() + interval '1 day', now() + interval '2 days'
  );
  delete from app_private.bff_sessions where id_hash = repeat('a', 64);
  raise notice 'ok - 12b R4 boundary: 30 B rejected, 31 B accepted';
end $$;

select 'T-003 INTEGRATION ASSERTIONS: ALL PASSED' as result;
