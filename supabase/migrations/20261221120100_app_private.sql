-- =============================================================================
-- sudoku-genai — Option C platform foundation (T-003)
-- Migration 2/4: `app_private` schema — server-only BFF state.
--
-- Design authority:
--   docs/ARCHITECTURE.md §3.2 (app_private), §5.1 (session model S1)
--   docs/harness/TECHNICAL_SPEC.md §16.10.3.1 (bff_sessions columns, crypto),
--   §16.10.3.2 (oauth_states), §16.10.3.4 (rate_limits), §16.10.4 (split).
-- Requirements: REQ-040/045 (server-side session state), REQ-083 (token
--   handling — ciphertext + hashes only, never plaintext), REQ-084 (rate
--   limiting/idempotency substrate), REQ-080/081 (no PII beyond hashes; no
--   tombstone table because the backup requirement was removed).
--
-- Security stance:
--   * `app_private` is NOT exposed through the Supabase Data API (PostgREST
--     exposes `public` only; never add app_private to exposed schemas) and has
--     NO grants to anon/authenticated. It is reached over a direct Postgres
--     connection by the least-privilege role `bff_private` (migration 3).
--   * RLS is deliberately NOT enabled here: access control is schema+grant
--     based and `bff_private` is NOBYPASSRLS; enabling RLS on these tables
--     would break its DML (documented decision — defense comes from grants,
--     no public exposure, and the least-privilege role).
--   * No plaintext tokens, CSRF values, raw IPs or PII are ever stored:
--     tokens/verifiers are AES-256-GCM ciphertexts (api/lib/crypto.py),
--     session ids / CSRF tokens / IPs are stored only as (H)MAC hashes.
-- =============================================================================

create schema if not exists app_private;

-- Lock the schema down first; grants are re-added narrowly in migration 3.
revoke all on schema app_private from public, anon, authenticated, service_role;
alter default privileges in schema app_private revoke all on tables    from public, anon, authenticated, service_role;
alter default privileges in schema app_private revoke all on functions from public, anon, authenticated, service_role;
alter default privileges in schema app_private revoke all on sequences from public, anon, authenticated, service_role;

comment on schema app_private is
  'Server-only (BFF) state. Never exposed via PostgREST; accessed by role bff_private over direct TLS Postgres. Not backed up/restored under any guarantee (REQ-081, §16.10.6).';

-- ---------------------------------------------------------------------------
-- app_private.bff_sessions — server-side BFF sessions (§16.10.3.1)
-- id_hash is SHA-256 of the opaque __Host-session cookie value (hex, 64 chars).
-- A leaked dump yields no usable cookies and no usable tokens.
-- ---------------------------------------------------------------------------
create table if not exists app_private.bff_sessions (
  id_hash                   text primary key
                            check (char_length(id_hash) = 64 and id_hash ~ '^[0-9a-f]{64}$'),
  user_id                   uuid not null references auth.users (id) on delete cascade,
  -- R4: minimum AES-GCM blob = version(1) + kidlen(1) + kid(>=1) + nonce(12)
  -- + tag(16) = 31 bytes; see api/lib/crypto.py pack format.
  access_token_ciphertext   bytea not null check (pg_catalog.octet_length(access_token_ciphertext) between 31 and 16384),
  access_token_key_id       text not null check (char_length(access_token_key_id) between 1 and 64),
  access_token_expires_at   timestamptz not null,
  refresh_token_ciphertext  bytea not null check (pg_catalog.octet_length(refresh_token_ciphertext) between 31 and 16384),
  refresh_token_key_id      text not null check (char_length(refresh_token_key_id) between 1 and 64),
  csrf_token_hash           text not null
                            check (char_length(csrf_token_hash) = 64 and csrf_token_hash ~ '^[0-9a-f]{64}$'),
  created_at                timestamptz not null default now(),
  last_seen_at              timestamptz not null default now(),
  idle_expires_at           timestamptz not null,     -- 14-day sliding, extended ≤1x/10 min (§5.1)
  absolute_expires_at       timestamptz not null,     -- 30 days from sign-in, never extended
  revoked_at                timestamptz null,
  revoke_reason             text null check (revoke_reason is null or char_length(revoke_reason) <= 64),
  constraint bff_sessions_expiry_order_chk
    check (idle_expires_at <= absolute_expires_at and absolute_expires_at > created_at)
);

comment on table app_private.bff_sessions is
  'S1 server-side sessions. Only SHA-256(id_hash) of the cookie plus AES-256-GCM token ciphertexts (AAD-bound to id_hash + token type). On account deletion rows are deleted immediately; auth.users cascade covers residue (REQ-081/083).';

