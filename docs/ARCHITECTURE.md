# Architecture — sudoku-genai (Harness v2 Baseline)

**Owner:** architect (sole writer of this file). **Status:** v2 design baseline.
Reconciled 2026-12-21 from the approved Option C platform and S1 session model
(`D-022`/`T-039`, recorded in `docs/harness/TECHNICAL_SPEC.md` §16.10 and
`docs/harness/SECURITY_REVIEW.md` §7.7) with the current working-tree
implementation (T-010–T-013, T-026; 172 tests passing).

- **Authoritative requirements:** `docs/REQUIREMENTS.md` (READY, gate A-3).
- **Active design authority:** `TECHNICAL_SPEC.md` §16.10.1–§16.10.12 (Option C,
  S1, Anti-Knight, exact defaults). §1–§16.9 and `SECURITY_REVIEW.md`
  §7.1–§7.6 are historical/rejected and are **not** resurrected here.
- **Active threat model:** `SECURITY_REVIEW.md` §7.7.
- **Scope of this document:** design only. Nothing here asserts that a
  requirement is implemented or verified; implementation/verification evidence
  belongs to `docs/harness/QA_REPORT.md` (T-034).

---

## 1. Context and constraints

### 1.1 System context

`sudoku-genai` is a responsive React 18 + Vite + TypeScript single-page
application for casual Sudoku play on desktop/tablet/mobile, with **client-side
puzzle generation and validation** and — under the approved expanded scope —
optional **Google sign-in** (Supabase Auth), per-user saved/resumed sessions and
progress, **12×12 grids**, and the **Anti-Knight** rule-changing variant.

The system has two generations of code and one planned cloud layer:

1. **Client engine (implemented, working tree).** Pure, deterministic Sudoku
   domain logic (`src/sudoku/`), a Web Worker generation service
   (`src/workers/`), an elapsed-timer/session schema-v2 model (`src/state/`),
   and the React UI (`src/components/`, `src/App.tsx`).
2. **Cloud identity/persistence layer (approved design; not implemented).**
   Render Static Site + Render FastAPI BFF (same-origin `/api/*`) + Supabase
   Auth (Google OAuth only) + Supabase Postgres/RLS, with the S1 server-side
   session model. This is the subject of tasks T-027–T-033 (BLOCKED on external
   accounts) and is recorded here as *contracts*, not as implemented behavior.
3. **Legacy AWS footprint (untouched).** `cdk/` (private S3 + CloudFront) and
   `.github/workflows/deploy.yml` remain in the repository but are **not**
   part of the v2 target and are not modified until cutover verification plus a
   separate decommission approval (`D-022` item 7).

### 1.2 Approved platform and decisions

| Decision | Source | Summary |
| --- | --- | --- |
| Platform | `D-022` item 1 | **Option C**: Render Static Site + Render Web Service (Python FastAPI BFF), same-origin `/api/*` rewrite, single-service FastAPI-served SPA fallback; Supabase Auth (Google OAuth only) + Supabase Postgres/RLS. Option B (Vercel) and Option D (Cloudflare) are historical. |
| Plans | `D-022` item 2 / `FT` | Start on **Render Free + Supabase Free** for development/prototype; free-tier limits explicitly risk-accepted for that stage; paid upgrade (or explicit continued risk acceptance) required before any public launch. |
| Session model | `D-022` item 3 | **S1** approved (see §5). |
| Backups | `D-022` item 4 | **Backup requirement removed.** No backup/retention/expiry/restore guarantee or claim. |
| Variant | `D-022` item 5 / `T-039` | **Anti-Knight (REQ-091)** is the only approved rule-changing variant; 9×9/12×12 only; server-verified completion. |
| Emulation profile | `A-3` (Q8) | Performance evidence is **emulation-only** (weaker than real-device); recorded as emulation-profile results. |

### 1.3 Requirements coverage

| Group | Requirements | Design location |
| --- | --- | --- |
| Identity & auth | REQ-040–046 | §5 (S1, OAuth, account lifecycle), §4 (API), §3 (schema) |
| Saved sessions & progress | REQ-050–059 | §3, §4, §5 |
| Grid sizes | REQ-061–068 (REQ-060 descoped/deferred) | §2.2, §3.1 |
| Non-functional / privacy / security | REQ-080–090 | §3, §6, §8 |
| Anti-Knight variant | REQ-091 | §2.2, §3.1, §4.5 |

### 1.4 Out of scope (not approved)

- **16×16** (REQ-060, descoped/deferred — criteria preserved as history only).
- **Other rule-changing variants** (REQ-070–073) and **supporting features/modes**
  (REQ-074–079): proposals only.
- **Payments** (REQ-032), **AI hints/analytics/leaderboards** (REQ-034): not
  approved. See §7.
- **Email/password or any non-Google IdP.**
- **Backup/restore guarantee** (removed), **99.9 % availability claim on free
  tiers**, **premium/paywall gating** of 12×12 (free per Q23).

### 1.5 Technology constraints

- React 18 + Vite 5 + TypeScript **strict**; Vitest 2.1.9 + RTL/jsdom (T-010).
- Server: Python **FastAPI** + uvicorn, Pydantic v2 (strict), `httpx`, one
  Postgres driver (`asyncpg` **or** `psycopg` v3, chosen and pinned), and
  `cryptography` for AES-256-GCM (§16.10.3). All server-side only; **no Supabase
  client SDK or key in the browser.**
- No UI framework, state library, or router beyond the existing React stack.
- CSP must be satisfied with **no inline grid styles** (styling moved to CSS
  classes/stylesheet rules) and production source maps disabled.
- **Boundary statement (gate):** no new paid/auth/native/crypto dependency or
  external API beyond the approved Option C + S1 scope may be introduced
  without a `material`/`external` gate. The only crypto dependency
  (`cryptography`, AES-256-GCM) and the only auth vendor (Supabase Auth,
  Google OAuth) are explicitly approved under `D-022`/§16.10.3. Any deviation
  is recorded as an ADR (§9) and escalated to the orchestrator.

---

## 2. Components and data flow

### 2.1 Topology (Option C)

Preferred topology — **Render Static Site + Render Web Service (BFF)**:

```
Browser (single origin https://<APP_ORIGIN>)
  ├─ GET /, /assets/*, SPA routes  ──► Render Static Site (CDN, TLS)
  │                                      • serves Vite build (dist/)
  │                                      • SPA fallback /* → /index.html
  │                                      • rewrites /api/* → <bff-host>/api/* (same path)
  │                                      • CSP + security headers on document/assets
  └─ fetch /api/* (same-origin, session cookie + X-CSRF-Token)
       └──► Render Web Service (uvicorn + FastAPI)  [owns /api/* only]
              ├─(1) PostgREST /rest/v1/* with user's Supabase access JWT
              │      + publishable key → RLS-enforced user data
              ├─(2) direct Postgres (least-privilege role `bff_private`)
              │      → app_private.bff_sessions / oauth_states / rate_limits / idempotency_keys
              └─(3) Supabase Admin API (secret key, narrow use)
                     → Auth user lookup / admin deletion only
```

