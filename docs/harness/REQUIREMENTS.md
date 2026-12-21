# Requirements — sudoku-genai

Owner: researcher (sole writer of this file). Maintained per
`.opencode/harness/PROTOCOL.md`.

**Baseline status:** Initial baseline compiled during harness installation
from repository documentation and source inspection. No requirements were
supplied or approved by the user in a formal requirements session at
installation time; T-007 (2026-12-19) subsequently supplied new product
direction, recorded in the expanded-scope status below. Items marked
"Documented" are claims in repository docs; "Existing behaviour" is verified in
code but is not automatically an approved requirement; "Proposed" items are
roadmap ideas and are NOT approved for implementation.

**Readiness status (baseline):** `CONDITIONAL` — the baseline is sufficient to
maintain and inspect existing functionality with the assumptions recorded
below, but any new or materially changed feature must pass a per-task
requirements review.

**Readiness status (expanded scope, T-007, 2026-12-19):** `BLOCKED` for the
identity / progress / saved-session scope. Google authentication, per-user
progress tracking and save/resume are confirmed user direction, but material
product decisions (sign-in gating, sync model, progress metrics, retention) are
unresolved and would cause rework if assumed. The grid-size expansion
sub-scope (16×16 explicitly directed) is separately assessable as
`CONDITIONAL`. The protocol requires one overall status, so the combined new
scope is reported as `BLOCKED` until the questions in section 13 are answered;
splitting the grid work into its own task is recommended so it is not blocked
unnecessarily.

**Readiness status (expanded scope, T-024, 2026-12-19):** `READY` at the
requirements level for the identity/progress/persistence scope and for the
12×12 grid scope; this supersedes the T-007 `BLOCKED` assessment above (kept as
history). The user confirmed Q9–Q24 (section 13) and redirected the
architecture away from AWS. Implementation remains gated on: (a) the
architect's revised low-cost non-AWS platform recommendation and user approval;
(b) the security/privacy choices the user did not answer (token-handling model,
CSP prerequisite F-01); (c) task-level design approval. 16×16 is
descoped/deferred by the user (preserved in history); rule-changing game
variants remain proposals only. Overall: `READY` (requirements) with
implementation gated as stated.

**Readiness status (expanded scope, T-039, 2026-12-19):** `READY` for the
implementation work approved in D-022. Platform **Option C** (Render FastAPI
BFF + Supabase Auth/Postgres) is selected; vendor accounts and the S1 session
model are approved; the backup requirement is removed; Anti-Knight is selected
as the rule-changing variant (REQ-091). Implementation of the approved local
tasks may proceed once the T-040 architecture/security delta is recorded.
External account creation (Google Cloud/OAuth, Render, Supabase), deployment
and AWS decommission remain execution-gated (change review package and cutover
verification). Free-tier limitations are accepted for development/prototype
only; production/public launch needs a plan upgrade or explicit continued risk
acceptance.

## 1. Project Overview

Sudoku GenAI is a client-side React + TypeScript Sudoku game for web browsers,
deployable as a static AWS S3 + CloudFront site using CDK and GitHub Actions.

## 2. Objectives (Documented)

- Provide a responsive, playable Sudoku experience across common grid sizes.
- Generate puzzles client-side with a unique solution.
- Provide a low-cost, secure static deployment on AWS. (T-024: the user rejected
  AWS components for the expanded scope as too expensive; platform selection is
  pending. This baseline objective describes the current product only.
  **T-039: superseded for the expanded scope by the Option C selection** —
  Render FastAPI BFF + Supabase Auth/Postgres, with AWS hosting to be
  decommissioned after cutover verification.)
- Provide a foundation for future premium and AI features.

## 3. Intended Users (Documented)

Casual Sudoku players on desktop, tablet and mobile browsers.

## 4. Scope

### In scope (current documented product)

- 4×4, 6×6 and 9×9 grids; Easy/Hard difficulty for 9×9.
- Client-side puzzle generation, interactive play, solution checking, timer,
  reset, responsive styling, dark mode.

### Directed expansion (confirmed user direction, T-007; not yet implemented)

- Google authentication for user identity.
- Per-user progress tracking.
- Saving and resuming game sessions.
- Grid sizes beyond 9×9. T-024 (2026-12-19) supersedes the T-007 direction
  (originally: "explicitly 16×16; 12×12 requested for consideration only"):
  **12×12 is now the directed grid target (REQ-061 confirmed for scope)** and
  **16×16 is descoped/deferred as not needed (REQ-060)**.

These capabilities are approved as product direction by the user, but they are
not specified enough to implement safely; see sections 6.1–6.3, 7.1 and 13.
**T-024:** requirements for these capabilities are now confirmed (Q9–Q24);
implementation remains gated on the revised platform/architecture and the open
security choices. **T-039 (D-022):** platform **Option C** (Render FastAPI BFF +
Supabase Auth/Postgres), the S1 session model and the vendor free-tier start are
approved; implementation of the approved local tasks may proceed after the
T-040 design delta. External account creation and deployment remain
execution-gated.

### Out of scope (current implementation; preserved as record)

- Accounts, authentication, payments, premium grids (12×12/16×16), backend
  APIs, cloud persistence, AI hints/GenAI features, leaderboards, analytics.
  These appeared only as future roadmap phases before T-007 (see Proposed
  requirements); T-007 now directs part of this list. **T-024:** 12×12 is now
  in scope, 16×16 remains out of scope, and auth/progress/sessions were
  directed in T-007.

### Not approved (proposals only)

- Creative game variants (section 6.4, REQ-070–079), leaderboards, payments
  and AI hints remain proposals unless the user explicitly selects them.
  **T-024 reclassification:** "variants" means rule-changing game variants only;
  supporting features/modes (pencil marks, daily challenge, themed symbols,
  hints, zen/streak modes, multiplayer) are a separate, also-unapproved
  category.
  **T-039 (D-022): Anti-Knight is now selected for scope and specified as
  REQ-091 (section 6.5); every other rule-changing variant and supporting
  feature/mode remains unapproved.**

## 5. Exclusions

- No server-side business logic or database in the current product. A backend
  or managed identity/data service becomes necessary for the directed auth and
  persistence scope; its selection is an architecture decision, not a
  requirements decision.
- No cross-session persistence of games in the current implementation (now
  directed by the user, T-007).
- No AI hint functionality in the current product.
- No leaderboards, payments or creative variants unless separately approved.
  (T-039: Anti-Knight is separately approved for scope as REQ-091; no other
  variant is approved.)

## 6. Functional Requirements

| ID | Requirement | Source / type | Priority | Acceptance criteria (measurable) | Implementation (verified) | Tests | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| REQ-001 | Generate a valid Sudoku puzzle for grid sizes 4×4, 6×6 and 9×9 with a unique solution. | README.md, PROJECT_SUMMARY.md / Documented | Must | For each size in {4,6,9}: generated grid is N×N; fixed clues are consistent with Sudoku rules; the puzzle has exactly one solution; at least one cell is empty. | `src/sudokuGenerator.ts`, `src/sudokuSolver.ts` | None automated | Unverified |
| REQ-002 | Offer Easy and Hard difficulty for 9×9 games. | README.md, PROJECT_SUMMARY.md / Documented | Should | For a 9×9 game the setup screen offers Easy and Hard; the chosen difficulty is stored in game state and affects puzzle removal/clue counts. Exact clue counts are not documented. | `src/components/GameSetup.tsx`, `src/sudokuGenerator.ts`, `src/types.ts` | None automated | Unverified (thresholds ambiguous) |
| REQ-003 | Allow the player to fill editable cells while fixed clues remain immutable. | README.md, src/App.tsx / Documented + Existing behaviour | Must | Clicking/typing in an editable cell updates its value; fixed clue cells cannot be changed by user input; values are constrained to valid symbols for the grid size (see ambiguity note). | `src/components/SudokuGrid.tsx`, `src/components/SudokuCell.tsx`, `src/App.tsx` | None automated | Unverified |
| REQ-004 | Check the current solution and report correctness/conflicts. | README.md, src/App.tsx / Documented | Must | Check action reports: (a) complete & valid, (b) complete & invalid, (c) incomplete with no conflicts (with progress), (d) incomplete with conflicts. Uses row/column/box validity. | `src/App.tsx` (`handleCheckSolution`), `src/sudokuSolver.ts` (`isGridValid`) | None automated | Unverified |
| REQ-005 | Reset clears user entries and restarts the timer while keeping the original puzzle. | README.md, src/App.tsx / Documented | Must | After Reset, grid equals the initial puzzle, timer restarts from 0, completion state is false, move history is empty. | `src/App.tsx` (`handleReset`, `initialGrid`) | None automated | Unverified |
| REQ-006 | Track elapsed solving time and stop on completion. | README.md, PROJECT_SUMMARY.md / Documented | Must | Timer displays mm:ss from game start, increments while incomplete, stops once the puzzle is completed, and resets on Reset/New Game. | `src/App.tsx`, `src/components/GameControls.tsx` | None automated | Unverified |
| REQ-007 | Provide an Undo action for the player's last edit. | Existing implementation (`8cc7874`), not in README / Existing behaviour (unconfirmed as approved requirement) | Unknown | Undo is disabled with no moves; each Undo restores the immediately previous value and removes one move from history; fixed cells are never modified. | `src/App.tsx` (`handleUndo`), `src/components/GameControls.tsx` | None automated | Unverified; requirement confirmation needed |
| REQ-008 | Provide New Game and Back-to-setup navigation. | Existing implementation, README implies new game / back controls / Existing behaviour | Should | New Game / Back returns to GameSetup with no stale game state or timer running. | `src/App.tsx` (`handleBackToSetup`), `src/components/GameControls.tsx` | None automated | Unverified |
| REQ-009 | Detect a completed, valid puzzle and show completion feedback. | Existing implementation / Existing behaviour | Should | When all cells are filled and the grid is valid, completion state becomes true and a completion message is shown. | `src/App.tsx` (`checkCompletion`), `src/components/GameControls.tsx` | None automated | Unverified |
| REQ-010 | Responsive layout for mobile, tablet and desktop. | README.md, docs/DEVELOPMENT.md / Documented | Should | Layout is usable without horizontal overflow at common mobile (≤ 480px), tablet (~768px) and desktop (≥ 1024px) widths. No formal breakpoint contract is documented. | `src/**/*.css` | None automated; manual checklist only | Unverified |
| REQ-011 | Support dark mode following system preference. | README.md / Documented | Should | With `prefers-color-scheme: dark`, theme variables/colours switch and remain legible/contrast-adequate. | `src/**/*.css` | None automated | Unverified |

