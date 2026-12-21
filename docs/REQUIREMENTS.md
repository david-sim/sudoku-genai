# Requirements — sudoku-genai (Harness v2 Baseline)

Owner: `researcher-auditor` (sole writer). Reconciled 2026-12-21 (T-001, v2) from
v1 records under `docs/harness/` (`REQUIREMENTS.md`, `TECHNICAL_SPEC.md`
§16.10.1–§16.10.12, `SECURITY_REVIEW.md` §7.7, `DECISION_LOG.md` D-022–D-027,
`PROJECT_PROFILE.md`, `TASK_LEDGER.md`) and current working-tree code.
v1 files are authoritative history and are **not** modified by this migration.

**Readiness verdict: `READY`** (requirements level) — see §10. Q1, Q8 and the
free-tier launch decision were resolved by the user at the requirements gate
(A-3, 2026-12-21; §9/§12). Remaining items are *execution* gates only
(user-created vendor projects, deployment/DNS cutover, AWS decommission),
plus two recorded limitations: performance evidence is emulation-only (Q8)
and continued free-tier risk is explicitly accepted (FT).

Classification key: **Confirmed** = explicitly approved (D-019/D-022/T-039/T-040);
**Existing** = verified in code, not formally approved; **Inferred** = reasoned
from a Confirmed requirement, needs confirmation if contested; **Proposed** =
unapproved roadmap/idea; **Unknown** = decision missing. *Existing ≠ approved.*

## 1. Objective

Responsive browser Sudoku (React 18 + Vite + TypeScript) for casual players on
desktop/tablet/mobile: client-side puzzle generation with a unique solution,
interactive play, and — for the approved expanded scope — optional Google
sign-in with per-user saved/resumed sessions and progress, 12×12 grids, and the
Anti-Knight variant, on the Option C platform (§3).

## 2. Confirmed scope

- **Baseline gameplay (preserved):** 4×4, 6×6, 9×9; Easy/Hard for ≥9×9; fill
  editable cells; check solution; timer; reset; responsive layout; dark mode;
  Undo/New Game/completion detection (REQ-007–009, **Confirmed** per Q1/A-3).
- **12×12:** directed target (REQ-061); box 3 rows × 4 columns, symbols 1–12,
  clue targets §5. Implemented locally (T-011/T-012/T-026 PASS).
- **Anti-Knight only variant (REQ-091):** selectable on 9×9/12×12; classic is
  default. Implemented locally (T-011/T-012/T-013/T-026 PASS); server-side
  completion verification pending (T-028, REQ-091 criterion 5).
- **Identity/persistence (approved, not yet implemented — T-027–T-033 BLOCKED):**
  Google-only sign-in via Supabase Auth; guest play preserved; per-user saved
  sessions + progress; cross-device sync for signed-in users; guest-draft
  migration on sign-in (REQ-046); account deletion/retention (REQ-081).
- **Platform Option C (D-022):** Render Static Site + Render FastAPI BFF
  same-origin `/api/*` (single-service FastAPI-served SPA fallback if rewrite
  proxy fails verification) + Supabase Auth (Google OAuth only) + Supabase
  Postgres/RLS. Start Render Free + Supabase Free; per FT/A-3 the user
  explicitly accepts continued free-tier limitations (spin-down, pause, no
  backups, no SLA) as ongoing risk before any public launch — no 99.9 %
  availability or backup claim (REQ-081/088).
- **Session S1 (D-022):** opaque `__Host-session` (`HttpOnly`/`Secure`/
  `SameSite=Lax`, SHA-256 hash stored server-side only) + server-side session
  in `app_private.bff_sessions` with AES-256-GCM-encrypted Supabase refresh
  token; **no browser-readable tokens** (not in JS, storage, URLs or logs).

### Exclusions / not approved

16×16 (REQ-060, descoped/deferred, §7); other rule-changing variants
(REQ-070–073) and supporting features (REQ-074–079); payments (REQ-032);
AI hints/analytics/leaderboards (REQ-034, Q16 deferred); email/password or any
non-Google IdP; premium/paywall gating of 12×12 (free, Q23); backup/restore
guarantee (removed, D-022); 99.9 % availability claim on free tiers (§6, REQ-088).

## 3. Dependencies & constraints (summary)

React 18, Vite 5, TypeScript strict, Vitest 2.1.9 + RTL/jsdom (T-010).
Target: Render (FastAPI BFF) + Supabase Auth/Postgres + Google OAuth/OIDC
(TECHNICAL_SPEC §16.10.2–§16.10.4). Current baseline hosting AWS CDK
S3+CloudFront (`cdk/`, `.github/workflows/deploy.yml`) is **legacy**: untouched
until cutover verification + separate decommission approval (D-022 item 7).
Framework change, non-Google sign-in, production deploy/DNS cutover and AWS
decommission are not approved by this document. Privacy/DPA/legal review of the
privacy notice is required before any real-user launch (T-035).

## 4. Functional requirements — baseline gameplay

Verification codes: `UT`=`npm test` (Vitest), `BENCH`=`npm run bench:generation`,
`TC`=`npm run type-check`, `LINT`=`npm run lint`, `BUILD`=`npm run build`,
`VERIFY`=`npm run verify`, `MAN`=documented manual/browser check. Current
evidence (2026-12-21): 172 UT pass; TC/LINT/BUILD/VERIFY exit 0; BENCH exit 0
with one recorded miss (REQ-067/085). "Implemented" below reports code/task
state, not QA verification — T-034 owns independent verification.