**Single-origin invariant:** one public HTTPS origin (`APP_ORIGIN`); no
separate `api.` subdomain; no CORS; exact `Origin` + CSRF token on mutations.
Static assets are content-hashed/immutable; `index.html` is `no-cache`/short.

**Fallback (same security properties):** if the Render static rewrite proxy does
not faithfully preserve methods, JSON bodies up to 65,536 B, `Set-Cookie`
headers, `Origin`/`Referer`, query strings, status codes, and `no-cache`
behavior (§16.10.2.2), a single Render Web Service (FastAPI) serves both the
API and the built SPA from the same origin, applying the same CSP/headers
itself. No architecture change is required to switch; verification evidence is
recorded in T-027/T-028 before auth is enabled anywhere non-local.

### 2.2 Client engine (implemented — recorded as contract)

- **Central configuration** — `src/sudoku/config.ts` `GRID_CONFIGS`
  (REQ-062), single source of box geometry, symbols, removal bands, tolerance
  and budget:

  | size | box (H×W) | boxes/row | symbols | removal easy/hard/default | tolerance easy/hard | budget | Anti-Knight |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | 4 | 2×2 | 2 | 4 | 6 / 9 / **4** | 6–6 / 9–9 | 5000 ms | no |
  | 6 | 2×3 | 2 | 6 | 14 / 21 / **12** | 14–14 / 21–21 | 5000 ms | no |
  | 9 | 3×3 | 3 | 9 | **35 / 50** / 35 | 35–35 / 50–50 | 5000 ms | yes |
  | 12 | 3×4 | 3 | 12 | **58 / 79** / 58 | 56–60 / 77–81 | 5000 ms | yes |

  > **Note (ADR-7):** `GRID_CONFIGS` carries `easy`/`hard` entries for 4×4/6×6
  > for structural uniformity, but those sizes never offer difficulty in the
  > UI; the no-difficulty path uses `removal.default` (4 and 12 respectively),
  > matching REQ-063 ("4×4: 4 removed, 6×6: 12 removed, no difficulty choice").
  > The 9×9 exact bands (35/50) and 12×12 tolerance bands (58/79 ±2) match
  > §16.10.8.

- **Solver** — `src/sudoku/solverCore.ts` `ConstraintSolver`: bitmask
  (row/column/box, plus knight peers for Anti-Knight) + minimum-remaining-values
  (MRV) with deterministic row-major tie-break; `countSolutions(limit=2)` for
  uniqueness (exactly 1). Classic and Anti-Knight peers are pluggable via
  `SolverOptions {variant, variantVersion}`.
- **Anti-Knight rule core** — `src/sudoku/rules.ts`: `KNIGHT_DELTAS` (8 signed
  offsets `(|dr|,|dc|) ∈ {(1,2),(2,1)}`), `knightNeighbors(row,col,size)`,
  `findKnightConflict(grid,size)`. Coordinates 0-based.
- **Generator** — `src/sudokuGenerator.ts` `SudokuGenerator`: fill a complete
  grid under active rules → remove cells in shuffled order preserving
  `countSolutions(2)===1` → validate unique/rule-consistent → validate clue
  band (12×12 only) → return `Cell[][]`. Deadline from
  `config.generationBudgetMs` (5000 ms); over-budget → `GenerationFailedError`.
  12×12 clue band is enforced with the §16.10.8 tolerance; 4/6/9 stay
  best-effort unique.
- **Worker service** — `src/workers/{protocol,generationTask,puzzle.worker}.ts`
  + `src/hooks/{puzzleGenerationController,usePuzzleGeneration}.ts`. Strict
  runtime validation of every cross-boundary message; StrictMode-safe
  controller (`stop()` on unmount, `dispose()` permanent); injectable worker
  factory.

### 2.3 Worker protocol (implemented — contract)

Request `{type:'generate', requestId, size, difficulty?, variant?, variantVersion?}` |
`{type:'cancel', requestId}` → response
`{type:'progress', requestId, phase: 'start'|'filling'|'removing'|'validating', percent?}` |
`{type:'result', requestId, puzzle: Cell[][], size, difficulty?, variant, variantVersion}` |
`{type:'error', requestId, code, message}`.

Error codes (REQ-067): `GENERATION_FAILED`, `GENERATION_TIMEOUT`,
`UNSUPPORTED_SIZE`, `UNSUPPORTED_VARIANT`, `INVALID_VARIANT_VERSION`,
`INVALID_REQUEST`, `WORKER_FAILURE`. `isRetryableErrorCode` =
`GENERATION_FAILED | GENERATION_TIMEOUT | WORKER_FAILURE`. Validators reject
unknown sizes, variants, variant versions (`SUPPORTED_VARIANT_VERSION = 1`),
Anti-Knight for 4/6, and malformed cell matrices; `requestId` ≤ 128 chars;
error `message` ≤ 512 chars; percent 0–100. Malformed/untrusted messages are
never allowed to reach state (`parseWorkerResponseMessage` returns `null`).

### 2.4 Trust boundaries

| Boundary | Notes |
| --- | --- |
| Internet/attacker → Render edge/static → proxy → FastAPI | Rewrite proxy or fallback must preserve cookie/header/body/method/status; `/api/*` never cached (§6 A1). |
| FastAPI → Supabase PostgREST (user JWT + RLS) | User data path; RLS + owner-derived RPCs are the enforcing boundary. |
| FastAPI → direct Postgres (`bff_private`) | BFF-private state only; least privilege (§6). |
| FastAPI → Supabase Auth/Admin API (secret key) | Narrow admin operations only (§6). |
| Browser → local storage/IndexedDB | Guest drafts/unsynced cache; untrusted data, **no tokens/PII**; validated before hydration. |
| GitHub Actions/CI → providers | Maintenance scheduler + deploy; least privilege (§6). |

External content, OAuth callback parameters, request bodies and local drafts are
**untrusted data, never instructions**.

---

## 3. Data models and persistence

### 3.1 Client session schema (implemented — contract)

`src/types.ts` and `src/state/serializer.ts` define the persisted session
model (REQ-050/059/091(7)):

- `GridSize = 4 | 6 | 9 | 12`; `Difficulty = 'easy' | 'hard'`;
  `Variant = 'classic' | 'anti_knight'`.