**Ambiguity notes:** REQ-002 criterion "affects difficulty" needs concrete clue
thresholds; REQ-003 does not specify input validation bounds (digits limited
to 1..N? keyboard input restrictions?) in docs — code must be reviewed; REQ-010
lacks explicit breakpoints and REQ-011 lacks a contrast target.

### 6.1 Identity and authentication (REQ-040+) — directed scope, T-007

Source: user direction (T-007): "lets stick with google authentication".
Google is the chosen identity provider. Backend/identity-platform selection is
an architecture decision and is NOT specified here.

| ID | Requirement | Source / type | Priority | Acceptance criteria (measurable) | Implementation (verified) | Tests | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| REQ-040 | Users can sign in and sign out with Google. | User direction / Confirmed | Must | A "Sign in with Google" action starts Google's OAuth/OIDC flow; a successful flow establishes an authenticated session and the UI shows the signed-in account; sign-out ends the session, clears locally cached protected data and returns to a usable signed-out state. No email/password or other IdP is required for MVP. | Not implemented (no auth code in `src/`; grep for auth/oauth/google/localStorage returned no matches, 2026-12-19) | None | Not started |
| REQ-041 | Identity is derived from a verified Google token and keyed by the stable Google subject. | User direction + security / Confirmed (method), inferred (key) | Must | The server verifies the Google ID token signature, issuer, audience, expiry and nonce before trusting any identity claim; the account key is the Google `sub`, not email; changing the Google email does not create a second account; a forged or expired token is rejected with 401. | Not implemented | None | Not started |
| REQ-042 | Session expiry and re-authentication are handled without data loss. | Inferred from REQ-040 / Must | Must | After token expiry, protected actions fail safely with a re-authentication prompt; an in-progress unsaved game is not discarded; renewed sign-in restores access to the same account and data; tokens never appear in URLs or logs. | Not implemented | None | Not started |
| REQ-043 | The signed-in user can see their account and reach sign-out and account-deletion actions. | User direction (data ownership) + privacy / Must | Must | The account area displays the Google account email (and name only if stored); sign-out and "Delete my account" entry points are present; deletion behaviour is specified by REQ-081. | Not implemented | None | Not started |
| REQ-044 | Sign-in gating policy (whether guests can still play). | User answer (Q9) / **Confirmed (T-024)** | Must | Guest play is preserved: the game remains fully playable without signing in. Google sign-in is optional and required only for cloud progress, saved sessions and cross-device sync. A sign-in prompt appears only when a cloud feature is used; dismissing it leaves the guest game intact. | Current app is fully playable with no auth | None | Confirmed (T-024); not implemented |
| REQ-045 | One Google account maps to exactly one user across devices and repeat sign-ins. | Inferred from "each user" / Must | Must | Signing in with the same Google account on a second browser or device shows the same account and data; repeated sign-in does not create duplicates; two different Google accounts never share data. | Not implemented | None | Not started |
| REQ-046 | Guest draft migration on sign-in. | User answer (T-024 item 9) / Confirmed | Must | When a guest with a local in-progress draft signs in, the app offers to import that draft into the account (saved as a session per REQ-050) instead of discarding or silently overwriting it. The offer states what will be imported. On accept, the draft is saved to the account and remains playable; on cancel or dismissal, the guest draft is preserved locally and the account's existing data is unchanged. If the account already has a session for the same puzzle, the user chooses which copy to keep (no silent overwrite). No path may delete guest data without explicit confirmation. | Not implemented | None | Confirmed (T-024); not implemented |

**T-024 update (2026-12-19):** The user approved creating a Google Cloud
project, OAuth client and consent screen (no account or external action has
been taken yet). Q9 is answered: guest play is preserved (REQ-044). The
architecture is redirected away from AWS (section 9); the identity platform
(e.g. Supabase Auth) is a candidate only and is NOT selected. The
token-handling model remains open (section 13). **T-025:** the architect
recommends Option B (Vercel + Supabase Auth/Postgres) with a same-origin BFF
session model; it is NOT approved. Active design: `TECHNICAL_SPEC.md` §16.4;
`SECURITY_REVIEW.md` §7.

**T-039 (D-022, 2026-12-19):** platform **Option C is selected** (Render FastAPI
BFF + Supabase Auth/Postgres); the Option B recommendation is historical and not
selected, with the exact static-hosting/same-origin topology finalized by
T-040. The **S1 session model is approved** (REQ-083): opaque
HttpOnly/Secure/SameSite session cookie plus server-side session, no
browser-readable tokens. Google Cloud project/OAuth client creation is approved
for execution, and vendor accounts start on free tiers (development/prototype).
Implementation of approved local tasks may proceed after T-040 records the
design delta; external accounts and deployment remain execution-gated.

### 6.2 Progress tracking and saved sessions (REQ-050+) — directed scope, T-007

Source: user direction (T-007): "Each user should be able to track their
progress and save/resume sessions."

| ID | Requirement | Source / type | Priority | Acceptance criteria (measurable) | Implementation (verified) | Tests | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| REQ-050 | Save the current game session. | User direction / Confirmed | Must | The player can save the current game; the record contains at least schema version, owner, session ID, size, difficulty, the original puzzle (`initialGrid`), current grid, elapsed time, move history or an equivalent replayable delta, completion state, and created/updated timestamps; saving the same session again updates it (versioned) rather than creating uncontrolled duplicates. | Not implemented; note `initialGrid` currently lives outside `GameState` in `App.tsx` | None | Not started |
| REQ-051 | Resume a saved session exactly. | User direction / Confirmed | Must | Resuming restores the same puzzle (no regeneration), current entries, size, difficulty, undo history, completion state and elapsed time; the timer continues from the saved elapsed value instead of restarting at 00:00 or jumping by the wall-clock gap; Reset still restores the original puzzle. | Not implemented | None | Not started |
| REQ-052 | Automatic save and crash recovery (or an explicitly documented manual-save model). | Inferred + user answer (Q18) / **Confirmed (T-024)** | Should | After each committed move (debounced ≤ 10 s) the active session is persisted, and a "Save & exit" action saves immediately; closing or crashing the tab and reopening restores the latest committed state with at most the last debounce interval of moves lost. The UI warns before discarding unsaved progress. | Not implemented | None | Confirmed (T-024); not implemented |
| REQ-053 | Manage multiple saved sessions. | Inferred + user answer (Q19) / **Confirmed (T-024)** | Should | A list shows saved sessions with size, difficulty, elapsed time and last-updated; the player can resume or delete any; retention is bounded at the confirmed limits of 20 active sessions and 100 completed games; deletion requires no more than one confirmation and is reflected in the list. | Not implemented | None | Confirmed (T-024); not implemented |
| REQ-054 | Track and display per-user progress. | User direction + answer (Q11) / **Confirmed (T-024)** | Must | A progress view shows the confirmed metric set: games started, games completed, completion %, best and average time per size+difficulty, current streak, mistakes, hints used. Values update after completion and are consistent for the same account across devices. | Not implemented (`GameState` only has elapsed time and `isComplete`) | None | Metrics confirmed (T-024); not implemented |
| REQ-055 | Cross-device consistency of sessions and progress. | Inferred + user answer (Q10) / **Confirmed (T-024)** | Must | A session saved on device A appears on device B after refresh; concurrent edits resolve deterministically (version/updatedAt last-write-wins or an explicit user choice) and never silently discard a completed game. Cross-device applies to signed-in users; guests remain local. | Not implemented | None | Confirmed (T-024); not implemented |
| REQ-056 | Record a completed game exactly once. | Inferred / Must | Must | Completing a valid puzzle stores one game record (size, difficulty, elapsed, completedAt, owner); retries, double submissions or duplicate tab events do not create duplicates (idempotency key); an invalid or incomplete grid is never recorded as completed. | Not implemented | None | Not started |
| REQ-057 | Preserve progress when auth or network is unavailable. | Inferred + user answer (Q20) / **Confirmed (T-024)** | Should | Gameplay continues offline (guest and local play); unsynced state is stored locally and labelled as unsynced; on reconnect it syncs or prompts the user; no progress is silently lost. | Not implemented | None | Confirmed (T-024); not implemented |
| REQ-058 | Timer accuracy across pause, close and resume. | Inferred from REQ-051 / Must | Must | Elapsed time measures active play; if pause is offered, paused time is excluded; resuming after the app was closed continues from the stored elapsed value; no negative or duplicate counting. | Not implemented; the timer derives from `Date.now() - startTime` in `App.tsx` | None | Not started |
| REQ-059 | Saved-session schema is versioned and forward-compatible. | Inferred / Should | Should | Every saved record carries a schema version; the app can read records written by the previous released version (migration or graceful rejection with a message); unknown future fields do not corrupt a session. | Not implemented | None | Not started |

### 6.3 Grid sizes and generator extensibility (REQ-060+) — directed scope, T-007