| ID | Requirement — statement | Class / source | Acceptance criteria (measurable) | Verification | Impl. state |
|---|---|---|---|---|---|
| REQ-001 | Generate a valid puzzle for 4×4, 6×6, 9×9 with a unique solution. | Confirmed / README, v1 baseline | For each size: grid N×N; clues rules-consistent; exactly one solution; ≥1 empty cell. | UT solver/generator invariants | Implemented (T-010/T-011) |
| REQ-002 | Easy/Hard difficulty for 9×9 (and 12×12 per REQ-061). | Confirmed / README; counts fixed T-040/Q3 | Removal counts: 9×9 Easy **35 removed / 46 clues**, Hard **50 removed / 31 clues** (`src/sudoku/config.ts`); 12×12 Easy **58 ±2 removed**, Hard **79 ±2 removed** (§5). Chosen difficulty stored in game state and reflected in clue count. | UT generator/config per size+difficulty | Implemented (T-011) |
| REQ-003 | Fill editable cells; fixed clues immutable; values constrained to 1..N. | Confirmed / README + Existing (SudokuCell) | Edit updates value; fixed cells reject input; out-of-range (0, >N, non-integer) rejected; 10–12 enterable on 12×12 (REQ-064). | UT component + MAN keyboard/touch | Implemented |
| REQ-004 | Check solution; report (a) complete+valid, (b) complete+invalid, (c) incomplete/no conflicts + progress, (d) incomplete/conflicts. Row/column/box (+knight, REQ-091) validity. | Confirmed / README | Each of (a)–(d) reachable and displayed; inline live-region feedback (no `window.alert`). | UT `AppGameFlow` + MAN | Implemented (T-026) |
| REQ-005 | Reset clears entries, restarts timer, keeps original puzzle. | Confirmed / README | Post-Reset grid = initial puzzle; timer 0; completion false; move history empty. | UT session/reset + MAN | Implemented (T-013/T-026) |
| REQ-006 | Timer mm:ss from start; stops on completion; resets on Reset/New Game. | Confirmed / README | Display increments while incomplete; frozen at completion value; elapsed-based resume exact (REQ-058). | UT `stateTimer` + MAN | Implemented (T-013) |
| REQ-007 | Undo last edit. | **Confirmed** / requirements gate A-3 (Q1 approved 2026-12-21); previously Existing behavior | Disabled with no moves; restores immediately previous value; pops one history entry; never modifies fixed cells. Retention ≤4,000 moves with observable truncation (REQ-059). | UT session undo | Implemented (T-013/T-026) |
| REQ-008 | New Game / Back-to-setup navigation. | **Confirmed** / requirements gate A-3 (Q1 approved 2026-12-21); previously Existing behavior | Returns to setup; no stale game/timer state. | UT `AppGameFlow` + MAN | Implemented (T-026) |
| REQ-009 | Detect completed valid puzzle; show completion feedback. | **Confirmed** / requirements gate A-3 (Q1 approved 2026-12-21); previously Existing behavior | All cells filled + valid ⇒ completion true, message shown, timer stops. | UT + MAN | Implemented (T-026) |
| REQ-010 | Responsive layout mobile/tablet/desktop. | Confirmed / README, DEVELOPMENT | Usable without page horizontal overflow at 320 / 768 / 1024 / 1440 px; REQ-087 governs 12×12. | MAN at 4 widths + UT layout smoke | Partially implemented |
| REQ-011 | Dark mode follows `prefers-color-scheme`. | Confirmed / README | Dark scheme applies theme variables; text contrast ≥4.5:1 (normal), ≥3:1 (large/UI) per WCAG 2.1 AA. | MAN forced-dark + axe (pending T-034) | Implemented (CSS) |

## 5. Functional requirements — expanded scope (approved)

### 5.1 Identity & authentication (REQ-040–046)

| ID | Requirement | Class / source | Acceptance criteria | Verification | State |
|---|---|---|---|---|---|
| REQ-040 | Sign in/out with Google only. | Confirmed / user direction, D-019, D-022 | "Sign in with Google" starts OAuth/OIDC; success shows signed-in account; sign-out ends session, clears protected local cache, returns to usable signed-out state. No email/password/other IdP in MVP. | E2E/manual vs test project (T-029/T-034) | Not implemented (T-029 BLOCKED) |
| REQ-041 | Identity from verified Google token, keyed by stable `sub` (not email). | Confirmed (method) + Inferred (key) / security review §7.7 | Server verifies signature/issuer/audience/expiry/nonce before trust; email change ⇒ same account; forged/expired token ⇒ 401. | UT/integration auth tests (T-028) | Not implemented |
| REQ-042 | Session expiry/re-auth without data loss. | Inferred / Must (@REQ-040) | Idle **14 days** sliding (extended ≤1×/10 min), absolute **30 days** (spec §16.10.8); expiry ⇒ protected actions fail 401 `REAUTH_REQUIRED` with prompt; in-progress unsaved game not discarded; tokens never in URLs/logs. | Frozen-clock UT + integration (T-028) | Not implemented |
| REQ-043 | Account area: identity display, sign-out, delete entry point. | Confirmed / privacy ownership | Shows Google email (+name only if stored); sign-out and "Delete my account" present; deletion per REQ-081. | UT/E2E (T-029) | Not implemented |
| REQ-044 | Guest play preserved; sign-in optional (cloud features only). | Confirmed / Q9 (T-024) | Fully playable signed-out; prompt only on cloud-feature use; dismissal leaves guest game intact. | UT/E2E guest flow | Baseline already guest-only; cloud prompt pending |
| REQ-045 | One Google account = one user, all devices/repeat sign-ins. | Inferred / Must | Second device shows same account/data; no duplicates; distinct accounts never share data. | Two-account integration tests (T-028/T-034) | Not implemented |
| REQ-046 | Guest-draft migration on sign-in, no silent loss. | Confirmed / T-024 item 9 | Offer states what imports; accept ⇒ saved as session (new UUID, REQ-050); cancel/dismiss ⇒ local draft preserved, account data unchanged; same-puzzle conflict ⇒ user chooses copy; no path deletes guest data without explicit confirmation. | UT/E2E accept/cancel/conflict/cap (T-031) | Not implemented (schema codec T-013 done) |

