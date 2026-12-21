# Project Profile — sudoku-genai

Owner: orchestrator. Last updated: 2026-12-21 (T-026 12×12 UI/variant selector PASS after correction round 1 + live-browser verification; baseline 172 tests; baseline facts verified at harness setup).
Repository-specific facts discovered during harness setup. "Verified" means
inspected directly in the repository or environment; "Documented" means stated
in repository docs but not independently established.

## Identity

- **Project name:** sudoku-genai
- **Repository:** `david-sim/sudoku-genai` (`origin`)
- **Current branch:** `main` (tracks `origin/main`)
- **Objective:** A responsive browser-based Sudoku game (4×4, 6×6, 9×9 grids)
  with client-side puzzle generation and validation, deployed as a static AWS
  site; long-term roadmap for accounts, premium grids, payments and AI hints.
- **Application type:** Single-page frontend web application; static hosting
  infrastructure as code.
- **Intended users:** Casual Sudoku players on desktop, tablet and mobile.

## Technology Stack

- **Language:** TypeScript (strict mode in `tsconfig.json`) for app and CDK.
- **Frontend framework:** React 18 (`react`, `react-dom` ^18.2.0), Vite 5,
  plain CSS3 (no CSS framework; dark mode via `prefers-color-scheme`).
- **Tooling:** Vite 5, TypeScript 5.2, ESLint 8 with `@typescript-eslint`,
  `react-hooks`, `react-refresh` plugins.
- **Backend (current):** None. All game logic runs client-side.
- **Database (current):** None.
- **External APIs (current):** None called by the app.
- **Infrastructure:** AWS CDK v2 (`aws-cdk-lib` ^2.110.0) in `cdk/`; Amazon S3
  private bucket, CloudFront with origin access identity, optional ACM cert and
  Route 53 alias; S3 bucket deployment via CDK.
- **CI/CD:** GitHub Actions (`.github/workflows/deploy.yml`), Node 20.x; lint
  and build on push to `main`/`production` and PRs to `main`; deploy to S3 and
  CloudFront invalidation on `main`/`production`; optional CDK deploy job when
  commit message contains `[deploy-infra]`.
- **Package manager:** npm (`package-lock.json` present; `cdk/` has its own
  `package.json`). Runtime verified locally: Node `v22.20.0`, npm `10.9.3`.

## Architecture

- **Entry points:** `index.html` → `src/main.tsx` → `src/App.tsx`.
- **Main modules (verified in `src/`):**
  - `types.ts` — `GridSize` (4 | 6 | 9), `Difficulty` ('easy' | 'hard'),
    `Cell`, `Move`, `GameState`, `SudokuConfig`.
  - `sudokuGenerator.ts` — puzzle generation (exported `generateSudoku`).
  - `sudokuSolver.ts` — solving/validation (exported `isGridValid`).
  - `App.tsx` — state owner: current game, initial grid snapshot, timer effect,
    cell changes with move history, completion check, check-solution alerts,
    reset, undo, back-to-setup.
  - `components/GameSetup.tsx` — grid size (4/6/9) and difficulty (easy/hard
    when size ≥ 9) selection.
  - `components/SudokuGrid.tsx`, `components/SudokuCell.tsx` — grid and cell
    rendering/input.
  - `components/GameControls.tsx` — timer display, completion message, New
    Game, Reset, Undo, Check Solution.
  - Co-located CSS files per component and `App.css` / `index.css`.
- **State management:** React hooks (`useState`, `useEffect`, `useCallback`);
  no router, no global store, no persistence between sessions.
- **Infrastructure module:** `cdk/lib/sudoku-genai-stack.ts` (S3, CloudFront
  OAI, response headers policy, optional ACM/Route 53, bucket deployment,
  outputs); `cdk/bin/cdk.ts` (app entry).