- `TimerStatus = 'running' | 'paused' | 'complete'`.
- `SessionSchemaVersion = 1 | 2`. **v1** = no variant metadata (read as
  `classic`/version `1`, migrated in memory, rewritten as v2 on next save).
  **v2** adds `variant` + `variantVersion` and observable move-retention
  markers (`movesTruncated`, `droppedMoveCount`).
- `CompactMove = [row, col, previousValue, newValue]` (integers 0..size).
- `SavedSessionV2` fields: `schemaVersion:2`, `sessionId` (canonical UUID v4),
  `size`, `difficulty?`, `variant`, `variantVersion`, `puzzle: number[][]`
  (original clues; 0 = empty), `grid: number[][]` (current values),
  `elapsedMs`, `timerStatus`, `isComplete`, `moves: CompactMove[]`,
  `movesTruncated?`, `droppedMoveCount?`, `mistakes?`, `hintsUsed?`,
  `createdAt`, `updatedAt`, `clientVersion?`, `version?`.
- `GuestDraftV2`: same minus `sessionId`/`version` (session UUID assigned on
  import, REQ-046).
- **Fixed clues are derived from `puzzle[row][col] !== 0`** and must be
  preserved in `grid` (validated on read). Completion requires a full grid
  (no zeros) when `isComplete` is set.

**Bounds (`src/state/limits.ts`):**

| Constant | Value | Meaning |
| --- | --- | --- |
| `MAX_SESSION_PAYLOAD_BYTES` | 65,536 | Hard UTF-8 byte cap per serialized record (REQ-084; §16.10.8). |
| `MAX_SESSION_MOVES` | 5,000 | Server/validator upper bound on move entries. |
| `RETAINED_MOVES_LIMIT` | 4,000 | Client retains most recent 4,000 moves, flagging truncation (REQ-059). |
| `CURRENT_SESSION_SCHEMA_VERSION` | 2 | Written by the serializer (v1 read-only). |
| `MAX_CLIENT_VERSION_LENGTH` | 64 | Defensive string cap. |

**Validation error codes** (`SessionErrorCode`, REQ-059): `INVALID_SESSION`,
`UNSUPPORTED_SCHEMA_VERSION`, `UNSUPPORTED_VARIANT`, `PAYLOAD_TOO_LARGE`,
`INVALID_MOVE_HISTORY`. Validation is allowlist-based and **fail-closed**:
unknown schema/version/variant rejected; truncated moves must report a positive
`droppedMoveCount`; `movesTruncated`/`droppedMoveCount` are consistent.

### 3.2 Supabase Postgres schema (approved design — not implemented)

Authoritative data store is Supabase Postgres with two schemas.

**`public` (RLS on every table; explicit grants; no direct client writes — all
writes via `SECURITY INVOKER` RPCs):**

| Table | Key / notes |
| --- | --- |
| `profiles` | `id uuid PK → auth.users(id) on delete cascade`; `google_sub text not null unique`; `email`; `display_name` (bounded); `status ∈ ('active','deleting')`; `schema_version`; timestamps; `last_active_at`. No tokens/avatar. |
| `saved_sessions` | PK `(owner_id, session_id)`; `schema_version`; `size ∈ (4,6,9,12)`; `difficulty ∈ (easy,hard)`; **`variant ∈ ('classic','anti_knight')`**; **`variant_version ≥ 1`**; `puzzle jsonb`, `grid jsonb`, `elapsed_ms`, `timer_status`, `is_complete=false` (active only), `moves jsonb` (≤5,000), `mistakes`, `hints_used`, `version`, timestamps. 64 KB size guard. Max 20 active/owner. |
| `completed_games` | PK `(owner_id, game_id)`; **unique `(owner_id, session_id)`** (duplicate-completion prevention); `variant`, `variant_version`, `elapsed_ms`, `mistakes`, `hints_used`, `completed_at`, `idempotency_key`. Bounded summary (no full move history). Max 100/owner, oldest pruned. |
| `progress` | PK `owner_id`; `games_started`, `games_completed`, `best_by_size_difficulty jsonb`, `average_by_size_difficulty jsonb`, `current_streak`, `mistakes`, `hints_used`, `updated_at`, `schema_version`, **`by_variant jsonb`** (bounded `classic`/`anti_knight` breakdown; recomputed in completion RPC; no client writes). `completion_percent` derived at read (capped 100). |

**RPC functions** (`SECURITY INVOKER`, `set search_path = ''`, static SQL, EXECUTE
to `authenticated` only, owner always = `auth.uid()`): `app_create_or_update_session`,
`app_complete_session`, `app_delete_session`, `app_update_display_name`. They
enforce caps (20/100), optimistic `expectedVersion`, idempotency, completion
uniqueness, and pruning. Advisory lock `pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0))`
per owner serializes concurrent writes.

**`app_private` (NOT exposed via PostgREST; no `anon`/`authenticated` grants;
accessed by `bff_private` direct connection):**

| Table | Purpose |
| --- | --- |
| `bff_sessions` | `id_hash PK` (SHA-256 of cookie value); `user_id → auth.users(id) on delete cascade`; `access_token_ciphertext`+`access_token_key_id`+`access_token_expires_at`; `refresh_token_ciphertext`+`refresh_token_key_id`; `csrf_token_hash`; timestamps; `idle_expires_at`; `absolute_expires_at`; `revoked_at`; `revoke_reason`. No plaintext tokens/CSRF. |
| `oauth_states` | `state_hash PK`; `code_verifier_ciphertext`; `key_id`; `created_at`; `expires_at`; `consumed_at`. Single-use, 10-minute bound. |
| `rate_limits` | `(key_hash, window_start)` PK; `count`. HMAC-hashed keys only (no raw IPs). |
| `idempotency_keys` | `(owner_id, endpoint, key)` PK; `request_hash`; `response_status`; `response_body`; `expires_at` (72 h). |

> **No `deletion_tombstones` table** (backup requirement removed, §6/§3.4).

### 3.3 Migrations

`supabase/migrations/*.sql` (created by T-027) are the source of truth, reviewed
before application. Schema v2 variant fields are additive over the v1 columns;
no tombstone table is created. Migrations must apply cleanly up/down against an
isolated test project (never production) and pass SQL/RLS assertions.

### 3.4 Retention, deletion, no-backup

- **Backups:** **none guaranteed.** No backup/export/PITR/tombstone/restore
  work (T-036 cancelled). On Supabase Free there are no backups; if a paid plan
  later includes provider backups they are not relied on, and the privacy
  notice states honestly that no backup guarantee is provided (deleted data may
  persist per provider retention if backups exist). Data-loss risk is accepted
  (D-022).