### 5.2 Progress & saved sessions (REQ-050–059)

| ID | Requirement | Class / source | Acceptance criteria | Verification | State |
|---|---|---|---|---|---|
| REQ-050 | Save current session. | Confirmed / user direction | Record: schemaVersion, owner, sessionId (UUID), size, difficulty, `puzzle` (initial), current grid, elapsed, variant+variantVersion (REQ-091), moves or replayable delta, completion, created/updated, version ≤**65,536 B** UTF-8; re-save updates versioned, no uncontrolled duplicates. | UT serializer round-trip (T-013) + API tests (T-028) | Local schema done; server pending |
| REQ-051 | Resume exactly (no regeneration). | Confirmed | Restores puzzle, entries, size, difficulty, variant/version, undo history, completion; timer continues from saved elapsed (no wall-clock jump); Reset still restores original. | UT session/resume + E2E (T-030) | Local model done; sync pending |
| REQ-052 | Autosave + crash recovery; "Save & exit". | Confirmed / Q18 | Persist after each committed move debounced ≤**10 s**; close/crash/reopen restores latest committed state (≤1 debounce interval lost); UI warns before discarding unsaved progress. | UT/E2E debounce + reload (T-030) | Not implemented |
| REQ-053 | Manage multiple saved sessions. | Confirmed / Q19 | List shows size/difficulty/elapsed/last-updated; resume/delete any (≤1 confirmation); caps **20 active / 100 completed** per owner. | UT/E2E list/caps (T-030) | Not implemented |
| REQ-054 | Per-user progress view. | Confirmed / Q11 | Shows: started, completed, completion %, best+average time per size+difficulty **+ per-variant breakdown**, current UTC-day streak (≥1 completion/day; 0 if latest completion older than yesterday UTC), mistakes, hints used (hints = 0 while REQ-034 unapproved). Consistent across devices. | UT streak (frozen clock) + API tests (T-032) | Not implemented |
| REQ-055 | Cross-device consistency (signed-in). | Confirmed / Q10 | Saved on A ⇒ visible on B after refresh; concurrent edits: version/last-write-wins or explicit choice; never silently discards a completed game. Guests local-only. | Two-device/API conflict tests (T-030) | Not implemented |
| REQ-056 | Completed game recorded exactly once. | Inferred / Must | One record (size/difficulty/variant/elapsed/completedAt/owner); retries/duplicates ⇒ no dupes (idempotency key, 72 h TTL, hash-mismatch ⇒ 409); invalid/incomplete never recorded complete. | Replay/duplicate tests (T-028) | Not implemented (server) |
| REQ-057 | Offline/auth-unavailable preserves progress. | Confirmed / Q20 | Play continues offline (guest+local); unsynced state stored locally, labelled unsynced; reconnect syncs or prompts; no silent loss. | Offline/reconnect E2E (T-030) | Not implemented |
| REQ-058 | Timer accuracy across pause/close/resume. | Inferred / Must (@REQ-051) | Elapsed = active play (paused excluded if pause offered); resume from stored elapsed; no negative/double counting. | UT `stateTimer` injected clock | Implemented locally (T-013) |
| REQ-059 | Versioned, forward-compatible session schema. | Inferred / Should | Every record carries schemaVersion; v1 reads as classic/v1; unknown schema/variant/version ⇒ graceful rejection with typed error (`INVALID_SESSION`/`UNSUPPORTED_SCHEMA_VERSION`/`UNSUPPORTED_VARIANT`/`PAYLOAD_TOO_LARGE`/`INVALID_MOVE_HISTORY`), no corruption; unknown future fields tolerated. Client retains ≤4,000 moves (observable `movesTruncated`/`droppedMoveCount`); server accepts ≤5,000 entries / ≤65,536 B. | UT serializer/migration/guest-draft (T-013) | Implemented locally |

### 5.3 Grid sizes (REQ-060–068)

