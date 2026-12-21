# Completion Report — Harness v2 Initialization

> **Status:** Harness initialized; project lifecycle stage is `INITIALIZED`,
> status `ACTIVE`, and all approval gates are `pending`. No feature work,
> release, commit, push or deploy was performed as part of this setup.

## What Was Installed

- **Global layer** in `~/.config/opencode/`:
  - `opencode.json`: default agent `orchestrator`, subagent depth 1, harness
    plugin auto-discovered from `plugins/harness/` (single load; no duplicate
    explicit entry), permission rules protecting `.harness/*` and external
    directories, and provider model entries for `deepseek-v4-pro`,
    `qwen3.8-flash`, and `qwen3.8-max`.
  - Six agents: `orchestrator` (primary), `researcher-auditor`, `architect`,
    `developer`, `frontend-developer`, `qa` (subagents).
  - Five skills: `task-orchestration`, `requirements-validation`,
    `security-audit`, `git-hygiene`, `test-verification`.
  - Harness plugin `plugins/harness/index.ts`: state/task/approval/worktree
    management, pre/post tool hooks, model availability refresh, manual
    resume support, and fail-closed retry handling for 429/quota/auth/retirement
    failures.
- **Project overlay** in this repository:
  - `AGENTS.md`, `docs/REQUIREMENTS.md`, `docs/ARCHITECTURE.md`,
    `docs/SECURITY_AUDIT.md`, `docs/TEST_PLAN.md`, and this report.
  - `.harness/*` state seeded by the harness plugin; legacy v1 harness moved
    to `.harness/archive/legacy-v1-opencode/`.
  - Prior detailed records preserved under `docs/harness/`.

## Model Assignments

| Agent | Configured model | Notes |
| --- | --- | --- |
| `orchestrator` | `opencode-go/deepseek-v4-pro` | Paid OpenCode Go model (not the `opencode/deepseek-v4.1-flash-free` free model). Smoke invocation currently blocked by the org privacy setting "Allow models hosted in China" (see below). |
| `architect` | `opencode-go/deepseek-v4-pro` | Same paid OpenCode Go model as orchestrator; same region-setting block. |
| `researcher-auditor` | `meta/muse-ember-1.1` | Spec target restored after the user fixed the Meta billing issue; smoke test passed (`READY_researcher-auditor`). Earlier 402 billing failure remains in `.harness/models.json`/`events.jsonl` history. |
| `developer` | `bailian-cli/qwen3.8-flash` | Spec target Qwen3.8 Flash served via the configured Alibaba provider. |
| `frontend-developer` | `bailian-cli/qwen3.8-flash` | Same as developer. |
| `qa` | `ollama/gemma4:12b` | **Deviation:** spec requested local Qwen3 14B; the local Ollama instance has no Qwen3 14B (available: `gemma4:12b`, `gemma4-12b-32k`, `qwen3-coder:30b`, `gpt-oss:120b-cloud`; Qwen3 Coder previously failed tool calling), so a locally available model is used. |

Availability in `.harness/models.json` reflects catalog listing, not a live
generation test. Model names are never silently substituted at runtime: on
429/quota/auth/retirement failures the plugin disables retry, marks affected
tasks `BLOCKED`, records the provider/model/error, and pauses state. After the
user confirms a manual switch and the assignment is updated, the orchestrator
resumes with `harness_state` action `resume`.

## Verification Performed

- `opencode plugin list` shows a single local `harness` plugin entry, and
  `.harness/state.json`, `tasks.json`, `approvals.json`, `models.json` and
  `events.jsonl` exist and are consistent.
- Agent smoke invocations (v2.3.0 CLI):
  - `qa` → `QA_READY` (local Ollama `gemma4:12b`).
  - `developer` → `DEVELOPER_READY` (`bailian-cli/qwen3.8-flash`).
  - `researcher-auditor` → `RESEARCHER_READY` (`bailian-cli/deepseek-v4-pro`,
    after reassignment).
  - `orchestrator` invoked `harness_state` through the Code Mode tool bridge,
    observed the paused state caused by the Meta billing failure, and after
    reassignment called `resume` → `ACTIVE`.
- Enforcement checks exercised:
  - Editing `AGENTS.md` from a non-orchestrator session was blocked by the
    plugin ("Subagent build may not edit harness/security configuration").
  - `harness_task create` from a non-orchestrator session was rejected.
  - `git push --dry-run` was blocked by the release-gate hook before execution.
  - `developer` attempting to write `src/harness_probe.txt` without an active
    owning task was blocked and the file was not created.
- Real failure path exercised: `meta/muse-ember-1.1` returned `402
  provider.quota`; the plugin stopped retries, paused state, recorded the
  failure, and the orchestrator surfaced the need for a manual model switch.
- Project feature checks (`npm test`, `npm run type-check`, `npm run lint`,
  `npm run build`) were **not** rerun during this initialization; prior QA
  baseline remains 172 passing tests per `docs/harness/QA_REPORT.md`.

## Gates and Next Steps

1. User approves a reconciled v2 requirements package (`requirements` gate).
2. `architect` produces the v2 design package (`architecture` gate).
3. Decompose implementation/remediation tasks; use worktrees for independent
   coding tasks; route through QA (`docs/TEST_PLAN.md`) and security audit
   (`docs/SECURITY_AUDIT.md`).
4. Request `release` gate before any merge/push/deploy recommendation.

If you want `researcher-auditor` back on `meta/muse-ember-1.1`, fix the Meta
billing issue and update the `model:` frontmatter in
`~/.config/opencode/agents/researcher-auditor.md`; otherwise the current
`bailian-cli/deepseek-v4-pro` assignment is active. No commits, pushes,
publishes or deployments were performed.

**Update (model reassignment):** `researcher-auditor` is back on
`meta/muse-ember-1.1` and passes smoke tests. `orchestrator` and `architect`
are on the paid `opencode-go/deepseek-v4-pro`, but invocation returns:
"This OpenCode Go model is hosted outside Europe and the United States.
Turn on 'Allow models hosted in China' at
https://opencode.ai/console/org_01MABH3Q5STS64CMGX27FFX77Z/settings/privacy#regions
to use it." Enable that org privacy setting, then re-run the smoke test and
resume the harness (`harness_state` `resume`). The `bailian-cli` DeepSeek
assignment remains the fallback only if you explicitly choose it; models are
never silently substituted.