- **Auth:** None in current implementation.
- **Existing integrations:** AWS S3 + CloudFront hosting only; GitHub Actions
  deploy pipeline uses repository secrets (`AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`, `S3_BUCKET_NAME`, `CLOUDFRONT_DISTRIBUTION_ID`,
  `WEBSITE_URL`).

## Development Environment (verified)

- `npm run dev` — Vite dev server on port 3000 (`vite.config.ts`).
- `npm run build` — `tsc && vite build` (output `dist/`; sourcemaps enabled).
- `npm run preview` — preview production build.
- `npm run lint` — `eslint . --ext ts,tsx --report-unused-disable-directives
  --max-warnings 0`.
- `npm run verify` — `node scripts/verify-setup.cjs` (checks files, tooling and
  dependencies; prints a checklist).
- **Type check:** `npm run type-check` (`tsc --noEmit`) — added in T-010; it
  was documented in README but missing before.
- **Formatting:** No Prettier dependency or config in the repository despite
  the VS Code instructions in `docs/DEVELOPMENT.md`. Follow existing styles
  (2-space indentation, single quotes in TS/TSX, semicolons).
- **Tests:** Vitest 2 (`npm test` → `vitest run`, `npm run test:watch`) with
  jsdom, React Testing Library 14, jest-dom and user-event; config in
  `vitest.config.ts`, setup in `src/test/setup.ts`, baseline tests in
  `src/__tests__/`. 16 tests at T-010 phase 1. No Playwright/axe/E2E or Python
  test stack yet. Manual checklists remain in `docs/DEVELOPMENT.md` and
  `docs/QUICKSTART.md`.
- **Dependencies installed:** Frontend `node_modules/` is installed (T-010);
  `cdk/node_modules/` is still absent.
- **CDK scripts (`cdk/`):** `build` (tsc), `watch`, `cdk`, `deploy`, `diff`,
  `synth`. CDK directory has no tests and no installed dependencies.
- **Git hooks / lint-staged:** None found.

## Documentation (existing)

- `README.md`, `PROJECT_SUMMARY.md` — feature overview, roadmap, deployment.
- `docs/QUICKSTART.md`, `docs/DEVELOPMENT.md`, `docs/AWS_ARCHITECTURE.md`,
  `docs/DEPLOYMENT.md`, `docs/PREMIUM_FEATURES.md`.
- No `REQUIREMENTS.md`, no ADR/decision log, no security review existed before
  this harness installation. No project `AGENTS.md` or OpenCode config existed.

## Project State at Installation

- `git status`: clean before harness files were added; two commits on `main`
  (`8cc7874 inserted undo function, check answer and revised border in css`,
  `a106675 initialise base`).
- Undo and check-answer features exist in code (most recent commit); README
  does not document Undo.
- Roadmap Phase 2/3 items (auth, premium grids, backend API, payments, AI
  hints) are documented as future/planned, not implemented and not approved
  for development.

## OpenCode Environment (verified)