| ID | Requirement | Class / source | Acceptance criteria | Verification | State |
|---|---|---|---|---|---|
| REQ-060 | 16×16 end-to-end. | **Descoped/deferred — not required** (was Confirmed T-007, descoped T-024/D-019) | Historical only (setup offers 16×16, unique solution, 1–16, 4×4 boxes, …). No acceptance run planned; revive requires new approval + spec pass. | — | Descoped; criteria preserved for history |
| REQ-061 | 12×12 puzzles. | Confirmed / Q12–Q14, Q21 (T-024), D-022 | Setup offers 12×12; generated 12×12 is rules-consistent (boxes 3 rows × 4 cols, symbols 1–12), unique solution, ≥1 empty; 1–12 enterable incl. 10–12 via selected-cell + number pad (REQ-064/087); check/reset/undo/completion work; **58 removed Easy / 79 Hard, accept 56–60 / 77–81 only if exact target unreachable within budget while unique, else graceful Retry — never out-of-band**. | UT gridConfig/generator + BENCH + MAN 144-cell render | Implemented (T-011/T-012/T-026 PASS) |
| REQ-062 | Box geometry defined once per size. | Existing-gap → Confirmed maintainability (T-011) | Single `GRID_CONFIGS` (`src/sudoku/config.ts`) supplies geometry to solver/generator/rendering; every cell in exactly one box; adding a size = 1 config entry + CSS + tests. | UT `gridConfig` | Implemented (T-011) |
| REQ-063 | Generation/difficulty for every supported size, no runtime errors. | Confirmed / Q14 + existing gap | Each size returns unique-solution puzzle in band; never `undefined` geometry/rates; 9×9 35/50 preserved; difficulty shown only where bands defined (4×4: 4 removed, 6×6: 12 removed, no difficulty choice). | UT per-size generator | Implemented (T-011) |
| REQ-064 | Multi-digit entry/display (10–12 on 12×12). | Confirmed / Q21 | 10–12 enterable/displayed unambiguously, replaceable, clearable by keyboard and touch (selected-cell + number pad, deterministic 2-digit pending-prefix); <1 or >size rejected; legible per REQ-087. | UT `NumberPad`/`SudokuGrid` + MAN | Implemented (T-026) |
| REQ-065 | Setup exposes new sizes safely. | Inferred / Must | Lists 4/6/9/12 (16×16 not listed); selecting 12×12/variant starts without errors; sensible default (classic, Easy); back leaves no stale state. | UT `GameSetup`/`GameSetupVariants` | Implemented (T-026) |
| REQ-066 | Rendering scales to largest grid (12×12 = 144 cells). | Inferred / Must | All 144 cells render once; correct column template + thick box borders; keystroke latency <100 ms; no key warnings/duplicates. | UT `SudokuGrid` + browser render (live check 2026-12-21: 144 cells ~874 ms gen, console clean) | Implemented; latency evidence partial |
| REQ-067 | Generation failure recoverable. | Inferred / Should (reliability) | Over-budget (>**5,000 ms**)/failed generation ⇒ recoverable error + Retry; UI never hangs, no partial game, no invalid puzzle presented; structured codes (`GENERATION_TIMEOUT`, etc.). | UT worker/task + BENCH | Implemented (T-012); see bench risk §6 |
| REQ-068 | Existing 4/6/9 behavior preserved (regression baseline). | Confirmed / Must | REQ-001–011 criteria hold post-refactor; 9×9 35/50 unchanged; classic 4/6/9/12 unchanged by Anti-Knight. | UT full suite (172) regression | Implemented (T-011/T-026) |

### 5.4 Approved variant (REQ-091) and proposals (REQ-070–079, REQ-030–034)

| ID | Requirement / proposal | Class / source | Acceptance criteria (if ever approved) / status | Verification | State |
|---|---|---|---|---|---|
| REQ-091 | Anti-Knight variant alongside classic. | **Confirmed** / D-022 item 5 (T-039) | (1) Classic default+unchanged (REQ-068). (2) Selectable 9×9/12×12 only; 4×4/6×6 rejected. (3) No knight-move pair shares a symbol in clues/entries/generated grids. (4) Unique solution within 5,000 ms budget (REQ-067/085) or graceful failure. (5) Completion accepted only if variant holds, **verified server-side** (T-028) — never client-trusted. (6) Rule explained accessibly (REQ-086). (7) Sessions store variant+version; resume/progress preserve them. (8) Tests: knight conflicts, uniqueness, server rejection, classic regression, 9/12 rendering. | UT solver/generator/fixture/UI (done locally) + server parity/rejection tests (pending T-028/T-037) | Locally implemented; server verification + T-037 pending |
| REQ-070 | Diagonal/X-Sudoku | Proposed / unapproved | Both diagonals each symbol once. No criteria active until selected. | — | Proposal only |
| REQ-071 | Jigsaw/irregular | Proposed / unapproved | Non-rectangular regions. | — | Proposal only |
| REQ-072 | Killer (cages+sums) | Proposed / unapproved | Cage data model + solver + UI. | — | Proposal only |
| REQ-073 | Hyper Sudoku | Proposed / unapproved | Extra overlapping regions. | — | Proposal only |
| REQ-074 | Themed symbols/Wordoku | Proposed (supporting presentation, reclassified T-024) | Symbol-set mapping + text alternatives. | — | Proposal only |
| REQ-075 | Daily challenge | Proposed (supporting mode) | Seeded deterministic daily puzzle. | — | Proposal only |
| REQ-076 | Pencil marks/notes | Proposed (supporting play feature) | Per-cell candidates, auto-clean on placement. | — | Proposal only |
| REQ-077 | Rule-based hint/learning mode | Proposed (supporting) | Next-step explanation without AI; distinct from REQ-034. | — | Proposal only |
| REQ-078 | Zen/timed/streak modes | Proposed (supporting modes; streak metric itself is in REQ-054) | Timer-free vs timed play. | — | Proposal only |
| REQ-079 | Multiplayer co-op / Samurai | Proposed (social/structural) | Shared grids; real-time concerns. | — | Proposal only |
| REQ-030 | Auth+profiles (Cognito) | Proposed, **partially superseded**: directed as Google via REQ-040–046; Cognito not selected | See REQ-040–046. | — | Superseded in part |
| REQ-031 | Premium 12×12/16×16 | Proposed, **partially superseded**: 12×12 directed+free (REQ-061); 16×16 descoped (REQ-060) | See REQ-060/061. No paywall approved. | — | Superseded in part |
| REQ-032 | Payments (Stripe) | **Proposed / unapproved** | None active. | — | Not approved |
| REQ-033 | Backend API + DynamoDB + save/stats | Proposed, **partially superseded**: directed via Option C (REQ-050–059); DynamoDB/AWS not selected | See REQ-050–059. | — | Superseded in part |
| REQ-034 | AI hints, explanations, learning mode, analytics, leaderboards | **Proposed / unapproved** (leaderboards deferred Q16) | None active; hintsUsed metric stays 0. Any AI scope needs new requirements + security pass (prompt-injection, grounding, PII, cost controls). | — | Not approved |

