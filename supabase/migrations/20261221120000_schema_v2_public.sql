-- =============================================================================
-- sudoku-genai — Option C platform foundation (T-003)
-- Migration 1/4: `public` schema v2 user-data tables + RLS + grants + indexes.
--
-- Design authority:
--   docs/ARCHITECTURE.md §3.2 (schema v2), §3.3 (migrations), §4.4/§4.6 (bounds)
--   docs/harness/TECHNICAL_SPEC.md §16.4.4 as amended by §16.10.4 / §16.10.7
-- Requirements: REQ-050 (session record), REQ-059 (schema v2 + bounds),
--   REQ-082 (server-side ownership/RLS), REQ-084 (payload/move caps),
--   REQ-091 (variant/variant_version, Anti-Knight 9/12 only).
--
-- Notes:
--   * Schema v2 carries `variant` / `variant_version` on sessions and completed
--     games, and a bounded `by_variant` aggregate on progress (§16.10.7).
--   * NO `deletion_tombstones` table is created anywhere in this baseline: the
--     backup requirement was removed (D-022/REQ-081, §16.10.6). No PITR /
--     backup-expiry / tombstone guarantee is provided or implied.
--   * No secrets appear in this file. The `bff_private` login password is set
--     out-of-band by the operator (migration 3 only creates the role).
--   * LOAD-BEARING ASSUMPTION (C3): all client writes flow through the
--     SECURITY INVOKER RPCs in migration 4. The `authenticated` DML grants
--     below exist SOLELY because a SECURITY INVOKER function executes with the
--     calling role's table privileges — without them every RPC would fail
--     42501. SA-07 disposition: those DML grants are COLUMN-LEVEL and pinned to
--     the minimal write set of the RPCs (see the grants block below): direct
--     REST writers get no identity/derivation columns — completed_games.game_id,
--     progress.owner_id / progress.schema_version (and every other progress
--     INSERT target beyond the RPC bootstrap set), and all saved_sessions
--     INSERT-excluded columns on UPDATE are refused 42501 regardless of RLS.
--     DELETE has no column granularity in PostgreSQL and is granted only where
--     an INVOKER RPC (or the prune trigger) deletes. They are safe ONLY because
--     the browser never holds a Supabase JWT (ADR-8): the BFF is the sole
--     holder of user tokens and invokes these RPCs on the user's behalf. The
--     grants are bounded by owner-scoped RLS (an auth.uid() ownership test +
--     the active-profile gate on every policy), trigger caps (20 active
--     sessions / 100 completed summaries, version = old + 1, puzzle/identity
--     immutability) and table constraints (grid/move/clue validation).
--     Residual trust model (R3, documented): a holder of an authenticated
--     credential can still write ITS OWN rows through the RPC column set —
--     self-writes to saved_sessions / completed_games / progress aggregates and
--     the display_name/last_active_at self-touch; progress is recomputable from
--     stored rows, so the exposure stays self-integrity per user, never
--     cross-user. Completion verification (§4.5 rule-validity + uniqueness) is
--     a BFF responsibility BEFORE calling the RPC — the DB RPC stores what the
--     caller submits and does not verify a solve. The write matrix is pinned by
--     contract assertions in supabase/tests/local/integration_assertions.sql
--     (section 13) and supabase/tests/database/02_rls_isolation.sql.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Validation helpers (no table access; used by checks and RPCs)
-- ---------------------------------------------------------------------------