- Active runtime for this workspace: OpenCode desktop **v2.3.0** CLI
  (`opencode-cli.exe` under the desktop app's `cli/2.3.0-x64` directory).
- The `opencode` npm shim on `PATH` reports **1.18.25** and fails on the V2
  database (`Database is not empty and has no session table`). It was not
  modified. Use the v2.3.0 CLI for validation commands until the PATH install
  is updated by the user.
- Global config directory (`~/.config/opencode`) contained only
  `service.json`; no global agents/config were modified.
- Model catalog (provider `opencode`, free tier) contains:
  - `opencode/deepseek-v4.1-flash-free` — "DeepSeek V4.1 Flash 1214 Free"
    (variants low/high/max)
  - `opencode/subq-savant-1.4-free` — "SubQ Savant 1.4 Free" (status beta;
    variants low/high/max)
  - `opencode/flint-v1.1-free` — "Flint 1.1 Free"
  - `opencode/mimo-v2.6-flash-free` — "MiMo-V2.6-Flash Free"
- Harness configuration created: `.opencode/opencode.jsonc`,
  `.opencode/agents/*.md`, `.opencode/harness/PROTOCOL.md`, and
  `docs/harness/*`. See `docs/harness/HARNESS_USAGE.md`.

## Expanded Scope State (2026-12-19 — design approved, implementation started)

- **Requirements (T-024/T-039):** `docs/harness/REQUIREMENTS.md` records
  confirmed direction for Google authentication/identity (REQ-040–046),
  per-user progress and saved/resumed sessions (REQ-050–059), **12×12 grid
  expansion** (REQ-061–068), new-scope NFRs (REQ-080–090) and the
  **Anti-Knight** rule-changing variant (REQ-091). **16×16 (REQ-060) is
  descoped/deferred.** Q9–Q24 are confirmed with overrides (Q12 12×12 replaces
  16×16; Q15 variants are rule-changing only; Q13/Q14/Q21 re-affirmed);
  guest-draft migration is confirmed (REQ-046). The backup requirement was
  removed (D-022): no backup-retention guarantee; primary deletion ≤30 days and
  24-month inactivity remain. Other rule-changing variants (REQ-070–079) and
  supporting features/modes (themed symbols, daily challenge, pencil marks,
  hints/learning, zen/timed/streak, multiplayer) remain unapproved.
- **Architecture (T-040, governs):** `TECHNICAL_SPEC.md` §16.10.1–§16.10.12 is
  the active design and overrides conflicting parts of §16.1–§16.9 (T-025
  Option B analysis) and §5–§15 (historical T-008 AWS Option A, rejected).
  **Option C selected:** Render Static Site + Render Web Service (Python
  FastAPI BFF) same-origin via `/api/*` rewrite, with a single-service
  FastAPI-served SPA fallback; Supabase Auth (Google OAuth only) and Supabase
  Postgres/RLS. **S1 approved:** opaque `__Host-session` HttpOnly/Secure/
  SameSite=Lax cookie, server-side `app_private.bff_sessions` with encrypted
  Supabase refresh token, PKCE/state, CSRF/Origin checks, no browser-readable
  tokens. Design covers API contracts, schema v2 (`variant`/`variantVersion`),
  RLS/`bff_private` least privilege, autosave/offline, guest-draft migration,
  caps, deletion/retention, CSP/headers, Anti-Knight (9×9/12×12, knight-move
  constraint, shared TS/Python fixtures, server-side completion verification),
  12×12 (3 rows × 4 columns boxes, symbols 1–12, targets 58/79 ±2 clues,
  5,000 ms generation budget) and testing/traceability. `SECURITY_REVIEW.md`
  §7.7 is the active threat model; §7.1–§7.6 and §1–§6 are historical.
- **Hosting plans:** development/prototype on **Render Free + Supabase Free**
  ($0), with accepted spin-down (~1 min cold start), weekly-pause, 500 MB DB,
  no-backup and no-SLA limitations. Free tiers cannot meet the 99.9 %
  availability target; public launch requires paid plans (≈$32–$50/mo
  estimate) or explicit continued risk acceptance.
- **Task state:** `TASK_LEDGER.md` records T-024/T-025/T-038/T-039/T-040
  `PASS`. T-036 is `CANCELLED` (backup requirement removed; cleanup folded into
  T-028); T-037 is selected for Anti-Knight. T-010 is `IN_PROGRESS` in
  correction round 1 (test stack installed; 16 baseline tests; `npm run lint`
  fails only on the pre-existing `src/App.tsx` hook warning). T-011–T-033
  remain `BLOCKED` on T-010 and their dependency chains; cloud tasks
  (T-027–T-033) also need user-created Render/Supabase/Google projects and env
  values. T-014–T-023 are `CANCELLED`/superseded with history preserved.
  **No external accounts, deployments, DNS changes, commits, pushes or AWS
  changes have been made.** Existing AWS hosting/CDK/workflow files remain
  unchanged pending separate decommission approval.

## Implementation State (2026-12-19, T-010 phase 1)

- Installed frontend test stack (developer-reported, orchestrator-verified via
  `package.json`): `vitest@^2.1.9`, `jsdom@^24.1.3`,
  `@testing-library/react@^14.3.1`, `@testing-library/dom@^9.3.4`,
  `@testing-library/jest-dom@^6.9.1`, `@testing-library/user-event@^14.6.15`.
- Added scripts: `type-check` (`tsc --noEmit`), `test` (`vitest run`),
  `test:watch` (`vitest`).
- Added `vitest.config.ts` (jsdom environment, `src/test/setup.ts`, tests in
  `src/**/*.test.{ts,tsx}`) and `src/__tests__/` baseline tests
  (`sudokuGenerator`, `sudokuSolver`, `GameSetup`) — 16 tests.
- No production source change yet; the only pending source edit is the
  behavior-preserving timer-dependency lint fix in `src/App.tsx`.
- **T-011 grid/variant engine is implemented and verified (PASS 2026-12-20):**
  `src/sudoku/{config,errors,rules,solverCore}.ts`, rewritten
  `src/sudokuSolver.ts`/`src/sudokuGenerator.ts`, `src/types.ts` (12×12,
  `Variant`), `shared/variants/anti_knight-v1.json` + README,
  `src/components/SudokuGrid.tsx` using the central config (orchestrator edit);
  52 tests pass (16 pre-existing + 36 new).
- **T-012 worker generation service is implemented and verified (PASS
  2026-12-20):** `src/workers/{protocol,generationTask,puzzle.worker}.ts`
  (strict runtime validators, variant/variantVersion metadata, structured
  error codes, retryable classification), `src/hooks/{puzzleGenerationController,
  usePuzzleGeneration}.ts` (generate/cancel/retry/progress/stale guard/unmount
  cleanup, injectable Worker factory), additive `onProgress` in
  `src/sudokuGenerator.ts`, `scripts/bench-generation.mjs` (`npm run
  bench:generation`), 36 tests. Orchestrator benchmark re-run on Windows/Node
  v22.20.0/Ryzen 7 7700: 119/120 within 5 s (99.2 %); 12×12 Anti-Knight Easy
  9/10 (p95 4.14 s, one 5,001.6 ms budget failure) missed the ≥95 %
  per-combination target in that run — flagged as a performance risk; Q8 mobile
  device/browser long-task evidence pending T-034/T-037.
- **T-013 state/timer/session schema v2 is implemented and verified (PASS
  2026-12-20):** `src/state/{limits,validation,timer,session,serializer}.ts`
  plus append-only `src/types.ts` additions (`TimerStatus`
  running/paused/complete, `SessionSchemaVersion`, `CompactMove`,
  `SavedSessionV1/V2`, `GuestDraftV2`, `SessionState`,
  `SessionValidationError`). Elapsed-based timer with injected clock and exact
  restore; session apply/undo/reset/completion with variant rules; strict
  v2 serializer/deserializer, v1→v2 migration (classic/v1), unknown
  schema/variant/version rejection, guest-draft v2 codec, 65,536-byte UTF-8
  cap, observable 4,000-move retention (`movesTruncated`/`droppedMoveCount`,
  measured worst-case 12×12 payload 57,060 bytes). 46 new tests; no UI
  integration yet (T-026/T-030).
- **T-026 12×12 UI + variant selector is implemented and verified (PASS
  2026-12-21, D-027):** frontend delivered 12×12 UI, Classic/Anti-Knight selector
  with shared exact rule text, worker-backed generation UX (generating status,
  cancel, retry, error), selected-cell + `NumberPad` (1–12 + Clear, 2-digit
  pending-prefix entry), roving-tabindex arrow-key navigation, inline live
  regions replacing `window.alert`, CSP-safe styling (no inline styles), and
  35 new RTL tests (`GameSetupVariants`, `SudokuGrid`, `AppGameFlow`).
  - **Correction round 1 (2026-12-21):** live-browser reproduction showed
    Start Game did nothing in the Vite dev server (`React.StrictMode` double-
    invokes effects; hook cleanup called `controller.dispose()`, permanently
    disabling the `useState`-held controller). Fixed in `src/hooks/`
    (`PuzzleGenerationController.stop()` non-permanent teardown used by
    `usePuzzleGeneration` unmount cleanup; `dispose()` remains permanent;
    StrictMode kept) + 3 regression tests. Hook/controller unmount cleanup now
    terminates active workers without permanently disposing the controller.
  - Live-browser verification (`http://localhost:3000`, real worker, dev):
    9×9 classic Start Game → 81 cells in ~207 ms; 12×12 Anti-Knight →
    generating status ~107 ms, 144 cells ~874 ms, header
    `Grid: 12×12 / Difficulty: Easy / Variant: Anti-Knight`, exact rule text,
    no alerts; worker script fetched 200; zero console errors/warnings.
- **Current verified baseline (2026-12-21):** `npm test` 17 files / **172
  tests pass**; `npm run type-check`, `npm run lint`, `npm run build`,
  `npm run verify` all exit 0 (pre-existing CSS minifier warning only);
  `npm run bench:generation` exit 0 (numbers above).
- **Model availability (D-024/D-025 + frontend switch):**
  `opencode/flint-v1.1-free` returned quota errors; `ollama/qwen3-coder:30b`
  did not use tools (prose only); `ollama/gpt-oss:120b-cloud` returned 402
  payment required. Developer and QA agents use
  `opencode/deepseek-v4.1-flash-free`; frontend uses `ollama/gemma4:12b` (user
  request); researcher uses `opencode/subq-savant-1.4-free`; architect and
  orchestrator use `opencode/deepseek-v4.1-flash-free`.
- **No implementation task in progress (2026-12-21):** T-027–T-033 remain
  blocked on dependencies and on user-created Render/Supabase/Google projects
  and env values. T-034/T-035/T-037 pending. Known risks carried forward:
  12×12 Anti-Knight Easy benchmark within-5 s miss (9/10 desktop) needs
  re-measurement/Q8 device evidence (T-034/T-037); no axe/Playwright/screen-
  reader evidence yet.
- Backend/SQL/E2E tooling (pytest, Playwright, axe, SQL/RLS runner) is not
  installed yet; it belongs to later T-010 phases/T-027/T-033.

## Unknowns / Not Established

- Actual deployment state of AWS resources, credentials or live site.
- Real-world performance metrics (Lighthouse, bundle size, cache hit rate).
- Accessibility conformance level (no WCAG target documented; WCAG 2.1 AA is
  now required by REQ-085–087 for new UI but not yet measured).
- Whether Undo/New Game/Back-to-setup are approved product requirements or
  incidental implementation (Q1 still unanswered; current behavior preserved).
- Ownership of `cdk/` vs frontend changes within future tasks (to be assigned
  per task in the ledger).
- **Resolved by D-022/T-039/T-040:** platform (Option C), vendor plans (start
  on Render Free + Supabase Free), session model (S1), CSP/F-01, backup
  requirement (removed), variant selection (Anti-Knight), test stack (Vitest +
  RTL; Playwright/axe/pytest pending), T-025 design parameters (session
  lifetimes, rate limits, UTC streak, 12×12 tolerance 58/79 ±2, 5,000 ms
  budget), Q3 (9×9 keeps 35/50) and Q6 (`type-check` implemented).
- **Still open:** Q8 named reference device/benchmark profile (a concrete
  profile is assumed for T-012 and must be recorded before performance
  acceptance); 99.9 % availability target unachievable on free tiers (paid
  plans or explicit continued risk acceptance required for launch); external
  account creation and env values; deployment/domain cutover; AWS decommission
  execution timing; CI workflow edits (approved, not executed).
- Pricing and vendor plan features remain planning estimates (accessed
  2026-12-19, not quotes).