Candidates assessed but unassigned (no ID until selected): Consecutive, Thermo,
Arrow, Sandwich, Little Killer, Windoku — all unapproved; Anti-Knight is the
sole selected variant (REQ-091).

## 6. Non-functional requirements

| ID | Requirement | Class / source | Acceptance criteria (quantified) | Verification | State |
|---|---|---|---|---|---|
| REQ-020 | Type safety/quality: TS strict + ESLint zero warnings. | Confirmed / package.json, T-010 | `npm run type-check`, `npm run lint`, `npm run build` exit 0 clean checkout (done: 2026-12-21 exit 0). | TC/LINT/BUILD | Implemented (T-010) |
| REQ-021 | Secure delivery: HTTPS-only, strict CSP, security headers, no secrets in bundle. | Confirmed target (Option C, D-022/Q4) + Existing (AWS baseline) | TLS ≥1.2; CSP exactly per spec §16.10.8 (`default-src 'self'` … no `unsafe-inline`/`unsafe-eval`/wildcard/external), `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(),microphone=(),geolocation=()`, COOP/CORP `same-origin`, HSTS `max-age=31536000`; no inline grid styles; prod sourcemaps off; CSP verified **before** auth enabled. Legacy CDK defines no CSP — conflict resolved by approval, implementation pending. | Header/browser CSP tests (T-033) | CSP-safe styling done (T-026); headers pending |
| REQ-022 | Performance aspiration: Lighthouse 98+, FCP <1 s, TTI <2 s, bundle <200 KB gz, cache hit 99 %+. | Documented aspiration; measurement profile **Confirmed — emulation-only (Q8/A-3)** | Measured on the confirmed emulation profile (§9 Q8) with tool/version/profile recorded alongside results; pass/fail stated against these targets **for that emulation profile only**. Limitation: emulation evidence is weaker than real-device evidence and must not be presented as real-device results. | Lighthouse (recorded runs, T-034) | Unverified |
| REQ-023 | Browser compat: current Chrome/Firefox/Safari/Edge incl. mobile. | Documented / Confirmed target | Core gameplay works on current stable versions; browser/device evidence gathered on the confirmed Q8 emulation profile (desktop ≥4-core/8 GB class; mobile via throttled emulation, Q8/A-3). | MAN/browser matrix (T-034) | Unverified |
| REQ-024 | Client privacy (baseline): no personal data collected client-side. | Confirmed / Inferred | No network/storage of personal data in baseline source; no secrets in repo/bundle. Expanded scope governed by REQ-080. | Source grep + bundle/secret scan | Baseline holds |
| REQ-025 | Reproducible static deployment via IaC/CI. | Existing (AWS CDK/CI) → Confirmed target (Option C) | Baseline: `cdk synth` + workflow (lint/build/deploy) as inspected. Target: Render config (`render.yaml`) + hardened CI (REQ-021/T-033) after cutover approval; AWS decommission separate (§3). | Config/workflow review | Baseline exists; target pending |
| REQ-080 | Privacy/data minimisation. | Confirmed / Q22, D-022 | Collect only: Google `sub`, email, optional display name (no avatar), session/progress records. Privacy notice states stored data, purpose, retention, processors/regions, and **honestly states no backup guarantee**. No PII/tokens in logs/analytics; no secrets in bundle. | Notice review + log/secret scans (T-034/T-035) | Not implemented |
| REQ-081 | Retention & account deletion; **no backup guarantee**. | Confirmed / Q17 as amended D-022 | Delete in-app with confirmation; access revoked immediately; primary purge **≤30 days** (retry then succeed); inactivity purge by **24 months** (job starts 23 m 15 d). **No backup-retention/expiry criterion (35-day rule removed)**; provider backups may not exist (Supabase Free: none) and must not be relied on or promised. Residual data-loss risk accepted for dev/prototype and, per FT/A-3, explicitly as ongoing risk before any public launch on free tiers (A16/A17). | Deletion/retention job tests (T-028) | Not implemented |
| REQ-082 | Server-side ownership/authz. | Confirmed / Must | Every read/write authenticates + checks ownership server-side; other user's record ⇒ 403/404 (non-disclosure); client-supplied user IDs never trusted; RLS on all `public` tables. | Two-account IDOR/RLS tests (T-027/T-028/T-034) | Not implemented |
| REQ-083 | Token handling & secrets (S1). | Confirmed / D-022 (closed) | No client secret/privileged key/refresh token in bundle/repo; Google ID token verified server-side (sig/iss/aud/exp/nonce); `__Host-session` opaque ≥256-bit, `HttpOnly`/`Secure`/`SameSite=Lax`, no `Domain`, only hash stored; OAuth `state` single-use ≤10 min + PKCE; CSRF token 32 B memory-only + exact `Origin` on mutations, no CORS; server-side rotation/reuse ⇒ session revoked; sessions revocable. | Cookie/CSRF/OAuth/token-secrecy tests (T-028/T-034) | Approved design; not implemented |
| REQ-084 | Input validation & abuse protection. | Confirmed / spec §16.10.8 | Schema-validate + size-limit payloads (hard cap **65,536 B** pre-parse ⇒ 413; invalid size/value ⇒ 4xx); rate limits: writes 60/min/user, reads 300/min/user, `GET /api/auth/session` 120/min/IP-hash, auth start 20/10 min, callback 10/10 min (429 + `Retry-After`); malformed repeats cannot corrupt stored data. | Boundary/rate tests (T-028) | Not implemented |
| REQ-085 | Generation performance (no main-thread freeze). | Confirmed targets / spec §16.10.8; Q8 **emulation-only confirmed (A-3)** | Feedback ≤**100 ms** + loading state; generation in worker, no single long task >**250 ms**; completes ≤**5,000 ms at p95**, ≥**95 %** of runs within budget per size×variant on the Q8 emulation profile, else graceful Retry (REQ-067); cell entry <100 ms. **Recorded risk:** independent BENCH (desktop Node) 119/120 within 5 s; 12×12 Anti-Knight Easy 9/10 (one 5,001.6 ms failure) — below 95 % in that run; re-measure on the Q8 emulation profile (T-034/T-037). Limitation: emulation-only results are weaker than real-device evidence (§9 Q8). | BENCH ≥95 %/p95 + browser long-task on emulation profile (T-034) | Implemented (worker); target at risk for 12×12 AK Easy |
| REQ-086 | Accessibility WCAG 2.1 AA. | Confirmed / Q24 | All sizes keyboard-playable with visible focus; per-cell accessible name (row/col/editable/value); clues distinguishable without colour alone; alerts/dialogs announced (live regions); AA contrast; automated axe scan 0 critical/serious + recorded manual screen-reader check; variant symbols have text alternatives. | axe + MAN keyboard/SR (T-034) | Partial (keyboard/live regions T-026); axe/SR pending |
| REQ-087 | Responsive/legibility 12×12+variants. | Confirmed / Q21 | At **320 px** and **200 % zoom**: no page horizontal scroll except explicit pan/zoom grid area; values 10–12 legible (≥**16 px** effective text or magnified pad); touch targets ≥**44×44 px**; checked at 320/768/1024/1440 px. | MAN widths/zoom + UT | Partially implemented |
| REQ-088 | Data integrity/consistency; availability honesty. | Confirmed / Must + FT/A-3 explicit risk acceptance (resolved, §9) | Atomic versioned saves; failed/concurrent save never partial; resume = last acknowledged state; conflicts deterministic + surfaced, no silent loss. Availability **99.9 % monthly applies only to upgraded paid production** (defined spec §16.10.8); **not achievable/claimable on Render Free + Supabase Free** (spin-down ~15 min idle/cold start, Supabase pause after 1 wk inactivity, no SLA/backups). Per FT/A-3 the user **explicitly accepts continued free-tier limitations as ongoing risk before any public launch**; no 99.9 % availability claim and no backup guarantee may be made while on free tiers. | Crash/conflict tests + load/measurement (T-034) | Not implemented |
| REQ-089 | Graceful degradation/offline. | Confirmed / Q20 | Auth/persistence down ⇒ guest/local play continues (REQ-044); unsynced labelled; reconnect syncs/prompts; failed saves error visibly; nothing silently discarded. | Offline E2E (T-030) | Not implemented |
| REQ-090 | Bounded growth/scalability. | Confirmed / Q19 + spec load profile; Q8 emulation-only (A-3), FT risk acceptance (A-3) | Caps 20/100 (REQ-053); listing/resume ≤**2 s** on the confirmed Q8 emulation profile; paid-production load target: 50 concurrent clients, 80/20 read/write, 10 req/s × 10 min, p95 API ≤500 ms server-side, no error-rate increase. On free tiers (accepted per FT): smoke only (≤10 concurrent / 2 req/s), **no capacity claim**; emulation-only load/perf evidence carries the §9 Q8 limitation. | Load test (T-034) | Not implemented |