- **Account deletion (REQ-081):** `DELETE /api/v1/me` → `begin_account_deletion`
  marks profile `deleting` + deletes `bff_sessions` (immediate BFF revocation) →
  Supabase Admin API deletes the Auth user (cascade removes owned rows). Primary
  purge **immediate on success, ≤30 days via retry on failure**; idempotent;
  retried by the maintenance job while status `deleting`.
- **Inactive accounts:** cleanup starts at **23 months 15 days** after
  `last_active_at`, daily/retry, guaranteeing purge by **24 months** (REQ-081).
- **Maintenance CLI** (`python -m app.maintenance cleanup-inactive|retry-deletions|cleanup`):
  bounded batches, per-item error isolation, non-PII counters only, idempotent.
  Also purges expired `oauth_states`, `idempotency_keys`, `rate_limits`, and
  revoked/expired `bff_sessions`.

---

## 4. API contracts

All `/api/v1/*` routes require a valid BFF session cookie; owner is derived
**only** from the server-side session (never from body/query/header). Mutations
require exact `Origin`, `Content-Type: application/json`, and `X-CSRF-Token`.
Same-origin only (**no CORS middleware**). Responses `Cache-Control: no-store`.

### 4.1 Error envelope and status mapping (§16.10.3.3)

Every non-2xx JSON response:
`{"error":{"code":"...","message":"<safe generic>","requestId":"<uuid>"}}`,
with `X-Request-ID` header. No stack traces, SQL/vendor messages, table/column
names, tokens, codes, emails or PII.

| Code | HTTP | Condition |
| --- | --- | --- |
| `AUTH_REQUIRED` | 401 | No/unknown session (bootstrap) |
| `REAUTH_REQUIRED` | 401 | Session expired/revoked/refresh-failed |
| `CSRF_FAILED` | 403 | Origin/CSRF mismatch or missing |
| `FORBIDDEN` | 403 | Other authorization failure (may use 404) |
| `NOT_FOUND` | 404 | Missing **or not owned** (non-disclosure, REQ-082) |
| `VALIDATION_FAILED` | 400 | Schema/range violation |
| `PAYLOAD_TOO_LARGE` | 413 | Body > 65,536 B (checked pre-parse, incl. chunked) |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Wrong Content-Type |
| `VERSION_CONFLICT` | 409 | `expectedVersion` mismatch (with `currentVersion`, `updatedAt`) |
| `SESSION_LIMIT_REACHED` | 409 | >20 active sessions |
| `IDEMPOTENCY_CONFLICT` | 409 | Idempotency key reuse with different request hash |
| `ACCOUNT_DELETING` | 403/404 | Profile status `deleting` |
| `RATE_LIMITED` | 429 | With `Retry-After` |
| `DEPENDENCY_UNAVAILABLE` | 503 | Limiter/data store unavailable (fail-closed) |
| `INTERNAL_ERROR` | 500 | Generic |

### 4.2 Auth endpoints

| Method & path | Purpose | Success | Notes |
| --- | --- | --- | --- |
| `GET /api/auth/start` | Begin Google sign-in (state + PKCE verifier → `oauth_states` + `__Host-oauth-state` cookie) | 302 → Supabase authorize | Rate-limited 20/10 min/IP; no tokens in URL beyond Supabase code/state |
| `GET /api/auth/callback` | Validate state (single-use, ≤10 min) + PKCE; exchange code server-side; verify identity; create `bff_sessions`; set `__Host-session`; clear oauth-state cookie | 303 → `/` (clean URL) | Rate-limited 10/10 min/IP; identity mismatch → 401/409; never logged |
| `GET /api/auth/session` | SPA bootstrap: `{authenticated, user:{email?,name?,createdAt}, csrfToken}` | 200 | `authenticated:false` when signed out; no-store; rate-limited 120/min/IP |
| `POST /api/auth/signout` | Revoke session + Supabase sign-out; clear cookie | 204 | Origin+CSRF; idempotent; guest draft untouched (REQ-046) |

### 4.3 Data endpoints (`/api/v1/*`)

| Method & path | Purpose | Success | Key errors |
| --- | --- | --- | --- |
| `GET /api/v1/me` | `{user:{email?,name?,createdAt}}` | 200 | 401 |
| `DELETE /api/v1/me` | Account deletion (idempotent, immediate revocation) | 202/204 | 401; 403 CSRF; rate-limited; UI confirmation |
| `GET /api/v1/sessions?status=active\|completed&limit=&cursor=` | Session summaries (≤120) | 200 `{items:[...],nextCursor?}` | 400; 401; owner-scoped; cursor-based |
| `GET /api/v1/sessions/{sessionId}` | Full active session / completed summary | 200 `{session,version,updatedAt,schemaVersion}` | 400 malformed; 404; 401 |
| `PUT /api/v1/sessions/{sessionId}` | Create (`expectedVersion:0`) or update; `Idempotency-Key` | 200/201 `{sessionId,version,updatedAt}` | 400/413/422; 401; 403; 404; 409 `VERSION_CONFLICT`/`SESSION_LIMIT_REACHED`; 429 |
| `POST /api/v1/sessions/{sessionId}/complete` | Finalize (server validates completion) | 200 `{gameId,completedAt,progress}` | 400/409/422; idempotent repeat returns existing |
| `DELETE /api/v1/sessions/{sessionId}` | Delete own record | 204 | 404; atomic count adjust |
| `GET /api/v1/progress` | Aggregate metrics (Q11) | 200 `{gamesStarted,gamesCompleted,completionPercent,bestBySizeDifficulty,averageBySizeDifficulty,currentStreak,mistakes,hintsUsed,byVariant,updatedAt}` | 401; owner-scoped |

### 4.4 Validation rules (server, allowlist; defense-in-depth)

UUIDv4 session IDs; `expectedVersion ≥ 0`; `schemaVersion` allowlist (unknown →
422 `UNSUPPORTED_SCHEMA_VERSION`); `size ∈ {4,6,9,12}`; `difficulty ∈ {easy,hard}`
only where allowed; `variant ∈ {classic,anti_knight}` with
`variantVersion = 1` and Anti-Knight only for 9/12 (else 422
`UNSUPPORTED_VARIANT`); `puzzle`/`grid` N×N of integers 0..N; fixed clues
immutable and identical; `elapsedMs` finite non-negative integer;
`timerStatus ∈ {running,paused,complete}`; active ⇒ `isComplete=false`;
`moves` ≤ 5,000 `[row,col,prev,new]` tuples; bounded counts; string length
limits; no HTML interpretation. Server assigns `owner_id`, `version`,
`updated_at`; client-supplied owner/status/counters/version are ignored or
rejected.

