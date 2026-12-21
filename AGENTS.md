# Project Overlay — sudoku-genai (Six-Agent Harness v2)

This repository uses the global six-agent OpenCode harness. Only the
`orchestrator` talks to the user; specialist subagents are launched by it.
Machine state lives in `.harness/*` and is written **only** by the harness
plugin tools (`harness_state`, `harness_task`, `harness_approval`,
`harness_worktree`). Do not edit `.harness/*` directly.

## Project Facts

- **App:** `sudoku-genai` — responsive React 18 + Vite + TypeScript SPA for
  4x4, 6x6 and 9x9 Sudoku, with client-side puzzle generation/validation.
- **Infrastructure:** AWS CDK v2 in `cdk/` (private S3 + CloudFront); GitHub
  Actions in `.github/workflows/`.
- **Current baseline:** 172 passing tests per prior QA (see
  `docs/harness/QA_REPORT.md`); working tree has uncommitted changes.
- **Legacy records:** Existing detailed v1 records remain under `docs/harness/`
  (requirements, technical spec, decision log, QA report, etc.). The v2
  milestone artifacts live at `docs/REQUIREMENTS.md`, `docs/ARCHITECTURE.md`,
  `docs/SECURITY_AUDIT.md`, `docs/TEST_PLAN.md`, and `docs/COMPLETION_REPORT.md`.

## Commands

Run from the repository root unless noted:

| Purpose | Command |
| --- | --- |
| Unit tests | `npm test` |
| Type check | `npm run type-check` |
| Lint | `npm run lint` |
| Production build | `npm run build` |
| Setup verification | `npm run verify` |
| Generation benchmark | `npm run bench:generation` |

## Harness Rules

- **Single interface:** the orchestrator asks the user for approvals and
  clarification; subagents return reports to the orchestrator and never ask the
  user or delegate further.
- **Lifecycle:** `INITIALIZED → REQUIREMENTS → [requirements gate] →
  ARCHITECTURE → [architecture gate] → PARALLEL_DEV → INTEGRATION →
  QA_SECURITY_AUDIT → TARGETED_FIXES → RELEASE_READY → [release gate] →
  COMPLETED`. The plugin rejects stage/task transitions that skip required
  approved gates or passing evidence.
- **Approval gates:** `requirements`, `architecture`, `material`, `external`,
  `release`. Only explicit user approval may be recorded, with the user's
  statement as evidence. Never infer approval from silence.
- **Task packets only:** delegate with compact task assignments (ID, owner,
  objective, requirement IDs, owned paths, dependencies, acceptance criteria,
  verification command). Do not pass raw logs or whole source trees.
- **Worktrees:** independent coding tasks use isolated git worktrees created
  through `harness_worktree`; `developer` owns integration and merge conflicts.
  Remove a worktree only after its task is integrated and `COMPLETED`.
- **File ownership:** `researcher-auditor` writes only
  `docs/REQUIREMENTS.md` / `docs/SECURITY_AUDIT.md`; `architect` only
  `docs/ARCHITECTURE.md`; `qa` only `docs/TEST_PLAN.md`; orchestrator only
  `docs/COMPLETION_REPORT.md`. Implementers edit only files matching their
  active task's `ownedPaths` (and worktree).
- **Verification:** QA records passing evidence in `.harness` evidence and
  `docs/TEST_PLAN.md`. AI-enabled work must verify prompt injection/tool
  safety, grounding, PII redaction, 429/5xx fallback behavior and
  token/latency/cost budgets.
- **Retry limits:** max 2 consecutive retries on the same error signature,
  then `BLOCKED`; max 3 correction rounds per defect.
- **No silent model fallback:** on 429/quota/auth/model-retirement failures
  the plugin pauses state, marks affected tasks `BLOCKED` and records the
  provider/model in `.harness/models.json` and `.harness/events.jsonl`. Ask the
  user to manually switch models before resuming.
- **Release safety:** no push, publish, deploy or destructive git commands
  without the appropriate approved gate; never force-push or rewrite history.

## Model Assignments

See the global agent files under `~/.config/opencode/agents/` and
`.harness/models.json`. Current assignments are listed in
`docs/COMPLETION_REPORT.md`; availability is checked daily against the model
catalog and is not a live credential/connection test.