## 7. Data requirements

- **Current (implemented):** in-memory `GameState` + schema v2 local model
  (`src/types.ts`, `src/state/`): canonical `puzzle` snapshot separate from
  mutable grid; elapsed-ms timer (no wall-clock start); compact moves
  `[row,col,prev,new]`, ≤4,000 retained with truncation flags; ≤65,536 B.
- **Expanded (approved design, schema §16.10.4):** identity = `sub` (key),
  email, optional name, timestamps (never Google password, never avatar);
  saved session = REQ-050 fields incl. `variant`/`variantVersion` (classic/v1
  default) + idempotency key; progress = per-owner aggregates by
  size+difficulty+variant (REQ-054); local cache holds guest draft + unsynced
  state with sync status (REQ-046/057); retention/deletion per REQ-081;
  prohibited: card data, client secrets, refresh tokens in browser-readable
  storage, production data in logs/reports.

## 8. Assumptions (documented, not approvals)

A1 Code ≈ intended baseline unless docs contradict (per-task confirm). A2
Undo/New Game/completion: was "Existing behavior, approval open (Q1 in T-001)";
**Q1 approved Confirmed at gate A-3 (2026-12-21)** — see REQ-007–009/§9.
A3 Test stack approved (D-022); Vitest stack recorded T-010. A4 Google-only
sign-in (A5–A7 = REQ-044/045/055 confirmed Q9/Q10). A8/A9 superseded: 12×12
in, 16×16 out; didactic variants ≠ supporting features; Anti-Knight selected.
A10 Payments/AI/leaderboards out. A11 4/6/9 = regression baseline.
A12 Retention/metrics confirmed Q11/Q17 as amended D-022. A15 Guest-draft
migration no-loss. A16 Free tiers = dev/prototype limitation; **per FT/A-3,
explicitly accepted as ongoing risk before any public launch** (§9). A17 No
backup/restore required or promised. A18 S1 assumed everywhere. A19
Anti-Knight required 9/12, optional 4/6. A20 Q8 profile: recorded by architect
(spec §16.10.8: Moto G Power 2022 class / 4×CPU-throttle emulation, 1.6 Mbps
down / 750 Kbps up / 150 ms RTT; desktop 4-core/8 GB); user decided at gate
A-3 (2026-12-21): **emulation-only (no real device)** — confirmed approach.
Limitation (stated, not hidden): emulation results are weaker than real-device
evidence (no real thermal/radio/OS-scheduling behaviour) and must be reported
as emulation-profile results only.