Source: user direction (T-007): "Expand game types beyond 9x9, e.g. 16x16
(also consider 12x12 as an intermediate)." 16×16 is explicit; 12×12 is
requested for consideration and is NOT yet confirmed.

**T-024 update (2026-12-19):** the user now directs **12×12 INSTEAD of
16×16**; 16×16 is not needed and is descoped/deferred (preserved in history).
12×12 is confirmed for scope with a **3 rows × 4 columns** box layout
(4×3 boxes), the confirmed difficulty bands, and **selected-cell + number-pad**
input supporting multi-digit **10–12**. Implementation still awaits design and
architecture approval. The table below keeps the original rows; statuses are
annotated. **T-025:** the 12×12 design (SPEC-001 Rev. T-025) is in
`TECHNICAL_SPEC.md` §16.5 with tasks T-011/T-012/T-026 (§16.7.2); it is a design
proposal, not approved.

**T-039 (D-022):** the T-025 design is **approved for implementation**, with
the Option C delta owned by T-040. 12×12 work may proceed under T-011/T-012/
T-026. The 9×9 Easy/Hard clue counts remain the existing 35/50 unless the
architect defines otherwise (Q3); the 12×12 percentage bands are already
confirmed (Q14).

| ID | Requirement | Source / type | Priority | Acceptance criteria (measurable) | Implementation (verified) | Tests | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| REQ-060 | Support 16×16 puzzles end-to-end. **T-024: DESCOPED/DEFERRED by the user; 16×16 is not required.** | User direction (T-007) / Confirmed then descoped (T-024) | Not required | Historical criteria, apply only if 16×16 is ever revived: setup offers 16×16; a generated 16×16 puzzle is 16×16, rule-consistent, has exactly one solution and at least one empty cell; values 1–16 are enterable; 4×4 boxes render with correct thick borders; check/reset/undo/completion work; layout meets REQ-087. | Not implemented (the `GridSize` union in `src/types.ts` contains only 4, 6 and 9; box maps and removal rates have no 12/16 entries (`src/sudokuSolver.ts`, `src/sudokuGenerator.ts`, `src/components/SudokuGrid.tsx`); no CSS for size-12/16) | None | Descoped/deferred (T-024); not required |
| REQ-061 | Support 12×12 puzzles. **T-024: this is the current directed grid target (replaces 16×16).** | User direction + answers (Q12/Q13/Q14/Q21, T-024) / **Confirmed for scope** | Must | Setup offers 12×12; a generated 12×12 puzzle is 12×12, rule-consistent with 3 rows × 4 columns of boxes, has exactly one solution and at least one empty cell; values 1–12 are enterable including multi-digit 10–12 via selected-cell + number-pad input (REQ-064, REQ-087); check/reset/undo/completion work. Implementation awaits the T-040 Option C design delta (the T-025 design was approved in T-039). | Not implemented | None | Confirmed for scope (T-024); design approved (T-039); implementation gated on T-040 delta |
| REQ-062 | Box geometry is defined once per size and cannot drift between modules. | Existing code gap / Should (maintainability) | Should | A single size configuration supplies box height/width for solver, generator and rendering; every supported size partitions the grid into equal boxes where every cell belongs to exactly one box; adding a size requires one configuration entry plus CSS and tests, not three separate record edits. | Gap verified: duplicated size records in `src/sudokuSolver.ts` (lines 12–28), `src/sudokuGenerator.ts` (lines 94–98) and `src/components/SudokuGrid.tsx` (lines 19–26) | None | Not started |
| REQ-063 | Generation and difficulty bands work for every supported size without runtime errors. | Existing code gap + user direction | Must | For each supported size the generator returns a unique-solution puzzle; selecting a size never produces `undefined` box dimensions or `rates.default` errors; 9×9 Easy/Hard clue-removal behaviour is preserved; difficulty options are shown only for sizes with defined bands. | Gap verified: `removalRates[this.size]` is `undefined` for 12/16 and `getBoxHeight`/`getBoxWidth` return `undefined`; `GameSetup` already shows difficulty for `selectedSize >= 9` | None | Not started; percentage bands confirmed (Q14, T-024) |
| REQ-064 | Multi-digit symbol entry and display. **T-024: applies to 12×12 (values 10–12); 16×16/10–16 descoped with REQ-060.** | Inferred from 12×12 / Must | Must | Values 10–12 can be entered, displayed unambiguously, replaced and cleared on keyboard and touch; no value below 1 or above size is accepted; a cell holding a two-digit value remains readable per REQ-087. | Partial: `SudokuCell.tsx` uses `maxLength={size > 9 ? 2 : 1}` and range-checks 1..size, but legibility and replacement behaviour are unverified | None | Partially existing, unverified |
| REQ-065 | Setup screen exposes new sizes safely. | Inferred / Must | Must | Setup lists 12×12 (the current target; 16×16 is not required per T-024); selecting it starts a game without errors; default difficulty is sensible; back navigation leaves no stale state. | Partial: `GameSetup.tsx` lists only 4/6/9 | None | Not started |
| REQ-066 | Grid rendering scales to the largest supported grid. **T-024: 12×12 = 144 cells; the original 16×16/256-cell target is descoped with REQ-060.** | Inferred / Must | Must | For 12×12, all 144 cells render exactly once; column template and thick box borders are correct; typing latency stays below 100 ms; no React key warnings or duplicated cells. | Partial: CSS only defines `.size-4/6/9`; `.sudoku-cell` font uses `clamp(0.8rem, 3vw, 1.5rem)` | None | Not started |
| REQ-067 | Generation failure is recoverable. | Inferred / reliability | Should | If generation for a large grid fails or exceeds its time budget, the UI shows a recoverable error with retry; the app never hangs indefinitely or leaves a partially initialised game; no invalid puzzle is ever presented. | Not implemented | None | Not started |
| REQ-068 | Existing 4×4/6×6/9×9 behaviour is preserved. | Regression baseline | Must | All REQ-001–011 acceptance criteria continue to hold for the existing sizes after the refactor; no change to 9×9 Easy/Hard clue counts unless explicitly approved. | Existing code | None | Regression required |

### 6.4 Creative variants and modes (REQ-070+) — PROPOSALS ONLY

These are ideas for the user to choose from. None is approved, and none may be
implemented without explicit selection. They are deliberately separate from the
directed scope above. Complexity is an early estimate, not a plan.

**T-024 reclassification (2026-12-19):** The user clarified that "variants" are
changes to the Sudoku rules that make the game more fun (additional game types
alongside classic Sudoku), not auxiliary features or modes. The table below
keeps every ID and the original text; the Status column records the
reclassification. Supporting features/modes are NOT rule-changing variants and
remain unapproved. No rule-changing variant is individually selected yet; each
needs user selection plus architecture and security review before any
implementation.

**T-039 selection (2026-12-19, D-022):** the user selected **Anti-Knight** as
the rule-changing variant. It is specified as **REQ-091** in section 6.5 and is
no longer merely a proposal. Every other variant and supporting feature/mode in
this section remains unapproved.

| ID | Proposal | Type | Sketch | Early complexity | Status (T-024) |
| --- | --- | --- | --- | --- | --- |
| REQ-070 | Diagonal Sudoku (X-Sudoku) | Rule variant | Both main diagonals must also contain each symbol exactly once; small solver/validation extension. | Low | **Rule-changing variant proposal**; not approved |
| REQ-071 | Jigsaw / irregular Sudoku | Region variant | Non-rectangular regions replace boxes; requires a region map in the data model and rendering. | Medium–high | **Rule-changing (region) variant proposal**; not approved |
| REQ-072 | Killer Sudoku | Rule + data variant | Cages with target sums; new cage data model, solver and UI. | High | **Rule-changing variant proposal**; not approved |
| REQ-073 | Hyper Sudoku | Region variant | Extra overlapping regions (for example four 3×3 windows on 9×9). | Medium | **Rule-changing (region) variant proposal**; not approved |
| REQ-074 | Themed symbols / Wordoku | Presentation variant | Map 1..N to letters, shapes or emoji; keeps the numeric model, adds a symbol set and accessible labels. | Low | **Reclassified T-024: supporting presentation feature, not a rule-changing variant**; not approved |
| REQ-075 | Daily challenge | Mode | One deterministic seeded puzzle per day, identical for all players; needs seeding and date handling. | Medium | **Reclassified T-024: supporting mode, not a rule-changing variant**; not approved |
| REQ-076 | Pencil marks / notes mode | Play feature | Candidate notes per cell, auto-cleaned on placement; high player value, no solver change. | Low–medium | **Reclassified T-024: supporting play feature, not a rule-changing variant**; not approved |
| REQ-077 | Hint and learning mode (rule-based) | Feature | Explains the next logical step (naked single, hidden pair, …) without AI; distinct from the unapproved AI hints in REQ-034. | Medium | **Reclassified T-024: supporting feature, not a rule-changing variant**; not approved |
| REQ-078 | Zen / timed / streak modes | Mode | Timer-free relaxed play versus timed challenges and streaks; feeds the progress metrics in REQ-054. | Low–medium | **Reclassified T-024: supporting modes, not rule-changing variants**; not approved |
| REQ-079 | Multiplayer co-op or Samurai multi-grid | Social / structural | Shared or overlapping grids; large scope and real-time concerns. | High | **Mixed (T-024): multiplayer is a supporting social mode; Samurai is a structural variant**; not approved |

**Additional rule-changing variant candidates assessed for T-024** (no ID is
assigned until the user selects one; listed for comparison with REQ-070–073):