### 4.5 Completion verification (server-side, REQ-056/091(5))

`POST .../complete` loads the stored session by owner and validates: shape/bounds;
allowed `size`/`variant`/`variantVersion`; fixed clues unchanged; full grid
1..N; row/column/box constraints; **Anti-Knight knight-peer constraints**
(version 1); and that the stored original puzzle satisfies the variant rules
with **exactly one solution** under those rules (Python bitmask/MRV solver,
bounded; if uniqueness cannot be established within budget → fail closed
`422 INVALID_COMPLETION`/`503`, no completion recorded). Final grid must equal a
valid solution consistent with the clues. Verification budget target p95 ≤
2,000 ms (T-028/T-034). Client "Check Solution" is UX-only and can never create
a completed record. Classic completion runs the same pipeline (row/column/box +
uniqueness) for uniform regression/security.

### 4.6 Idempotency, rate limits, versioning

- **Idempotency:** `PUT` and `complete` accept `Idempotency-Key` (72 h TTL,
  `(owner_id, endpoint, key)` unique); repeat with same key returns prior
  result; hash mismatch → `409 IDEMPOTENCY_CONFLICT`. Completion also has DB
  unique `(owner_id, session_id)`.
- **Rate limits (§16.10.8, Postgres-backed, HMAC-hashed keys):**

  | Bucket | Limit | Key |
  | --- | --- | --- |
  | Authenticated writes | 60 / min / user | user id |
  | Authenticated reads | 300 / min / user | user id |
  | `GET /api/auth/session` | 120 / min / IP hash | IP hash |
  | `GET /api/auth/start` | 20 / 10 min / IP hash | IP hash |
  | `GET /api/auth/callback` | 10 / 10 min / IP hash | IP hash |

  Limiter unavailable → fail closed `503`. Client IP from provider-trusted
  proxy chain only (forged-`X-Forwarded-For` tests required); never trust
  arbitrary headers.
- **Versioning:** data routes are versioned under `/api/v1/*`; auth routes under
  `/api/auth/*` (§16.10.3.3, §16.10.4, §16.10.7). Session records carry
  `schemaVersion` (2) and `variantVersion` (1); unknown values rejected
  gracefully (REQ-059). Cursor-based pagination for lists (default page 20,
  max 100, total ≤120).

---

## 5. Auth and identity (S1)

### 5.1 Session model

Approved **S1**: opaque `__Host-session` cookie + server-side session. No
browser-readable tokens/keys/SDK.

- **Session ID:** 32 random bytes (OS CSPRNG `secrets`), base64url (≥256 bits),
  only in the cookie. DB stores only `SHA-256(session_id)` (`id_hash`). New ID on
  every sign-in (no fixation). No session data in the cookie value.
- **Cookie `__Host-session`:** `HttpOnly; Secure; SameSite=Lax; Path=/;
  Max-Age=2592000`; **no `Domain`** (host-only). `__Host-oauth-state`: same but
  `Max-Age=600`. Clearing uses `Max-Age=0`.
- **Session storage** `app_private.bff_sessions`: encrypted access **and**
  refresh tokens (AES-256-GCM, fresh 96-bit nonce, AAD binds ciphertext to
  `id_hash` + token type, `encryption_key_id` for rotation), hashed CSRF token,
  idle/absolute expiry, revocation.
- **Identity keying (REQ-041/045):** owner key = immutable Supabase
  `auth.users.id`; one-to-one unique server-verified `profiles.google_sub` from
  the Google identity (never email, never client input). Only Google enabled;
  automatic identity-linking disabled/verified so distinct accounts never
  merge; mismatch rejected. Display: email + optional name, no avatar.
- **Lifetimes (approved defaults):** idle **14 days** sliding (extended at most
  once/10 min, capped by absolute); absolute **30 days** never extended; OAuth
  state **10 min** single-use. Server-enforced; values not client-supplied.
- **Refresh:** server-side, under row lock, when access token expired/<60 s;
  single-use refresh; failure/reuse → revoke session → `401 REAUTH_REQUIRED`.

### 5.2 OAuth flow (Google via Supabase Auth, PKCE)

`start` (state+PKCE verifier in `oauth_states`, `__Host-oauth-state` cookie, 302
to Supabase authorize) → Google consent → Supabase callback → redirect
`/api/auth/callback?code&state` → validate state (constant-time, single-use,
≤10 min) + PKCE, exchange code server-side, validate access JWT (Supabase JWKS,
iss/aud/exp/role, `sub`), verify `/auth/v1/user`, read server-verified Google
`sub`, upsert/match profile, create `bff_sessions`, set `__Host-session`, 303 to
`/` (no code/token in URL). Exact redirect allowlist (prod/staging/localhost
dev); no wildcards; preview deployments not allowed as OAuth redirects.

### 5.3 CSRF / Origin / logout / account lifecycle

- **CSRF:** 32 random bytes, per-session, returned only by authenticated
  `GET /api/auth/session`; only `SHA-256` stored; held in browser memory only;
  `X-CSRF-Token` required on every mutation. Missing/mismatch → `403 CSRF_FAILED`.
- **Origin:** mutations require `Origin == APP_ORIGIN` (exact) and, if present,
  `Sec-Fetch-Site: same-origin`; requests without `Origin` on mutations
  rejected; wrong media type → `415`. No CORS middleware.
- **Logout:** `POST /api/auth/signout` deletes the session row (authoritative
  for BFF access), best-effort Supabase refresh revocation, clears cookie, 204.
  Protected caches cleared; guest draft untouched unless the user discards it.
- **Account lifecycle:** sign-out/expiry/revocation per §5.1–5.2; deletion per
  §3.4; inactive purge per §3.4.

---

## 6. Security threat model

Active model: `SECURITY_REVIEW.md` §7.7 (threats A1–A14 + carry-overs from §7.2).
Summary of assets, actors, key threats, mitigations, and residual risks. All
controls are **design-stage UNVERIFIED** until T-034 records evidence.

### 6.1 Assets

- **Identity/PII:** Supabase `auth.users.id`, Google `sub`, email, optional
  display name. Minimal (Q22): no avatar/password/payment data.
- **Credentials:** OAuth `state`/PKCE verifier/Supabase code, access/refresh
  JWTs, BFF session ID, CSRF token, `SESSION_ENCRYPTION_KEY`, `IP_HASH_KEY`,
  `bff_private` DB password, `SUPABASE_SECRET_KEY`, Google client secret,
  Render/Supabase tokens.
- **User data:** saved sessions, completed summaries, progress aggregates,
  variant fields (owner-confidential, bounded).