## 9. Resolved decisions (gate A-3, 2026-12-21) & remaining execution gates

All three former open decisions are **resolved**; no requirements-level open
questions remain. Rows are retained as the decision record.

| # | Decision (affected REQs) | Resolution (A-3) | Consequence / residual limitation |
|---|---|---|---|
| Q1 ✅ | Undo (REQ-007), New Game/Back (REQ-008), completion detection (REQ-009) — formally approved, or incidental implementation? | **APPROVED as Confirmed product requirements.** Classes updated in §4; "approval open" flags removed. | QA may pass/fail these as requirements. Changes need normal task approval. |
| Q8 ✅ | Reference profile for REQ-022/085/090 acceptance (architect assumed Moto G Power 2022 class / emulation, spec §16.10.8). | **EMULATION-ONLY confirmed:** no real device; performance acceptance measured via emulation (mobile-class: 4× CPU throttle, 1.6 Mbps down / 750 Kbps up / 150 ms RTT; desktop: 4-core/8 GB class), exact tool/browser versions recorded with results. | Residual limitation stated, not hidden: emulation evidence is **weaker than real-device evidence** (no real thermal/radio/OS-scheduling behaviour); results must be reported as emulation-profile results only. Existing BENCH desktop-Node miss (REQ-085) still to be re-measured on this profile (T-034/T-037). |
| FT ✅ | Free-tier launch posture (REQ-088, REQ-081; cf. REQ-021): paid upgrade vs continued free-tier risk. | **EXPLICIT FREE-TIER RISK ACCEPTANCE:** before any public launch the user accepts continued Render Free + Supabase Free limitations (spin-down ~15 min idle/cold start, Supabase weekly pause, 500 MB DB, **no backups, no SLA**) as explicit ongoing risk. | **No 99.9 % availability claim and no backup guarantee** while on free tiers (REQ-088/081); capacity claims limited to free-tier smoke profile (REQ-090). A future paid upgrade is optional and would need its own measurement — it is **not** an open decision blocking readiness. |

Also execution-gated (not requirements gaps): user-created Render/Supabase/
Google projects + env values (T-027–T-033 BLOCKED), deployment/DNS cutover
approval, AWS decommission execution. Q2/Q3/Q4/Q5/Q6/Q7/Q9–Q24 are closed per
D-019/D-022 (§8, REQ tables): CSP approved (REQ-021), `type-check` added
(REQ-020, T-010), 9×9 35/50 fixed (REQ-002), WCAG 2.1 AA (REQ-086).

## 10. Readiness verdict

**`READY`** (requirements level) — with gate A-3 (2026-12-21) resolving Q1
(Q1 requirements Confirmed), Q8 (emulation-only profile confirmed) and FT
(explicit free-tier risk acceptance), the Confirmed scope (baseline gameplay,
12×12, Anti-Knight, Option C/S1 identity+persistence design,
retention/no-backup) is clear, consistent and testable with quantified
criteria; local implementation is done (T-010/T-011/T-012/T-013/T-026 PASS,
172 tests). Remaining gates are **execution only**: user-created
Render/Supabase/Google projects + env values (T-027–T-033), deployment/DNS
cutover approval, and AWS decommission — none is a requirements uncertainty.
Recorded limitations (decided, not blockers): performance evidence is
emulation-only and weaker than real-device evidence (Q8, REQ-022/085/090);
continued free-tier limits are explicitly risk-accepted with no 99.9 %
availability or backup claim (FT, REQ-081/088). Proposals (REQ-030–034
remnants, REQ-060 revival, REQ-070–079) still require fresh selection +
requirements/architecture/security passes if ever pursued.