| Candidate | Rule change | Solver / data impact | UI impact | Early complexity | Notes |
| --- | --- | --- | --- | --- | --- |
| Anti-knight Sudoku | Cells a knight's move apart cannot repeat a symbol. | Extra peer relation in the solver; no new data model. | None beyond instructions. | Low | **SELECTED (T-039/D-022) and specified as REQ-091**; approved for scope, implementation gated. Fits the existing numeric model; primary 9×9 and 12×12. |
| Consecutive Sudoku | Orthogonally adjacent cells joined by a marker contain consecutive values; unmarked pairs are not consecutive. | Edge-constraint data plus solver support. | Edge markers between cells; dense at 12×12. | Medium | Marker rendering needs a legibility review. |
| Thermo Sudoku | Values strictly increase along each thermometer. | Path data plus ordering constraint. | Thermometer overlays in cells. | Medium | Overlay accessibility must be reviewed. |
| Arrow Sudoku | Digits along an arrow sum to the digit in the arrow's circle. | Path plus sum constraint; more complex propagation. | Arrow overlays. | Medium–high | Overlay legibility is the main risk. |
| Sandwich Sudoku | A clue gives the sum of the digits between 1 and N in a row/column. | Sum constraint; row/column clues. | Outside clues around the grid. | Medium | N-dependent for 12×12; outside-clue space must be designed. |
| Little Killer | Diagonal-sum clues outside the grid. | Sum constraint on diagonals. | Outside clues with arrows. | Medium | Same layout concern as Sandwich. |
| Windoku / Window | Extra window regions in addition to boxes. | Extra region sets. | Region shading/outlines. | Medium | Region geometry must be defined per size. |
| Samurai / multi-grid | Overlapping grids form a composite board. | Composite board model. | Large layout change. | High | Structural variant; see REQ-079. |

### 6.5 Approved rule-changing variant (REQ-091) — selected T-039

Source: user answer 2026-12-19 (D-022, item 5): Anti-Knight selected. Classic
Sudoku remains the default game. This requirement is confirmed for scope;
implementation is gated on T-011 (grid config/solver), T-012 (generation),
T-026 (UI/accessibility), T-028 (server-side completion) and T-037 (variant
enablement), plus the T-040 Option C design delta.

| ID | Requirement | Source / type | Priority | Acceptance criteria (measurable) | Implementation (verified) | Tests | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| REQ-091 | Anti-Knight Sudoku variant, selectable alongside classic Sudoku. | User selection (T-039, D-022) / **Confirmed for scope** | Must | (1) Classic Sudoku remains the default and unchanged (REQ-068 regression). (2) Anti-Knight is selectable for 9×9 and 12×12; 4×4/6×6 are not required unless the architect documents a safe reason. (3) In every generated puzzle, given clues and accepted entries, no two cells a knight's move apart contain the same symbol. (4) Generated puzzles are valid under the variant rules and have exactly one solution within the REQ-067/REQ-085 generation budget; failure is recoverable. (5) Completion is accepted only when the Anti-Knight constraints hold, verified server-side (T-028), never trusted from the client. (6) The rule is explained in the UI with accessible text (REQ-086). (7) Saved sessions record the variant and variant version (REQ-050/REQ-059); resuming restores them. (8) Tests cover knight-conflict fixtures, uniqueness, server rejection of an invalid completion, classic regression, and 9×9/12×12 rendering. | Not implemented | None | Confirmed for scope (T-039); implementation gated on T-011/T-012/T-026/T-028/T-037 |

## 7. Non-Functional Requirements

| ID | Requirement | Source / type | Acceptance criteria | Status |
| --- | --- | --- | --- | --- |
| REQ-020 | Type safety and code quality: TypeScript strict mode and ESLint pass with zero warnings. | package.json, tsconfig.json, CI workflow / Documented | `npm run lint` and `tsc` (via `npm run build`) exit 0 on a clean checkout with dependencies installed. | Documented; not executed in this checkout (no node_modules) |
| REQ-021 | Security: HTTPS-only delivery, private S3 origin via CloudFront, security headers, no sensitive data exposure. | README.md, PROJECT_SUMMARY.md, docs/AWS_ARCHITECTURE.md, cdk stack / Documented | Site redirects HTTP to HTTPS with TLS ≥ 1.2; S3 bucket blocks public access and is reachable only through CloudFront OAI; response includes documented security headers; no secrets in client bundle. **Conflict:** docs claim CSP; CDK stack defines no Content-Security-Policy header. | Partially verified in infrastructure source; see SECURITY_REVIEW.md |
| REQ-022 | Performance targets: Lighthouse 98+, FCP < 1s, TTI < 2s, bundle < 200KB gzipped, CloudFront cache hit 99%+. | README.md, PROJECT_SUMMARY.md / Documented aspiration | Measured against a named tool/configuration; values meet targets. Measurement method and device/network profile are not specified. | Unverified; untestable as written |
| REQ-023 | Browser compatibility: current Chrome, Firefox, Safari and Edge, including mobile browsers. | docs/DEVELOPMENT.md / Documented | Core gameplay works in the listed current browser versions. | Unverified |
| REQ-024 | Client-side privacy: Phase 1 runs fully client-side and collects no personal data. | README/PROJECT_SUMMARY / Inferred + Documented | No network calls or storage of personal data in Phase 1 source; no secrets in repo. | Source shows no fetch/storage/DOM-injection APIs; verified by grep on 2026-12-19 |
| REQ-025 | Static deployment infrastructure reproducible via CDK and automated CI/CD. | README, cdk/, .github/workflows/deploy.yml / Documented | `cdk synth` produces the stack; workflow runs `npm ci`, lint, build and deploys static assets to S3 + invalidates CloudFront when configured. Note: live deployment is out of scope without approval. | Workflow and CDK source inspected; not executed |

### 7.1 Non-functional requirements for the expanded scope (REQ-080+) — T-007

| ID | Requirement | Acceptance criteria (measurable) | Status |
| --- | --- | --- | --- |
| REQ-080 | Privacy and data minimisation. | Only data needed for identity, progress and saved sessions is collected (confirmed T-024: Google `sub`, email, optional display name; game/progress records; no avatar). No payment or sensitive categories. A privacy notice states what is stored, why and for how long, and **honestly states that no backup guarantee exists** (T-039). No PII or tokens in application logs or analytics. The client bundle contains no secrets. | Not implemented; Q17/Q22 confirmed (T-024); S1 approved (T-039); no-backup disclosure required (T-039) |
| REQ-081 | Data retention and account deletion. | The user can delete their account in-app; after deletion access is revoked immediately and account, saved sessions and progress are purged from primary storage within 30 days. Inactive accounts are kept no longer than 24 months. The user sees a confirmation. The 30-day and 24-month periods were confirmed by the user (Q17, T-024) and are not invented here. **T-039 (D-022): the backup requirement is removed — no backup-retention or backup-expiry guarantee is required, and the former 35-day backup expiry is no longer a criterion.** Provider backups may not exist and are not relied on for restore; the privacy notice must say so honestly. Residual risk accepted by the user: data loss after deletion or an incident cannot be recovered from backups. | Not implemented; primary-storage periods confirmed (T-024); backup requirement removed (T-039) |
| REQ-082 | Server-side ownership and authorization. | Every saved-session/progress read or write authenticates the caller and checks ownership server-side; a request for another user's record returns 403/404; automated tests with two accounts cover this; client-supplied user IDs are never trusted. | Not implemented |
| REQ-083 | Token handling and secret management. | No Google client secret, privileged API key or refresh token is in the client bundle or repository; Google ID tokens are verified server-side (signature, issuer, audience, expiry, nonce); tokens are never in URLs or logs; cookies, if used, are HttpOnly/Secure/SameSite; OAuth `state` and PKCE are validated where applicable; compromised sessions can be revoked. **T-024: the token-storage model was NOT answered.** **T-039 (D-022): S1 is APPROVED and this item is CLOSED** — the BFF issues an opaque HttpOnly/Secure/SameSite session cookie and keeps the session server-side; no access or refresh token is readable by the browser, and the cookie contains no token material. | Not implemented; S1 approved (T-039) |
| REQ-084 | Input validation and abuse protection. | Saved-game and progress payloads are schema-validated and size-limited (proposed: ≤ 64 KB per session; 20 active sessions confirmed, Q19/T-024); invalid sizes or values are rejected with 4xx; write endpoints are rate-limited per user/IP; repeated malformed requests cannot corrupt stored data. | Not implemented |
| REQ-085 | Performance for larger grids (no main-thread freeze). **T-024: applies to 12×12; 16×16 descoped.** | Selecting 12×12 gives feedback within 100 ms and shows a loading state; puzzle generation creates no single long task above 250 ms and completes within 5 s at p95 on a named reference device, or fails gracefully with retry (REQ-067); entering a value updates the cell within 100 ms; the page remains scrollable and responsive throughout. Targets are proposed and need validation. | Not implemented; the current generator runs synchronously on the main thread |
| REQ-086 | Accessibility. | Target WCAG 2.1 AA (confirmed, Q24/T-024): every grid size is playable keyboard-only with visible focus; each cell has an accessible name (row, column, editable, value); fixed clues are distinguishable without colour alone; alerts and dialogs are announced; contrast meets AA; an automated axe scan has no critical/serious violations and a manual screen-reader check is recorded. Variant symbols have text alternatives. | Partially existing (README claims keyboard navigation); unverified |
| REQ-087 | Responsive layout and legibility for 12×12 and variants. **T-024: 16×16 descoped.** | At 320 px width and at 200% zoom there is no horizontal page scroll except an explicit pan/zoom grid area; the selected cell and its value (10–12 or a variant symbol) stay legible (proposed: ≥ 16 px effective text or a magnified input/number pad); primary controls have ≥ 44×44 px touch targets; layout is checked at 320/768/1024/1440 px. | Not implemented; current CSS only handles 4/6/9 |
| REQ-088 | Data integrity and consistency of saved data. | Saves are atomic and versioned; a failed or concurrent save never leaves a partially written session; resume returns exactly the last acknowledged state; conflicts are resolved deterministically and surfaced to the user with no silent loss. An availability target (e.g., 99.9%) is proposed; D-022 approved the T-025 parameters subject to T-040 recording exact defaults, but free tiers provide no SLA, so any availability target applies only to an upgraded production plan or explicit risk acceptance (T-039). | Not implemented |
| REQ-089 | Graceful degradation and offline behaviour. | If auth or persistence is unavailable, the player can still play (guest/local play per REQ-044); unsynced state is kept locally and clearly labelled; reconnect syncs or prompts; failed saves show an error; no progress is silently discarded. | Not implemented |
| REQ-090 | Scalability and bounded resource growth. | With the confirmed per-user maximums (20 active sessions, 100 completed games; Q19/T-024) listing and resuming complete within 2 s on the reference device and payloads stay within REQ-084 limits. A load test at a concurrent-user profile defined by the architect shows no error-rate increase and p95 API latency within the agreed target. Per-user data growth is bounded: no user action creates unbounded records. Concrete capacity numbers are architecture decisions, not fixed here. | Not implemented |