create index if not exists bff_sessions_user_idx        on app_private.bff_sessions (user_id);
create index if not exists bff_sessions_absolute_idx    on app_private.bff_sessions (absolute_expires_at);
create index if not exists bff_sessions_active_idx      on app_private.bff_sessions (idle_expires_at) where revoked_at is null;

-- ---------------------------------------------------------------------------
-- app_private.oauth_states — single-use OAuth state + PKCE verifier (§5.2)
-- ---------------------------------------------------------------------------
create table if not exists app_private.oauth_states (
  state_hash                 text primary key
                             check (char_length(state_hash) = 64 and state_hash ~ '^[0-9a-f]{64}$'),
  code_verifier_ciphertext   bytea not null check (pg_catalog.octet_length(code_verifier_ciphertext) between 31 and 4096), -- R4: min packed blob 31 B
  key_id                     text not null check (char_length(key_id) between 1 and 64),
  created_at                 timestamptz not null default now(),
  expires_at                 timestamptz not null,
  consumed_at                timestamptz null,
  constraint oauth_states_ttl_chk
    check (expires_at > created_at
           and expires_at <= created_at + interval '10 minutes')  -- 10-minute bound, single-use (§5.1)
);

comment on table app_private.oauth_states is
  'OAuth state rows: state stored only as SHA-256 hash, PKCE verifier encrypted. No PII. Expired rows purged by the maintenance job (REQ-083).';

create index if not exists oauth_states_expires_idx on app_private.oauth_states (expires_at);

-- ---------------------------------------------------------------------------
-- app_private.rate_limits — Postgres-backed fixed-window limiter (§16.10.3.4)
-- Keys are HMAC-SHA-256 hashes (IP_HASH_KEY for IPs); raw IPs never stored.
-- ---------------------------------------------------------------------------
create table if not exists app_private.rate_limits (
  key_hash     text not null check (char_length(key_hash) = 64 and key_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  count        integer not null default 0 check (count >= 0 and count <= 1000000),
  primary key (key_hash, window_start)
);

comment on table app_private.rate_limits is
  'Fixed-window rate buckets: writes 60/min/user, reads 300/min/user, session 120/min/IP, auth start 20/10min/IP, callback 10/10min/IP (fail-closed 503 if unavailable, REQ-084).';

create index if not exists rate_limits_window_idx on app_private.rate_limits (window_start);

-- ---------------------------------------------------------------------------
-- app_private.idempotency_keys — 72-hour idempotency store (§4.6/§16.10.8)
-- Checked by the BFF (bff_private) before invoking public RPCs; completion
-- additionally has the DB-unique (owner_id, session_id) guarantee.
-- ---------------------------------------------------------------------------
create table if not exists app_private.idempotency_keys (
  owner_id        uuid not null references auth.users (id) on delete cascade,
  endpoint        text not null check (char_length(endpoint) between 1 and 128),
  key             text not null check (char_length(key) between 1 and 200),
  request_hash    text not null check (char_length(request_hash) = 64 and request_hash ~ '^[0-9a-f]{64}$'),
  response_status integer null check (response_status is null or (response_status between 100 and 599)),
  response_body   jsonb null,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  primary key (owner_id, endpoint, key),
  constraint idempotency_keys_ttl_chk
    check (expires_at > created_at
           and expires_at <= created_at + interval '72 hours')  -- 72 h TTL (§16.10.8)
);

comment on table app_private.idempotency_keys is
  'PUT/complete idempotency: repeat with same key returns stored result; request_hash mismatch -> 409 IDEMPOTENCY_CONFLICT. Expired rows purged by the maintenance job.';

create index if not exists idempotency_keys_expires_idx on app_private.idempotency_keys (expires_at);

-- ---------------------------------------------------------------------------
-- NOTE (§16.10.6, REQ-081 amended by D-022): there is deliberately NO
-- app_private.deletion_tombstones table in schema v2 — tombstone/backup-window
-- bookkeeping was removed together with the backup requirement. Account
-- deletion relies on: immediate bff_sessions deletion + profiles.status
-- 'deleting' gate + Supabase Admin API user deletion (ON DELETE CASCADE),
-- with primary purge immediate on success and ≤ 30 days via retry, and the
-- inactivity job starting at 23 months 15 days (guaranteeing ≤ 24 months).
-- No PITR/restore/tombstone re-application is promised.
-- ---------------------------------------------------------------------------