-- N x N matrix of JSON numbers, integral, 0..N (0 = empty cell).
create or replace function public.app_is_valid_matrix(p_value jsonb, p_size integer)
returns boolean
language sql
stable
strict
security invoker
set search_path = ''
as $$
  select pg_catalog.jsonb_typeof(p_value) = 'array'
     and pg_catalog.jsonb_array_length(p_value) = p_size
     and not exists (
           select 1
             from pg_catalog.jsonb_array_elements(p_value) as r(row_value)
            where pg_catalog.jsonb_typeof(r.row_value) <> 'array'
               or pg_catalog.jsonb_array_length(r.row_value) <> p_size
               or exists (
                    select 1
                      from pg_catalog.jsonb_array_elements(r.row_value) as c(cell_value)
                     where pg_catalog.jsonb_typeof(c.cell_value) <> 'number'
                        or (c.cell_value #>> '{}')::numeric
                           <> pg_catalog.floor((c.cell_value #>> '{}')::numeric)
                        or (c.cell_value #>> '{}')::numeric < 0
                        or (c.cell_value #>> '{}')::numeric > p_size)
         )
$$;

-- Moves: array of [row, col, previousValue, newValue] integer tuples,
-- each 0..size; server upper bound 5,000 entries (REQ-059/§16.10.8; the
-- client retains the most recent 4,000 and flags truncation).
create or replace function public.app_is_valid_moves(p_value jsonb, p_size integer)
returns boolean
language sql
stable
strict
security invoker
set search_path = ''
as $$
  select pg_catalog.jsonb_typeof(p_value) = 'array'
     and pg_catalog.jsonb_array_length(p_value) <= 5000
     and not exists (
           select 1
             from pg_catalog.jsonb_array_elements(p_value) as m(move)
            where pg_catalog.jsonb_typeof(m.move) <> 'array'
               or pg_catalog.jsonb_array_length(m.move) <> 4
               or exists (
                    select 1
                      from pg_catalog.jsonb_array_elements(m.move) as e(entry_value)
                     where pg_catalog.jsonb_typeof(e.entry_value) <> 'number'
                        or (e.entry_value #>> '{}')::numeric
                           <> pg_catalog.floor((e.entry_value #>> '{}')::numeric)
                        or (e.entry_value #>> '{}')::numeric < 0
                        or (e.entry_value #>> '{}')::numeric > p_size)
         )
$$;

-- Fixed clues of the original puzzle must still be present in the grid.
-- Wrapped in an IMMUTABLE function because CHECK constraints may not contain
-- direct subqueries.
create or replace function public.app_preserves_clues(p_puzzle jsonb, p_grid jsonb)
returns boolean
language sql
immutable
strict
security invoker
set search_path = ''
as $$
  select not exists (
         select 1
           from pg_catalog.jsonb_array_elements(p_puzzle)
                with ordinality as pr(row_value, row_ordinal)
          where exists (
                select 1
                  from pg_catalog.jsonb_array_elements(pr.row_value)
                       with ordinality as pc(cell_value, col_ordinal)
                 where (pc.cell_value #>> '{}')::int <> 0
                   and (p_grid -> (pr.row_ordinal::integer - 1) -> (pc.col_ordinal::integer - 1))
                       is distinct from pc.cell_value))
$$;

comment on function public.app_preserves_clues(jsonb, jsonb) is
  'True iff every non-zero clue of the puzzle still equals the grid cell (REQ-050).';

-- ---------------------------------------------------------------------------
-- public.profiles — one row per Supabase auth user (REQ-045, REQ-080, REQ-081)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id              uuid primary key references auth.users (id) on delete cascade,
  google_sub      text not null unique,      -- server-verified Google subject; never email, never client input (REQ-045)
  email           text check (email is null or char_length(email) <= 320),
  display_name    text check (display_name is null or char_length(display_name) <= 64),
  status          text not null default 'active'
                  check (status in ('active', 'deleting')),
  schema_version  integer not null default 1 check (schema_version in (1, 2)),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  last_active_at  timestamptz not null default now()   -- server-side only; drives the inactivity purge (REQ-081: cleanup starts at 23 months 15 days, guaranteed ≤ 24 months)
);

comment on table public.profiles is
  'Identity profile keyed by Supabase auth.users.id with immutable unique google_sub. No tokens, no avatar (REQ-080 minimal PII).';
comment on column public.profiles.last_active_at is
  'Retention anchor (REQ-081): inactive-account cleanup starts 23 months 15 days after this (15-day operational buffer before the 24-month limit); primary deletion purge is immediate on success and ≤ 30 days via retry. No backup guarantee (§16.10.6).';

create index if not exists profiles_last_active_at_idx
  on public.profiles (last_active_at);

-- ---------------------------------------------------------------------------
-- public.saved_sessions — ACTIVE sessions only, max 20 per owner
-- ---------------------------------------------------------------------------
create table if not exists public.saved_sessions (
  owner_id        uuid not null references public.profiles (id) on delete cascade,
  session_id      uuid not null,
  schema_version  integer not null default 2 check (schema_version in (1, 2)),
  size            integer not null check (size in (4, 6, 9, 12)),
  difficulty      text check (difficulty is null or difficulty in ('easy', 'hard')),
  -- schema v2 variant metadata (REQ-091; §16.10.7) --------------------------
  variant         text not null default 'classic'
                  check (variant in ('classic', 'anti_knight')),
  variant_version integer not null default 1 check (variant_version >= 1),
  -----------------------------------------------------------------------------
  puzzle          jsonb not null check (pg_catalog.jsonb_typeof(puzzle) = 'array'),
  grid            jsonb not null check (pg_catalog.jsonb_typeof(grid) = 'array'),
  elapsed_ms      bigint not null check (elapsed_ms >= 0),
  timer_status    text not null check (timer_status in ('running', 'paused', 'complete')),
  is_complete     boolean not null default false check (is_complete = false),  -- active rows only; completion moves data to completed_games
  moves           jsonb not null check (pg_catalog.jsonb_typeof(moves) = 'array'),
  mistakes        integer not null default 0 check (mistakes >= 0),
  hints_used      integer not null default 0 check (hints_used >= 0),
  version         integer not null default 1 check (version >= 1),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (owner_id, session_id),
  -- Anti-Knight is offered on 9x9/12x12 only (REQ-091; §16.10.7)
  constraint saved_sessions_variant_size_chk
    check (variant <> 'anti_knight' or size in (9, 12)),
  -- only rule version 1 exists today; unknown versions must be rejected, never reinterpreted (REQ-059)
  constraint saved_sessions_variant_version_chk
    check (variant_version = 1),
  -- fixed clues must be preserved inside grid (derived from puzzle[i][j] <> 0)
  constraint saved_sessions_clues_chk
    check (public.app_is_valid_matrix(puzzle, size)
       and public.app_is_valid_matrix(grid, size)
       and public.app_preserves_clues(puzzle, grid)),
  -- per-column defense-in-depth guards; the full serialized payload cap of
  -- 65,536 bytes (REQ-084) is enforced in app_create_or_update_session and by
  -- the BFF pre-parse (413).
  constraint saved_sessions_moves_chk
    check (public.app_is_valid_moves(moves, size)),
  constraint saved_sessions_puzzle_bytes_chk check (pg_catalog.octet_length(puzzle::text) <= 65536),
  constraint saved_sessions_grid_bytes_chk   check (pg_catalog.octet_length(grid::text)   <= 65536),
  constraint saved_sessions_moves_bytes_chk  check (pg_catalog.octet_length(moves::text)  <= 65536)
);

comment on table public.saved_sessions is
  'Active saved sessions (schema v2: variant/variant_version), max 20 per owner, payload ≤ 65,536 B (REQ-050/059/084).';

create index if not exists saved_sessions_owner_updated_idx
  on public.saved_sessions (owner_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- public.completed_games — bounded completion summary, max 100 per owner
-- ---------------------------------------------------------------------------
create table if not exists public.completed_games (
  owner_id        uuid not null references public.profiles (id) on delete cascade,
  game_id         uuid not null default pg_catalog.gen_random_uuid(),
  session_id      uuid not null,
  size            integer not null check (size in (4, 6, 9, 12)),
  difficulty      text check (difficulty is null or difficulty in ('easy', 'hard')),
  variant         text not null default 'classic'
                  check (variant in ('classic', 'anti_knight')),
  variant_version integer not null default 1 check (variant_version >= 1),
  elapsed_ms      bigint not null check (elapsed_ms >= 0),
  mistakes        integer not null default 0 check (mistakes >= 0),
  hints_used      integer not null default 0 check (hints_used >= 0),
  completed_at    timestamptz not null default now(),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 200),
  primary key (owner_id, game_id),
  unique (owner_id, session_id),   -- duplicate-completion prevention (REQ-056)
  unique (owner_id, game_id),
  constraint completed_games_variant_size_chk
    check (variant <> 'anti_knight' or size in (9, 12)),
  constraint completed_games_variant_version_chk check (variant_version = 1)
);

comment on table public.completed_games is
  'Bounded completion summaries (no full move history), max 100 per owner, oldest pruned by trigger/RPC (REQ-056/091).';

create index if not exists completed_games_owner_completed_idx
  on public.completed_games (owner_id, completed_at desc);

-- ---------------------------------------------------------------------------
-- public.progress — one aggregate row per owner (REQ-050, REQ-091 §16.10.7)
-- ---------------------------------------------------------------------------
create table if not exists public.progress (
  owner_id                    uuid primary key references public.profiles (id) on delete cascade,
  games_started               integer not null default 0 check (games_started >= 0),
  games_completed             integer not null default 0 check (games_completed >= 0),
  best_by_size_difficulty     jsonb not null default '{}'::jsonb,
  average_by_size_difficulty  jsonb not null default '{}'::jsonb,
  current_streak              integer not null default 0 check (current_streak >= 0),
  mistakes                    bigint not null default 0 check (mistakes >= 0),
  hints_used                  bigint not null default 0 check (hints_used >= 0),
  -- bounded per-variant breakdown; keys limited to classic/anti_knight;
  -- recomputed inside app_complete_session; never written by clients (§16.10.7)
  by_variant                  jsonb not null default '{}'::jsonb,
  schema_version              integer not null default 2 check (schema_version in (1, 2)),
  updated_at                  timestamptz not null default now()
);

comment on table public.progress is
  'Owner-scoped aggregates. completion_percent is derived at read (games_completed/games_started*100, capped 100). No client writes; updated only inside RPCs.';

-- ---------------------------------------------------------------------------
-- RLS: enabled + forced on every public table; owner-only policies.
-- A profile with status 'deleting' can read/write NOTHING through PostgREST
-- even with a replayed JWT (§16.10.4 (e) — defense in depth; the primary block
-- is immediate bff_sessions deletion).
-- ---------------------------------------------------------------------------
alter table public.profiles       enable row level security;
alter table public.profiles       force  row level security;
alter table public.saved_sessions enable row level security;
alter table public.saved_sessions force  row level security;
alter table public.completed_games enable row level security;
alter table public.completed_games force  row level security;
alter table public.progress        enable row level security;
alter table public.progress        force  row level security;

-- profiles ------------------------------------------------------------------
-- Owner may read their own ACTIVE profile only; a 'deleting' profile is
-- invisible/non-writable. The BFF service path uses app_private helpers.
create policy profiles_owner_select
  on public.profiles for select to authenticated
  using (id = auth.uid() and status = 'active');

create policy profiles_owner_update_display
  on public.profiles for update to authenticated
  using (id = auth.uid() and status = 'active')
  with check (id = auth.uid() and status = 'active');
  -- column grant below limits UPDATE to (display_name, updated_at) only.

-- saved_sessions ------------------------------------------------------------
create policy saved_sessions_owner_select
  on public.saved_sessions for select to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'));

create policy saved_sessions_owner_insert
  on public.saved_sessions for insert to authenticated
  with check (owner_id = auth.uid()
              and exists (select 1 from public.profiles pr
                           where pr.id = auth.uid() and pr.status = 'active'));

create policy saved_sessions_owner_update
  on public.saved_sessions for update to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'))
  with check (owner_id = auth.uid());

create policy saved_sessions_owner_delete
  on public.saved_sessions for delete to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'));

-- completed_games -----------------------------------------------------------
create policy completed_games_owner_select
  on public.completed_games for select to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'));

create policy completed_games_owner_insert
  on public.completed_games for insert to authenticated
  with check (owner_id = auth.uid()
              and exists (select 1 from public.profiles pr
                           where pr.id = auth.uid() and pr.status = 'active'));

-- C1: uniform 'active profile' gate — a 'deleting' profile can DELETE nothing,
-- matching the select/insert policies above.
create policy completed_games_owner_delete
  on public.completed_games for delete to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'));

-- progress ------------------------------------------------------------------
create policy progress_owner_select
  on public.progress for select to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'));

create policy progress_owner_insert
  on public.progress for insert to authenticated
  with check (owner_id = auth.uid()
              and exists (select 1 from public.profiles pr
                           where pr.id = auth.uid() and pr.status = 'active'));

-- C1: active-profile gate on BOTH USING and WITH CHECK — a 'deleting' profile
-- can neither read/modify its progress nor write new progress rows.
create policy progress_owner_update
  on public.progress for update to authenticated
  using (owner_id = auth.uid()
         and exists (select 1 from public.profiles pr
                      where pr.id = auth.uid() and pr.status = 'active'))
  with check (owner_id = auth.uid()
              and exists (select 1 from public.profiles pr
                           where pr.id = auth.uid() and pr.status = 'active'));

-- ---------------------------------------------------------------------------
-- Grants: explicit. anon gets NOTHING. authenticated gets SELECT plus the
-- narrow DML required by the SECURITY INVOKER RPCs (migration 4) — see the
-- load-bearing-assumption note in this file's header (C3). Supabase installs
-- ALTER DEFAULT PRIVILEGES that auto-grant every NEW public-schema object to
-- anon/authenticated; revoke those defaults FIRST so any future DDL (later
-- migrations, CI, manual SQL) is invisible to client roles until explicitly
-- granted here. Objects created before this statement are stripped by the
-- explicit revokes below.
-- ---------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

revoke all on table public.profiles        from public, anon, authenticated, service_role;
revoke all on table public.saved_sessions  from public, anon, authenticated, service_role;
revoke all on table public.completed_games from public, anon, authenticated, service_role;
revoke all on table public.progress        from public, anon, authenticated, service_role;

grant select on table public.profiles, public.saved_sessions,
                public.completed_games, public.progress
  to authenticated;

-- Narrow profile write surface: only the RPCs' actual column needs.
grant update (display_name, updated_at, last_active_at) on table public.profiles to authenticated;

-- Session/game/progress DML used exclusively through the SECURITY INVOKER
-- RPCs; every statement remains owner-scoped by RLS WITH CHECK and bounded
-- by the table constraints + trigger caps above/below.
-- SA-07: the grants below are the MINIMAL COLUMN SET the RPCs write — a
-- direct REST write can neither exceed an RPC's write surface nor touch
-- identity/derivation columns at all:
--   * saved_sessions INSERT lists exactly the app_create_or_update_session
--     column list (is_complete is named by the RPC but the table CHECK pins it
--     to false; version/created_at are named but trigger/constraint-guarded).
--   * R1: saved_sessions UPDATE is column-narrowed to exactly the columns
--     app_create_or_update_session writes. owner_id, session_id, puzzle,
--     is_complete and created_at are NOT writable through the client role at
--     all. `version` stays in the grant because the INVOKER RPC itself writes
--     version = old + 1; the immutability trigger below pins EVERY update
--     (direct REST included) to version = old.version + 1, so a REST writer
--     cannot roll back or skip versions.
--   * completed_games INSERT excludes game_id: clients can never pre-pick or
--     overwrite a game id; it is always the server-side gen_random_uuid()
--     default. There is NO completed_games UPDATE grant (rows are
--     insert-once / delete-only), so stored summaries are immutable to direct
--     writes. DELETE is table-level (no column variant) and is required by
--     app_complete_session, app_delete_session and the 100-cap prune trigger —
--     owner-scoped by RLS.
--   * progress INSERT is limited to the bootstrap set the RPCs actually name
--     (owner_id, games_started, by_variant, updated_at); progress UPDATE covers
--     only the recomputable aggregates the RPCs SET, and EXCLUDES owner_id and
--     schema_version, so a REST writer can never re-key a progress row to
--     another owner nor spoof the row's schema version.
--   * progress DELETE is NOT granted (rows leave only via the auth.users
--     cascade); profiles INSERT/DELETE are NOT granted (service path only).
grant insert (owner_id, session_id, schema_version, size, difficulty,
              variant, variant_version, puzzle, grid, elapsed_ms,
              timer_status, is_complete, moves, mistakes, hints_used,
              version, created_at, updated_at)
  on table public.saved_sessions to authenticated;
grant update (schema_version, size, difficulty, variant, variant_version,
              grid, elapsed_ms, timer_status, moves, mistakes, hints_used,
              version, updated_at)
  on table public.saved_sessions to authenticated;
grant delete on table public.saved_sessions to authenticated;

grant insert (owner_id, session_id, size, difficulty, variant,
              variant_version, elapsed_ms, mistakes, hints_used,
              completed_at, idempotency_key)
  on table public.completed_games to authenticated;
grant delete on table public.completed_games to authenticated;

grant insert (owner_id, games_started, by_variant, updated_at)
  on table public.progress to authenticated;
grant update (games_started, games_completed, best_by_size_difficulty,
              average_by_size_difficulty, current_streak, mistakes,
              hints_used, by_variant, updated_at)
  on table public.progress to authenticated;

-- service_role keeps its normal Supabase BYPASSRLS service path (used by the
-- BFF Admin operations only; never for ordinary user data access §16.10.4):
-- profile provisioning on first Google login, status flips for deletion, and
-- read-back for reconciliation. No grants on saved_sessions/completed_games/
-- progress — those belong to the user's own RLS path.
grant select, insert, update on table public.profiles to service_role;

-- ---------------------------------------------------------------------------
-- Defense-in-depth triggers (apply even to direct REST writes):
-- ---------------------------------------------------------------------------

-- Cap: max 20 active sessions per owner (REQ-050/§16.10.8). The RPC enforces
-- this under an advisory lock; this trigger is the backstop.
create or replace function public.app_saved_sessions_cap()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (select pg_catalog.count(*) from public.saved_sessions s
       where s.owner_id = new.owner_id) >= 20 then
    raise sqlstate '45001' using message = 'SESSION_LIMIT_REACHED';
  end if;
  return new;
end
$$;

create trigger saved_sessions_cap_insert
  before insert on public.saved_sessions
  for each row execute function public.app_saved_sessions_cap();

-- Fixed clues are immutable on update (REQ-050: puzzle is the original clue grid).
create or replace function public.app_saved_sessions_immutable()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.puzzle is distinct from old.puzzle then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'IMMUTABLE_FIELD:puzzle';
  end if;
  if new.session_id is distinct from old.session_id
     or new.owner_id is distinct from old.owner_id then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'IMMUTABLE_FIELD:identity';
  end if;
  -- R1 companion: the narrowed column grant keeps `version` writable (the
  -- INVOKER RPC bumps it); this guard restricts every update to exactly +1.
  if new.version is distinct from old.version + 1 then
    raise sqlstate '45003' using message = 'VALIDATION_FAILED', detail = 'IMMUTABLE_FIELD:version';
  end if;
  return new;
end
$$;

create trigger saved_sessions_immutable_update
  before update on public.saved_sessions
  for each row execute function public.app_saved_sessions_immutable();

-- Cap: max 100 completed summaries per owner — oldest pruned automatically
-- (REQ-056/§16.10.8). Deterministic tie-break on (completed_at desc, game_id desc).
create or replace function public.app_completed_games_prune()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  delete from public.completed_games cg
   where cg.owner_id = new.owner_id
     and cg.game_id not in (
           select g.owner_id_game
             from (select cg2.game_id as owner_id_game
                     from public.completed_games cg2
                    where cg2.owner_id = new.owner_id
                    order by cg2.completed_at desc, cg2.game_id desc
                    limit 100) g
         );
  return new;
end
$$;

create trigger completed_games_prune_insert
  after insert on public.completed_games
  for each row execute function public.app_completed_games_prune();

-- Grant EXECUTE on the validation helpers to authenticated: the SECURITY
-- INVOKER RPC path (and constraint/trigger evaluation) runs AS authenticated,
-- so it needs these; anon never does. Nobody else is granted.
grant execute on function public.app_is_valid_matrix(jsonb, integer) to authenticated;
grant execute on function public.app_is_valid_moves(jsonb, integer)  to authenticated;
grant execute on function public.app_preserves_clues(jsonb, jsonb)   to authenticated;
grant execute on function public.app_saved_sessions_cap()            to authenticated;
grant execute on function public.app_saved_sessions_immutable()      to authenticated;
grant execute on function public.app_completed_games_prune()         to authenticated;

revoke all on function public.app_is_valid_matrix(jsonb, integer)    from public, anon;
revoke all on function public.app_is_valid_moves(jsonb, integer)     from public, anon;
revoke all on function public.app_preserves_clues(jsonb, jsonb)      from public, anon;
revoke all on function public.app_saved_sessions_cap()               from public, anon;
revoke all on function public.app_saved_sessions_immutable()         from public, anon;
revoke all on function public.app_completed_games_prune()            from public, anon;