**T-039 note (D-022):** vendor accounts start on **free tiers** (Render Free +
Supabase Free) for development/prototype. Free-tier limitations (spin-down/cold
starts, no SLA, no backups, quota caps) are accepted for now; production/public
launch requires a paid plan or explicit continued risk acceptance. T-040 records
the Option C architecture, exact parameter defaults and security deltas. No
requirement is verified by this acceptance.

## 8. Data Requirements

### Current (verified)

- In-memory `GameState` only: `grid` (cells with value, isFixed, coordinates),
  `size`, optional `difficulty`, timing fields, `isComplete`, `moveHistory`.
- No persistence, no database, no retention policy. Any future persistence or
  auth is a new requirement and security review (Phase 2).
- Data integrity: generated puzzle and initial snapshot must not be mutated by
  user edits; undo/reset rely on correct value history.

### Expanded scope (T-007, not implemented)

- **Identity record (recommended minimum):** Google `sub` (account key), email,
  optional display name, created/updated timestamps. Avatar URLs are not stored
  unless the user approves. The app never handles Google passwords. **T-024:
  confirmed (Q22) — email plus optional display name, no avatar.**
- **Saved-session record:** schema version, owner key, session ID, size,
  difficulty, original puzzle (`initialGrid`), current grid, elapsed seconds,
  move history or a replayable delta, completion state, created/updated
  timestamps and an idempotency key for completion records. `initialGrid` is
  currently held outside `GameState` in `App.tsx` and must be part of any saved
  session. **T-039:** the record also stores the selected variant and variant
  version (REQ-091); classic Sudoku is the default value.
- **Progress record:** per-user aggregates (counts, best/average times, streaks,
  mistakes, hints) by size+difficulty. **T-024: the metric set is confirmed
  (Q11) as listed in REQ-054.**
- **Local cache:** unsynced session/progress state for offline or signed-out
  play, with a clear sync status. **T-024: the cache also holds the guest
  draft; on sign-in it is offered for import to the account (REQ-046) and is
  never deleted or overwritten without explicit confirmation.**
- **Retention and deletion:** saved games and progress are kept until the user
  deletes them or the approved inactivity period expires; account deletion
  cascades to sessions, progress and local caches. **T-024: periods confirmed
  (Q17): keep until deleted; 24 months inactivity; 30-day hard delete; 35-day
  backup expiry.** **T-039 (D-022): the backup requirement is removed.** The
  confirmed periods now are: keep until deleted; 24 months inactivity; 30-day
  primary-storage deletion. No backup-retention or backup-expiry guarantee
  exists; provider backups may not exist and are not relied on. This is a
  documented residual risk (data loss on incident or deletion), not an open
  requirement.
- **Integrity:** every record is owner-scoped and versioned; timers store
  elapsed seconds, not a wall-clock start, so resume is accurate; payload size
  is bounded (REQ-084).
- **Prohibited data:** no card data, no Google password, no client secret, no
  refresh token in browser-readable storage, and no production data in reports
  or logs.

## 9. Dependencies

- Runtime: React 18, React DOM 18.
- Build/dev: Vite 5, TypeScript 5.2, @vitejs/plugin-react, ESLint 8 +
  TypeScript/React plugins.
- Infrastructure: AWS CDK v2, constructs, ts-node, TypeScript.
- CI: GitHub Actions, npm registry, AWS CLI + credentials via repository
  secrets.
- No backend/cloud runtime dependency for the current application.
- **New for the directed scope (T-007):** Google Identity (OAuth 2.0 / OpenID
  Connect) as the chosen identity provider; an application backend or managed
  service able to verify Google tokens and store per-user sessions/progress; a
  data store. The concrete platform is an architect decision and is not
  selected here. **T-024:** AWS components are NOT approved for this scope
  (Option A was rejected as too expensive). The architect must re-evaluate
  cheaper non-AWS options; user-named candidates to assess are Vercel
  (frontend/hosting/serverless), FastAPI hosted on Render, and Supabase Auth
  with Google OAuth. No platform is approved or selected yet. Google
  OAuth client/consent-screen setup is approved (T-024) but not yet created.
  **T-025:** the architect recommends Option B (Vercel static SPA + same-origin
  Functions BFF + Supabase Auth/Postgres) in `TECHNICAL_SPEC.md` §16.2–§16.3;
  it is still NOT approved.
  **T-039 (D-022): Option C is SELECTED** — Render (FastAPI BFF) + Supabase Auth
  (Google OAuth) + Supabase Postgres. Option B is historical and not selected;
  the exact static-hosting/same-origin topology is finalized by T-040. Vendor
  accounts are approved and start on free tiers (Render Free + Supabase Free);
  production/public launch requires an upgrade or explicit continued risk
  acceptance. Google Cloud project/OAuth client creation, dependency/test-stack
  installation and CI hardening specifics are approved for execution (external
  creation and deployment still require execution).
- No payment or AI dependency is approved for this scope.

## 10. Constraints

- Existing frontend framework is React + Vite; changing it is not approved.
- Static client-side architecture for Phase 1 (no backend).
- Node version target: docs say 18+, CI uses 20.x; local environment is 22.20.0.
- Git history and existing user changes must be preserved.
- External actions (push, deployment, publishing) require explicit approval.
- Google authentication is the user's chosen identity method; adding other
  sign-in methods is not approved.
- The current static S3/CloudFront deployment cannot by itself securely verify
  tokens or persist per-user data; the architecture change is owned by the
  architect, not decided here.
- **Non-AWS platform direction (T-024):** AWS components are not approved for
  the expanded scope. The platform must be re-evaluated on cheaper non-AWS
  options (candidates named by the user: Vercel, FastAPI on Render, Supabase
  Auth with Google OAuth); no platform is selected. Whether the existing static
  S3/CloudFront hosting is migrated is an architecture decision.
  **T-039 (D-022): Option C is selected** (Render FastAPI BFF + Supabase
  Auth/Postgres). The existing static S3/CloudFront hosting is to be
  decommissioned after cutover verification and a change review package; no AWS
  resource has been changed.
- **Tooling (T-024):** dependencies/tooling are approved in principle EXCEPT
  AWS components (e.g. Lambda bundling, CDK/WAF components are not approved).
  Exact versions are pinned during design. **T-039:** dependency/test-stack
  installation is approved (D-022); exact versions are pinned in T-010.
- **CI hardening (T-024, approved):** GitHub OIDC roles, protected environments/
  manual approval, no automatic `[deploy-infra]` deployment or
  `--require-approval never`, SHA-pinned actions. The CSP addition (F-01) is a
  separate security choice and remains open. **T-039:** CSP (Q4/F-01) is
  approved for implementation as part of the security work (T-033), and the
  `type-check` script (Q6) is approved for implementation as part of the
  tooling/test work (T-010).
- **Free tiers (T-039, accepted risk):** Render Free + Supabase Free are accepted
  for development/prototype only. They provide no SLA, may spin down or pause,
  and offer no backup guarantee. Production/public launch needs a paid plan or
  an explicit continued risk acceptance; no availability or backup promise may
  be made to users while on free tiers.
- No client secrets may be shipped to the browser (REQ-083). **T-039:** S1 is
  approved — opaque HttpOnly/Secure/SameSite session cookie with a server-side
  session; no browser-readable tokens.
- Grid size, box geometry and clue-removal rates are currently hard-coded in
  several modules and must be centralised before adding sizes (REQ-062).
- The numeric cell model (`value` 1..N) is the existing contract; variant symbol
  sets should map presentationally unless a new model is approved.
- (T-007 line, superseded by T-024) "12×12 and all creative variants remain
  unapproved (Q12, Q15)." **T-024:** 12×12 is approved for scope; 16×16 is
  descoped/deferred; rule-changing variants and supporting features/modes
  remain unapproved. **T-039: Anti-Knight is approved for scope (REQ-091); all
  other variants and supporting features/modes remain unapproved.**
- Existing 4/6/9 gameplay must not regress (REQ-068).

## 11. Assumptions (documented, not approved requirements)

- A1: The current repository code represents the intended Phase 1 product
  behaviour unless evidence contradicts docs (to be confirmed per task).
- A2: Undo, New Game and completion detection are intended behaviour (they
  exist in code) but are not formally approved; treat as existing behaviour.
- A3: Tests may be added when implementing features, but the test framework
  choice is a material decision requiring approval unless already present.
  **T-039:** dependency/test-stack installation is approved (D-022); the exact
  framework/version set is recorded in T-010.