## 11. Traceability (requirement → arch → task → files → tests)

Architectural authority: `TECHNICAL_SPEC.md` §16.10 (esp. §16.10.2 topology,
§16.10.3 S1, §16.10.6 deletion/no-backup, §16.10.7 Anti-Knight, §16.10.8 exact
defaults, §16.10.9 task map, §16.10.12 matrix); security: `SECURITY_REVIEW.md`
§7.7. Independent verification is owed by T-034 (`docs/harness/QA_REPORT.md`).

| REQs | Arch | Tasks | Files (impl.) | Tests / evidence |
|---|---|---|---|---|
| 001–011, 020, 068 | §16.10.12 | T-010, T-011, T-026, T-034 | `src/sudoku/**`, `src/sudokuGenerator.ts`, `src/sudokuSolver.ts`, `src/components/**`, `src/App.tsx` | UT generator/solver/GameSetup/AppGameFlow (172 total); TC/LINT/BUILD/VERIFY exit 0 |
| 061–067, 091 (local) | §16.5, §16.10.7–8 | T-011, T-012, T-026, T-037*, T-034 | `src/sudoku/config.ts`, `src/workers/**`, `src/hooks/**`, `src/components/NumberPad.tsx`, `shared/variants/anti_knight-v1.json` | UT gridConfig/solverVariant/generatorVariants/antiKnightFixture/workerProtocol/GameSetupVariants; BENCH 119/120 ≤5 s (risk §6) |
| 050, 051, 058, 059, 091(7) local | §16.10.7–8 | T-013, T-030*, T-034 | `src/state/**`, `src/types.ts` | UT stateTimer/sessionState/sessionSerializer/guestDraftSerializer |
| 040–046, 050–059, 080–084, 088–090, 091(5) server | §16.10.2–4, §16.10.6, §7.7 | T-027, T-028, T-029, T-030, T-031, T-032, T-033, T-034, T-035 | *(planned)* `api/**`, `supabase/**`, `src/auth/**`, `src/api/**`, `render.yaml` | Planned: RLS/IDOR/OAuth/cookie/CSRF/deletion/parity/load tests — none executed |
| 060, 070–079, 030–034 remnants | §16.10.12 | — (T-037 excludes) | — | None; proposals only |

*T-037 (Anti-Knight enablement) and cloud tasks remain BLOCKED/pending per
`TASK_LEDGER.md`; "planned" rows are design references, not evidence.*

## 12. Change history

- v1 baseline (2026-12-19, harness install): REQ-001–011, REQ-020–025 from
  docs/code; CONDITIONAL. REQ-030–034 roadmap proposals recorded.
- T-007: directed Google auth/progress/sessions + grids >9×9; added
  REQ-040–045, 050–059, 060–068, 080–090; REQ-070–079 proposals. IDs preserved.
- T-024/D-019: Q9–Q24 confirmed; 12×12 replaces 16×16 (REQ-060 descoped,
  criteria kept); REQ-046 added; variants reclassified (REQ-074–079 supporting).
- T-025: Option B recommended (historical); T-038 traceability refresh.
- T-039/D-022: **Option C selected**; free tiers accepted (dev only); **S1
  approved** (REQ-083 closed); **backup requirement removed** from REQ-081
  (35-day rule deleted as criterion, 30-day/24-month kept — amended, not
  renumbered); **REQ-091 Anti-Knight added**; CSP (Q4) + `type-check` (Q6)
  approved; Q3 fixed 35/50. No ID deleted/renumbered.
- T-010–T-013, T-026 (2026-12-20/21): test stack, engine, worker, schema v2,
  12×12/variant UI implemented PASS; verified counts quantified here
  (35/50, 58/79 ±2, 5,000 ms, 65,536 B, 4,000-move retention). Q1/Q8/FT left
  explicitly open (§9) at that time — quantification of Q8 in spec §16.10.8
  recorded as architect assumption (A20); **all three resolved 2026-12-21 by
  gate A-3 — see next entry**.
- **2026-12-21 (T-001, this file):** v1→v2 migration into `docs/REQUIREMENTS.md`;
  all v1 IDs REQ-001–091 preserved with original numbers (unassigned gaps
  REQ-012–019, REQ-026–029, REQ-035–039 never existed and stay unused); no new
  scope invented; classifications, sources, quantified criteria and verification
  methods added per requirement. Supersedes the v2 seed file.
- **2026-12-21 (requirements gate A-3, user dispositions recorded by the
  orchestrator):** (1) **Q1 approved** — REQ-007/008/009 reclassified from
  Existing behavior to **Confirmed**; "approval open" flags removed (§2/§4/§8
  A2/§9). (2) **Q8 = emulation-only confirmed** — A20/§9 updated; REQ-022/085/
  090 acceptance measured on the emulation profile with the weaker-than-real-
  device limitation stated in each. (3) **FT = explicit free-tier risk
  acceptance** — before any public launch the user accepts continued Render
  Free + Supabase Free limits (spin-down, weekly pause, no backups, no SLA);
  REQ-088/081 updated (**no 99.9 % availability claim, no backup guarantee**;
  no longer an open decision). §9 rows marked resolved; §10 verdict updated
  `CONDITIONAL` → **`READY`** (execution gates only). No scope change; no ID
  added, removed or renumbered.