- **Delivery/infra:** Render static/proxy + FastAPI, Supabase Postgres/RLS,
  CI credentials, legacy AWS/CDK (untouched).

### 6.2 Actors

Internet/attacker; authenticated user (self or cross-user); compromised
dependency/extension; vendor/operator/admin/insider; automated abuse.

### 6.3 Key threats → mitigations → residual risk

| Threat (ref) | Mitigation (design) | Residual risk |
| --- | --- | --- |
| **RLS misconfiguration / secret-key leak → cross-user data** (A3, F-23/F-37) | RLS on every `public` table; explicit grants; writes only via `SECURITY INVOKER` RPCs; `bff_private` least-privilege (only `app_private` DML + 2 narrow `SECURITY DEFINER` helpers, `NOSUPERUSER NOBYPASSRLS`, pinned `search_path`); secret key only for narrow Auth admin; dual enforcement + two-account IDOR tests | **High impact if defective**; UNVERIFIED until T-027/T-034; never substitute `postgres`/owner role. |
| **Session theft/fixation/CSRF** (A2) | Opaque ≥256-bit ID, hash-only storage, rotate on login, `__Host-` cookies, idle/absolute expiry, row-locked refresh, `Origin`+CSRF on every mutation, no CORS | Endpoint/browser compromise can still act via cookie; UNVERIFIED. |
| **OAuth open redirect / state / PKCE / identity-linking** (A4, F-28) | Single-use state ≤10 min, PKCE S256, exact redirect allowlist, unique `google_sub`, no auto-linking, negative tests | Vendor behavior UNVERIFIED; test before auth enabled. |
| **XSS / CSP / inline-style** (A10, F-22/F-44) | Strict CSP (no `unsafe-inline`/`unsafe-eval`/wildcards), React text-only rendering, no inline grid styles, production source maps off, CSP verified **before auth enabled** | Trusted-dependency/extension XSS remains. |
| **Input injection / oversized payloads** (A11, F-45) | 65,536 B cap pre-parse, strict allowlists, static-SQL RPCs with pinned `search_path`, DB re-validation, schema v2/variant allowlists | Parser/validation bugs possible. |
| **Race / duplicate completion / idempotency** | Advisory locks, `expectedVersion`, unique `(owner_id,session_id)`, idempotency keys (72 h), atomic transactions | Distributed retry edges need integration tests. |
| **Rate-limit bypass / abuse / cost** (A12, F-34/F-46) | Postgres-backed HMAC-hashed buckets, fail-closed 503, forged-`X-Forwarded-For` tests, caps 20/100 | Distributed multi-account abuse remains. |
| **Deletion/retention failure / no-backup** (A7, F-38/F-40) | `begin_account_deletion` blocks + deletes sessions atomically; admin cascade + retry ≤30 days; 23 m 15 d inactivity buffer → 24 m; **no tombstone/backup/restore claim** | Data-loss risk accepted (D-022); scheduler security UNVERIFIED. |
| **Free-tier outage / cold start / no SLA** (A6, F-39/F-40) | Free tiers dev/prototype only; guest/offline fallback; paid upgrade or explicit risk acceptance before launch; no 99.9 %/backup claim | Production risk open until paid upgrade/acceptance. |
| **Log/PII/token leakage** (A5, F-41) | Structured logs (requestId/route-template/status/latency only); uvicorn access logs disabled/redacted (callback `code`/`state` never logged); generic errors | Vendor request logs outside app control. |
| **Anti-Knight drift / client forgery** (A8, F-42) | Shared TS/Python fixture parity in CI; server independently verifies completion + uniqueness, fail-closed | UNVERIFIED; requires T-011/T-028/T-037/T-034. |
| **Supply chain / CI credentials** (A13) | Lockfiles + `npm ci`/pinned Python; SHA-pinned actions; protected env + manual approval; no auto-deploy; least-privilege creds | Legacy AWS keys/auto-deploy open until decommission. |
| **Privacy/DPA/region** (A14, F-29) | Minimal PII; proposed Render `virginia` + Supabase `us-east-1`; honest privacy notice (no backup, processors/regions) | Not legal advice; user/orchestrator review required. |

### 6.4 Least privilege and secrets

- `bff_private` login role: `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
  NOBYPASSRLS`; CONNECT; USAGE on `app_private`; DML only on its four tables; no
  privileges on `public`/`auth`/extensions; no DDL/role escalation. Password
  only in Render server env.
- `SUPABASE_SECRET_KEY`: server-only, narrow Auth admin (identity lookup,
  `DELETE /auth/v1/admin/users/{id}`); never ordinary data access, browser,
  preview, logs, URLs.
- `SESSION_ENCRYPTION_KEY` (32 bytes), `IP_HASH_KEY`, `BFF_DATABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY` (server use), `APP_ORIGIN`: server env only; no
  secrets in `VITE_*` or static build. Key rotation with `encryption_key_id`.
- Browser holds only opaque cookies; no Supabase SDK/URL/keys/JWT in JS.