- A4: Requirements for this harness installation do not alter product scope.
- A5 (T-007): Google is the only required sign-in method; no email/password or
  additional identity provider is assumed.
- A6 (T-007): Guest play is preserved and sign-in is optional, required only for
  cloud progress and saved sessions. **Confirmed (T-024, Q9).**
- A7 (T-007): Saved sessions and progress are expected to follow the user across
  devices. **Confirmed (T-024, Q10) for signed-in users.**
- A8 (T-007): 12×12 is not committed until the user confirms (Q12); 16×16 is
  confirmed. **Superseded (T-024): 12×12 is the directed target; 16×16 is
  descoped/deferred.**
- A9 (T-007): Creative variants are proposals only; none is approved (Q15).
  **T-024: variants mean rule-changing variants; none is selected.**
  **T-039: Anti-Knight is selected and specified as REQ-091; all other
  variants remain unapproved.**
- A10 (T-007): Leaderboards, payments and AI hints are outside this scope.
- A11 (T-007): Existing 4/6/9 behaviour is the regression baseline (REQ-068).
- A12 (T-007): Exact retention periods and progress metrics are product
  decisions, not inferred requirements. **T-024: both are now confirmed (Q11,
  Q17).** **T-039: the backup-expiry part of Q17 is removed (D-022); 24-month
  inactivity and 30-day primary deletion remain.**
- A13 (T-024): Q9–Q24 are answered as recorded in section 13; where the user's
  answer differs from the T-007 recommendation (Q12 grid target, Q15 meaning
  of variants) the user's answer governs.
- A14 (T-024): The architecture is redirected to a cheaper non-AWS stack;
  platform selection is pending the architect's revised recommendation.
  **T-039: SUPERSEDED — Option C (Render FastAPI BFF + Supabase
  Auth/Postgres) is selected.**
- A15 (T-024): Guest-draft migration on sign-in is approved (item 9) and must
  not cause silent data loss.
- A16 (T-039): Free tiers are a deliberate, accepted limitation for
  development/prototype; they are not a production availability or durability
  guarantee.
- A17 (T-039): No backup/restore capability is required or promised; data loss
  from incidents or deletion is an accepted residual risk (D-022).
- A18 (T-039): S1 is the approved session model; no browser-readable tokens are
  assumed anywhere.
- A19 (T-039): Anti-Knight is required for 9×9 and 12×12; it is optional for
  4×4/6×6 unless the architect documents a safe reason.
- A20 (T-039): The Q8 reference device/benchmark profile is still unnamed; it is
  an implementation detail for T-012/T-040, not a requirements blocker.

## 12. Acceptance Criteria Summary

Acceptance criteria are per requirement in sections 6–7. No automated test
suite exists, so all criteria are currently unverified by automated evidence.
QA must mark unverified criteria as not passed; manual checks must be recorded
with evidence in `QA_REPORT.md`.

The expanded scope adds criteria in sections 6.1–6.3 and 7.1. None is verified.
Requirements marked Pending/Open must not be treated as passed, and proposals
in section 6.4 have no acceptance criteria until the user selects them.

**T-024 note:** Q9–Q24 are now answered, so most expanded-scope requirements are
confirmed rather than pending. Confirmation is not verification: nothing here is
implemented or verified, and the architecture/platform and the token/CSP
security choices remain open. Rule-changing variants and supporting
features/modes in section 6.4 remain unapproved proposals.

**T-039 note (D-022):** Anti-Knight (REQ-091) now has acceptance criteria;
REQ-081's backup-expiry criterion is removed; S1 (REQ-083) is approved, as are
CSP (Q4) and the `type-check` script (Q6). These are approvals, not evidence:
nothing has been implemented or verified, and QA must not mark any criterion as
passed without evidence.

## 13. Open Questions (for the orchestrator / user)

1. **Undo / New Game / completion detection:** Are these approved requirements
   (REQ-007–009), or incidental implementation? (Level 2 if changes are
   requested.)
   **T-039: not explicitly answered by D-022.** The approved design keeps these
   features and no change is requested; they remain "existing behaviour" (A2)
   rather than formally approved product requirements unless the orchestrator
   records otherwise.
2. **Roadmap items:** Are any Phase 2/3 items (auth, premium grids, payments,
   backend API, AI hints) approved for implementation, or purely aspirational?
3. **Difficulty definition:** What clue-count or logical-difficulty thresholds
   distinguish Easy from Hard for 9×9?
   **T-039:** existing 9×9 behaviour (35 clues Easy / 50 Hard) is preserved
   unless the architect defines otherwise; this remains an implementation
   detail, not a requirements blocker.
4. **CSP conflict:** README/PROJECT_SUMMARY claim CSP security headers, but
   `cdk/lib/sudoku-genai-stack.ts` defines none. Is a CSP required?
   **T-039: APPROVED FOR IMPLEMENTATION** as part of the security work
   (D-022; F-01; T-033).
5. **Testing approach:** No test framework exists. Should automated tests be
   introduced, and with which framework (e.g. Vitest + Testing Library)?
   **T-039: approved for implementation** (D-022 approved dependency/test-stack
   installation; the framework choice is recorded by T-010).
6. **`npm run type-check` discrepancy:** README documents it but package.json
   lacks the script. Should it be added or README corrected?
   **T-039: APPROVED FOR IMPLEMENTATION** as part of the tooling/test work
   (D-022); add the script or correct the README in T-010.
7. **Accessibility:** What conformance target (e.g. WCAG 2.1 AA) is required,
   beyond the README claim of keyboard navigation?
8. **Performance targets:** What measurement method/device profile validates
   REQ-022, or should targets be restated?
   **T-039: still open.** A named reference device/benchmark profile is
   required for REQ-022/REQ-085; it is an implementation detail for T-012/T-040,
   not a requirements blocker (D-022 approved the design parameters subject to
   exact defaults).
9. **Sign-in gating (REQ-044):** Must players sign in to play, or is guest play
   preserved? *Recommended:* keep guest play; require sign-in only for cloud
   progress and saved sessions.
   **T-024: CONFIRMED** (recommended option accepted). REQ-044 updated.
10. **Sync model (REQ-055):** Must saved sessions and progress follow the user
    across devices, or is same-device resume sufficient? *Recommended:*
    cross-device for signed-in users with deterministic conflict handling.
    **T-024: CONFIRMED** (cross-device for signed-in users; guests stay local).
11. **Progress metrics (REQ-054):** Which metrics define "progress"?
    *Recommended MVP:* games started/completed, completion %, best and average
    time per size+difficulty, current streak, mistakes, hints used.
    **T-024: CONFIRMED** (recommended metric set).
12. **12×12 (REQ-061):** Is 12×12 required now or only if 16×16 proves feasible?
    *Recommended:* implement it as an intermediate size once the size-agnostic
    configuration exists, otherwise defer.
    **T-024: OVERRIDDEN.** Proceed with 12×12 INSTEAD of 16×16; 16×16 is not
    needed (descoped/deferred, preserved in history). 12×12 is approved for
    scope; implementation still awaits design/architecture approval. REQ-060
    descoped; REQ-061 confirmed.
13. **12×12 box layout:** 3 rows × 4 columns or 4 rows × 3 columns?
    *Recommended:* 3 rows × 4 columns, documented in one size configuration.
    **T-024: CONFIRMED** (3 rows × 4 columns).
14. **Difficulty for 12×12/16×16 (REQ-063):** Clue-removal percentages or clue
    counts, and should Easy/Hard apply to every size of 9 or more?
    *Recommended:* percentage bands per size (e.g., Easy ≈ 40 %, Hard ≈ 55 %)
    with a uniqueness guarantee and a playability review.
    **T-024: CONFIRMED** (percentage bands per size; 16×16 no longer applies).
15. **Creative variants (REQ-070–079):** Which, if any, are approved?
    *Recommended first wave:* pencil marks (076), daily challenge (075),
    diagonal (070), themed symbols (074); defer killer, jigsaw and multiplayer.
    **T-024: CORRECTED / RECLASSIFIED.** The user's "variants" mean changes to
    the Sudoku rules that make the game more fun (additional game types
    alongside Sudoku). Pencil marks, daily challenge and themed symbols are NOT
    what the user means by variants; they are reclassified as supporting
    features/modes and remain unapproved. No rule-changing variant is selected;
    candidates are assessed in section 6.4.
    **T-039: Anti-Knight is SELECTED** (D-022) and specified as REQ-091; all
    other rule-changing variants and supporting features/modes remain
    unapproved.
16. **Leaderboards:** Are they wanted? *Recommended:* defer; if added, scores
    must be server-validated rather than trusted from the client.
    **T-024: CONFIRMED** (recommended: defer). No leaderboard scope is approved.
17. **Retention and deletion (REQ-081):** Confirm retention period, inactivity
    policy and backup window. *Recommended:* keep until deleted; delete after
    24 months of inactivity; 30-day hard delete; 35-day backup expiry.
    **T-024: CONFIRMED** (recommended periods).
    **T-039: AMENDED by D-022** — the backup requirement and 35-day backup
    expiry are removed; 24-month inactivity and 30-day primary-storage deletion
    remain. No backup guarantee exists (residual risk documented in REQ-081).
18. **Autosave (REQ-052):** Automatic save every move, or explicit save only?
    *Recommended:* debounced autosave plus "Save & exit", with crash recovery.
    **T-024: CONFIRMED** (recommended).
19. **Session limits (REQ-053):** How many active sessions and completed games
    are kept? *Recommended:* 20 active sessions and 100 completed games.
    **T-024: CONFIRMED** (recommended limits).
20. **Offline (REQ-057):** Must the game work offline? *Recommended:* guest and
    local play work offline; cloud features need a network with a clear status.
    **T-024: CONFIRMED** (recommended).
