# Six-Agent Harness — Usage & Reuse Guide

This repository contains a reusable OpenCode development harness: six agent
roles, a shared protocol, and project-specific records. The agent definitions
and protocol contain no project-specific paths or facts, so they can be copied
to other repositories.

## 1. What Is Installed

| Path | Purpose |
| --- | --- |
| `.opencode/opencode.jsonc` | Project config: default primary agent `orchestrator`, auto-loaded instructions, subagent depth limit. |
| `.opencode/agents/orchestrator.md` | Lead orchestrator (primary). |
| `.opencode/agents/researcher.md` | Requirements researcher (subagent, read-only). |
| `.opencode/agents/architect.md` | Security-first architect (subagent, read-only). |
| `.opencode/agents/developer.md` | Backend/domain/integration developer (subagent). |
| `.opencode/agents/frontend.md` | Frontend specialist (subagent). |
| `.opencode/agents/qa.md` | Independent QA/security verifier (subagent, read-only code). |
| `.opencode/harness/PROTOCOL.md` | Shared protocol: task formats, lifecycle, correction loop, approvals, security, recovery. |
| `docs/harness/*.md` | Project records: profile, requirements, spec, ledger, decisions, QA report, security review, this guide. |

Verified model assignments (provider `opencode`):

| Agent | Preferred model | Verified identifier | Mode |
| --- | --- | --- | --- |
| orchestrator | DeepSeek V4.1 Flash 1214 | `opencode/deepseek-v4.1-flash-free` | primary |
| researcher | SubQ Savant 1.4 | `opencode/subq-savant-1.4-free` | subagent |
| architect | DeepSeek V4.1 Flash 1214 | `opencode/deepseek-v4.1-flash-free` | subagent |
| developer | Flint 1.1 | `opencode/flint-v1.1-free` | subagent |
| frontend | MiMo V2.6 Flash | `opencode/mimo-v2.6-flash-free` | subagent |
| qa | Flint 1.1 | `opencode/flint-v1.1-free` | subagent |

`opencode/subq-savant-1.4-free` is flagged `beta` in the model catalog. Model
assignments live in the `model:` frontmatter of each agent file.

## 2. Day-to-Day Use

- Sessions default to `orchestrator`. Describe the objective; the orchestrator
  delegates requirements work to `researcher`, design to `architect`,
  implementation to `developer`/`frontend`, verification to `qa`, and maintains
  `TASK_LEDGER.md`.
- Or select an agent explicitly where your client supports it, or run e.g.
  `opencode run --agent orchestrator "Your objective"`.
- Permission prompts (`ask`) appear for consequential operations:
  approval-sensitive shell commands (push, PRs, publish, deploy, AWS, destructive
  deletes), editing harness config/CI workflows (orchestrator), and external
  directories/secret-key reads. QA has safe test commands allowed and
  push/publish/deploy/destructive commands denied.
- Tool-level rules are a safety net using pattern matching; the approval policy
  in `PROTOCOL.md` §8 still applies, and the model must not treat silence as
  approval. The rules cannot sandbox arbitrary scripts or every possible
  equivalent command (see `SECURITY_REVIEW.md` F-08).
- No records should contain credentials or sensitive data.

## 3. Records to Maintain

| Record | Owner | Update when |
| --- | --- | --- |
| `docs/harness/PROJECT_PROFILE.md` | orchestrator | Stack, commands, architecture or environment changes. |
| `docs/harness/REQUIREMENTS.md` | researcher | New/changed requirements, readiness assessment, traceability. |
| `docs/harness/TECHNICAL_SPEC.md` + `SECURITY_REVIEW.md` | architect | Before implementing a material feature. |
| `docs/harness/TASK_LEDGER.md` + `DECISION_LOG.md` | orchestrator | Every task state change, significant decision or approval. |
| `docs/harness/QA_REPORT.md` | qa | Every verification round and correction. |

## 4. Install in Another Repository

1. Copy `.opencode/agents/` (all six files), `.opencode/harness/PROTOCOL.md`
   and `.opencode/opencode.jsonc` into the target repository. If the target
   already has `.opencode/opencode.jsonc`, merge `default_agent`,
   `instructions` and `experimental.subagent_depth` instead of overwriting it.
2. Create `docs/harness/` records from scratch for that repository:
   `PROJECT_PROFILE.md`, `REQUIREMENTS.md`, `TECHNICAL_SPEC.md`,
   `TASK_LEDGER.md`, `DECISION_LOG.md`, `QA_REPORT.md`, `SECURITY_REVIEW.md`,
   and keep `HARNESS_USAGE.md` if useful. Do not copy this repo's project data.
3. Have the orchestrator run repository discovery and fill
   `PROJECT_PROFILE.md`; have the researcher build the initial
   `REQUIREMENTS.md` baseline.
4. Adjust permissions in agent files if the target's file layout differs (e.g.
   frontend ownership is `src/**` and `index.html` here).
5. Verify the OpenCode version and config format first (see §5).

## 5. Change Models or Permissions

- **Models:** edit `model:` in the relevant `.opencode/agents/<name>.md`. First
  confirm identifiers with `opencode models`; do not invent IDs. If a preferred
  model is unavailable, record the issue and escalate rather than silently
  substituting.
- **Permissions:** edit the `permissions:` list in the agent file (ordered
  rules; last match wins; base policy starts with allow-all and `.env` ask).
  Actions include `read`, `edit`, `shell`, `subagent`, `question`,
  `external_directory`, `webfetch`, `websearch`, `skill`. Test with
  `opencode debug agents` and review the resolved array.
- **Project config:** keep `$schema`, `default_agent`, `instructions`,
  `experimental.subagent_depth`. Do not use deprecated V1 fields (`permission`,
  `tools`, `maxSteps`, `prompt`, `temperature`, etc.).

## 6. Validate an Installation

Run these with the active CLI (here the desktop app's v2.3.0 CLI; the npm
`opencode` on `PATH` was stale 1.18.25 during setup):

```powershell
opencode --version                 # expect >= 2.3.0 V2 runtime
opencode debug config              # shows resolved config sources
opencode debug agents              # lists agent ids, modes, models, permissions
opencode models                    # confirms provider/model identifiers
```

Then run a small non-destructive delegation test, e.g.:

```powershell
opencode run --agent orchestrator "Use the researcher subagent to identify the repository's current testing framework and any missing requirements documentation. Report the result; do not modify application code."
```

Confirm the orchestrator launched `researcher`, the researcher updated only
`docs/harness/REQUIREMENTS.md` (if needed), and source files are unchanged.

## 7. Resume Interrupted Development

Follow `PROTOCOL.md` §11: inspect `git status`/branch, read the records, compare
recorded status against actual files and evidence, continue `READY` /
`IN_PROGRESS` tasks without repeating completed work, and never discard
unrelated changes.

## 8. Remove the Harness Safely

1. Remove `.opencode/agents/{orchestrator,researcher,architect,developer,frontend,qa}.md`.
2. Remove `.opencode/harness/PROTOCOL.md` (and the `.opencode/harness/` folder if
   empty).
3. If `.opencode/opencode.jsonc` contains only harness settings, remove it;
   otherwise delete only `default_agent`, the harness `instructions` entries and
   `experimental.subagent_depth`, preserving other user settings.
4. Optionally remove or archive `docs/harness/`. Keep records if history is
   needed; do not delete user-authored content.
5. Re-run `opencode debug agents` / `debug config` to confirm existing OpenCode
   configuration is intact.
