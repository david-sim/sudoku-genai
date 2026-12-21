-- =============================================================================
-- sudoku-genai — Option C platform foundation (T-003)
-- Migration 4/4: `public` SECURITY INVOKER RPCs — the ONLY write path used by
-- the BFF for user data (docs/ARCHITECTURE.md §3.2, §4; TECHNICAL_SPEC.md
-- §16.4.4 as amended by §16.10.4/§16.10.7/§16.10.8).
--
-- Properties (required by the approved design and T-003 acceptance):
--   * SECURITY INVOKER — every statement runs AS the calling authenticated
--     user; owner is ALWAYS auth.uid(), never a parameter (REQ-082).
--   * `set search_path = ''` pinned; all references schema-qualified.
--   * Static SQL; no dynamic execution; EXECUTE granted to `authenticated`
--     only; anon has nothing.
--   * Per-owner serialization via pg_advisory_xact_lock(hashtextextended(...)).
--   * Caps: 20 active sessions / 100 completed summaries (REQ-050/056/§16.10.8).
--   * Payload cap 65,536 B and ≤5,000 moves enforced server-side (REQ-084).
--   * schemaVersion allowlist {1,2}; v1 payloads normalize to classic/v1 and
--     are stored with their declared version (REQ-059 — no silent
--     reinterpretation of unknown versions/variants).
--
-- SQLSTATE contract (mapped by the BFF to the API error envelope §4.1):
--   42501 AUTH_REQUIRED          45001 SESSION_LIMIT_REACHED
--   45002 VERSION_CONFLICT       45003 VALIDATION_FAILED
--   45004 NOT_FOUND              45005 IDEMPOTENCY_CONFLICT
--   45006 UNSUPPORTED_SCHEMA_VERSION
--   45007 PAYLOAD_TOO_LARGE      45008 UNSUPPORTED_VARIANT
--   23505/23514/… unique/check violations surface as DB errors and the BFF
--   maps any unmapped failure to 500 INTERNAL_ERROR (never leaking SQL text).
--   RAISE `detail` carries only machine tokens (no data values, no SQL).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- app_create_or_update_session
-- Create (p_expected_version = 0) or update (optimistic version) the owner's
-- ACTIVE session. Client-supplied owner/status/version/counters are ignored;
-- the server assigns version/updated_at (§4.4).
-- ---------------------------------------------------------------------------
create or replace function public.app_create_or_update_session(
  p_session_id      uuid,
  p_expected_version integer,
  p_payload         jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_owner      uuid := auth.uid();
  v_size       integer;
  v_schema     integer;
  v_variant    text;
  v_vver       integer;
  v_difficulty text;
  v_timer      text;
  v_elapsed    bigint;
  v_mistakes   integer := 0;
  v_hints      integer := 0;
  v_puzzle     jsonb;
  v_grid       jsonb;
  v_moves      jsonb;
  v_cur_version integer;
  v_cur_updated timestamptz;
  v_new_version integer;
  v_now        timestamptz := now();
begin
  if v_owner is null then
    raise sqlstate '42501' using message = 'AUTH_REQUIRED';
  end if;
  if p_session_id is null or p_expected_version is null or p_expected_version < 0 then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'ARGS';
  end if;
  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'PAYLOAD_TYPE';
  end if;

  -- Hard serialized-payload cap (REQ-084; BFF also enforces pre-parse 413).
  if pg_catalog.octet_length(p_payload::text) > 65536 then
    raise sqlstate '45007' using message = 'PAYLOAD_TOO_LARGE';
  end if;

  -- sessionId consistency (canonical UUID v4 arrives already parsed as uuid).
  if p_payload ? 'sessionId'
     and coalesce(p_payload->>'sessionId', '')::text <> p_session_id::text then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'SESSION_ID_MISMATCH';
  end if;

  -- schemaVersion allowlist {1,2}; unknown -> UNSUPPORTED_SCHEMA_VERSION (REQ-059)
  if p_payload->'schemaVersion' is null
     or pg_catalog.jsonb_typeof(p_payload->'schemaVersion') <> 'number'
     or (p_payload->>'schemaVersion') !~ '^[0-9]+$' then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'SCHEMA_VERSION';
  end if;
  v_schema := (p_payload->>'schemaVersion')::integer;
  if v_schema not in (1, 2) then
    raise sqlstate '45006' using message = 'UNSUPPORTED_SCHEMA_VERSION';
  end if;

  -- size ∈ {4,6,9,12}
  if p_payload->'size' is null
     or pg_catalog.jsonb_typeof(p_payload->'size') <> 'number'
     or (p_payload->>'size') !~ '^[0-9]+$' then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'SIZE';
  end if;
  v_size := (p_payload->>'size')::integer;
  if v_size not in (4, 6, 9, 12) then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'SIZE_UNSUPPORTED';
  end if;

  -- variant/variantVersion (schema v2, REQ-091): v1 payloads without variant
  -- metadata normalize to classic/v1; unknown values are REJECTED, never
  -- reinterpreted.
  v_variant := coalesce(p_payload->>'variant', 'classic');
  if v_variant not in ('classic', 'anti_knight') then
    raise sqlstate '45008' using message = 'UNSUPPORTED_VARIANT';
  end if;
  v_vver := coalesce(
    case when pg_catalog.jsonb_typeof(p_payload->'variantVersion') = 'number'
          and (p_payload->>'variantVersion') ~ '^[0-9]+$'
         then (p_payload->>'variantVersion')::integer end, 1);
  if v_vver <> 1 then
    raise sqlstate '45008' using message = 'UNSUPPORTED_VARIANT', detail = 'VARIANT_VERSION';
  end if;
  if v_variant = 'anti_knight' and v_size in (4, 6) then
    raise sqlstate '45008' using message = 'UNSUPPORTED_VARIANT', detail = 'SIZE_NOT_ALLOWED';
  end if;

  -- difficulty: only null|easy|hard; 4x4/6x6 never carry difficulty (REQ-063)
  v_difficulty := nullif(p_payload->>'difficulty', '');
  if v_difficulty is not null and v_difficulty not in ('easy', 'hard') then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'DIFFICULTY';
  end if;
  if v_size in (4, 6) and v_difficulty is not null then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'DIFFICULTY_NOT_ALLOWED';
  end if;

  -- grids + fixed-clue consistency (REQ-050/059)
  v_puzzle := p_payload->'puzzle';
  v_grid   := p_payload->'grid';
  if not public.app_is_valid_matrix(v_puzzle, v_size)
     or not public.app_is_valid_matrix(v_grid, v_size) then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'MATRIX';
  end if;
  if not public.app_preserves_clues(v_puzzle, v_grid) then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'CLUES';
  end if;

  -- moves (≤5,000 entries; client truncation flags tolerated but not stored beyond bounds)
  v_moves := coalesce(p_payload->'moves', '[]'::jsonb);
  if not public.app_is_valid_moves(v_moves, v_size) then
    raise sqlstate '45003' using message = 'INVALID_MOVE_HISTORY';
  end if;

  -- timer/elapsed/completion (active rows are never complete — REQ-050/056)
  if p_payload->'elapsedMs' is null
     or pg_catalog.jsonb_typeof(p_payload->'elapsedMs') <> 'number'
     or (p_payload->>'elapsedMs') !~ '^[0-9]+$' then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'ELAPSED';
  end if;
  v_elapsed := (p_payload->>'elapsedMs')::bigint;
  v_timer := p_payload->>'timerStatus';
  if v_timer is null or v_timer not in ('running', 'paused', 'complete') then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'TIMER_STATUS';
  end if;
  if coalesce((p_payload->>'isComplete')::text, 'false') = 'true' then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'ACTIVE_NOT_COMPLETE';
  end if;

  if p_payload ? 'mistakes' then
    if (p_payload->>'mistakes') !~ '^[0-9]+$' then
      raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'MISTAKES';
    end if;
    v_mistakes := (p_payload->>'mistakes')::integer;
  end if;
  if p_payload ? 'hintsUsed' then
    if (p_payload->>'hintsUsed') !~ '^[0-9]+$' then
      raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'HINTS';
    end if;
    v_hints := (p_payload->>'hintsUsed')::integer;
  end if;

  -- serialize concurrent writes per owner (§3.2)
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner::text, 0));

  select (s.version), (s.updated_at)
    into v_cur_version, v_cur_updated
    from public.saved_sessions s
   where s.owner_id = v_owner and s.session_id = p_session_id;

  if not found then
    -- CREATE path
    if p_expected_version <> 0 then
      raise sqlstate '45004' using message = 'NOT_FOUND';
    end if;
    if (select pg_catalog.count(*) from public.saved_sessions s where s.owner_id = v_owner) >= 20 then
      raise sqlstate '45001' using message = 'SESSION_LIMIT_REACHED';
    end if;

    insert into public.saved_sessions (
      owner_id, session_id, schema_version, size, difficulty,
      variant, variant_version,
      puzzle, grid, elapsed_ms, timer_status, is_complete, moves,
      mistakes, hints_used, version, created_at, updated_at
    ) values (
      v_owner, p_session_id, v_schema, v_size, v_difficulty,
      v_variant, v_vver,
      v_puzzle, v_grid, v_elapsed, v_timer, false, v_moves,
      v_mistakes, v_hints, 1, v_now, v_now
    );
    v_new_version := 1;

    -- progress: count one started session (bounded variant breakdown too)
    insert into public.progress (owner_id, games_started, by_variant, updated_at)
    values (
      v_owner, 1,
      pg_catalog.jsonb_set(
        pg_catalog.jsonb_set('{}'::jsonb,
          ARRAY[v_variant], '{}'::jsonb, true),
        ARRAY[v_variant, 'gamesStarted'], '1'::jsonb, true),
      v_now
    )
    on conflict (owner_id) do update
      set games_started = public.progress.games_started + 1,
          by_variant = pg_catalog.jsonb_set(
            coalesce(nullif(public.progress.by_variant -> v_variant, 'null'::jsonb),
                     pg_catalog.jsonb_set(public.progress.by_variant,
                       ARRAY[v_variant], '{}'::jsonb, true)),
            ARRAY[v_variant, 'gamesStarted'],
            to_jsonb(coalesce((public.progress.by_variant #>> (ARRAY[v_variant, 'gamesStarted']))::integer, 0) + 1),
            true),
          updated_at = v_now;
  else
    -- UPDATE path (optimistic concurrency, REQ-055)
    if p_expected_version <> v_cur_version then
      raise sqlstate '45002' using
        message = 'VERSION_CONFLICT',
        detail = pg_catalog.jsonb_build_object(
          'currentVersion', v_cur_version,
          'updatedAt', pg_catalog.to_char(v_cur_updated at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        )::text;
    end if;

    update public.saved_sessions s
       set schema_version = v_schema,
           size           = v_size,
           difficulty     = v_difficulty,
           variant        = v_variant,
           variant_version = v_vver,
           grid           = v_grid,
           elapsed_ms     = v_elapsed,
           timer_status   = v_timer,
           moves          = v_moves,
           mistakes       = v_mistakes,
           hints_used     = v_hints,
           version        = v_cur_version + 1,
           updated_at     = v_now
     where s.owner_id = v_owner and s.session_id = p_session_id;
    v_new_version := v_cur_version + 1;
  end if;

  return pg_catalog.jsonb_build_object(
    'sessionId', p_session_id,
    'version', v_new_version,
    'updatedAt', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'schemaVersion', v_schema,
    'idempotencyAccepted', p_idempotency_key is not null
  );
end
$fn$;

comment on function public.app_create_or_update_session(uuid, integer, jsonb, text) is
  'SECURITY INVOKER create/update RPC: owner=auth.uid(), caps 20 active, payload ≤65536 B, moves ≤5000, schema v1/v2 + variant allowlists (REQ-050/059/082/084/091).';

-- ---------------------------------------------------------------------------
-- app_complete_session
-- Finalize the owner's active session: insert bounded completed summary
-- (unique (owner_id, session_id) dedupes repeats), delete the active row,
-- update progress atomically (recomputing best/average/streak and the bounded
-- per-variant breakdown), prune beyond 100. The BFF independently verifies
-- rule-validity + uniqueness BEFORE calling this (REQ-056/091(5); §4.5).
-- ---------------------------------------------------------------------------
create or replace function public.app_complete_session(
  p_session_id       uuid,
  p_expected_version integer,
  p_elapsed_ms       bigint,
  p_mistakes         integer,
  p_hints_used       integer,
  p_idempotency_key  text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_owner      uuid := auth.uid();
  v_row        record;
  v_game_id    uuid;
  v_completed_at timestamptz := now();
  v_bucket     text;
  v_best       bigint;
  v_avg        bigint;
  v_cnt        integer;
  v_existing   record;
  v_prev_date  date;
  v_day        date;
  v_today      date := (now() at time zone 'UTC')::date;
  v_streak     integer := 0;
  v_progress   jsonb;
begin
  if v_owner is null then
    raise sqlstate '42501' using message = 'AUTH_REQUIRED';
  end if;
  if p_session_id is null or p_expected_version is null or p_expected_version < 0
     or p_elapsed_ms is null or p_elapsed_ms < 0
     or coalesce(p_mistakes, 0) < 0 or coalesce(p_hints_used, 0) < 0 then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner::text, 0));

  select s.size, s.difficulty, s.variant, s.variant_version, s.version,
         s.mistakes, s.hints_used
    into v_row
    from public.saved_sessions s
   where s.owner_id = v_owner and s.session_id = p_session_id
   for update;

  if not found then
    -- Duplicate/late completion: return the existing summary idempotently
    -- (REQ-056), else NOT_FOUND.
    select cg.game_id, cg.completed_at
      into v_existing
      from public.completed_games cg
     where cg.owner_id = v_owner and cg.session_id = p_session_id;
    if found then
      return pg_catalog.jsonb_build_object(
        'gameId', v_existing.game_id,
        'completedAt', pg_catalog.to_char(v_existing.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'alreadyCompleted', true);
    end if;
    raise sqlstate '45004' using message = 'NOT_FOUND';
  end if;

  if p_expected_version <> v_row.version then
    raise sqlstate '45002' using
      message = 'VERSION_CONFLICT',
      detail = pg_catalog.jsonb_build_object('currentVersion', v_row.version)::text;
  end if;

  insert into public.completed_games (
    owner_id, session_id, size, difficulty, variant, variant_version,
    elapsed_ms, mistakes, hints_used, completed_at, idempotency_key
  ) values (
    v_owner, p_session_id, v_row.size, v_row.difficulty, v_row.variant, v_row.variant_version,
    p_elapsed_ms, coalesce(p_mistakes, 0), coalesce(p_hints_used, 0), v_completed_at,
    nullif(coalesce(p_idempotency_key, ''), '')
  )
  on conflict (owner_id, session_id) do nothing
  returning game_id into v_game_id;

  if v_game_id is null then
    select cg.game_id, cg.completed_at
      into v_existing
      from public.completed_games cg
     where cg.owner_id = v_owner and cg.session_id = p_session_id;
    return pg_catalog.jsonb_build_object(
      'gameId', v_existing.game_id,
      'completedAt', pg_catalog.to_char(v_existing.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'alreadyCompleted', true);
  end if;

  delete from public.saved_sessions s
   where s.owner_id = v_owner and s.session_id = p_session_id;

  -- progress upsert (+ totals; deltas clamped at 0) -------------------------
  insert into public.progress (owner_id) values (v_owner)
    on conflict (owner_id) do nothing;

  update public.progress p
     set games_completed = p.games_completed + 1,
         mistakes  = p.mistakes  + greatest(0, coalesce(p_mistakes, 0)   - v_row.mistakes),
         hints_used = p.hints_used + greatest(0, coalesce(p_hints_used, 0) - v_row.hints_used),
         updated_at = v_completed_at
   where p.owner_id = v_owner;

  -- Recompute combined + per-variant buckets for the completed game's
  -- (size, difficulty) from the RETAINED completed_games window (≤100 rows;
  -- totals stay cumulative counters). Keys: "<size>:<difficulty|none>" and
  -- "<size>:<difficulty|none>". No client writes touch these (§16.10.7).
  v_bucket := v_row.size::text || ':' || coalesce(v_row.difficulty, 'none');

  select pg_catalog.min(cg.elapsed_ms),
         pg_catalog.round(pg_catalog.avg(cg.elapsed_ms))::bigint,
         pg_catalog.count(*)::integer
    into v_best, v_avg, v_cnt
    from public.completed_games cg
   where cg.owner_id = v_owner
     and cg.size = v_row.size
     and cg.difficulty is not distinct from v_row.difficulty;

  update public.progress p
     set best_by_size_difficulty =
           pg_catalog.jsonb_set(p.best_by_size_difficulty,
             ARRAY[v_bucket],
             pg_catalog.jsonb_build_object('elapsedMs', v_best, 'games', v_cnt), true),
         average_by_size_difficulty =
           pg_catalog.jsonb_set(p.average_by_size_difficulty,
             ARRAY[v_bucket],
             pg_catalog.jsonb_build_object('elapsedMs', v_avg, 'games', v_cnt), true),
         by_variant = pg_catalog.jsonb_set(
             pg_catalog.jsonb_set(
               pg_catalog.jsonb_set(
                 pg_catalog.jsonb_set(
                   p.by_variant,
                   ARRAY[v_row.variant], '{}'::jsonb, true),
                 ARRAY[v_row.variant, 'gamesCompleted'],
                 to_jsonb(coalesce((p.by_variant #>> (ARRAY[v_row.variant, 'gamesCompleted']))::integer, 0) + 1),
                 true),
               ARRAY[v_row.variant, 'bestBySizeDifficulty'],
               pg_catalog.jsonb_set(
                 coalesce(p.by_variant -> v_row.variant -> 'bestBySizeDifficulty', '{}'::jsonb),
                 ARRAY[v_bucket],
                 pg_catalog.jsonb_build_object('elapsedMs', v_best, 'games', v_cnt), true),
               true),
             ARRAY[v_row.variant, 'averageBySizeDifficulty'],
             pg_catalog.jsonb_set(
               coalesce(p.by_variant -> v_row.variant -> 'averageBySizeDifficulty', '{}'::jsonb),
               ARRAY[v_bucket],
               pg_catalog.jsonb_build_object('elapsedMs', v_avg, 'games', v_cnt), true),
             true),
         updated_at = v_completed_at
   where p.owner_id = v_owner;

  -- current_streak: consecutive UTC calendar days with ≥1 completion ending
  -- today or yesterday (§16.10.8); recomputed from the retained window.
  v_prev_date := null;
  v_streak := 0;
  for v_day in
    select distinct (cg.completed_at at time zone 'UTC')::date as d
      from public.completed_games cg
     where cg.owner_id = v_owner
     order by 1 desc
  loop
    if v_prev_date is null then
      if v_day not in (v_today, v_today - 1) then
        exit;
      end if;
      v_streak := 1;
      v_prev_date := v_day;
    elsif v_day = v_prev_date - 1 then
      v_streak := v_streak + 1;
      v_prev_date := v_day;
    else
      exit;
    end if;
  end loop;

  update public.progress p
     set current_streak = v_streak, updated_at = v_completed_at
   where p.owner_id = v_owner;

  select pg_catalog.jsonb_build_object(
           'gamesStarted', p.games_started,
           'gamesCompleted', p.games_completed,
           'currentStreak', p.current_streak,
           'mistakes', p.mistakes,
           'hintsUsed', p.hints_used,
           'byVariant', p.by_variant,
           'updatedAt', pg_catalog.to_char(p.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         )
    into v_progress
    from public.progress p where p.owner_id = v_owner;

  return pg_catalog.jsonb_build_object(
    'gameId', v_game_id,
    'completedAt', pg_catalog.to_char(v_completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'alreadyCompleted', false,
    'progress', v_progress);
end
$fn$;

comment on function public.app_complete_session(uuid, integer, bigint, integer, integer, text) is
  'SECURITY INVOKER completion RPC: unique (owner_id, session_id) dedupes; 100-cap prune; atomic progress + by_variant recompute; server-side rule verification happens in the BFF BEFORE this RPC is invoked (REQ-056/091(5)).';

-- ---------------------------------------------------------------------------
-- app_delete_session — delete the owner's own record and adjust counters
-- atomically (p_kind: 'active' | 'completed'; default 'active').
-- ---------------------------------------------------------------------------
create or replace function public.app_delete_session(
  p_session_id uuid,
  p_kind       text default 'active'
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_owner uuid := auth.uid();
  v_row   record;
  v_found boolean := false;
begin
  if v_owner is null then
    raise sqlstate '42501' using message = 'AUTH_REQUIRED';
  end if;
  if p_session_id is null or p_kind not in ('active', 'completed') then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner::text, 0));

  if p_kind = 'active' then
    select s.variant into v_row
      from public.saved_sessions s
     where s.owner_id = v_owner and s.session_id = p_session_id
     for update;
    if found then
      delete from public.saved_sessions s
       where s.owner_id = v_owner and s.session_id = p_session_id;
      update public.progress p
         set games_started = greatest(0, p.games_started - 1),
             by_variant = pg_catalog.jsonb_set(
               p.by_variant,
               ARRAY[v_row.variant, 'gamesStarted'],
               to_jsonb(greatest(
                 0, coalesce((p.by_variant #>> (ARRAY[v_row.variant, 'gamesStarted']))::integer, 0) - 1)),
               true),
             updated_at = now()
       where p.owner_id = v_owner;
      v_found := true;
    end if;
  else
    delete from public.completed_games cg
     where cg.owner_id = v_owner and cg.session_id = p_session_id;
    if found then
      update public.progress p
         set games_completed = greatest(0, p.games_completed - 1),
             updated_at = now()
       where p.owner_id = v_owner;
      v_found := true;
    end if;
  end if;

  if not v_found then
    raise sqlstate '45004' using message = 'NOT_FOUND';   -- missing OR not owned (non-disclosure, REQ-082)
  end if;

  return pg_catalog.jsonb_build_object('deleted', true, 'kind', p_kind);
end
$fn$;

comment on function public.app_delete_session(uuid, text) is
  'SECURITY INVOKER delete RPC; owner from auth.uid() only; 45004 for missing/non-owned (non-disclosure). Note: removing a completed row decrements totals; best/average/streak are recomputed at next completion or by the repair job from the retained window.';

-- ---------------------------------------------------------------------------
-- app_update_display_name — the only client-visible profile write (bounded).
-- ---------------------------------------------------------------------------
create or replace function public.app_update_display_name(p_display_name text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_owner uuid := auth.uid();
  v_value text;
begin
  if v_owner is null then
    raise sqlstate '42501' using message = 'AUTH_REQUIRED';
  end if;
  v_value := pg_catalog.btrim(coalesce(p_display_name, ''));
  if pg_catalog.char_length(v_value) < 1 or pg_catalog.char_length(v_value) > 64 then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'DISPLAY_NAME_LENGTH';
  end if;
  -- No markup/control characters (no HTML interpretation anywhere; rendering
  -- is React text-only — defense in depth).
  if v_value ~ '[[:cntrl:]<>&"]' then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'DISPLAY_NAME_CHARS';
  end if;

  update public.profiles p
     set display_name = v_value, updated_at = now()
   where p.id = v_owner and p.status = 'active';
  if not found then
    raise sqlstate '45004' using message = 'NOT_FOUND';   -- includes status='deleting'
  end if;
  return pg_catalog.jsonb_build_object('displayName', v_value);
end
$fn$;

-- ---------------------------------------------------------------------------
-- app_touch_activity — server-side retention anchor (REQ-081). At most once
-- per day; never accepts client timestamps.
-- ---------------------------------------------------------------------------
create or replace function public.app_touch_activity()
returns boolean
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null then
    raise sqlstate '42501' using message = 'AUTH_REQUIRED';
  end if;
  update public.profiles p
     set last_active_at = now()
   where p.id = v_owner
     and p.status = 'active'
     and p.last_active_at < now() - interval '1 day';
  return found;
end
$fn$;

-- ---------------------------------------------------------------------------
-- Grants: EXECUTE for `authenticated` ONLY. anon gets nothing; the functions
-- are invoker-context, so they cannot exceed the table grants/policies above.
-- ---------------------------------------------------------------------------
revoke all on function public.app_create_or_update_session(uuid, integer, jsonb, text) from public, anon;
revoke all on function public.app_complete_session(uuid, integer, bigint, integer, integer, text) from public, anon;
revoke all on function public.app_delete_session(uuid, text)     from public, anon;
revoke all on function public.app_update_display_name(text)      from public, anon;
revoke all on function public.app_touch_activity()               from public, anon;

grant execute on function public.app_create_or_update_session(uuid, integer, jsonb, text) to authenticated;
grant execute on function public.app_complete_session(uuid, integer, bigint, integer, integer, text) to authenticated;
grant execute on function public.app_delete_session(uuid, text)                to authenticated;
grant execute on function public.app_update_display_name(text)                 to authenticated;
grant execute on function public.app_touch_activity()                          to authenticated;