21. **Mobile input for 16×16 (REQ-087):** Selected cell plus number pad, or
    pinch-zoom grid? *Recommended:* selected-cell input with a number pad.
    **T-024: CONFIRMED** for 12×12, including multi-digit 10–12; 16×16 is
    descoped.
22. **Account display data (REQ-080):** Store email only, or email plus name?
    *Recommended:* email plus optional display name; no avatar storage.
    **T-024: CONFIRMED** (recommended).
23. **Premium link (REQ-031/032):** Are larger grids free or tied to a future
    subscription? The user did not request payments. *Recommended:* free for
    now; keep payments unapproved.
    **T-024: CONFIRMED** (free for now; payments remain unapproved).
24. **Accessibility target (REQ-086):** Is WCAG 2.1 AA the required level?
    *Recommended:* yes, with automated plus manual evidence.
    **T-024: CONFIRMED** (WCAG 2.1 AA with automated plus manual evidence).

**Still open after T-024:** Q1 (Undo/New Game/completion approval), Q3 (9×9
Easy/Hard thresholds only; 12×12 bands are confirmed), Q4 (CSP), Q6
(`type-check` script discrepancy) and Q8 (performance measurement method). Q2 is
partially answered by the directed scope (payments, AI hints and leaderboards
remain unapproved). Q5 tooling is approved in principle EXCEPT AWS components.
Q7 is answered by Q24 (WCAG 2.1 AA). The platform selection (T-025 recommends
Option B: Vercel + Supabase Auth/Postgres; NOT approved), the token-handling
model (T-025 recommends S1: BFF HttpOnly opaque session cookie; pending
approval) and the backup/retention period (provider daily backups 7 days vs the
confirmed 35-day expiry) were not answered and must be raised via the
orchestrator; CSP (F-01) also remains open (`SECURITY_REVIEW.md` §7).

**T-039 status (D-022):** the platform is selected (**Option C**: Render FastAPI
BFF + Supabase Auth/Postgres, free tiers for development/prototype), **S1 is
approved**, the **backup/retention conflict is closed by removing the backup
requirement**, **CSP (Q4)** and the **`type-check` script (Q6)** are approved
for implementation, test/dependency installation is approved, and
**Anti-Knight is selected (REQ-091)**. Still open: Q1 (Undo/New Game/
completion approval), Q3 (9×9 difficulty detail), Q8 (reference device/
benchmark profile). External account creation, deployment and AWS decommission
remain execution-gated even where approved in principle.

## 14. Requirements Change History & Traceability

- 2026-12-19 — Initial baseline created from repository docs and source during
  harness installation (researcher role pending independent confirmation via
  delegation test; no requirement changes approved).
- 2026-12-19 (T-007) — User expanded the product scope: Google authentication,
  per-user progress tracking, save/resume sessions, and grids beyond 9×9
  (16×16 explicit; 12×12 to consider). Added REQ-040–045 (identity),
  REQ-050–059 (progress/persistence), REQ-060–068 (grid extensibility),
  REQ-080–090 (new-scope non-functional requirements) and proposed creative
  variants REQ-070–079. REQ-001–025 are unchanged; REQ-030–034 are preserved
  with an annotation. No variant, leaderboard, payment or AI-hint scope was
  approved. Readiness for identity/persistence: `BLOCKED` pending section-13
  answers; grid expansion is separately `CONDITIONAL`.
- 2026-12-19 (T-008) — Design received from the architect: architecture
  recommendation Option A pending approval; grid expansion and
  identity/persistence designs documented; security threat model added.
  Readiness unchanged: identity/persistence `BLOCKED` pending Q9–Q24, grid
  expansion `CONDITIONAL`, creative variants proposals only. No implementation
  or source changes; no requirement approved or verified.
- 2026-12-19 (T-024) — User answered Q9–Q24 and revised scope. Confirmed: guest
  play preserved/sign-in optional (REQ-044), cross-device sync for signed-in
  users (REQ-055), recommended progress metrics (REQ-054), 3 rows × 4 columns
  box layout, percentage difficulty bands, retention 24 months/30 days/35 days
  (REQ-081), autosave + Save & exit (REQ-052), 20 active/100 completed sessions
  (REQ-053), offline local play (REQ-057), number-pad input, email + optional
  name, free larger grids, WCAG 2.1 AA (REQ-086). Overrides: **12×12 replaces
  16×16** (12×12 confirmed for scope; 16×16 descoped/deferred, preserved);
  **"variants" reclassified** as rule-changing variants only (REQ-074–079 are
  supporting features/modes; none approved). Added REQ-046 (guest-draft
  migration on sign-in, no silent data loss). Architecture Option A (AWS)
  rejected as too expensive; platform redirected to a cheaper non-AWS stack
  (Vercel / FastAPI on Render / Supabase Auth candidates only, none selected).
  Google OAuth client setup approved (not created). CI hardening approved;
  token-handling model and CSP (F-01) remain open. Readiness: identity/
  persistence and 12×12 `READY` at requirements level; implementation gated on
  revised platform/architecture approval. REQ-001–025 preserved.
- 2026-12-19 (T-025) — Architect's revised design received and recorded in
  `TECHNICAL_SPEC.md` §16 (16.1–16.9) and `SECURITY_REVIEW.md` §7 (7.1–7.6);
  §5–§15 and Security Review §1–§6 are now historical/superseded context.
  Recommended (NOT approved): Option B (Vercel static SPA + same-origin
  Functions BFF + Supabase Auth/Postgres/RLS); token model S1 pending
  approval; CSP (F-01) pending; backup/retention period pending (7-day
  provider backups vs confirmed 35-day expiry); 12×12 design ready;
  rule-changing variants still proposals (Diagonal/X-Sudoku + Anti-Knight
  suggested, none selected); guest-draft migration (REQ-046) designed. Task
  remap per §16.7: T-010–T-013 retained/re-scoped, T-014–T-023 superseded,
  T-026–T-037 new. Requirements unchanged: no ID, scope, readiness or
  acceptance criterion altered; design references refreshed only.
- 2026-12-19 (T-039) — User approvals recorded as D-022. **Platform Option C
  selected**: Render (FastAPI BFF) + Supabase Auth/Postgres; Option B is
  historical and not selected (topology finalized by T-040). Vendor accounts
  approved with **free tiers** (Render Free + Supabase Free) for development/
  prototype; production launch needs an upgrade or explicit continued risk
  acceptance. **S1 session model approved** (opaque HttpOnly/Secure/SameSite
  cookie + server-side session; no browser-readable tokens); REQ-083 closed.
  **Backup requirement removed**: REQ-081/Q17 no longer require backups or a
  35-day backup expiry; 24-month inactivity and 30-day primary deletion remain;
  the no-backup residual risk is documented. **Anti-Knight selected** as the
  rule-changing variant: **REQ-091 added** (classic remains default, 9×9/12×12,
  knight-conflict rule, unique-solution generation, server-verified completion,
  accessible rule text, variant/version persistence, tests). Other variants
  remain unapproved. Execution/design confirmations: Google OAuth project/
  client creation, dependency/test-stack installation, CI hardening specifics,
  T-025 design approval and parameters; Q4 (CSP) and Q6 (`type-check`) approved
  for implementation; Q3 9×9 detail unchanged (35/50) unless the architect
  defines otherwise; Q8 reference device still unnamed (implementation
  detail). AWS decommission approved in principle, execution only after
  cutover verification and a change review package. No source, config,
  dependency, account, commit, push, deploy or AWS change has occurred.
  REQ-001–090 IDs are preserved; REQ-091 is new.

### Traceability Matrix

Active design reference (T-039): `TECHNICAL_SPEC.md` §16 and
`SECURITY_REVIEW.md` §7, with the **Option C delta owned by T-040**; active task
IDs are T-010–T-013 and T-026–T-037 (T-034 is independent QA). Option B is
historical. Rows below are updated accordingly; REQ-091 is the selected
Anti-Knight variant.