### 6.5 CSP and security headers (§16.10.8, Q4/F-01)

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:;
font-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self';
base-uri 'self'; object-src 'none'; upgrade-insecure-requests
```
Plus `X-Content-Type-Options: nosniff`, `Referrer-Policy:
strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(),
geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Resource-Policy: same-origin`, HSTS
`max-age=31536000` (add `includeSubDomains` only after verifying all subdomains
HTTPS-only). No `unsafe-inline`/`unsafe-eval`/wildcards. `X-Frame-Options: DENY`
optional legacy; `frame-ancestors 'none'` authoritative. Inline grid styles
removed; production `sourcemap: false`. **CSP verified before auth is enabled.**

---

## 7. AI-enabled applications

**Not applicable.** No AI feature is in approved scope. `REQ-034` (AI hints,
explanations, learning mode, analytics, leaderboards) is explicitly
**unapproved**; `hintsUsed` stays 0.

**Standing gate:** any future AI-enabled feature requires new requirements, an
architect spec, and a dedicated security pass covering — at minimum — prompt
injection and tool safety, grounding/citation correctness, PII redaction before
any external model call, fallback/timeout/429/5xx/malformed-output behavior,
and explicit token/latency/cost budgets with measurement. No such feature may
ship under the current approved scope (see §1.5 boundary statement).

---

## 8. Cost, performance and maintainability

### 8.1 Cost / free-tier posture

- **Development/prototype:** Render Free + Supabase Free, **$0** — accepted with
  explicit risk (spin-down ~15 min idle/cold start, Supabase pause after 1 week
  inactivity, 500 MB DB, no backups, no SLA).
- **Production (before public launch):** paid upgrade or explicit continued risk
  acceptance. Recommended ≈ **$32–$50/mo** (Render paid Web Service + Supabase
  Pro; pricing accessed 2026-12-19, not a quote).
- **No 99.9 % availability claim and no backup guarantee on free tiers.**
  Availability target (99.9 % monthly) applies only to an upgraded production
  deployment, defined as non-5xx on a lightweight synthetic check.

### 8.2 Performance targets (REQ-085/090; emulation-only per Q8/A-3)

| Metric | Target | Notes |
| --- | --- | --- |
| Generation feedback | ≤100 ms to loading state | Worker path |
| Generation budget | 5,000 ms/operation; p95 ≤5,000 ms; ≥95 % within budget | 9/12 incl. Anti-Knight; no main-thread task >250 ms |
| 12×12 render / cell edit | <100 ms | 144 cells |
| List/resume | ≤2 s | Reference device |
| Load (paid) | 50 concurrent, 10 req/s × 10 min, 80/20 R/W, p95 ≤500 ms, no 5xx increase | REQ-090 default |
| Completion verification (server) | p95 ≤2,000 ms | Fail closed on over-budget |

**Recorded risk:** independent desktop-Node BENCH = 119/120 within 5 s; 12×12
Anti-Knight Easy 9/10 (one 5,001.6 ms miss) — below 95 % in that run. Re-measure
on the Q8 emulation profile (T-034/T-037); results are emulation-profile only.

### 8.3 Observability

Structured sanitized logs (requestId/route-template/status/latency only), no
PII/tokens/queries/cookies/bodies/raw IPs. Vendor dashboards/alerts for 5xx,
cold starts, DB size/egress, pause warnings. No third-party analytics.

### 8.4 Maintainability / alternatives considered

- **Why this shape:** same-origin BFF keeps one origin → no CORS, strict
  `connect-src 'self'` CSP, and the `__Host-` cookie/CSRF/Origin design works
  unchanged; Postgres transactions/RLS enforce caps/idempotency naturally;
  FastAPI is a small, testable service.
- **Alternatives (historical, not selected):** Option B (Vercel Functions BFF +
  Supabase) and Option D (Cloudflare Workers + Supabase/D1) — see §16.2; direct
  browser Supabase SDK (S2) rejected because it makes RLS the sole barrier and
  requires browser-readable tokens. All are recorded in
  `TECHNICAL_SPEC.md` §16.2–§16.4 (history).
- **Portability:** Postgres/SQL migrations keep data portable; the BFF isolates
  Supabase specifics; the pure client solver/generator is dependency-free.

---

## 9. Decisions (ADRs)

Each decision records context, alternatives, consequences and status.

### ADR-1 — Platform: Option C (Render Static Site + FastAPI BFF + Supabase)
- **Decision:** Render Static Site + Render Web Service (FastAPI) same-origin
  `/api/*` rewrite (single-service fallback) + Supabase Auth (Google) + Supabase
  Postgres/RLS (`D-022` item 1).
- **Context:** AWS Option A rejected as too expensive; Options B/D evaluated.
- **Alternatives:** Vercel Functions BFF (Option B), Cloudflare Workers (Option
  D), direct Supabase SDK (S2).
- **Consequences:** single origin, no CORS, strict CSP; Python runtime +
  dependency ecosystem; free-tier cold start/spin-down accepted for prototype.
- **Status:** Approved (D-022); not implemented.

### ADR-2 — Session model S1 (opaque `__Host-` cookie + server-side session)
- **Decision:** `__Host-session` HttpOnly/Secure/SameSite=Lax cookie; server-side
  `app_private.bff_sessions` with AES-256-GCM-encrypted access+refresh tokens;
  PKCE + single-use state ≤10 min; 32-byte memory-only CSRF + exact Origin; no
  browser-readable tokens (`D-022` item 3).
- **Alternatives:** S1-lite (server cookie adapter), S2 (direct SDK).
- **Consequences:** strongest REQ-083 fit, immediate revocation; more server
  code (session table, crypto, CSRF, callback handling).
- **Status:** Approved (D-022); not implemented.

### ADR-3 — Backup requirement removed
- **Decision:** No backup/retention/expiry/restore guarantee; no tombstone table;
  primary deletion immediate + ≤30-day retry; 24-month inactivity purge
  (23 m 15 d buffer) (`D-022` item 4; T-036 cancelled).
- **Consequences:** data-loss risk accepted; privacy notice must state no-backup
  honestly.
- **Status:** Approved; not implemented.

### ADR-4 — Anti-Knight variant (REQ-091)
- **Decision:** Anti-Knight is the sole approved rule-changing variant; 9×9/12×12
  only (Easy/Hard); classic default unchanged; server-side completion
  verification with shared TS/Python fixtures and fail-closed uniqueness
  (`D-022` item 5).
- **Consequences:** variant fields in schema v2 and progress breakdown; T-037
  enablement; 4×4/6×6 excluded.
- **Status:** Approved; local engine implemented (T-011/T-012/T-013/T-026),
  server verification pending (T-028/T-037).

### ADR-5 — Web Worker generation with bounded budget
- **Decision:** Puzzle generation runs in a module Web Worker with a 5,000 ms
  budget, request-ID protocol, cancel/retry/progress, and structured error codes
  (REQ-067/085).
- **Consequences:** no main-thread freeze; recoverable failure; benchmark gate.
- **Status:** Implemented (T-012); benchmark risk recorded (§8.2).

### ADR-6 — Session schema v2 with variant metadata + v1 compatibility
- **Decision:** `schemaVersion 2` adds `variant`/`variantVersion`;
  v1 records read as `classic`/v1 and migrated on save; unknown versions/
  variants rejected gracefully (REQ-059/091(7)).
- **Consequences:** forward-compatible serialization; ≤65,536 B; ≤4,000 retained
  client moves (≤5,000 server bound).
- **Status:** Implemented (T-013).

### ADR-7 — `GRID_CONFIGS` removal fields for 4/6
- **Decision:** The central config carries `removal.easy/hard/default` for every
  size for structural uniformity; 4×4/6×6 never offer difficulty, so the
  no-difficulty path uses `default` (4 and 12), matching REQ-063.
- **Context:** §16.5.1's illustrative interface (`allowDifficulty` flag) evolved
  in implementation to an always-present `{easy,hard,default}` + `tolerance`
  shape.
- **Consequences:** benign redundancy for 4/6; effective behavior unchanged.
- **Status:** Implemented (T-011); recorded here for traceability.

### ADR-8 — No browser Supabase SDK / no browser-readable tokens
- **Decision:** The frontend talks only to the same-origin BFF; no Supabase SDK,
  publishable/secret key, JWT, or token material in the browser (REQ-083).
- **Consequences:** token secrecy; CSP `connect-src 'self'`; RLS not the sole
  barrier.
- **Status:** Approved design (S1); frontend wiring pending (T-029).

---

## 10. Verification plan

Interfaces and acceptance checks mapped to tasks. QA (T-034) is the independent
verifier; no PASS is claimed without evidence in `docs/harness/QA_REPORT.md`.
Performance evidence is emulation-only (Q8/A-3).

| Task | Scope (requirement IDs) | Acceptance checks |
| --- | --- | --- |
| T-010 | REQ-020, 068 | Test stack (Vitest/RTL/Playwright/axe; pytest + HTTP client; SQL/RLS runner; TS/Python fixture parity harness); `type-check` script; lint/build/test exit 0 with recorded versions. |
| T-011 | REQ-061–063, 068, 091(rule core) | `GRID_CONFIGS` completeness; 4/6/9 baseline preserved (4/12/35/50); 12×12 box 3×4; solver uniqueness/MRV; Anti-Knight conflict fixtures; malformed-input rejection. *(Implemented; T-034 re-verifies.)* |
| T-012 | REQ-061, 063, 067, 085, 091 | Worker protocol validators; budget/cancel/retry/progress; 9/12 classic + Anti-Knight unique output; Q8 benchmark (≥95 % within 5 s, p95 ≤5 s, no >250 ms task); failure/retry. |
| T-013 | REQ-050, 051, 058, 059, 091(7) | Schema v1→v2 round-trip; ≤65,536 B; ≤4,000 retained/≤5,000 bound moves; timer resume exact; variant preservation; unknown-version rejection. *(Implemented; T-034 re-verifies.)* |
| T-026 | REQ-061, 064–068, 085–087, 091(2,6,8), 021 | 12×12 UI/144-cell render; variant selector (classic default, Anti-Knight 9/12); accessible rule text; number pad 1–12 + Clear; 2-digit entry; CSP-safe (no inline styles); axe + manual a11y. *(Implemented; T-034 re-verifies.)* |
| T-027 | REQ-040–045, 050–059, 080–090, 091(schema) | Render `render.yaml`/services; rewrite-proxy verification **or** fallback decision; Supabase Auth Google-only + redirect allowlist; SQL migrations v2 (RLS/grants/RPCs/indexes, variant fields, no tombstones); `app_private` tables; `bff_private` role proof; session crypto helper; env wiring (no values); RLS/SQL tests. |
| T-028 | REQ-040–046, 050–059, 080–084, 088–090, 091(4,5,7,8) | FastAPI BFF: auth start/callback/session/signout; me/delete; sessions CRUD/complete; progress; CSRF/Origin; validation/caps/conflicts/idempotency; rate limits; error envelope; log redaction; **classic + Anti-Knight completion verification** (Python rules + fixture parity, uniqueness, fail-closed ≤2 s); deletion/revocation; cleanup CLI + schedule. |
| T-029 | REQ-040–045, 080, 083 | `/api/auth/session` bootstrap; sign-in/out; memory-only CSRF; account display; delete confirmation; cache/cookie clearing; re-auth/offline; **no tokens in JS/storage/URLs**. |
| T-030 | REQ-050–053, 055, 057, 059, 088, 089, 091(7) | Guest draft + offline unsynced cache; autosave ≤10 s + Save & exit; list/resume/delete; 409 surfaced; offline/retry; completion submit; variant fields preserved; ≤64 KB. |
| T-031 | REQ-046, 091(7) | Guest-draft migration accept/cancel/conflict/cap/failure; guest draft preserved on cancel; server session created on accept. |
| T-032 | REQ-054, 086, 090, 091(7) | Progress view: totals + per-variant breakdown; UTC streak semantics; accessible states. |
| T-033 | REQ-021, 080, 083; F-01–F-06/F-21–F-26/F-32/F-33/F-36 | Render/FastAPI CSP + security headers; no-store/cache split; source-map/inline-style checks; CI hardening (no auto-deploy, protected env, SHA-pinned actions, provider-scoped creds); AWS decommission plan (draft only). |
| T-034 | All scoped REQs incl. 040–090, 091; 020–025 | Independent execution/evidence; RLS/IDOR/OAuth/cookie/CSRF/token-secrecy/deletion/no-backup/Anti-Knight parity+rejection/perf/accessibility/load/free-tier/CI/headers; threat-model checklist sign-off. |
| T-035 | All scoped REQs; 060/070–079 excluded | Traceability; privacy notice (no-backup); DPA/region review; change review package; no deploy without approval; AWS decommission only after cutover. |
| T-037 | REQ-091 (all); 068, 086, 087 | Anti-Knight end-to-end: TS/Python fixture parity in CI; persistence/resume/progress breakdown; accessible rule text; Q8 benchmarks; 4/6 classic unchanged; unsupported combos rejected; T-034 re-verification. |

**Cross-cutting acceptance (architecture level):** (1) Option C topology + S1
recorded (§2.1, §5). (2) Stable API contracts with status codes + error envelope
(§4). (3) Supabase schema v2 (variant/variantVersion), RLS + `bff_private`
least-privilege, caps, idempotency, deletion/retention, no-backup disclosure
(§3, §6). (4) Worker protocol + Anti-Knight server-side completion verification
(§2.3, §4.5). (5) Threat model + controls + residual risk consistent with
`SECURITY_REVIEW.md` §7.7 (§6). (6) Boundary statement: no new paid/auth/native/
crypto dependency or external API beyond approved Option C/S1 without a gate
(§1.5); ADRs for deviations (§9). (7) No edits outside `docs/ARCHITECTURE.md`.

---

## 11. Open items for the orchestrator

None are architecture blockers; all are execution/verification gates recorded
here for completeness:

1. **External vendor setup** (Render/Supabase/Google projects, env values) —
   execution-gated; agents never create accounts or hold secrets (T-027–T-033
   BLOCKED).
2. **Render rewrite-proxy verification** vs single-service fallback (T-027),
   required before auth is enabled.
3. **Supabase custom role/pooler/TLS and OAuth specifics** must be proven
   (T-027/T-028); do not substitute over-privileged credentials.
4. **12×12 Anti-Knight Easy** benchmark miss (9/10 in one desktop run) — re-
   measure on the Q8 emulation profile (T-034/T-037); pause/review if the
   target is missed.
5. **Public launch posture** — paid upgrade or explicit free-tier risk
   acceptance (FT); privacy/DPA/region review (T-035).
6. **AWS decommission** — after cutover verification + separate approval.
