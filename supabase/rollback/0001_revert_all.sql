-- =============================================================================
-- sudoku-genai — Option C platform foundation (T-003)
-- ROLLBACK for migrations 20261221120200/120300 order-sensitive revert.
--
-- FOR ISOLATED TEST PROJECTS ONLY (docs/ARCHITECTURE.md §3.3: "migrations must
-- apply cleanly up/down against an isolated test project — never production").
-- Restores the pre-T-003 database state: drops RPCs, helpers, policies,
-- app_private tables/schema, public v2 tables/triggers and finally the
-- bff_private role (and, on pre-A-13 databases only, the legacy
-- app_private_defowner role) — roles must go LAST: DROP ROLE fails
-- while grants on still-existing objects reference them). Data loss by design.
-- Re-running `supabase db reset` applies migrations in order instead.
-- NOTE: migration 1's `alter default privileges in schema public revoke ...`
-- (C2) is intentionally NOT re-granted here — leaving the hardened default
-- post-rollback is fail-closed; a full `db reset` restores baseline defaults.
-- =============================================================================

-- 4) RPCs -------------------------------------------------------------------
drop function if exists public.app_touch_activity();
drop function if exists public.app_update_display_name(text);
drop function if exists public.app_delete_session(uuid, text);
drop function if exists public.app_complete_session(uuid, integer, bigint, integer, integer, text);
drop function if exists public.app_create_or_update_session(uuid, integer, jsonb, text);

-- 3) app_private helper functions + policies ---------------------------------
drop function if exists app_private.begin_account_deletion(uuid);
drop function if exists app_private.get_profile_status(uuid);
drop policy   if exists app_helpers_profiles_update on public.profiles;
drop policy   if exists app_helpers_profiles_select on public.profiles;

-- 2) app_private tables + schema (carries all app_private grants) ------------
drop table if exists app_private.idempotency_keys;
drop table if exists app_private.rate_limits;
drop table if exists app_private.oauth_states;
drop table if exists app_private.bff_sessions;
drop schema  if exists app_private cascade;

-- 1) public tables + triggers + policies + helpers ----------------------------
drop trigger if exists completed_games_prune_insert on public.completed_games;
drop trigger if exists saved_sessions_immutable_update on public.saved_sessions;
drop trigger if exists saved_sessions_cap_insert on public.saved_sessions;
drop function if exists public.app_completed_games_prune();
drop function if exists public.app_saved_sessions_immutable();
drop function if exists public.app_saved_sessions_cap();

drop policy if exists progress_owner_update         on public.progress;
drop policy if exists progress_owner_insert         on public.progress;
drop policy if exists progress_owner_select         on public.progress;
drop policy if exists completed_games_owner_delete  on public.completed_games;
drop policy if exists completed_games_owner_insert  on public.completed_games;
drop policy if exists completed_games_owner_select  on public.completed_games;
drop policy if exists saved_sessions_owner_delete   on public.saved_sessions;
drop policy if exists saved_sessions_owner_update   on public.saved_sessions;
drop policy if exists saved_sessions_owner_insert   on public.saved_sessions;
drop policy if exists saved_sessions_owner_select   on public.saved_sessions;
drop policy if exists profiles_owner_update_display on public.profiles;
drop policy if exists profiles_owner_select         on public.profiles;

drop table if exists public.progress;
drop table if exists public.completed_games;
drop table if exists public.saved_sessions;
drop table if exists public.profiles;

drop function if exists public.app_is_valid_moves(jsonb, integer);
drop function if exists public.app_is_valid_matrix(jsonb, integer);
drop function if exists public.app_preserves_clues(jsonb, jsonb);

-- 0) roles last ---------------------------------------------------------------
-- A-13: migration 3/4 no longer creates the dedicated definer-owner role, so the
-- unguarded `revoke all on schema public from app_private_defowner` that used to
-- sit here is gone — against an A-13 database that role does not exist and the
-- bare revoke aborted the entire revert (ON_ERROR_STOP) before bff_private could
-- be dropped. The `drop role if exists` below still cleans the legacy role up on
-- a pre-A-13 database; if that one reports a dependency error there, revoke its
-- remaining grants by hand first.
drop role if exists app_private_defowner;
revoke connect on database postgres from bff_private;
drop role if exists bff_private;