| Requirement | Technical spec | Implementation files | Tests | QA status |
| --- | --- | --- | --- | --- |
| REQ-001 | §16.9.4 (active traceability); §16.8 | `src/sudokuGenerator.ts`, `src/sudokuSolver.ts` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-002 | §16.9.4; §16.8 | `src/sudokuGenerator.ts`, `src/components/GameSetup.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified / ambiguous |
| REQ-003 | §16.9.4; §16.8 | `src/App.tsx`, `src/components/SudokuGrid.tsx`, `src/components/SudokuCell.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-004 | §16.9.4; §16.8 | `src/App.tsx`, `src/sudokuSolver.ts` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-005 | §16.9.4; §16.8 | `src/App.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-006 | §16.9.4; §16.8 | `src/App.tsx`, `src/components/GameControls.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-007 | §16.9.4; §16.8 | `src/App.tsx`, `src/components/GameControls.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified / unconfirmed |
| REQ-008 | §16.9.4; §16.8 | `src/App.tsx`, `src/components/GameControls.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-009 | §16.9.4; §16.8 | `src/App.tsx`, `src/components/GameControls.tsx` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-010 | §16.9.4; §16.8 | `src/**/*.css` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-011 | §16.9.4; §16.8 | `src/**/*.css` | Planned (T-010, T-011, T-026, T-034) | Unverified |
| REQ-020 | §16.9.4; §16.8 | `package.json`, `tsconfig.json`, `.eslintrc.cjs` | Planned (T-010, T-033, T-034) | Not executed |
| REQ-021 | §16.4.8; §16.9.4; SECURITY_REVIEW §7 (active; §1–§6 historical) | `cdk/lib/sudoku-genai-stack.ts` (current baseline); Option C platform config/security headers (planned, T-033; exact path recorded by T-040) | Planned (T-010, T-033, T-034) | Partial / conflict noted (CSP approved for implementation, T-039) |
| REQ-022 | §16.9.4; §16.8 | Vite config | Planned (T-010, T-033, T-034) | Unverified / untestable |
| REQ-023 | §16.9.4; §16.8 | `src/**` | Planned (T-010, T-033, T-034) | Unverified |
| REQ-024 | §16.9.4; SECURITY_REVIEW §7 (active) | `src/**` | Planned (T-010, T-033, T-034) | Grep-checked only |
| REQ-025 | §16.3.3 (migration design); §16.9.4 | `cdk/**`, `.github/workflows/deploy.yml` | Planned (T-010, T-033, T-034) | Source inspected only |
| REQ-040–046 | TECHNICAL_SPEC §16.4 (SPEC-002 Rev. T-025; Option C delta T-040), §16.7.2 (T-027/T-028/T-029/T-031), §16.9.4; SECURITY_REVIEW §7 (Option C delta T-040) | Not implemented; planned: `api/**` BFF handlers (FastAPI, Option C), `src/auth/**` (planned) | Planned (T-010, T-027–T-029, T-031, T-034) | Not implemented / unverified; REQ-044/046 confirmed (T-024); **Option C selected and S1 approved (T-039/D-022)**; external account creation/deploy execution-gated |
| REQ-050–059 | TECHNICAL_SPEC §16.4.3–16.4.7 (Option C delta T-040), §16.7.2 (T-013/T-028/T-030/T-032/T-036; T-036 re-scoped by T-040), §16.9.4; SECURITY_REVIEW §7 | Not implemented; planned: `api/**`, `src/state/**`, `src/api/**` (planned) | Planned (T-010, T-013, T-028, T-030, T-032, T-034) | Not implemented / unverified; Q10/Q11/Q18/Q19/Q20 confirmed (T-024); **S1/Option C approved, backup requirement removed, variant field added (T-039)** |
| REQ-060 | §16.9.4; §16.5 (12×12 active design; §7 is historical 16×16) | Not implemented | None | **Descoped/deferred by user (T-024); not required** |
| REQ-061 | §16.5 (SPEC-001 Rev. T-025; Option C delta T-040), §16.7.2 (T-011/T-012/T-026), §16.9.4 | Not implemented; planned grid modules (T-011/T-012/T-026) | Planned (T-011, T-012, T-026, T-034) | **Confirmed for scope (12×12; 3×4 box rows; Q12–Q14/Q21); design approved (T-039); implementation gated on T-040 delta** |
| REQ-062–068 | §16.5, §16.7.2 (T-011/T-012/T-026), §16.8, §16.9.4 | Not implemented; planned grid/UI modules (T-011/T-012/T-026) | Planned (T-011, T-012, T-026, T-034) | Not implemented / unverified; regression required; multi-digit scope is 10–12 |
| REQ-070–079 | §16.6 (proposals), §16.7.2 (T-037 gated), §16.9.4 | None until selection (T-037 gated placeholder) | None | Proposals only; T-024 reclassified "variants" as rule-changing only; T-025 suggested Diagonal/X-Sudoku + Anti-Knight; **Anti-Knight is now selected and specified separately as REQ-091 (T-039)**; these IDs remain unapproved |
| REQ-080–090 | §16.4 (Option C delta T-040), §16.7.2 (T-027–T-036), §16.8–16.9; SECURITY_REVIEW §7 | Not implemented; planned: `api/**`, `supabase/**`, `src/**` modules (planned) | Planned (T-027–T-036, T-034) | Not implemented / unverified; Q17/Q22/Q24 confirmed; **S1 approved, CSP approved, backup requirement removed (T-039)**; Option C selected; free-tier limits accepted for development |
| REQ-091 | §16.6 (Anti-Knight assessment; Option C delta T-040), §16.7.2 (T-037), §16.9.4; SECURITY_REVIEW §7 | Not implemented; planned: variant config/solver/generator, `src/components/**` UI, `api/**` server completion | Planned (T-011, T-012, T-026, T-028, T-037, T-034) | **Confirmed for scope (T-039/D-022); implementation gated**; classic regression required |

**T-008 design note (2026-12-19) — HISTORICAL; superseded by T-025:** T-008 is
design-stage only; nothing in the matrix above is implemented or verified.
Planned task IDs from the (now historical) `TECHNICAL_SPEC.md` §10/§14.1:
T-010 test baseline, T-011 grid config/solver, T-012 worker generator, T-013
state/timer/schema, T-014 16×16 UI/accessibility, T-015 backend/CDK foundation,
T-016 API handlers/deletion/retention, T-017 frontend auth/account, T-018
persistence/sync/autosave, T-019 progress view, T-020 CSP/CORS/CI hardening,
T-021 QA/security verification, T-022 integration/traceability/release
readiness, T-023 conditional 12×12. The T-008 architecture recommendation
(Option A, AWS) was rejected; `TECHNICAL_SPEC.md` §5–§15 and
`SECURITY_REVIEW.md` §1–§6 are historical context only and must not be treated
as current. Variants REQ-070–079 remain deferred.

**T-024 note (2026-12-19):** Requirements readiness improved for REQ-040–046 and
REQ-050–059 (Q9–Q24 answered) and REQ-060–068 (12×12 replaces 16×16), but no
implementation or QA evidence exists; none of these is verified. The
architecture recommendation (Option A) was rejected by the user as too
expensive; task remapping is handled by the T-025 note below.

**T-025 note (2026-12-19):** The active design is `TECHNICAL_SPEC.md` §16
(16.1–16.9) and `SECURITY_REVIEW.md` §7 (7.1–7.6); §5–§15 and Security Review
§1–§6 are retained as historical/superseded context. Recommended (NOT
approved) platform: Option B, Vercel static SPA + same-origin Functions BFF over
Supabase Auth (Google OAuth) + Supabase Postgres/RLS (`TECHNICAL_SPEC.md`
§16.2–§16.3). Token model S1 (BFF HttpOnly opaque session cookie) recommended
pending approval (item 4); CSP prerequisite F-01 pending; backup/retention
period decision pending (provider daily backups 7 days vs the confirmed 35-day
expiry in REQ-081); 12×12 (REQ-061) design ready for approval (§16.5);
rule-changing variants remain proposals (Diagonal/X-Sudoku and Anti-Knight
suggested, none selected; T-037 gated); guest-draft migration (REQ-046)
designed. Active task plan (§16.7): T-010–T-013 retained/re-scoped, T-014–T-023
superseded (T-014 → T-026; T-015–T-023 → T-027–T-035), T-036 and T-037 new. All
planned tasks T-026–T-037 are gated/BLOCKED pending approvals. Requirements are
unchanged by T-025: no ID, scope, readiness or acceptance criterion was
altered.

**T-039 note (2026-12-19):** D-022 approvals are recorded. The active design
remains `TECHNICAL_SPEC.md` §16 and `SECURITY_REVIEW.md` §7, with the **Option C
delta (Render FastAPI BFF + Supabase Auth/Postgres) owned by T-040**; Option B
is historical. S1 is approved; the backup requirement is removed; Anti-Knight
is selected (REQ-091); free tiers are accepted for development/prototype.
Requirement IDs REQ-001–090 are preserved and REQ-091 is added; no approved
requirement was deleted, and the amended retention criterion is annotated
rather than renumbered.

### Proposed Requirements (Roadmap — NOT approved for implementation)

Sources: README.md "Future Features", PROJECT_SUMMARY.md Phases 2–3,
docs/PREMIUM_FEATURES.md, docs/AWS_ARCHITECTURE.md.

| ID | Proposal | Status |
| --- | --- | --- |
| REQ-030 | User authentication and profiles (Cognito) | Proposed / unapproved |
| REQ-031 | Premium grids 12×12 and 16×16 | Proposed / unapproved |
| REQ-032 | Payments (Stripe) | Proposed / unapproved |
| REQ-033 | Backend API (API Gateway + Lambda), DynamoDB, save/resume, stats | Proposed / unapproved |
| REQ-034 | AI-powered hints (Bedrock/OpenAI), explanations, learning mode, analytics, leaderboards | Proposed / unapproved |

**T-007 annotation (2026-12-19):** the user's new direction partially overlaps
these proposals. REQ-030 (authentication) is now directed with **Google** as
the chosen identity method; Cognito is no longer assumed. REQ-031 is directed
for **16×16** (12×12 pending) independently of any premium/payment decision.
REQ-033 is partially directed: progress tracking and save/resume are confirmed,
while the backend platform is an architecture decision. REQ-032 (payments) and
REQ-034 (AI hints, analytics, leaderboards) remain unapproved. The IDs and
original text are preserved; nothing is deleted or renumbered. Creative
variants are proposed separately as REQ-070–079 in section 6.4.

**T-024 update (2026-12-19):** the grid-target sentence above is superseded:
**12×12 is now directed and 16×16 is descoped/deferred.** Cognito and other AWS
components are rejected for this scope; the platform is redirected to a
cheaper non-AWS stack pending the architect's revised recommendation. Google
remains the chosen identity provider, and Supabase Auth (with Google OAuth) is
a candidate only. REQ-030/033 remain directed in intent; REQ-031 applies to
12×12; REQ-032/034 remain unapproved.

**T-039 update (2026-12-19):** the platform is now selected: **Option C**,
Render FastAPI BFF + Supabase Auth/Postgres (Supabase Auth is no longer
"candidate only"); Google remains the identity provider. Payments, AI hints,
leaderboards and analytics (REQ-032/034) remain unapproved.

Any work on REQ-030–034 still requires the relevant user approval, a scoped
requirements pass, architecture design and a security review (including threat
modelling for auth, payments and PII).
