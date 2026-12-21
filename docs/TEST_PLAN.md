# Test Plan — sudoku-genai (Harness v2)

> **Status:** Seed artifact created during harness v2 initialization. The v2
> test plan is pending QA execution and evidence; prior evidence is in
> `docs/harness/QA_REPORT.md`.

## Deterministic Commands

| Area | Command | Notes |
| --- | --- | --- |
| Unit/integration tests | `npm test` | Vitest; prior baseline 172 tests |
| Type safety | `npm run type-check` | `tsc --noEmit` |
| Lint | `npm run lint` | ESLint, zero warnings allowed |
| Production build | `npm run build` | `tsc && vite build` |
| Setup verification | `npm run verify` | `scripts/verify-setup.cjs` |
| Generation benchmark | `npm run bench:generation` | `scripts/bench-generation.mjs` |

QA may only run safe allowlisted commands; evidence must record the exact
command, exit code, commit/working-tree context and a concise redacted result.
Passing evidence must be added to the relevant task through
`harness_task add_evidence`.

## Required Verification Categories

1. **Functional correctness:** solver/generator validity and uniqueness for
   4x4, 6x6, 9x9; difficulty behavior; undo/reset/new game/check solution;
   timer; 12x12/current working-tree features only if in approved scope.
2. **Type/lint/build:** all three clean on the verified tree.
3. **Frontend/UI/accessibility:** keyboard navigation, focus, ARIA/grid roles,
   responsive breakpoints, dark mode, no console errors; browser/E2E checks
   where approved.
4. **Worker/performance:** generation budgets and long-task responsiveness.
5. **Security:** dependency audit, CDK/CI config review, no secrets in repo,
   CSP/headers if/when introduced, PII/local-storage review for saved data.
6. **AI-enabled checks (only if AI features enter scope):** prompt
   injection/tool-safety boundaries, grounding/citation accuracy, PII
   redaction from prompts/logs, graceful timeout/malformed output/429/5xx
   behavior without silent model fallback, and measured token/latency/cost
   budgets.

## Defect and Retry Policy

- Max 3 correction rounds per defect; max 2 consecutive retries on the same
  error signature before the task is `BLOCKED`.
- QA reports defects with ID, requirement/task, severity, expected vs actual,
  reproduction steps and evidence; QA never edits production code/tests to
  make checks pass.
