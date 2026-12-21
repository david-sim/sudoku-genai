# Security Review — sudoku-genai

Owner: architect. Baseline assessment at harness installation (2026-12-19).
This is a source-level review of the current repository; it is not a
production penetration test or AWS deployment audit.

**Revision note (T-025, 2026-12-19):** §1–§5 (baseline review) and the T-008
Option A threat model in §6 are retained as history. The user rejected AWS
Option A (T-024); the **active** expanded-scope threat model for the
recommended non-AWS stack (Vercel + Supabase, BFF recommended) is **§7**.
Section 6 is superseded/for reference where it conflicts with §7. No
implementation, account, dependency or deployment exists; all active controls
below are design-stage and **UNVERIFIED** until QA records evidence in
`docs/harness/QA_REPORT.md`. Baseline findings F-01–F-08 remain open (F-01 CSP
is a release prerequisite); T-008 findings F-09–F-20 are historical for
rejected Option A and are mapped to active findings F-21–F-35 in §7.4.

## 1. Scope & Assets

- **In scope:** application source (`src/`), build config, CI workflow
  (`.github/workflows/deploy.yml`), CDK infrastructure source (`cdk/`), harness
  configuration (`.opencode/`, `docs/harness/`).
- **Out of scope / not verified:** live AWS account state, deployed CloudFront/
  S3 configuration, GitHub repository settings/secrets, dependency CVE scan
  (no `node_modules`, no audit run), runtime pentest.
- **Assets to protect:**
  - AWS credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` via GitHub
    secrets) and deployment pipeline integrity.
  - Static site content and S3/CloudFront configuration.
  - Source code integrity and the user's local environment.
  - Future user data/PII once Phase 2 exists (currently none collected).
  - Agent harness records and host credentials accessible to local CLI tools.

## 2. Threat Model (current static-site scope)

| Threat | Trust boundary | Current mitigation (verified in source) | Residual risk |
| --- | --- | --- | --- |
| Direct public access to S3 bucket / bypass CDN | Internet → S3 | Bucket blocks all public access; CloudFront OAI granted read; websiteIndexDocument configured | Low; not verified against deployed stack |
| Plaintext transport / weak TLS | User browser → CloudFront | `REDIRECT_TO_HTTPS`, TLS_V1_2_2021 minimum | Low |
| Clickjacking / MIME sniffing / referrer leakage | Browser | Response headers policy: frameOptions DENY, contentTypeOptions, strictOriginWhenCrossOrigin, HSTS; XSS-Protection legacy header | Low–Medium (CSP missing) |
| XSS via user input | Player input → DOM | React text rendering; no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function` found in `src/` | Low for current code; depends on React escaping |
| Credential leak via client bundle/repo | Repo → public | `.gitignore` excludes `.env*` and `.aws-sam`; no secrets found in app source; env vars for future are `VITE_*` (public by design) | Medium for CI: long-lived AWS keys stored as repo secrets |
| Compromised PR / supply chain | Contributor → CI/deps | GitHub Actions use pinned major actions (`@v4`); `npm ci` lockfile; lint/build only | Medium: no dependency audit, no SAST, actions not SHA-pinned |
| Unauthorized production deployment | Push → main | Workflow deploys on push to `main`/`production`; `deploy-cdk` on `[deploy-infra]` commit message | Medium: any actor able to push to main can deploy; review branch protection/environments |
| User game state tampering | Client only | Client-side game has no server trust boundary; no persistence | Negligible currently |
| Harness agent executing risky commands | Agent → host/AWS | `.opencode/agents/*` permission rules (secret reads ask, push/publish/deploy ask or deny for QA, external dirs ask, subagent restrictions); approval policy in protocol | Medium: shell allow rule is broad; novel/dynamic commands may evade patterns; no OS-level sandbox |

## 3. Controls Assessment

| Control | Applicable? | Status / evidence |
| --- | --- | --- |
| Authentication | Not applicable (current Phase 1) | No accounts or backend. Relevant for Phase 2 (REQ-030). |
| Authorisation | Not applicable (current) | Static public content only. |
| Least privilege | Applicable | Subagents configured least-privilege file/shell rules; QA read-only. AWS/GitHub least privilege not verifiable from repo. |
| Input validation | Applicable | Client-only; Sudoku cell input handled in React components. Input bounds/keyboard validation not independently tested; no server. |
| Output handling | Applicable | React text rendering; no dangerous HTML APIs found in grep. CSP missing — conflict with docs (F-01). |
| Data confidentiality | Applicable | No PII collected; `.env` files ignored and secret reads gated in harness. CI keys are long-lived (F-03). |
| Data integrity | Applicable | S3 versioning and RETAIN policy; initial grid snapshot/undo logic in app. |
| Secrets management | Applicable | GitHub repository secrets referenced by workflow; no secrets committed. Long-lived access keys (F-03). |
| Secure configuration | Applicable | S3 block public access, OAI, TLS 1.2, security headers; CSP absent (F-01); CORS allows `*` origins (F-02). |
| API security | Not applicable (no API) | Phase 2 requirement. |
| Dependency security | Applicable | `npm ci` from lockfile in CI; no `npm audit`/Dependabot evidence; local deps not installed. |
| Secure logging | Applicable | No logging in app; CI echo only URL secret. Harness must not log secrets. |
| Safe failure behaviour | Applicable | Client alerts for invalid/conflicting solutions; no auth flow. |
| Threat modelling | Applicable | This baseline; full model required per material feature (esp. Phase 2/3). |
| Security testing | Applicable | No automated tests/security scans exist; only source inspection to date. |

## 4. Findings

| ID | Severity | Finding | Evidence | Recommendation |
| --- | --- | --- | --- | --- |
| F-01 | Medium | Docs claim CSP header, but CDK `ResponseHeadersPolicy` defines no `Content-Security-Policy`. | `README.md`/`PROJECT_SUMMARY.md` vs `cdk/lib/sudoku-genai-stack.ts` (securityHeadersBehavior has no contentSecurityPolicy). | Add a restrictive CSP to the response headers policy (note S3/React/Vite inline style constraints), align docs; requires approved change. |
| F-02 | Low | S3 bucket CORS `allowedOrigins: ['*']` and `allowedHeaders: ['*']`. Bucket is private via OAI, limiting exposure, but CORS is broader than needed. | `cdk/lib/sudoku-genai-stack.ts` lines 31–37. | Restrict to the deployed site origin if browser access to S3 is unnecessary (likely unnecessary with CloudFront-only delivery). |
| F-03 | Medium | GitHub Actions deployment uses long-lived IAM access keys stored as repository secrets rather than short-lived OIDC role assumption. | `.github/workflows/deploy.yml` configure-aws-credentials with access key/secret. | Prefer GitHub OIDC with a scoped deploy role + branch/environment protection. Requires approval/coordination. |
| F-04 | Medium | Deployment runs automatically on any push to `main`/`production`; CDK deploy triggered by commit-message substring `[deploy-infra]` with `--require-approval never`. Repository branch/environment protections not visible here. | `.github/workflows/deploy.yml` conditions and CDK deploy step. | Verify branch protection, required reviews, GitHub environments/manual approval for deploy jobs. Harness agents must not trigger deploys without explicit user approval. |
| F-05 | Low | `X-XSS-Protection` response header is obsolete (legacy auditor). | CDK `xssProtection` block. | Consider removing; rely on CSP. |
| F-06 | Low | No automated tests, dependency audit or SAST in CI; `npm run verify` is only a setup checklist. | package.json, workflow. | Add tests and dependency/static checks when approved; at minimum keep lockfile and CI lint/build gate. |
| F-07 | Low | `openssl`/`Math.random` used for puzzle generation (non-security randomness). | `src/sudokuGenerator.ts` line ~50. | Acceptable for gameplay (not cryptographic); no action needed. |
| F-08 | Info | Harness tool-level permissions are best-effort pattern matching on raw shell text; compound commands, scripts, or arbitrary `node`/`npm run` subcommands can reach external systems if the model ignores policy. | `.opencode/agents/*.md`, OpenCode shell scanner documented as best-effort. | Rely on explicit user approval policy plus permission prompts; do not claim hard sandbox; keep AWS credentials out of agent environment; use OIDC/scoped roles. |

## 5. Residual Risks & Required Actions

- **Open, not fixed during harness setup:** F-01 to F-06 are product/infra
  findings; fixing them requires separate scoped tasks with user approval.
  **T-008 status (design stage, not implemented):** F-01/F-02 and F-05 are
  planned to be addressed by T-020 (CSP/headers, S3 CORS, caching review),
  F-03/F-04 by T-020 plus T-015 deployment controls (OIDC roles, protected
  environments/manual approval), and F-06 by T-010/T-021. None is fixed yet.
  **F-01/CSP is a release prerequisite:** authentication must not go live
  before a restrictive CSP is implemented and verified.
- **Harness residual risk:** approval-sensitive operations are prompt-driven
  with pattern-based ask/deny rules as a safety net. External directory access
  prompts; QA is hard-denied push/publish/deploy/destructive shell commands.
- **Unverified:** GitHub branch protection and AWS IAM policy scope; dependency
  vulnerabilities (no audit executed); deployed resource configuration.
- **Phase 2/3 gate:** Any auth, payments, backend or AI feature requires an
  updated threat model covering PII, token handling, payment data and API
  authorisation before implementation. T-008 §6 below provides the
  design-stage threat model for the directed Google-auth/persistence scope;
  payments and AI remain out of scope and require separate review.
  **T-025 update:** §6's Option A (AWS) design was rejected; active security
  design is §7 (Vercel + Supabase). F-01/CSP remains a release prerequisite;
  T-008 F-09–F-20 are mapped to §7.4 findings F-21–F-35. Nothing in §7 is
  implemented or verified.

## 6. Expanded-Scope Threat Model and Security Review (T-008 design stage)

> **T-025 NOTICE — SUPERSEDED / HISTORY.** This T-008 section models the
> **rejected Option A** stack (Cognito, API Gateway, Lambda, DynamoDB, AWS
> Secrets Manager, CDK, CloudFront/S3). The user rejected AWS as too expensive
> (T-024); these controls/findings must not be implemented or cited as the
> active design. Keep for history and general security themes. The **active**
> threat model, controls, findings and pre-release verification checklist for
> the recommended Vercel + Supabase stack are in **§7**.

**Status:** DESIGN STAGE — NOT IMPLEMENTED. This review covers the proposed
Option A architecture (Cognito + Google OIDC, API Gateway HTTP API + JWT
authorizer, Lambda, DynamoDB, existing CloudFront/S3, GitHub Actions) and grid
expansion controls described in `docs/harness/TECHNICAL_SPEC.md` sections 6–9
and 14. Requirements readiness is `BLOCKED` on Q9–Q24; all recommended answers
are assumptions, not approvals. Nothing in this section is verified against
implemented code or a deployed stack unless explicitly stated.

### 6.1 Assets and trust boundaries

| Asset | Why protected | Trust boundary / location |
| --- | --- | --- |
| User identity and PII (Google `sub`, email, optional display name) | Account ownership, privacy, account deletion rights | Browser ↔ Cognito/Google ↔ Lambda/DynamoDB; minimal PII only (no avatar, Google password, payment data) |
| Auth tokens and OAuth authorization codes | Bearer credentials grant API access | Browser memory; OIDC redirect/Cognito token endpoint; never persisted in browser storage, URLs or logs; API Gateway Authorization header |
| Saved sessions, completed-game summaries, progress aggregates | User gameplay data; integrity and confidentiality | Browser local draft/cache ↔ API Gateway ↔ Lambda ↔ DynamoDB |
| Google OAuth client secret, Cognito config | Enables federated sign-in; leakage risks account impersonation | Google Cloud/AWS Secrets Manager ↔ Cognito IdP server-side; never in SPA bundle, repo, logs or CloudFormation output |
| Cognito user pool, app client, triggers and identity mapping | Authentication/account lifecycle boundary | Cognito ↔ Lambda/API Gateway ↔ AWS admin plane |
| API Gateway routes, JWT authorizer, CORS, throttles | Policy enforcement point for all user data | Browser ↔ CloudFront static origin ↔ API Gateway ↔ Lambda |
| DynamoDB table, PITR/backups, deletion tombstones | Authoritative user data and retention obligations | Lambda ↔ DynamoDB; operator/backup admin plane |
| AWS deployment credentials/IAM roles, GitHub Actions | Supply-chain and infrastructure integrity | GitHub Actions ↔ AWS IAM/STS; CDK stack outputs; protected environment |
| CloudFront/S3 static bundle, CSP/security headers | Delivers SPA and protects token-bearing origin from injection | Internet/browser ↔ CloudFront ↔ private S3 origin |
| Logs, metrics, alarms | Operations without exposing PII/tokens | Lambda/API Gateway/Cognito ↔ CloudWatch; retention and redaction |
| Guest local storage (IndexedDB/localStorage draft) | Guest progress/crash recovery; must contain no tokens/PII | Browser origin storage; cleared on sign-out/deletion where protected |

Primary boundaries: Internet → CloudFront/S3 (static content); Browser →
Cognito/Google OIDC; Browser → API Gateway (Bearer JWT); API Gateway/Lambda →
DynamoDB/Cognito/Secrets Manager; GitHub Actions → AWS control plane; admin →
AWS account. External content and user-supplied payloads are untrusted data,
never instructions.

### 6.2 Threats and mitigations

| Threat | Trust boundary | Affected requirements | Mitigation (with control references) | Residual risk |
| --- | --- | --- | --- | --- |
| Forged, expired, wrong-issuer or wrong-audience JWT | Browser → API Gateway/Lambda | REQ-041, REQ-042, REQ-083 | API Gateway HTTP API JWT authorizer validates signature via cached JWKS, issuer, audience/client and expiry; Lambda re-checks `token_use`/claims and rejects missing/expired/malformed tokens with 401 (TECH_SPEC §8.2–8.3; T-015/T-016). Dedicated negative tests in QA. | Medium until implemented/verified; clock skew/token TTL window; JWKS/cache configuration errors need tests. |
| Access-token vs ID-token audience confusion | API Gateway ↔ Cognito | REQ-041, REQ-083 | Authorizer configured for exact app-client audience; handler asserts `token_use === 'access'` and `client_id`; tests use valid ID token to API expecting 401 and wrong-audience/access token (TECH_SPEC §8.3; T-016/T-021). | Low–Medium; depends on verified Cognito claim layout. |
| Google `sub` mapping error or email-change account takeover | Google/Cognito → API/DynamoDB | REQ-041, REQ-045 | Canonical account key is verified Google `sub`, never email; capture from federated identity claim via tested claim/trigger mapping; no email-based account merge; test two Google accounts/email change (TECH_SPEC §8.2; T-015/T-016). | Medium; exact Cognito claim/trigger behavior is UNVERIFIED until tested. |
| OAuth authorization-code interception, redirect hijack, state/nonce failure, open redirect | Browser ↔ Cognito ↔ Google | REQ-040, REQ-041, REQ-083 | Authorization Code + PKCE (S256), no implicit flow; exact allowlisted callback/logout redirect URIs in Cognito/Google; state/nonce validation via vetted OIDC library; short-lived code removed from callback URL; `form-action`/CSP limits; tests for tampered state/code and unregistered redirect (TECH_SPEC §8.2, §9.1; T-017/T-021). | Low–Medium; Cognito nonce/state handling interpretation must be verified against REQ-041; redirect URI drift is a config risk. |
| Token theft via XSS or third-party script | Untrusted content/dependency → browser origin | REQ-040, REQ-042, REQ-083, REQ-086 | Strict CSP (`script-src 'self'`, no third-party scripts, no `unsafe-eval`), React text rendering only, no `dangerouslySetInnerHTML`/`innerHTML`/`eval`, dependency review/pinning, minimal OIDC library, short access-token TTL (TECH_SPEC §8.2, §9.1; T-020/T-021). | Medium: XSS in trusted dependency, browser extension or compromised user endpoint cannot be fully eliminated by app design. |
| Token persistence in localStorage/IndexedDB/URL/logs/referrer violating REQ-083 | Browser storage, URL/referrer, logs | REQ-042, REQ-080, REQ-083 | Access token kept in memory only; refresh token not persisted (discarded; re-auth via Cognito/Google session); auth code short-lived and callback query cleaned via `history.replaceState`; `Referrer-Policy: strict-origin-when-cross-origin`; no tokens in logs; tests inspect browser storage, URLs, logs and referrer (TECH_SPEC §8.2, §8.7; T-017/T-021). | Medium: memory-only UX may require redirects on reload; XSS can read in-memory token before TTL. BFF alternative requires separate design/approval. |
| CSRF (bearer header now; future cookie/BFF) | Cross-site browser → API | REQ-082, REQ-083 | MVP uses explicit `Authorization: Bearer` header not automatically attached by cross-site requests; API CORS exact origins; no cookies. If BFF cookie session is later approved: HttpOnly/Secure/SameSite cookie plus CSRF token/origin checks and separate review (TECH_SPEC §8.2–8.3, §8.7). | Low for bearer MVP; future cookie change requires fresh threat model. |
| IDOR/cross-user access and enumeration | Authenticated user → API/DynamoDB | REQ-082, REQ-045, REQ-050, REQ-054 | Owner partition key derived solely from validated Google `sub`; path IDs never select another owner's partition; non-owned records return 404; list/progress queries scoped by owner; two-account matrix tests for GET/PUT/DELETE/complete/progress (TECH_SPEC §8.3–8.4; T-016/T-021). | Critical impact if defect; low-medium likelihood with design/tests, but authorization implementation must be verified. |
| Mass assignment/owner spoofing via request body | Browser input → Lambda | REQ-082, REQ-083, REQ-084 | Handlers ignore client-supplied owner/sub/status/counters; schema allowlist validates expected fields; owner/version/counts/`updatedAt` server-assigned; server-side completion/progress only; rejects unknown privileged fields or preserves only bounded known/unknown data (TECH_SPEC §8.3–8.4; T-016). | Low–Medium; schema drift risk if endpoints extend without review. |
| Injection, schema abuse and oversized payloads | Untrusted request body/local cache → Lambda/DynamoDB | REQ-084, REQ-088, REQ-089 | JSON-only API, 64 KB byte limit, strict grid/enum/range/array/string/UUID validation, bounded moves and item size < DynamoDB limit; no dynamic queries/HTML/SQL/eval; malformed persisted data rejected before hydration; 400/413/422 responses (TECH_SPEC §8.3–8.4; T-016/T-018). | Low; DynamoDB has no SQL injection surface, but parser/validation bugs remain possible. |
| XSS via saved session fields, display name or email | Stored data → UI DOM | REQ-080, REQ-086 | React escaping/text rendering for all user-controlled strings; CSP; never render HTML from session/display fields; accessible labels use text content; input validation/length limits; tests with script payloads in display name/session fields (TECH_SPEC §8.1, §9.1; T-016/T-019/T-021). | Low–Medium; dependent on React/CSP correctness and any future HTML feature. |
| Abuse/cost exhaustion or rate-limit bypass | Internet/authenticated user → API/Cognito | REQ-084, REQ-090 | API Gateway stage/route throttles, WAF rate-based rule (HTTP API support is UNVERIFIED), per-user TTL rate bucket, bounded payloads/caps (20/100), Lambda timeouts, CloudWatch alarms and AWS budget alerts, Cognito quotas; 429 tests and load test (TECH_SPEC §8.3, §8.7, §11; T-016/T-020/T-021). | Medium: distributed/multi-account abuse and WAF integration uncertainty; cost spike at scale requires budget monitoring/approval. |
| Race conditions, duplicate completion/replay/idempotency abuse | Concurrent clients → Lambda/DynamoDB | REQ-050, REQ-055, REQ-056, REQ-088 | Optimistic `version` + condition expressions, transactions for counters/limits/completion, required `Idempotency-Key`/client UUID, completed-status condition and idempotent retry response; conflict 409 without silent overwrite; double-submit/concurrent tests (TECH_SPEC §8.3–8.4; T-016/T-021). | Low–Medium; distributed retry edge cases need integration tests (mocked DynamoDB tests may miss real condition semantics). |
| Data corruption or partial writes | Lambda ↔ DynamoDB | REQ-059, REQ-088 | `TransactWriteItems` for multi-item invariants, schemaVersion/forward-compatible handling, atomic completion/counter updates, retry idempotency, PITR/backups and restore runbook; validation before write; tests for failed transactions (TECH_SPEC §8.4–8.5; T-016/T-021). | Low–Medium; backup restore is operator-dependent; partial client-local/cache states must reconcile. |
| Account deletion failure, incomplete cascade or backup residual | User → API/Cognito/DynamoDB/backups | REQ-081, REQ-043 | `DELETE /v1/me` authenticated/idempotent; profile `deleting` blocks access; Cognito disable/global sign-out/delete; bounded batch purge of all owner items; scheduled retries/cleanup; PITR/backup expiry per approved Q17 (35 days proposed) with deletion tombstone/audit + restore cleanup runbook (TECH_SPEC §8.5; T-016/T-021). | Medium: deleted data remains in immutable backups until expiry; access-token residual ≤ TTL; runbook must be tested. |
| Secret leak (Google client secret, IAM keys) via CDK template, CI or logs | Secrets Manager/CI → repo/template/logs | REQ-080, REQ-083 | Secret stored in AWS Secrets Manager and injected by server-side reference; verify synthesized template/artifacts contain no plaintext; no long-lived AWS keys—GitHub OIDC scoped roles (F-03/F-04); no echo of secrets; template/secret scans + rotation procedure (TECH_SPEC §8.2, §8.7, §9.2; T-015/T-020/T-021). | Medium: accidental secret placement/logging and unresolved baseline CI controls; dependent on approval/implementation. |
| Dependency or supply-chain compromise | Registry/dependency → build/browser/Lambda | REQ-020, REQ-025, REQ-083 | Lockfile + `npm ci`; pin actions to commit SHAs; least-privilege CI; review/minimize new dependencies (OIDC client, test stack, bundler); npm audit/Dependabot when approved; no third-party scripts; separate deploy roles (TECH_SPEC §9.2; T-010/T-020/T-021). | Medium: transitive dependency compromise/XSS cannot be ruled out; audit and review are detective, not preventive. |
| Malicious admin/insider or excessive operational privilege | Operator/CI → AWS resources/data | REQ-080, REQ-081, REQ-082 | Least-privilege Lambda IAM (table/user-pool actions only), scoped deploy roles, protected GitHub environments/manual approval, no agent deployments without approval, secret read gates, log/audit trails and backup access restriction (PROTOCOL §8–9; TECH_SPEC §8.7, §9.2; T-015/T-020). | Medium: AWS account/admin compromise remains high impact and is outside app-level controls; actual IAM/branch settings are UNVERIFIED. |
| Logging/PII leakage | Lambda/API/Cognito/CloudWatch | REQ-080, REQ-083 | Structured logs limited to requestId/route/status/latency; never log Authorization headers, OAuth codes, tokens, bodies, email/name/google sub in clear text; log retention limits; error envelope requestId only; log-capture tests in QA (TECH_SPEC §8.7, §11; T-016/T-021). | Low–Medium; accidental debug logging/third-party logging remains a code-review risk. |
| Availability/vendor outage (AWS, Cognito, Google, DynamoDB) | External providers → app | REQ-042, REQ-057, REQ-089 | Guest/local draft play works offline without auth; signed-in state cached locally and labelled unsynced with retry; short timeouts/graceful 5xx/401 handling; DynamoDB PITR/multi-AZ managed service; alarms; no data loss on failed save (TECH_SPEC §8.5–8.6; T-018/T-021). | Medium: cloud/Google outage blocks cloud sync/sign-in; no multi-region/auth failover in MVP; 99.9% target proposed/pending approval. |
| OAuth consent/phishing lookalike | User ↔ Google consent/Cognito domain | REQ-040, REQ-043 | Use official Google OAuth consent screen/branding and Cognito-managed login domain, exact verified redirect URIs, HTTPS/TLS, clear UI explaining sign-in is optional for cloud features; never ask for Google passwords in app; user education/privacy notice. | Low–Medium: external phishing sites and user confusion cannot be fully prevented; domain/branding verification pending approval. |
| Session fixation/hijacking | Browser ↔ Cognito session | REQ-040, REQ-042, REQ-083 | Managed OIDC redirect flow issues fresh session/authorization code; PKCE + state/nonce; no token in URL fragment/storage; logout clears app state and redirects to Cognito logout; short TTL/token revocation on compromised sessions; memory-only token profile (TECH_SPEC §8.2; T-017/T-021). | Low–Medium; shared-device browser session/Cognito cookie behavior must be verified and sign-out UX tested. |

### 6.3 Security controls assessment for expanded scope

| Control | Applicable? | Status / spec reference (design stage; not implemented) |
| --- | --- | --- |
| Authentication | Applicable | Planned: Cognito + Google OIDC, Authorization Code + PKCE, exact redirects, JWT validation; UNVERIFIED until T-015/T-016/T-017/T-021 (TECH_SPEC §8.2–8.3). |
| Authorisation | Applicable | Planned server-side owner derivation from Google `sub`, 404 for non-owned records, admin actions scoped; UNVERIFIED until T-016/T-021 (TECH_SPEC §8.3–8.4). |
| Least privilege | Applicable | Partially applicable now (harness/CI); planned minimal Lambda roles, scoped CI OIDC roles, Secrets Manager access; F-03/F-04 open, T-015/T-020 (TECH_SPEC §8.7, §9.2). |
| Input validation | Applicable | Planned JSON schema/size/range/enum/UUID/move bounds, 64 KB limit, persisted draft validation, completion validation; T-016/T-018. |
| Output handling | Applicable | React text rendering, JSON-only API, safe error envelope, CSP/headers planned in F-01/T-020; CSP release prerequisite (TECH_SPEC §9.1). |
| Data confidentiality | Applicable | TLS via CloudFront/API Gateway, encryption at rest (S3 SSE-S3, DynamoDB default), minimal PII, no tokens in storage/URLs/logs, secret isolation; local browser cache remains endpoint-exposed (TECH_SPEC §8.2, §8.5–8.7). |
| Data integrity | Applicable | Optimistic versions/conditional writes, transactions, idempotency, schema versioning, PITR/backups, conflict handling; UNVERIFIED until T-016/T-021. |
| Secrets management | Applicable | Planned Secrets Manager reference for Google client secret; no secrets in bundle/repo/logs; GitHub long-lived keys replacement open (F-03), T-015/T-020. |
| Secure configuration | Applicable | Existing TLS/private S3/OAI/security headers; CSP missing (F-01), S3 CORS `*` (F-02), auto-deploy/long-lived keys (F-03/F-04), cache header fix; T-020. |
| API security | Applicable | Planned HTTP API JWT authorizer, exact CORS, throttles/WAF (UNVERIFIED HTTP API support), rate limits, safe errors; T-015/T-016/T-020. |
| Dependency security | Applicable | Lockfile + CI `npm ci`; no audit/SAST currently (F-06); planned Q5 test stack, OIDC client review, pinned actions, audit/Dependabot; T-010/T-020/T-021. |
| Secure logging | Applicable | Current app has no logging; CI only echoes URL secret. Planned sanitized structured logs, retention, no PII/tokens, log tests; UNVERIFIED until T-016/T-021. |
| Safe failure behaviour | Applicable | Guest/local play offline, unsynced labels/retry, 401 re-auth preserves draft, 409 conflict surfaced, recoverable generation failure, graceful 5xx; UNVERIFIED until T-012/T-018/T-021. |
| Threat modelling | Applicable | Baseline §1–5 plus this T-008 design-stage review; must be re-verified after implementation and before any payments/AI/chat scope. |
| Security testing | Applicable | No automated tests currently (F-06); planned QA tests in §6.6 and `QA_REPORT.md`; UNVERIFIED until T-010/T-021. |

### 6.4 Findings

Baseline findings F-01–F-08 above remain intact/open unless noted. New
design-stage findings:

| ID | Severity | Finding | Evidence / spec reference | Requirement IDs | Required action / task |
| --- | --- | --- | --- | --- | --- |
| F-09 | High | No authentication, authorization or server-side ownership enforcement exists; exposing persistence APIs without it would permit unauthorized access/IDOR. | Baseline `src/` has no auth/fetch/backend; TECH_SPEC §8.3–8.4 design only. | REQ-040–045, 080, 082, 083, 088 | Implement T-015/T-016/T-017; verify with 401/404 two-account tests in T-021 before any deploy. Not yet implemented. |
| F-10 | High | CSP (F-01) is absent while auth adds a token-bearing SPA; without CSP, token theft via XSS/third-party script risk is higher. | CDK `ResponseHeadersPolicy` lines 53–89 has no CSP; TECH_SPEC §9.1. | REQ-021, 083 | T-020 add restrictive CSP/security headers and test; **release prerequisite before authentication goes live**; T-021 verify headers. |
| F-11 | Medium | Baseline CI long-lived AWS keys and auto-deploy (F-03/F-04) now protect a larger backend/DynamoDB/Cognito blast radius. | `.github/workflows/deploy.yml:39–66,84–115`; SECURITY_REVIEW §2. | REQ-025, 080, 083 | T-020/T-015 migrate to GitHub OIDC scoped roles, protected environments/manual approval, remove automatic infra deploy unless explicitly accepted; T-021 review. |
| F-12 | Medium | SPA token-storage/UX choice (memory-only, no persisted refresh token) may force redirects on reload and conflicts with common SDK default persistence (localStorage/IndexedDB or Supabase/Firebase defaults). | REQ-083/§8 prohibited data; TECH_SPEC §6.2, §8.2. | REQ-042, 083 | T-017/T-021 inspect browser storage/URL/logs; if persistent login is required, design BFF HttpOnly cookies and re-review. Cognito tier/flow details UNVERIFIED. |
| F-13 | Medium | Google `sub` keying and Cognito OIDC validation (including nonce/state and access/ID token claim shape) are assumed, not verified; email-based linking would risk account takeover. | TECH_SPEC §8.2; baseline has no auth code. | REQ-041, 045 | T-015/T-016 prototype and test mapping from verified identity claim to `USER#<googleSub>`; test email change and token-audience confusion in T-021. UNVERIFIED until then. |
| F-14 | Medium | Google OAuth client secret and backend IAM/deploy secret handling could leak via CDK template/CI/logs if not implemented via Secrets Manager references and redaction. | TECH_SPEC §8.2, §8.7, §9.2; no Google secret exists yet. | REQ-080, 083 | T-015/T-020 implement Secrets Manager reference/scoped IAM; T-021 run secret/template/log scans and verify no plaintext. |
| F-15 | Medium | Account deletion/retention/backup residual controls (immediate revocation, bounded cascade, PITR 35-day cleanup/runbook, inactive cleanup) are planned but unverified; access tokens remain valid until TTL. | TECH_SPEC §8.5; Q17 assumptions; no implementation. | REQ-042, 081, 080 | T-016 implement deletion/retention; T-021 test cascade/idempotency/revocation/restore runbook; user approval of Q17 periods. Backup residual cannot be fully eliminated. |
| F-16 | Medium | Abuse/cost controls (WAF support for HTTP API, per-user rate bucket, budget alarms, Cognito cost jump >10k MAU) are design assumptions; vendor/rate details UNVERIFIED. | TECH_SPEC §5.4, §8.3, §8.7; prices/feature caveats. | REQ-084, 090 | T-016/T-020 implement throttles/rate limits/alarms and verify WAF integration; T-021 load/429 tests; orchestrator approval of cost budget/tier. |
| F-17 | Medium | No automated tests/security scans exist, so auth/IDOR/CSP/retention/performance criteria cannot yet be evidenced; test framework Q5 unapproved. | package.json/workflow; F-06; TECH_SPEC §11. | REQ-020, 084, 086, 090 | T-010 establish approved test stack; T-021 execute/record evidence in QA_REPORT.md; no PASS without evidence. |
| F-18 | Low | Razor-thin inline-style compatibility with strict CSP (`SudokuGrid.tsx:49–55`) and existing long-cache `index.html` deployment may break or delay auth/CSP rollout. | TECH_SPEC §5.1, §9.1; `.github/workflows/deploy.yml:68–70`. | REQ-021, 085 | T-020 replace inline CSS-variable style with classes or verify CSP browser behavior; fix cache-control split; T-021 header/browser checks. |
| F-19 | Info | 12×12 (REQ-061), creative variants (REQ-070–079), payments and AI remain unapproved/proposed; adding them later requires new requirements, architecture and threat model. | REQUIREMENTS §4, §6.4, §13; TECH_SPEC §14.1. | REQ-061, 070–079 | No implementation tasks; defer until explicit user selection and new review. |
| F-20 | Info | Pricing and tier features (Cognito Lite vs Essentials refresh-token rotation/managed login, S3 unit rates, Firestore overage, Google OAuth verification costs, CloudFront/WAF) include UNVERIFIED planning inputs. | TECH_SPEC §5.4–5.5; access date 2026-12-19. | Cost/architecture decision (no direct REQ) | Verify vendor pricing/features before commitment; record approved budget/tier; re-evaluate Option B/C if cost at scale matters. |

### 6.5 Residual risks

Accepted pending explicit approval or not eliminable by design:

- **35-day backup window:** DynamoDB PITR/backups cannot selectively purge
  one user's deleted data before expiry; requires disclosure, Q17 approval and
  a restore cleanup runbook (F-15).
- **Browser/endpoint compromise:** malware, malicious extensions, shared-device
  session misuse or memory/XSS compromise can expose tokens/user data despite
  memory-only storage, CSP and short TTLs.
- **Memory-only token UX:** reload/expiry causes a redirect through
  Cognito/Google; if persistent login is demanded, a separately reviewed BFF
  with HttpOnly cookies is required (F-12).
- **Cognito cost at scale:** cost rises above 10,000 social MAU (~$495 Lite /
  ~$1,350 Essentials at 100k under model P); budget alerts/tier approval
  required; alternative platforms have their own vendor/security trade-offs.
- **Vendor availability:** AWS/API Gateway/Lambda/DynamoDB/Cognito/Google
  outages block cloud sync/sign-in; guest/local play and retry mitigate but no
  multi-region failover is designed for MVP.
- **Trusted dependency XSS:** a compromised OIDC/test/Lambda dependency or
  transitive package cannot be fully eliminated by CSP/review; audit and
  pinning are required.
- **Admin account compromise:** AWS/GitHub/Google Cloud account or
  operator-role compromise can access data/control plane beyond app-level
  controls; least privilege, protected environments and account security
  (MFA, monitoring) are assumptions not verifiable from this repository.
- **Unverified design assumptions:** Cognito feature/tier details, Google-sub
  claim capture, WAF HTTP API support, exact pricing/free-tier eligibility,
  and API Gateway/Cognito claim behavior remain UNVERIFIED until implementation
  prototypes and tests (F-13, F-16, F-20).

### 6.6 Required security verification before release

Mapped to `TECHNICAL_SPEC.md` §10/§11 and recorded with actual commands,
tool versions and results in `docs/harness/QA_REPORT.md`; no item may be
reported PASS without evidence:

1. **Authentication/authorisation tests (T-016/T-021):** missing/invalid/
   expired/wrong-issuer/wrong-audience/ID-vs-access token → 401; valid Google
   sign-in creates/maps one account by `sub`; email change keeps same account;
   two-account IDOR matrix for sessions/progress/complete/delete → 404; owner
   spoofing/mass-assignment fields ignored.
2. **Token-storage/URL/log inspection (T-017/T-021):** browser storage
   (localStorage/sessionStorage/IndexedDB/cookies), URLs, referrer, console,
   CDP/network traces and CloudWatch captured logs contain no access/refresh
   tokens, authorization codes, Google client secret or PII; sign-out/deletion
   clears tokens and protected caches.
3. **CSP/CORS/headers (T-020/T-021):** production build/CloudFront response
   includes restrictive CSP (exact API/Cognito origins, no `unsafe-eval`/
   wildcard), HSTS, frame denial, content-type options, referrer policy;
   API CORS allows only exact approved origins and rejects others; no inline
   script/style violations in browser; cache-control split verified.
   **CSP must be verified before auth is enabled.**
4. **Secret/template/log scan (T-015/T-020/T-021):** repo, build artifact,
   `cdk synth` template/CloudFormation output and CI logs contain no Google
   client secret or AWS keys; Secrets Manager reference and scoped IAM
   assertions pass; `npm audit`/dependency review recorded and triaged.
5. **Deletion/retention/restore runbook (T-016/T-021):** account deletion
   immediately blocks data access, is idempotent, cascades all owner items,
   revokes Cognito sessions/refresh tokens; inactive cleanup removes only
   expired accounts; restore-from-backup runbook reapplies deletions and is
   dry-run/recorded; retention periods match approved Q17.
6. **Rate/abuse/load/performance (T-016/T-020/T-021):** per-user/IP rate limit
   returns 429 without bypass; payload/size/cap tests pass; agreed concurrent
   load test shows no error-rate increase and p95 API latency within approved
   target; 16×16 generation p95/long-task and resume/list ≤2 s evidence
   recorded; budget/alarms configured.
7. **Dependency/supply-chain controls (T-010/T-020/T-021):** CI uses lockfile
   `npm ci`, SHA-pinned actions, least-privilege OIDC deploy roles and
   protected environment/manual approval; dependency changes reviewed/audited.
8. **Manual threat-model checklist sign-off (T-021/T-022):** QA/architect
   walk through this §6 table, confirm every applicable mitigation is
   implemented/evidenced or explicitly risk-accepted by the user/orchestrator,
   record open findings/defects in `QA_REPORT.md`, and re-verify before any
   production deployment or future payments/AI/variants scope.

---

## 7. T-025 Active Threat Model and Security Review — Non-AWS Stack (Vercel + Supabase, BFF recommended)

**Status:** DESIGN STAGE — NOT IMPLEMENTED, NOT VERIFIED. **T-040 notice:**
§7.1–§7.6 are retained as the T-025 Option B baseline/history; **§7.7 is the
active approved Option C (Render FastAPI + Supabase) threat model and security
review and governs where it conflicts** (T-040, D-022/T-039). This section
supersedes §6 for the active design. It covers the recommended **Option B**:
Vercel static SPA + same-origin Node Functions BFF over **Supabase Auth**
(Google OAuth only) and **Supabase Postgres/RLS**, with backups, CI hardening
and guest-draft migration, as specified in `TECHNICAL_SPEC.md` §16. Options C
(Render FastAPI + Supabase) and D (Cloudflare + Supabase/D1) share most
threats; differences are noted where material. The token/session model
(recommended BFF opaque HttpOnly cookie, pending user item 4), CSP (F-01,
pending) and backup/retention decision (pending) are not approved; platform,
plans, accounts and dependencies are not approved. No credentials, accounts or
production data are recorded here. Evidence for any PASS must be recorded in
`docs/harness/QA_REPORT.md`; absence of evidence means not passed.

### 7.1 Assets and trust boundaries

| Asset | Why protected | Trust boundary / location |
| --- | --- | --- |
| User identity and PII: Google `sub`, Supabase `auth.users.id`, email, optional display name | Account ownership, privacy, deletion rights | Browser ↔ BFF ↔ Supabase Auth/Postgres ↔ Google; minimal PII (Q22: no avatar, no Google password, no payment data) |
| Google OAuth authorization codes, Supabase session access/refresh tokens, BFF opaque session cookie | Credentials granting account access | Google/Supabase server-side ↔ BFF; browser holds only opaque HttpOnly cookie; tokens never in browser storage/JS/URLs/logs; access JWT ~1 h, refresh single-use with reuse detection |
| BFF session table (`app_private.bff_sessions`): hashed session IDs, encrypted refresh tokens, expiry/revocation | Server-side session authority and immediate revocation | BFF ↔ Supabase Postgres; restricted to server/service role; encryption key in Vercel server env |
| Supabase secret key (`sb_secret_...`, **bypasses RLS**), Supabase publishable key, session-encryption key, Google OAuth client secret | Direct data/auth administrative access; leakage enables account/data compromise | Vercel server environment (secret key, encryption key) and Supabase Auth provider settings (Google secret); never client/repo/logs/previews; publishable key not needed in browser under BFF |
| Saved sessions, completed-game summaries, progress aggregates (gameplay data) | User data integrity/confidentiality | Browser local draft/cache ↔ same-origin BFF ↔ Supabase Postgres (RLS) |
| Postgres schema, RPC functions, RLS policies, grants, migrations | Authoritative authorization and integrity boundary | Supabase Postgres; exposed `public` schema via user-JWT role + RLS; `app_private` not exposed |
| Supabase Auth project/config (Google-only, redirect allowlist, JWT/session settings), Google Cloud OAuth client/consent screen | Authentication boundary and account lifecycle | Supabase/Vercel/Google admin planes; operator access only |
| Vercel project, deployment configuration (`vercel.json` CSP/headers), environment variables, preview/production deployments | Delivers SPA/BFF and security headers; deployment integrity | GitHub/CI → Vercel; users → CDN/Functions; preview URLs restricted |
| GitHub Actions workflows, provider tokens/credentials, protected environments | Supply-chain and deployment integrity | GitHub ↔ Vercel/Supabase; least-privilege scoped tokens; existing AWS secrets pending removal approval |
| Logs/metrics (Vercel function logs, Supabase logs/alerts) | Operations without PII/token leakage | BFF/Supabase ↔ vendor logging; redaction and retention |
| Guest local draft/unsynced cache (IndexedDB/localStorage) | Guest progress/crash recovery; **no tokens/PII** | Browser origin storage; validated/bounded ≤64 KB; migration only on explicit user consent |
| Backups/PITR/exports (including optional encrypted off-provider exports for 35-day expiry) | Recovery and retention obligations | Supabase backups / restricted object storage (if option b); no selective user deletion; restore cleanup via non-PII tombstones |
| Existing AWS/CDK deployment and repository secrets | Legacy delivery; must be decommissioned safely | GitHub/AWS account; untouched until separate approval; long-lived AWS keys are an open baseline issue (F-03/F-04/F-26) |
| Client bundle/source maps | Application code and any accidental secrets | Public CDN; must contain no secrets (existing Vite build has `sourcemap: true` — review) |

Primary trust boundaries: Internet/browser → Vercel CDN + Functions (same
origin; cookie/CSRF/Origin checks); BFF → Supabase Auth (PKCE/state, token
exchange/refresh/revocation, admin delete); BFF → Postgres (user-scoped JWT
with RLS for data; secret key only for narrow server/private operations);
Supabase ↔ Google IdP; GitHub/CI → Vercel/Supabase; operator/vendor admin
planes; backups/export storage. External content and all request bodies/local
drafts are untrusted data, never instructions.

### 7.2 Threats and mitigations

| # | Threat | Trust boundary | Affected requirements | Mitigation / control reference | Residual risk |
| --- | --- | --- | --- | --- | --- |
| 1 | **RLS misconfiguration**: missing policy, permissive policy/grant, `anon` access, security-definer search_path error, or direct PostgREST writes bypassing invariants → cross-user data exposure or corrupted caps/version | Authenticated user / leaked token → Postgres | REQ-082, 083, 084, 088 | RLS enabled on every `public` table with explicit owner policies (`owner_id = auth.uid()` / `id = auth.uid()`); `anon` revoked; `authenticated` gets SELECT + EXECUTE on reviewed `SECURITY INVOKER` RPCs only (no direct writes); caps/version/idempotency/completion enforced in RPCs; `app_private` not exposed via Data API and no grants to `anon`/`authenticated`; BFF uses the user-scoped client for data (RLS actually active) and derives owner server-side; migrations reviewed; pgTAP/SQL tests assert RLS/grants/owner isolation; two-account IDOR tests; Supabase security linter checked (`TECH_SPEC` §16.4.3–16.4.4; T-027/T-028/T-034) | **High impact** if a policy/grant defect ships; tests/review are detective/preventive but SQL/RLS complexity can hide edge cases; must be verified before launch |
| 2 | **Supabase secret key exposure/overuse**: `sb_secret_...` bypasses RLS; leakage via `VITE_*`, client import, repo, logs, CI, preview env or over-broad server code → full data/auth compromise | Server env/code → bundle/logs/attacker | REQ-080, 083 | Secret key server-only in Vercel env, never `VITE_*` or client code; separate preview/prod projects or scoped envs; not logged/echoed; used only for narrow admin/private operations (auth user deletion, `bff_sessions`, rate limits, tombstones), never normal user-data reads/writes; bundle/repo/log scans; key rotation/documentation; new key system (legacy `anon`/`service_role` deprecated early 2027) (`TECH_SPEC` §16.4.2/16.4.4; T-027/T-033/T-034) | Medium: any server/BFF RCE or env misconfiguration could still expose the key; cloud admin compromise out of app control |
| 3 | **OAuth flow attacks**: state/nonce/PKCE missing or bypassed, authorization-code interception/replay, open redirect/redirect-URI mismatch, login CSRF/mix-up, preview URL used as redirect | Browser ↔ Supabase Auth ↔ Google | REQ-040, 041, 042, 083 | Supabase-hosted Google OAuth with Authorization Code + PKCE; BFF stores state/PKCE verifier in short-lived HttpOnly cookie and validates single-use code server-side; exact redirect URL allowlist in Google/Supabase (prod/staging origins; localhost dev only if approved; no wildcards); preview deployments not allowed as OAuth redirects; clean callback redirect (no tokens/codes in app URL); Google ID-token validation by Supabase to be verified during tests; negative tests (tampered/reused/expired state/code, unregistered redirect) (`TECH_SPEC` §16.4.2; T-027/T-028/T-034) | Low–Medium: vendor OAuth behavior/config must be verified; redirect allowlist drift is a config risk |
| 4 | **Identity linking / `sub` mismatch / email-change account takeover**: keying by email, automatic linking of separate accounts, misreading `identities.provider_id` | Google/Supabase → BFF/Postgres | REQ-041, 045 | Owner key = Supabase `auth.users.id`; verified Google `sub` stored uniquely in `profiles.google_sub` and read server-side from the Google identity; email/name display only; only Google provider enabled (no email/password/other IdP); disable/verify Supabase automatic identity-linking so distinct Google accounts never merge; mismatch rejects and alerts; tests for same account across devices, email change, two distinct Google accounts, repeated sign-in (`TECH_SPEC` §16.4.2; T-027/T-028/T-034) | Medium: exact Supabase identity fields/linking settings are **UNVERIFIED** until prototype/tests |
| 5 | **Session cookie theft/hijacking/session fixation**: stolen cookie used from another device, fixed session ID accepted after login | Browser/network/attacker ↔ BFF | REQ-040, 042, 083 | Opaque ≥256-bit random session ID; only hash stored (`bff_sessions`); new session ID on every sign-in (never adopt pre-existing ID); cookie `HttpOnly; Secure; SameSite=Lax; Path=/` (`__Host-` prefix where feasible); idle (proposed 14 d) + absolute (proposed 30 d) expiry; `last_seen` throttled; refresh tokens single-use with reuse detection; refresh failure revokes session; sign-out/deletion deletes session row for immediate revocation; sec-fix/HTTPS/HSTS; tokens never exposed to JS (`TECH_SPEC` §16.4.2/16.4.3; T-028/T-029/T-034) | Low–Medium: endpoint/browser compromise or XSS can still act through the cookie; shared-device use until sign-out/expiry |
| 6 | **CSRF / cross-site requests** on cookie-authenticated BFF endpoints | Cross-site page → browser → BFF | REQ-082, 083, 084 | SameSite=Lax cookie; exact `Origin` match required on all mutations; custom `X-CSRF-Token` header matching per-session in-memory token (returned by `GET /api/auth/session`); JSON-only, no state-changing GET; same-origin only (no permissive CORS); 403 `CSRF_FAILED`; tests with missing/mismatched Origin/token (`TECH_SPEC` §16.4.3; T-028/T-034) | Low: requires implementation to consistently apply middleware to every mutation route |
| 7 | **XSS → session abuse/token theft** (stored fields, saved-session data, error messages, dependency compromise) | Untrusted data/dependency → browser DOM | REQ-080, 086, 083 | React text rendering only (no `dangerouslySetInnerHTML`/`innerHTML`/`eval`); all user/session strings validated/length-limited; strict CSP via `vercel.json` (`script-src 'self'`, `style-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, no `unsafe-eval`/`unsafe-inline`), HSTS/nosniff/referrer policy; avoid inline grid styles for CSP; cookie HttpOnly prevents JS token reading but CSP must still prevent same-origin actions; dependency review; tests/axe/CSP browser checks (`TECH_SPEC` §16.4.8, §16.5; F-22; T-033/T-034) | Medium: trusted dependency or browser-extension XSS, or an injection bug, can still perform actions as the user; CSP is a prerequisite before auth goes live |
| 8 | **Forged/expired/wrong-audience JWT / token confusion**: server-side Supabase access token misuse, expired/replayed refresh token, accepting client-supplied auth claims | BFF ↔ Supabase Auth | REQ-041, 042, 083 | Tokens handled only server-side; Supabase issues/verifies JWTs (user-scoped PostgREST call validates signature/audience/expiry); BFF verifies its own opaque session, never trusts client auth headers/claims/`user_id`; refresh failure/reuse detection revokes; 401 `REAUTH_REQUIRED`; tests for expired/revoked session, wrong project/audience, replay (`TECH_SPEC` §16.4.2–16.4.3; T-028/T-034) | Low–Medium: depends on correct Supabase configuration and BFF session checks on every route |
| 9 | **IDOR / mass assignment / owner spoofing** | Authenticated user → BFF/Postgres | REQ-082, 045, 050, 054 | Owner derived solely from verified BFF session/Supabase user id; path/body `owner_id`, `user_id`, `version`, counters, statuses ignored/rejected; server assigns version/timestamps/counters; non-owned → 404; RLS second layer; two-account matrix for GET/PUT/DELETE/complete/progress/me/delete; schema allowlist (`TECH_SPEC` §16.4.3–16.4.4; T-028/T-034) | Critical impact if defect; reduced by dual enforcement and required tests |
| 10 | **Input validation, injection, oversized/malformed payloads**: malformed JSON/grid/moves/schemaVersion, SQL injection via RPC, JSONB abuse, local draft injection | Untrusted body/local cache → BFF/Postgres | REQ-084, 088, 089 | 64 KB byte cap (BFF + DB check), JSON-only, strict allowlist/type/range/size/UUID rules; dimensions N×N/values 0..N; bounded moves; schemaVersion allowlist; RPCs use parameters/static SQL (`SECURITY INVOKER`, pinned `search_path`, no dynamic SQL); validation of local drafts before hydration; 400/413/422 without stack traces; tests (`TECH_SPEC` §16.4.3–16.4.5; T-028/T-030/T-034) | Low–Medium: JSONB/SQL function logic still needs review and negative tests |
| 11 | **Race conditions / duplicate completion / replay / idempotency abuse** | Concurrent clients/retries → BFF/Postgres | REQ-050, 055, 056, 088 | Optimistic `expectedVersion` + conditional update; per-owner advisory lock in RPCs; unique `(owner_id, session_id)` in `completed_games`; `Idempotency-Key` table/unique constraints; completion transaction updates completed/progress atomically; repeated request returns existing result; 409 on conflict without silent overwrite; concurrent/double-submit tests (`TECH_SPEC` §16.4.3–16.4.4; T-028/T-034) | Low–Medium: distributed/network retry edges need integration tests against real Postgres |
| 12 | **Data corruption / partial writes / conflict overwrite** | BFF ↔ Postgres; client cache | REQ-059, 088 | SQL transactions/functions for multi-row invariants; atomic completion/counter updates; constraints/checks; schema versioning; 409 conflict surfaced; autosave keeps unsynced local copy until ack; never overwrite completed records silently; backups/PITR per decision; tests for failed transactions/conflict flows (`TECH_SPEC` §16.4.4–16.4.5; T-028/T-030/T-036/T-034) | Low–Medium; backup restore operator-dependent |
| 13 | **Account deletion failure / incomplete cascade / residual access** | User → BFF → Supabase Auth/Postgres | REQ-081, 042, 043 | `DELETE /api/v1/me` authenticated, CSRF-protected, idempotent, self-only; mark `profiles.status='deleting'` (blocks all reads/writes) and delete `bff_sessions` immediately; delete Supabase Auth user via admin API (cascade removes profiles/sessions/games/progress via FKs); non-PII tombstone; retries while status deleting; client clears cookie/caches and confirms; tests immediate block/cascade/retry/idempotency (`TECH_SPEC` §16.4.6; T-028/T-034) | Low–Medium: admin API failure handled by retry + profile block; backup copies persist until backup expiry (row 14) |
| 14 | **Backup retention/deletion conflict and restore leakage**: deleted user's data remains in immutable backups; restored backup resurrects deleted data; Free plan has no backups | Supabase backups/exports ↔ retention obligations | REQ-081, 080 | User decision: (a) 7-day backup expiry (amends Q17) aligned to Pro daily backups, or (b) encrypted off-provider 35-day exports with lifecycle expiry; deletion from backups is expiry-based only (cannot selectively delete one user) and disclosed in privacy notice; non-PII tombstones retained ≥ backup window; restore runbook reapplies tombstones/cleanup to isolated project before serving; restore dry-run in QA; backups/export access restricted and exports encrypted (`TECH_SPEC` §16.4.6; T-036/T-034/T-035) | Medium: deleted data persists in backups until expiry; backup/export compromise protected by vendor/encryption controls; **pending user decision** |
| 15 | **Free-tier pause/limits/data loss/outage**: Supabase Free pauses after 1 week inactivity and has no backups; Vercel Hobby caps/pausing/commercial-use limits; Render Free spin-down; vendor outage | Vendor platform → app/data | REQ-042, 057, 081, 089 | Production on Pro plans (Vercel Pro $20 + Supabase Pro $25 recommended; never Free for real accounts); backups/PITR per decision; budget/usage alerts; graceful guest/offline play with unsynced labels and retry; short timeouts/safe errors; availability target proposed (not approved); vendor status/SLA review; export/exit plan (`TECH_SPEC` §16.2–16.3, §16.4.5–16.4.6; T-035) | Medium: vendor outages still block cloud sync/sign-in; no multi-region failover in MVP; 99.9 % not guaranteed |
| 16 | **Abuse / rate-limit bypass / cost exhaustion**: automated auth attempts, write floods, oversized payloads, multi-account abuse | Internet/authenticated attacker → BFF/Supabase/Vercel | REQ-084, 090 | App-level per-user/per-IP-hashed rate limits in Postgres (429 + Retry-After), payload 64 KB cap, caps 20/100, function timeouts, bounded queries/indexes; Supabase Auth built-in rate limits; Vercel firewall/rate-limit/spend controls plan-dependent (**UNVERIFIED**); budget/spend alerts; load/429 tests (`TECH_SPEC` §16.4.3; T-028/T-033/T-034) | Medium: distributed/multi-account abuse and vendor platform limits cannot be fully controlled; verify plan features |
| 17 | **Dependency/supply-chain compromise**: Supabase/Postgres client libs, test tooling, Vercel function bundling, transitive packages, GitHub Actions | Registry/third-party → build/runtime | REQ-020, 025, 083 | Lockfile + `npm ci`; minimal/server-only dependencies; review new packages (Supabase SDK, test stack, pgTAP/tooling, Vercel CLI/bundling); SHA-pinned GitHub Actions; protected environment/manual approval; `npm audit`/Dependabot; no third-party scripts; separate deploy credentials (`TECH_SPEC` §16.3.3, §16.7 T-033; T-010/T-034) | Medium: transitive compromise/XSS cannot be ruled out; audits are detective |
| 18 | **Logging/PII leakage and secret exposure in logs**: cookies/tokens/OAuth codes/emails/names/Google sub/bodies logged; source maps expose unintended config | BFF/vendors → logs | REQ-080, 083 | Structured logs limited to requestId/route/status/latency; never log cookies/Authorization/CSRF/OAuth codes/tokens/secret keys/bodies/email/name/google sub; error envelope requestId only; log-capture/redaction tests; Supabase logs 7-day Pro retention; no third-party analytics/drains without review; review `sourcemap: true`/no secrets in client bundle (`TECH_SPEC` §16.4.8; T-033/T-034) | Low–Medium: accidental debug logging or vendor log access remains a code-review/privacy risk |
| 19 | **Secret leak via repo/CI/env/preview**: Google client secret, Supabase secret key, session-encryption key, Vercel tokens, legacy AWS keys | CI/env → repo/logs/bundle/preview | REQ-080, 083 | Server-only env vars scoped per environment; no secrets in `VITE_*`; preview deployments use separate test project or no production secrets; secret scans of repo/build/logs/`vercel.json`; no echo; rotation procedures; remove legacy AWS secrets only with decommission approval; protected environments (`TECH_SPEC` §16.4.2, §16.4.8, §16.3.3; T-027/T-033/T-034) | Medium: misconfigured env/CI or compromised maintainer can still leak; scans are detective |
| 20 | **CI/CD/deploy compromise, auto-deploy, long-lived AWS keys** | Push/PR/CI → Vercel/Supabase/AWS | REQ-025, 080, 083 | Remove push-to-deploy; protected `production` environment + required reviewers/manual approval; SHA-pinned actions; provider-scoped tokens (Vercel/Supabase) in protected env; no production secrets in previews; keep lint/build/tests/audit gates; AWS decommission only after cutover + separate approval; rotate any exposed keys (`TECH_SPEC` §16.3.3, §16.7 T-033; F-26) | Medium: baseline F-03/F-04 remain open until implemented; GitHub/Vercel/Supabase admin compromise high impact |
| 21 | **Vendor/insider/admin privilege compromise** (Vercel/Supabase/Google project owners, DB superuser, backup access) | Operator/vendor admin → resources/data | REQ-080, 081, 082 | Least-privilege team/repository roles, 2FA on vendor/GitHub accounts (operator responsibility), minimal secret exposure, separate preview/prod projects, encrypted refresh tokens, backup access restriction, audit logs where available; no agents hold credentials (`PROTOCOL` §8–9; `TECH_SPEC` §16.4.2/16.4.6) | Medium–High impact; vendor/admin compromise is outside app-level controls and not verifiable from repo |
| 22 | **OAuth consent phishing/lookalike and user confusion** | User ↔ Google/Supabase consent | REQ-040, 043 | Official Google OAuth consent screen/branding, exact HTTPS redirects, minimal scopes (`openid email profile`), clear UI explaining optional sign-in for cloud features, never request Google passwords in-app; privacy notice; test-user/dev verification (`TECH_SPEC` §16.4.2; T-027/T-035) | Low–Medium: external phishing/lookalikes cannot be fully prevented |
| 23 | **Client local draft/cache tampering or oversized payload**: malicious/oversized guest draft or unsynced cache, stored XSS payloads | Local storage → UI/API | REQ-046, 057, 080, 084 | Schema/range/size validation (≤64 KB) before hydration/submission; text-only rendering; no tokens/PII in local drafts; guest data deleted only with explicit user confirmation; import only after explicit consent; API re-validates all payloads regardless of client checks (`TECH_SPEC` §16.4.5, §16.5; T-030/T-031/T-034) | Low: shared-device local data exposure/limited tampering |
| 24 | **Data protection / data residency / DPA and transparency gaps** | Vendors (Vercel/Supabase/Google) → user data | REQ-080, 081 | Minimal PII (Q22), choose project/function regions considering users, review DPAs/subprocessors/retention, publish privacy notice (data, purpose, retention, deletion, processors, contact), no analytics/tracking; legal review pending (`TECH_SPEC` §16.4.6, §16.9; T-035) | Medium: DPA/region/legal compliance is **UNVERIFIED** and requires user/orchestrator action; not legal advice |
| 25 | **Vendor outage / lock-in / migration risk** (Vercel, Supabase, Google, optional R2) | Vendors → availability/portability | REQ-042, 057, 089 | Guest/local offline play; unsynced labels/retry; graceful 5xx/401/409; standard Postgres/SQL migrations keep data portable; session/BFF layer isolates Supabase specifics; documented exit/export plan; no multi-region failover in MVP (`TECH_SPEC` §16.2–16.4; T-035) | Medium: sign-in/cloud sync unavailable during outage; no SLA guarantee at free tiers |
| 26 | **Direct browser Supabase SDK falling outside the design** (if option S2 chosen) | Browser → Supabase directly | REQ-083, 082 | Not the recommended design; selected S2 requires revision: memory-only storage, RLS as sole barrier, publishable key exposure, CSP `connect-src` to Supabase origin, re-auth on reload, client-direct rate limits; threat-model delta and fresh approval required (`TECH_SPEC` §16.4.2; F-24) | Not applicable if S1 BFF approved; if S2 approved, elevated residual risk |

### 7.3 Controls assessment — recommended stack (design stage; all UNVERIFIED)

| Control | Applicable? | Planned status / evidence reference (not implemented) |
| --- | --- | --- |
| Authentication | Applicable | Supabase Auth Google-only OAuth via BFF; server-side state/PKCE; exact redirect allowlist; verified Google `sub` unique mapping; short JWT, refresh rotation; BFF opaque HttpOnly session; T-027/T-028/T-034 (§16.4.2) |
| Authorisation | Applicable | Server-derived owner; 404 non-owned; Postgres RLS + explicit grants/policies; writes only via RPCs; secret key restricted; two-account/RLS tests; T-027/T-028/T-034 (§16.4.3–16.4.4) |
| Least privilege | Applicable | Minimal `authenticated` grants; `app_private` unexposed; scoped Vercel/Supabase tokens; protected environment; vendor role/2FA assumption; CI hardening; T-033/T-027 |
| Input validation | Applicable | Schema/allowlist, 64 KB cap, size/grid/range/UUID checks, bounded moves, bounded local drafts, server completion verification; T-028/T-030/T-034 (§16.4.3) |
| Output handling | Applicable | React text rendering only; JSON-only API; safe error envelope/requestId; CSP/headers planned (F-22); T-033/T-034 (§16.4.8) |
| Data confidentiality | Applicable | TLS; vendor at-rest encryption; minimal PII; tokens server-side/encrypted refresh; no tokens in browser/URLs/logs; local drafts no PII; backup/export access restriction; region/DPA pending; T-027/T-028/T-035 |
| Data integrity | Applicable | SQL constraints/FKs, transactions/advisory locks, optimistic version, unique completion/idempotency, schema versioning, backups per decision; T-027/T-028/T-036 |
| Secrets management | Applicable | Google secret in Supabase provider settings; Supabase secret key/session key server env only; no `VITE_*` secrets; encryption/rotation; scans; T-027/T-033/T-034 (§16.4.2/16.4.8) |
| Secure configuration | Applicable | CSP/security headers, no-store API, cache split, preview protection, Supabase Auth settings/RLS/backups, region; T-027/T-033 |
| API security | Applicable | Same-origin BFF, Origin+CSRF checks, cookie flags, rate limits, body caps, error mapping, 404 non-owned, idempotency; T-028/T-033 |
| Dependency security | Applicable | Lockfile/`npm ci`, minimal server deps, review, SHA pinning, audit/Dependabot planned; F-06/F-31 open; T-010/T-033/T-034 |
| Secure logging | Applicable | Structured sanitized logs only; redaction tests; retention; no analytics/PII/tokens; T-028/T-033/T-034 |
| Safe failure behaviour | Applicable | Guest/offline play, unsynced labels, retry; 401 re-auth preserves draft; 409 surfaced; recoverable 12×12 failure; safe 5xx; T-012/T-026/T-028/T-030/T-034 |
| Threat modelling | Applicable | Baseline §1–5, historical §6, active §7; re-verify after implementation and before any deploy/scope expansion (variants, payments, AI) |
| Security testing | Applicable | No tests exist yet (F-31); plan §16.8/§7.6; Q5/dependency approval; evidence in `QA_REPORT.md`; no PASS without evidence |

### 7.4 Findings

Baseline findings **F-01–F-08** remain open (F-01 CSP prerequisite; F-02 S3
CORS is legacy AWS until decommission; F-03/F-04 CI; F-05 legacy header;
F-06 tests; F-07/F-08 info). **F-09–F-20** are retained as historical for the
rejected Option A and mapped to the active findings below. New active
findings:

| ID | Severity | Finding | Evidence / spec reference | Requirement IDs | Required action / task |
| --- | --- | --- | --- | --- | --- |
| F-21 | High | No authentication/authorization/data API exists today; exposing persistence without them would permit unauthorized access/IDOR (re-scopes F-09). | Baseline `src/` has no auth/fetch/backend; active design §16.4 only. | REQ-040–046, 080, 082, 083, 088 | Implement T-027/T-028/T-029; verify 401/404/RLS tests in T-034 before any deploy. Not implemented. |
| F-22 | High | CSP/security headers are absent (F-01; re-scopes F-10/F-18). Auth adds a session cookie; strict CSP on `vercel.json` is a release prerequisite before authentication goes live; inline grid styles/source maps need review. | CDK headers policy has no CSP; no `vercel.json` exists; `vite.config.ts` `sourcemap: true`, `SudokuGrid.tsx` inline style noted in §5.1. | REQ-021, 083, 086 | T-033 add CSP/headers/cache split and CSP-compatible styling; T-034 browser header tests; **CSP verified before auth enabled**. |
| F-23 | High | Authorization depends on RLS/grants correctness and secret-key isolation; a permissive policy or leaked `sb_secret_...` key (bypasses RLS) exposes all user data. | Vendor docs: secret key bypasses RLS, RLS required on exposed tables; design §16.4.2/16.4.4. | REQ-082, 083, 084 | T-027 migrations/RLS/grants + SQL tests; BFF user-scoped client for data, secret key server-only/narrow use; scans/rotation; T-034 IDOR/RLS verification. Design only; **High**. |
| F-24 | Medium | Token/session handling choice (pending item 4) is unapproved; direct browser SDK (S2) conflicts with REQ-083 persistence/no-browser-readable-tokens and makes RLS the sole barrier; recommended BFF (S1) adds session/CSRF/crypto code. | §16.4.2 options; user did not answer item 4. | REQ-042, 083 | User approves S1 (recommended) or requests revision; T-028/T-029 implement S1; T-034 token-storage/cookie/CSRF checks. |
| F-25 | Medium | Backup/retention conflict: confirmed Q17 35-day backup expiry cannot be met by Supabase Pro (7-day daily backups), Free (none), Team (14-day) or PITR (max 28 days, ~$400/mo); backups cannot selectively delete one user's data. | Supabase pricing/backups docs (2026-12-19); §16.4.6. | REQ-081, 080 | User decides (a) 7-day expiry or (b) encrypted 35-day off-provider exports; T-036 implements; restore/deletion runbook and disclosure; T-034/T-035 verify. |
| F-26 | Medium | Baseline CI uses long-lived AWS keys and auto-deploy (`[deploy-infra]` with `--require-approval never`); open F-03/F-04/F-11 remain and new providers add deploy tokens; hardening approved in principle but not implemented; AWS decommission needs separate approval. | `.github/workflows/deploy.yml`; §16.3.2; §16.7 T-033. | REQ-025, 080, 083 | T-033 remove auto-deploy, protected environment/manual approval, SHA pinning, provider-scoped credentials, preview isolation; decommission only after cutover approval; T-034 review. |
| F-27 | Medium | Free-tier operational/data-loss risk: Supabase Free pauses after 1 week inactivity with no backups; Vercel Hobby limits/pausing/commercial-use terms; Render Free spin-down; production requires Pro plans and monitoring. | Vercel/Supabase/Render pages (2026-12-19); §16.3. | REQ-042, 057, 081, 089 | User approves Pro plans ($20 + $25 recommended) or explicitly accepts free-tier risk; budget/usage alerts; T-035. |
| F-28 | Medium | Supabase/Google OAuth specifics are UNVERIFIED: exact redirect URIs, state/nonce/PKCE handling, Google ID-token validation, Google `sub` location in `auth.identities`, automatic identity-linking settings, preview URL restrictions. | §16.4.2; vendor docs references; no implementation/prototype. | REQ-040, 041, 045 | T-027/T-028 prototype/test with dedicated test project/account; negative OAuth and identity-mapping tests in T-034; verify before enabling auth. |
| F-29 | Medium | Vendor DPA/data-residency/privacy notice not yet reviewed or approved; PII (email, optional name, Google sub, gameplay) stored at Supabase/Vercel/Google; region choice and processor disclosures needed. | §16.4.6/§16.9; no DPA review performed. | REQ-080, 081 | T-035 privacy notice/region/DPA review by user/orchestrator; legal review pending; not a code task. |
| F-30 | Low–Medium | Pricing and feature inputs include approximations/UNVERIFIED items: Vercel Hobby commercial terms/credit application/region-dependent CPU; Supabase rate limits/PITR tiering/custom domain; Render/Cloudflare plan features; R2 egress; Google OAuth verification costs; model P is unmeasured. | §16.3 (2026-12-19 access); F-20 history. | Cost/architecture decision | Verify terms/rates before commitment; budget/spend alerts; re-cost at scale; orchestrator records approved budget. |
| F-31 | Medium | No automated tests, RLS/SQL tests, dependency audit or SAST exist; Q5 test framework/tooling is unapproved, so no security criterion can yet be evidenced (F-06/F-17). | `package.json`/workflow; §16.8. | REQ-020, 084, 086, 090 | T-010 establish approved test stack incl. SQL/RLS tooling; T-034 execute/record evidence in `QA_REPORT.md`; no PASS without evidence. |
| F-32 | Low | Client build enables source maps (`vite.config.ts:9` `sourcemap: true`); not a secret leak if no secrets enter client code, but increases code disclosure and must not expose hidden config. | `vite.config.ts`; §16.4.8. | REQ-080, 083 | T-033 review production source-map policy; secret scans of build artifacts; keep secrets server-only. |
| F-33 | Low | Supabase legacy `anon`/`service_role` keys are deprecated early 2027; adopting new publishable/secret keys and rotation/encryption procedures is required. | Supabase API keys docs (2026-12-19). | REQ-083 | T-027 use new keys, document rotation; never place secret key in client/preview. |
| F-34 | Low–Medium | Platform rate-limit/WAF/spend-cap features are plan-dependent and unverified; app-level limits are the primary abuse control; distributed multi-account abuse remains. | §16.4.3; Vercel/Supabase plan docs not fully verified. | REQ-084, 090 | T-028/T-033 implement app-level limits and alerts; T-034 429/load tests; verify plan features; accept residual risk. |
| F-35 | Info | 16×16 is descoped; rule-changing variants and supporting features/modes (REQ-074–079) are unapproved; adding them without selection/review would bypass requirements/security gates. | §16.5–16.6; REQUIREMENTS §6.4. | REQ-060, 070–079 | No tasks until user selection and spec/security delta (T-037 gated); 16×16 not scheduled. |

**Mapping from historical T-008 findings (Option A):** F-09→F-21, F-10→F-22,
F-11→F-26, F-12→F-24, F-13→F-28, F-14→F-23/F-19, F-15→F-25/F-13, F-16→F-27/
F-34, F-17→F-31, F-18→F-22, F-19→F-35, F-20→F-30.

### 7.5 Residual risks (design stage — not accepted)

Residual risks remain after the planned controls. None is accepted by the
architect; the user/orchestrator must accept or direct changes explicitly, and
the final set must be recorded in `QA_REPORT.md` / `DECISION_LOG.md` before
release.

- **Vendor/admin/operator compromise (High impact):** Vercel, Supabase or
  Google project owners, database superusers, backup/export operators and
  GitHub maintainers can access or alter data/config outside application
  controls. Least-privilege roles, scoped tokens, encrypted refresh tokens,
  restricted backup access and 2FA on vendor accounts are assumptions and
  operator responsibilities; they are not verifiable from this repository.
- **Browser/endpoint compromise (Medium):** malware, malicious extensions,
  shared-device use or XSS in a trusted dependency can act through the
  HttpOnly session cookie or read visible data despite CSP, memory-only CSRF
  handling and session expiry. HttpOnly prevents JS token reading but does not
  prevent same-origin actions; idle/absolute expiry and sign-out remain the
  only limits on a compromised device.
- **Free-tier pausing/limits/data loss and vendor outage (Medium–High):**
  Supabase Free pauses after 1 week inactivity with no backups; Vercel Hobby
  caps/commercial-use limits; Render Free spins down; free tiers are for
  dev/eval only. Pro plans reduce but do not remove vendor outages: sign-in
  and cloud sync are unavailable during Vercel/Supabase/Google outages, no
  multi-region failover is designed, and any 99.9 % availability target is a
  proposal, not a vendor guarantee. Guest/offline play degrades gracefully.
- **Backup retention/deletion conflict (Medium):** backups cannot selectively
  delete one user's rows; deleted data persists in daily backups/exports until
  the approved window expires. Option (a) aligns to Supabase Pro's 7-day daily
  backups and requires amending Q17; option (b) keeps 35 days via encrypted
  off-provider exports and adds export PII, key-management, lifecycle and
  restore-runbook complexity plus cost. Supabase PITR add-ons (7/14/28 days,
  not 35) were quoted at ~$100/$200/$400/mo and are not a 35-day substitute.
  Restore correctness depends on operator execution of the tombstone cleanup
  runbook; dry-run evidence is required.
- **RLS/secret-key trust (High impact if defective):** authorisation depends on
  every policy/grant, RPC and `app_private` isolation being correct. A
  permissive policy, missing grant revocation, security-definer mistake or
  leaked `sb_secret_...` key (which bypasses RLS) can expose all user data;
  server-side RCE or env misconfiguration could also expose the key. Dual
  enforcement, narrow secret-key use, tests and scans reduce but do not
  eliminate this risk; verification is mandatory before launch (F-23).
- **Rate-limit/multi-account abuse and cost exhaustion (Medium):**
  app-level per-user/per-IP-hashed limits, caps and body limits mitigate
  floods, but distributed multi-account abuse and platform-level limits are
  not fully controllable. Supabase Auth/Vercel firewall/spend-cap features are
  plan-dependent and UNVERIFIED; model P is unmeasured. Budget and usage
  alerts are required.
- **Unverified vendor behaviour and pricing (Medium):** Google/Supabase
  identity-linking fields and `sub` exposure, Google ID-token validation,
  exact redirect/preview restrictions, Supabase rate limits/PITR tiers/region
  and custom-domain terms, Vercel Active CPU/credit/function/preview
  protection terms, new publishable/secret key behaviour (legacy keys
  deprecated early 2027), and R2 egress/operations pricing remain UNVERIFIED
  until prototypes/tests/plan review (F-28, F-30, F-33, F-34). Re-cost and
  re-verify before commitment and at scale.
- **Privacy/DPA/data-residency/legal gaps (Medium):** no DPA/subprocessor or
  region review has been done and no legal advice is given. PII (email,
  optional name, Google `sub`, gameplay/progress) is processed by Vercel,
  Supabase and Google; the privacy notice must accurately state retention,
  processors, deletion and the approved backup window (F-29, T-035).
- **Shared-device/local-data exposure and account recovery (Low–Medium):**
  guest drafts live in browser storage readable on a shared device until
  cleared; a signed-in session persists until sign-out, idle/absolute expiry
  or device compromise. There is no email/password recovery in scope; Google
  account recovery is outside this design.
- **Test-tooling and evidence dependency (Medium):** no automated tests, RLS
  tests, dependency audit or SAST exist today (F-31); Q5 tooling approval is
  pending. Security claims remain unverified until T-010/T-034 execute and
  record actual commands/results; no `PASS` may be reported without that
  evidence.
- **Direct SDK option S2 if selected instead of S1 (elevated):** RLS and
  publishable-key exposure become the sole barriers in the browser, tokens
  must stay memory-only with re-auth on reload, and CSP must allow the Supabase
  origin. Selecting S2 requires a threat-model delta and fresh approval; it is
  not the recommended design and is not covered by the planned mitigations
  above (F-24).
- **12×12 performance/device variability (Medium):** generation may approach
  or exceed the 5 s worker budget on low-end reference devices; bounded
  cancellation/retry and safe failure states are required (T-011/T-012/
  T-026). This is a UX/reliability risk, not a security control gap.
- **Scope creep beyond approved scope (Medium):** 16×16 is descoped and
  rule-changing variants/supporting features/modes (REQ-070–079) are proposals
  only. Reviving them without a requirement/spec/security delta would bypass
  gates (F-35, T-037 gated).

### 7.6 Required pre-release verification checklist (design stage — no item passed yet)

Mapped to `TECHNICAL_SPEC.md` §16.4–§16.9, §16.7 and §16.8. Every item must
be executed with the actual commands, tool versions, environment and results
recorded in `docs/harness/QA_REPORT.md`; no item may be reported `PASS`
without evidence. Items marked **before auth** are release prerequisites: do
not enable Google authentication or production sign-in until they pass.

1. **Approval gate (T-025; before any implementation/deployment):** confirm
   user decisions from `TECHNICAL_SPEC.md` §16.9.3 — platform Option B (or
   C/D), Vercel/Supabase projects and Pro plans, token/session model S1
   (item 4), CSP/F-01, backup/retention option (a) or (b), Q5 test/dependency
   stack, Google Cloud OAuth client/redirects/test users, CI workflow changes,
   and separate approval for any AWS decommission, deployment, domain or DNS
   change. If Option C/D or S2 is chosen, complete a spec/security delta
   review before proceeding.
2. **Test foundation and CI gates (T-010/T-033/T-034):** approved test
   framework and SQL/RLS tooling installed under lockfile; `npm ci`,
   lint/build/unit/integration/SQL/RLS/E2E/accessibility/audit commands
   recorded with versions and results. No claims of existing coverage.
3. **Authentication and OAuth negative/identity tests (T-027/T-028/T-034):**
   missing/invalid/expired/tampered/reused state, PKCE verifier, authorization
   code or nonce is rejected; unregistered or wildcard or preview redirect URI
   rejected; wrong project/audience/issuer tokens rejected; callback URL
   carries no tokens/codes; Google sign-in maps one account by verified
   `sub`/Supabase user id; email change keeps the same account; two distinct
   Google accounts never merge (automatic identity linking disabled/
   verified); deleted/inactive account cannot sign in; Google ID-token
   validation/config verified against the test project (F-28). Record exact
   Supabase/Google configuration observed.
4. **RLS, grants, private schema and two-account IDOR (T-027/T-028/T-034):**
   every `public` table has RLS enabled with tested owner policies; `anon`
   revoked; `authenticated` has only reviewed SELECT + EXECUTE on
   `SECURITY INVOKER` RPCs and no direct write path; `app_private` (including
   `bff_sessions`, rate-limit/idempotency/tombstone tables) is not exposed via
   the Data API and has no `anon`/`authenticated` grants with pinned
   `search_path`; direct PostgREST/Patch writes with a user JWT fail; server
   derives owner solely from the BFF session and ignores path/body owner,
   version, counters and status spoofing; non-owned session/progress/complete/
   delete/me return 404; two-account IDOR matrix and SQL/pgTAP tests recorded;
   Supabase security linter checked; secret key is not on normal user-data
   read/write paths (F-23).
5. **Cookie, session and CSRF verification (T-028/T-029/T-034):** responses
   show `HttpOnly; Secure; SameSite=Lax; Path=/` (and `__Host-` prefix where
   feasible); session IDs are ≥256-bit random, stored only as hashes, rotated
   on every sign-in; idle/absolute expiry and refresh single-use/reuse
   detection work; refresh failure revokes the session; sign-out and account
   deletion revoke immediately; missing/mismatched `Origin` or CSRF token on
   every mutation returns 403; cross-origin requests fail; state-changing GET
   is rejected; 401 `REAUTH_REQUIRED` preserves the in-progress draft; browser
   storage (localStorage/sessionStorage/IndexedDB/cookies), URLs, Referer,
   console and network traces contain no Supabase/Google tokens, OAuth codes
   or PII; protected caches cleared on sign-out/deletion (F-24).
6. **CSP, security headers and caching — VERIFY BEFORE AUTH ENABLED (T-033/
   T-034):** production/staging responses carry the approved restrictive CSP
   (`default-src 'self'`, `script-src 'self'`, no `unsafe-eval`/
   `unsafe-inline`, `connect-src 'self'`, `frame-ancestors 'none'`,
   `object-src 'none'`), HSTS, `X-Content-Type-Options: nosniff`, referrer
   policy and frame denial; browser runs with no CSP violations/inline
   script/style; API responses are `Cache-Control: no-store` while static
   assets use the documented split and no authenticated response is cached;
   headers confirmed on the deployed-equivalent preview/production path before
   Google sign-in is enabled; source-map policy and absence of secrets in
   client bundle verified; F-01/F-22 closed with evidence.
7. **Input validation and injection resistance (T-028/T-030/T-031/T-034):**
   malformed JSON, wrong schema/types, out-of-range grid/size/moves/timers,
   invalid UUIDs, unknown `schemaVersion`, oversized bodies and malformed
   local drafts are rejected safely (400/413/422, no stack traces); 64 KB cap
   enforced in BFF and DB; JSON-only content type; RPCs use parameters/static
   SQL with pinned search_path; SQL-injection payload attempts through every
   field fail; bounded row/query behaviour verified.
8. **Completion, idempotency, caps and conflict integrity (T-028/T-034):**
   stale `expectedVersion` returns 409 without silent overwrite; completed
   games are immutable; unique `(owner_id, session_id)` and atomic
   completion/counter updates verified under concurrent/double-submit tests;
   `Idempotency-Key` replay returns the same result; 20 active/100 completed
   caps enforced server-side under races (and surfaced clearly in UI); server
   validates puzzle consistency before completion; autosave debounce (≤10 s),
   Save & exit and exact timer/resume behaviour verified (T-030/T-013).
9. **Deletion, revocation, inactive cleanup and retention (T-028/T-034/
   T-036):** self-only deletion is idempotent, immediately blocks BFF access
   and invalidates cookie/session, revokes Supabase refresh/session and
   deletes the Auth user, cascades profiles/sessions/completed/progress, and
   writes only a non-PII tombstone; in-flight requests re-check `deleting`
   status; deletion recovery/retry verified; inactive cleanup deletes only
   accounts older than the approved 24-month threshold and is tested against
   active accounts; retention matches the approved backup window and privacy
   notice; restoring a backup into an isolated project and applying tombstones
   is dry-run with recorded evidence (F-25).
10. **Backup/export controls for the chosen option (T-036/T-034):** chosen
    option (a) Supabase Pro daily backups or (b) encrypted off-provider
    exports is configured and evidenced; for (b), export encryption at rest,
    key stored separately from exports, restricted access, lifecycle expiry at
    the approved window, no PII in export logs, and restore were tested;
    backup access roles and deletion disclosure are documented and accurate;
    no selective-deletion claim is made (F-25).
11. **Secret, PII and log scans (T-027/T-028/T-033/T-034):** repository,
    build output, source maps, `vercel.json`, CI logs, Vercel function logs
    and Supabase logs contain no Supabase secret key, Google client secret,
    session-encryption key, legacy AWS keys, cookies, tokens, authorization
    codes, emails/names/google `sub` or full request bodies; structured logs
    contain only requestId/route/status/latency as designed; secret scanning
    and env scoping between preview/production recorded (separate projects or
    no production secrets in preview); rotation procedure documented; no
    secrets in `VITE_*`; legacy AWS secrets remain untouched until separate
    decommission approval (F-19, F-26, F-32, F-33).
12. **Rate limits, abuse, load and performance (T-028/T-033/T-034):** per-user
    and per-IP-hashed limits return 429 + `Retry-After` and cannot be bypassed
    via spoofed headers, missing identity or account switching; vendor auth
    rate limits/plan features checked; reference-device 12×12 solver/generator
    benchmarks (Q8) and worker cancel/time budget meet the approved target;
    concurrent load test shows no error-rate increase and p95 API latency
    within the approved target; function timeouts, usage/budget alerts and
    spend caps are configured; 12×12 144-cell render and accessibility
    performance checked (F-27, F-34; T-026/T-034).
13. **Accessibility and privacy UX (T-026/T-029–T-032/T-034/T-035):** WCAG
    2.1 AA axe plus manual keyboard/focus/live-region/200 % zoom/320–1440 px
    checks for auth, account deletion, guest migration, progress, sessions
    and 12×12 grid; delete-account confirmation is explicit with cancel
    default; guest migration requires explicit consent and cancel preserves
    the local draft; no silent import/overwrite/delete; privacy notice,
    DPA/subprocessor/region review and retention language recorded and
    reviewed by user/orchestrator (not legal advice); no analytics/tracking;
    Q22 minimal PII confirmed (F-29).
14. **Dependency, supply-chain and CI hardening (T-010/T-027/T-033/T-034):**
    lockfile reviewed and `npm ci` used; minimal/server-only dependencies
    confirmed; no third-party scripts; `npm audit`/Dependabot findings
    triaged; GitHub Actions SHA-pinned; protected `production` environment and
    manual approval required; auto-deploy removed; provider-scoped deploy/
    migration credentials; preview deployments protected from production
    secrets; lint/build/test/audit gates retained; migration review recorded;
    AWS decommission plan is draft-only and not executed (F-26, F-31, F-33).
15. **Guest migration, offline and local-draft safety (T-030/T-031/T-034):**
    accept, cancel/dismiss, same-puzzle conflict choice, 20-cap handling,
    import failure/retry, offline unsynced label/retry, 401 re-auth draft
    preservation and sign-out cache clearing verified; guest draft preserved
    on cancel; local cache contains no tokens/PII and tampered/oversized drafts
    are rejected before hydration/submission (REQ-046, REQ-083).
16. **Privacy/DPA/region and vendor-admin assumptions (T-035):** DPA/
    subprocessor list, region selection, retention/backup window disclosure,
    data subject/deletion contact and vendor MFA/least-privilege/audit
    expectations documented by user/orchestrator; any remaining legal review
    limitation recorded (F-29). Not a legal opinion.
17. **Threat-model sign-off and re-verification (T-034/T-035):** QA and
    architect walk §7.2 threats, §7.3 controls, §7.5 residual risks and this
    checklist; confirm every applicable mitigation is implemented/evidenced
    or explicitly risk-accepted by the user/orchestrator; record closed/open
    findings and any accepted residual risk in `QA_REPORT.md`/
    `DECISION_LOG.md`; re-verify before any production deployment, domain
    cutover or scope expansion (variants via T-037, future payments/AI are
    out of scope). No `PASS` without evidence.
18. **Release/change control (T-035):** before deployment or DNS/domain
    change, produce a `CHANGE REVIEW PACKAGE` with rollback plan, post-deploy
    smoke checks (headers/cookies/OAuth/callback/cloud sync/delete), and
    separate approval for AWS decommission; verify no unrelated changes and
    preserve existing AWS/CDK files until approved.

**T-025 security review status:** active design stage; no code, accounts,
dependencies, tests or deployments were produced. Historical §1–§6 remain
unchanged except the T-025 history notes; §7 supersedes §6 for the active
non-AWS design. Required approvals and open decisions are listed in
`TECHNICAL_SPEC.md` §16.9.3. No finding is closed and no checklist item is
passed until evidence is recorded in `QA_REPORT.md`.

---

## 7.7 T-040 Active Threat Model and Security Review — Approved Option C (Render FastAPI + Supabase)

**Status:** DESIGN STAGE — **NOT IMPLEMENTED, NOT VERIFIED.** Prepared by the
architect on 2026-12-19 from D-022/T-039 approvals and `TECHNICAL_SPEC.md`
§16.10. §7.7 supersedes §7.1–§7.6 where conflicting; §7.1–§7.6 remain as the
T-025 Option B baseline and many shared threats/controls still apply (RLS,
OAuth, IDOR, XSS, input validation, supply chain, logging). The active design
is **Option C**: Render Static Site + Render Web Service (Python FastAPI BFF)
same-origin via `/api/*` rewrite (with same-origin FastAPI-served SPA fallback),
Supabase Auth (Google OAuth only) and Supabase Postgres/RLS, **S1 approved**,
**backup requirement removed**, **Anti-Knight selected (REQ-091)**, free tiers
for development/prototype only. Nothing here is implemented, tested, deployed
or externally configured; no credentials, accounts or production data are
recorded. All checklist items/controls remain open until actual evidence is
recorded in `docs/harness/QA_REPORT.md`; **no PASS is claimed**.

### 7.7.1 Approved security posture incorporated (D-022/T-039)

- **Platform:** Option C selected; Option B (Vercel) and Option D (Cloudflare)
  are historical and not assessed for implementation.
- **Session/token model:** S1 approved — `__Host-session` opaque ≥256-bit
  HttpOnly/Secure/SameSite=Lax cookie, server-side `app_private.bff_sessions`
  with AES-256-GCM-encrypted Supabase access/refresh tokens, hashed session ID,
  per-session hashed CSRF token, exact `Origin`, no CORS, no browser-readable
  tokens/keys/SDK.
- **Backups:** requirement removed; no backup guarantee/expiry, no export/
  tombstone/restore guarantee. User accepted that data loss cannot be recovered
  from backups. Primary deletion immediate + purge ≤30 days; inactive cleanup
  ≤24 months; privacy notice must state no backup guarantee honestly.
- **Variant:** Anti-Knight (REQ-091) only; 9×9/12×12; server-side completion
  verification required; shared TS/Python rule fixtures; classic unchanged.
- **Plans:** Render Free + Supabase Free accepted for development/prototype;
  **not acceptable for public launch without paid upgrade or explicit
  continued risk acceptance**. 99.9 % availability applies only to an upgraded
  production deployment.
- **Execution boundaries:** vendor accounts, OAuth project, deploy, DNS
  cutover and AWS decommission remain execution-gated; existing AWS/CDK files
  and workflow stay untouched until separate approval.

### 7.7.2 Assets, trust boundaries and data flows (active)

| Asset / boundary | Protection requirement | Where it lives / crosses |
| --- | --- | --- |
| Google identity: Supabase `auth.users.id`, Google `sub` (unique), email, optional display name | Minimal PII, account ownership, no auto-linking by email, no avatar (Q22); privacy notice/retention | Browser ↔ FastAPI ↔ Supabase Auth/PostgREST ↔ Google; Supabase Postgres |
| OAuth `state`, PKCE verifier, Supabase auth code, access/refresh JWTs, BFF session ID, CSRF token | Codes/verifiers/state single-use and 10-min bound; tokens never in browser/URL/logs; session ID ≥256-bit, only hash stored; CSRF memory-only | Browser holds only opaque cookies (`__Host-session`, `__Host-oauth-state`); `app_private.oauth_states`/`bff_sessions` server-side |
| Session/encryption secrets: `SESSION_ENCRYPTION_KEY`, `IP_HASH_KEY`, `bff_private` DB password, `SUPABASE_SECRET_KEY`, Google client secret, Render/Supabase API tokens | Server-only; least privilege/rotation; never in repo, client bundle, preview, logs or records | Render server env/secret store; Supabase/Google settings; GitHub protected env |
| Saved sessions, completed summaries, progress aggregates, variant fields | Owner-only confidentiality/integrity; bounded payload/caps; version/idempotency; server completion validation | Browser local draft/cache ↔ same-origin FastAPI ↔ PostgREST (user JWT + RLS) ↔ Postgres |
| Postgres schema/RLS/RPCs/grants + `bff_private` direct-DB role + narrow `SECURITY DEFINER` helpers (`get_profile_status`, `begin_account_deletion`) | RLS on all `public` tables; no direct writes; `bff_private` only `app_private` + two helpers; no DDL/auth access; pinned `search_path` | Supabase Postgres; `bff_private` connection from FastAPI |
| Render delivery path: Static Site CDN/headers/rewrites + FastAPI BFF + TLS | Header/cookie/method/body preservation or verified fallback; no API caching; exact CSP/security headers; no CORS | Browser ↔ Render edge/static ↔ Render proxy ↔ FastAPI |
| Maintenance scheduler + cleanup CLI (`cleanup-inactive`, deletion retries) | Least-privilege schedule, secrets not exposed to logs/PRs, bounded batches, no PII logs, idempotent, failure retry | Protected GitHub Actions schedule or verified `pg_cron`/manual operator ↔ FastAPI CLI/Supabase Admin API |
| Anti-Knight shared rule fixture (`shared/variants/anti_knight-v1.json`) + client generator + Python server verifier | Parity of rule/peers; server independently verifies completion/uniqueness; fail closed | Repo/CI ↔ TS runtime ↔ Python runtime |
| Free-tier vendor limits and provider logs | Honest limitations/no-SLA/no-backup; no PII/tokens in logs; telemetry minimal | Render/Supabase/Google admin planes and logs |
| Legacy AWS/CDK resources, secrets and auto-deploy workflow | Untouched until cutover verified + separate decommission approval; legacy risk remains open | GitHub/AWS account |

Primary trust boundaries: Internet/attacker → Render edge/static → Render
rewrite proxy → FastAPI; FastAPI → PostgREST (user JWT + RLS) and → direct
Postgres (`bff_private`); FastAPI → Supabase Auth/Admin API (secret key narrow
use)/JWKS; Supabase ↔ Google IdP; CI/scheduler → provider APIs/DB; operator/
vendor admin planes; browser local storage/IndexedDB (untrusted data, no
tokens/PII for guests). External content, OAuth callback parameters, request
bodies and local drafts are untrusted data, never instructions.

### 7.7.3 Threat delta and mitigations (active; all UNVERIFIED)

Carry-over threats from §7.2 still apply unless amended here: RLS
misconfiguration, secret-key exposure, OAuth open redirect/state/PKCE,
identity linking/`sub`, session theft/fixation, CSRF/Origin, XSS/CSP, JWT
confusion, IDOR/mass assignment, input injection/oversized payloads, races/
idempotency, data corruption, deletion failure, free-tier outage, abuse/rate
limits, dependency/CI compromise, logging leakage, secret leakage,
vendor/admin compromise, OAuth consent phishing, local-draft tampering,
DPA/residency, vendor lock-in. Active deltas:

| # | Threat | Trust boundary | Requirement IDs | Mitigation / control (design) | Residual risk / evidence status |
| --- | --- | --- | --- | --- | --- |
| A1 | **Render rewrite-proxy or fallback misbehaves**: strips/rewrites `Set-Cookie`/`Origin`/body/query/status, caches authenticated `/api/*` responses at CDN, enforces unexpected size/method limits, or exposes BFF origin directly | Browser → Render edge/proxy → FastAPI; Render CDN/BFF | REQ-042, 080, 082–084, 088 | T-027/T-028 verification spike for every required behavior (methods, 65,536-byte bodies, statuses, Set-Cookie untouched, `Origin`, query, no caching); fallback single FastAPI service same-origin; `Cache-Control: no-store` on all API responses; exact `APP_ORIGIN`/host-only cookie; no CORS; tests before auth enabled | **UNVERIFIED / High attention**; fallback avoids proxy but still requires headers/cookie tests (F-36) |
| A2 | **S1 FastAPI implementation defects**: session fixation, predictable IDs, plaintext tokens/keys, refresh race/reuse, CSRF/Origin check omitted on a route, CORS enabled accidentally, cookie without `__Host-` flags | Browser/network → FastAPI/Postgres | REQ-040–042, 083 | New ≥256-bit random session ID each sign-in; SHA-256-only storage; AES-256-GCM with AAD/key id; 32-byte CSRF hash; Origin exact + JSON + CSRF middleware on all mutations; no CORS middleware; `__Host-` cookies host-only; row-lock refresh rotation; failure revokes; idle 14 d/absolute 30 d; tests for every mutation route/token-storage inspection | Implementation risk **UNVERIFIED**; code review + tests T-028/T-034 |
| A3 | **`bff_private` / SECURITY DEFINER helper over-privilege or credential compromise**: role can read/write `public`/`auth`, helper allows arbitrary SQL/search_path hijack, custom role/pooler not supported and implementation silently uses `postgres` | FastAPI → direct Postgres (`bff_private`) | REQ-080, 082, 083, 088 | Dedicated `NOSUPERUSER NOBYPASSRLS` role with only `app_private` DML + EXECUTE on two narrow pinned-`search_path` helper functions; no DDL/auth/role escalation; password only in Render env; TLS verified; pooler/direct connectivity verified; if custom role is not feasible, stop — never substitute owner/postgres role; SQL tests and credential scans | **UNVERIFIED**; least-privilege proof required T-027/T-034 (F-37) |
| A4 | **OAuth/PKCE/identity specifics differ from assumption**: Supabase state/nonce/PKCE behavior, Google ID-token validation, `provider_id`/`sub` extraction, identity-linking automatic merge, redirect allowlist drift, open redirect, callback replay | Browser ↔ FastAPI ↔ Supabase Auth ↔ Google | REQ-040, 041, 045, 083 | Single Google provider; exact Supabase/Google redirect URIs (no wildcards); `app_private.oauth_states` hashed state + encrypted verifier + 10-min single-use + cookie binding; server-side code exchange with PKCE; JWT signature/iss/aud/exp/role verification + `/auth/v1/user`; unique `profiles.google_sub`; reject mismatches; disable/verify auto-linking; negative tests (state/code/redirect/replay) | Vendor behavior **UNVERIFIED** (F-28); must be tested in T-027/T-028/T-034 before auth enabled |
| A5 | **Log/PII/token leakage in OAuth callback and vendor access logs**: `code`/`state` in URL query, cookies/tokens/bodies/emails/names/IPs in uvicorn/Render/Supabase logs, stack traces in errors | Browser/proxy/vendor logs ↔ app | REQ-080, 083 | Disable/redact uvicorn access log; structured logs whitelist only requestId/route-template/status/latency; never log queries/cookies/headers/bodies/emails/names/`sub`/raw IP; generic error envelope + requestId; log-capture tests; vendor log access/retention limitation recorded | Vendor/platform logs outside app control remain residual; app leaks **UNVERIFIED** (F-41) |
| A6 | **Free-tier failure, cold start, pause, quota exhaustion or no backups**: Render Free spin-down/0.1 CPU/512 MB/750 h; Supabase Free pause after 1 week/500 MB/5 GB egress; no backups/SLA; cold start breaks OAuth timing/UX; usage exhaustion | Users → vendor free tiers | REQ-042, 057, 081, 089, 090 | Free tier only for dev/prototype/test accounts; no public launch/free-tier capacity claim; paid upgrade or explicit continued risk acceptance before launch; clear loading/retry/offline/guest fallback; 10-min OAuth state survives cold start; usage monitoring/alerts; no backups claimed; privacy notice honest; load/availability measured only on paid production | Accepted by user for development/prototype (D-022); **production risk remains open** (F-39/F-40) |
| A7 | **Deletion/retention failure or retired backup assumptions**: Admin API failure leaves data; cleanup scheduler unavailable/missed; no tombstone/restore; provider backup (if later enabled) could retain/resurrect data | FastAPI/CLI → Postgres/Supabase Auth; provider backups | REQ-080, 081 | `begin_account_deletion` blocks profile + deletes sessions atomically; Admin API deletion cascade; status `deleting` retried; cleanup CLI bounded/idempotent with 23 m 15 d start buffer to finish by 24 m; daily protected schedule + manual fallback; no tombstones/backup hooks; privacy notice no-backup/providers; tests for failure/retry/limits | Failure-window residual; accepted data-loss risk; scheduler security **UNVERIFIED** (F-38/F-40) |
| A8 | **Anti-Knight rule drift/client forgery**: TS accepts a grid Python rejects (or vice versa); server trusts client variant/valid flag; non-unique or rule-invalid puzzle produces invalid completion; server uniqueness check DoS/timeout bypass | Client/attacker → TS generator/Python verifier/Postgres | REQ-091(3–5,8), REQ-056, 059, 084, 090 | Shared JSON fixture consumed by TS and Python with CI parity; Python server independently verifies stored puzzle uniqueness under variant rules, fixed clues unchanged, full grid row/col/box/knight validity, allowed size/variant/version; fail closed on timeout; no client trust; `variant`/`variantVersion` validated in schema/RPC; invalid completion stored nowhere; negative tests incl. classic/non-unique/clue tamper/version mismatch | **UNVERIFIED**; requires parity + server tests T-011/T-028/T-037/T-034 (F-42) |
| A9 | **12×12 + Anti-Knight performance/DoS**: generator exceeds 5 s/freezes UI; server verification burns CPU/Render 0.1 CPU or paid capacity; repeated completion attempts exhaust resources | Browser → worker; attacker → FastAPI | REQ-067, 085, 090, 091 | Worker generation with 5,000 ms budget/cancel/retry/failure; exact/tolerance bands; no non-unique output; Q8 benchmark gate (≥95 % within budget/p95 ≤5 s/no >250 ms task) both sizes/variants; server verification budget ≤2 s p95, fail closed; rate limits 60 writes/min/user; completion only on owned session; 12×12 144-cell render; record measured results; pause if target missed | **UNVERIFIED**; Anti-Knight 12×12 may need UX/parameter review (F-43) |
| A10 | **CSP/XSS/header application gap**: headers/CSP applied only on static site not API/fallback; inline style props remain; unsafe-inline/script/eval; production source maps expose code; third-party origins | Internet/dependency → browser DOM/CDN | REQ-021, 083, 086 | Exact strict CSP `default-src 'self'` policy (§16.10.8 of TECH_SPEC) on static/fallback HTML and API headers; remove inline grid style props/React style usage for CSP; no `dangerouslySetInnerHTML`/`eval`; `sourcemap: false` production; verify with browser header tests/CSP violation checks; CSP verified before auth enabled in shared environments | **UNVERIFIED**; implementation required T-026/T-033/T-034 (F-22/F-32/F-44) |
| A11 | **Schema v2/variant compatibility and RLS gating**: unknown variant/version accepted; schema v1 record corrupt or misread; `deleting` profile allowed via replayed JWT; cross-user variant session access; progress breakdown unbounded/inconsistent | Client/DB → FastAPI/PostgREST/Postgres | REQ-059, 080–082, 088, 091(7) | v1 read as classic/v1, explicit v2 with `variant`/`variantVersion`; allowlist checks in BFF + RPC/check; RLS active-profile gating; IDOR matrix two accounts incl. variant endpoints; progress breakdown bounded/recomputed in completion RPC; unknown schema graceful rejection; SQL/RLS tests | **UNVERIFIED**; T-013/T-027/T-034 (F-45) |
| A12 | **Rate-limit bypass via proxy headers/multi-account**: spoofed `X-Forwarded-For`; distributed IPs; many accounts; limiter unavailable interpreted as unlimited; Free tier limits/cold start amplification | Internet → Render proxy → FastAPI/Postgres | REQ-084, 090 | Postgres-backed limits (writes 60/min/user, reads 300/min/user, session 120/min/IP, start 20/10 min/IP, callback 10/10 min/IP); HMAC-hashed IP with `IP_HASH_KEY`; only provider-trusted client IP, forged-header tests; fail-closed 503 if limiter unavailable; 65,536-byte body cap; 20/100 caps; provider auth limits verified; alerts | Distributed multi-account abuse and provider limits remain residual **UNVERIFIED**; T-028/T-034 (F-34/F-46) |
| A13 | **Supply chain / CI / maintenance credentials**: malicious npm/Python dependency or action; long-lived Render/Supabase token; workflow logs leak secrets; maintenance schedule with production secrets; legacy AWS keys still auto-deploy | Registry/PR/CI → build/runtime/vendors | REQ-020, 025, 080, 083 | Pinned lockfiles + `npm ci`/locked Python install; review minimal server deps (FastAPI/uvicorn/Pydantic/httpx/DB driver/cryptography/pytest); SHA-pinned actions; protected production environment + required approval; no auto-deploy; provider-scoped credentials in secrets never logs; cleanup workflow least-risk/default branch reviewed (or manual/verified pg_cron); dependency/vuln audit; remove legacy AWS only after decommission approval | Residual compromise risk; legacy F-03/F-04/F-26 open until cutover/decommission; **UNVERIFIED** |
| A14 | **Privacy/DPA/region and provider-backup ambiguity**: Render Virginia + Supabase us-east-1 proposed but not verified; subprocessors/DPAs/retention not reviewed; provider backups may exist on paid plans and aren't guaranteed; user rights/notice incomplete | Vendors/operator → user data | REQ-080, 081 | Privacy notice before real-user launch lists data, purposes, retention, processors, regions, rights/contact, no-backup guarantee/honest provider-backup statement, no analytics; DPA/region review by user/orchestrator (not legal advice); region defaults verified/recorded; if backups enabled later separate approval/disclosure | Not legal advice; DPA/privacy review pending; **residual risk** (F-29/F-40) |

### 7.7.4 Controls assessment delta (security-first; design only, all UNVERIFIED)

| Control area | Applicability | Active Option C status / control | Evidence required |
| --- | --- | --- | --- |
| Authentication | Applicable | Google OAuth via Supabase Auth; BFF state/PKCE/state-cookie/single-use callback; JWT validation; no other IdP; S1 cookie session | T-027/T-028 OAuth negative tests; T-034 auth review |
| Authorisation | Applicable | RLS on all public tables; owner-derived RPC/API; 404 non-owned; active-profile gate; `bff_private` restricted; two-account IDOR matrix | SQL/RLS + handler IDOR tests |
| Least privilege | Applicable | `bff_private` only `app_private` + two helpers; secret key only Auth admin lookup/delete; `authenticated` only SELECT/EXECUTE; browser no privileges/keys | Role/grant assertions, secret scanning, review |
| Input validation | Applicable | Strict Pydantic + JSON-only + 65,536-byte cap before parse + bounds (size/variant/moves ≤5,000) + DB re-validation; SQL static/RPC no dynamic SQL | Boundary/fuzz/injection tests |
| Output handling | Applicable | React text rendering only; JSON envelope with safe messages; strict CSP; no internals; 404 non-disclosure | XSS/CSP/error-contract tests |
| Data confidentiality | Applicable | TLS; no-store API; encrypted tokens/AAD; opaque cookie; no tokens in browser; PII minimal; local draft no tokens/PII | Storage/network/header/log inspection tests |
| Data integrity | Applicable | Transactions + constraints + version/idempotency + unique completion; server completion validation (classic + Anti-Knight, uniqueness) | Concurrency/conflict/variant/sql tests |
| Secrets management | Applicable | Server env only; `SESSION_ENCRYPTION_KEY`/`IP_HASH_KEY`/DB password/secret key/Google secret; key IDs/rotation; never preview/public env; no records | Secret scans, env isolation, rotation procedure |
| Secure configuration | Applicable | Same-origin exact `APP_ORIGIN`; no CORS; `__Host-` cookies; HSTS/no-sniff/referrer/CSP; production source maps off; verify Render proxy/fallback | Config/header/browser tests before auth enabled |
| API security | Applicable | Exact Origin + CSRF on mutations; JSON-only; rate limits; fail-closed; idempotency; 401/403/404/409/413/415/422/429/503 contract | Contract/abuse/CSRF/Origin tests |
| Dependency security | Applicable | Pinned npm/Python locks; minimal deps; review; audits; SHA-pinned actions; protected deploy | Lock review/audit output in QA_REPORT |
| Secure logging | Applicable | Whitelist structured fields; no queries/cookies/headers/bodies/PII/tokens; uvicorn callback redaction; vendor logs limitation | Log-capture tests + review |
| Safe failure | Applicable | Generic errors; fail-closed limiter/verification; no unverified completion; offline/guest fallback; retry/recoverable generation; no silent overwrite | Failure injection/error tests |
| Backup/recovery | **NOT APPLICABLE as a guarantee** | Requirement removed (D-022/T-039); no backup/restore/expiry claim or reliance; data-loss risk accepted by user; privacy notice discloses honestly | Confirm no backup code/claims; notice review |
| Threat modelling | Applicable | This §7.7 delta + §7.2 carry-overs; review at each approval/change; sign-off before launch | Architect/QA walkthrough recorded |
| Security testing | Applicable | Full suite in TECHNICAL_SPEC §16.10.10; independent QA T-034; evidence only in QA_REPORT; no unverified PASS | Actual commands/results/verdicts |

### 7.7.5 Findings status update (T-040; history retained)

| Finding | T-040 status | Basis / required action |
| --- | --- | --- |
| F-01 | **Open (design approved; implementation pending)** | Q4 strict CSP approved (§16.10.8 of TECH_SPEC); apply/verify on Render/FastAPI or fallback; header tests before auth enabled |
| F-02 | Open (legacy AWS) | S3 CORS unchanged; removed only with approved AWS decommission |
| F-03/F-04/F-05/F-06/F-07/F-08 | F-03/F-04/F-06 open; F-07 info no action; F-05 legacy until decommission | CI hardening approved in principle, not implemented; tests T-010; AWS changes untouched |
| F-21/F-23 | **Open** | Option C uses same RLS/RPC model; handler/RLS/IDOR/secret tests still required; `bff_private` adds least-privilege gate F-37 |
| F-22 | **Open (design approved)** | CSP approved; inline grid style refactor, production source maps disabled, Render/FastAPI headers pending verification (F-44) |
| F-24 | **Design decision resolved — S1 approved; implementation verification open** | Exact FastAPI S1 design §16.10.3; test cookie/CSRF/token secrecy/refresh/revocation in T-028/T-034; do not mark closed before evidence |
| F-25 | **Resolved by requirement removal (D-022/T-039)** | No backup guarantee/35-day conflict; no backup work (T-036 cancelled); primary deletion/retention remains and is verified under F-38/F-40 |
| F-26 | **Open** | Workflow/AWS files untouched until implementation/decommission approvals; Render/Supabase credentials scoped/least privilege in T-033 |
| F-27 | **Accepted for development/prototype only; open for public launch** | Free-tier risk accepted by D-022 for development/prototype; paid upgrade or explicit continued risk acceptance + capacity evidence before public launch; no 99.9 % claim on Free |
| F-28 | **Open; UNVERIFIED** | Supabase/Google OAuth state/PKCE/sub/identity-linking/redirect allowlist must be proven in T-027/T-028/T-034 |
| F-29 | **Open** | Privacy notice/DPA/region review; proposed Render Virginia + Supabase us-east-1; not legal advice |
| F-30 | **Open** | Pricing/plan features/slugs/limits reverified at account creation; ≈$32–$50/mo production estimate is not a quote |
| F-31 | **Tooling approved in principle; evidence open** | Test stack (frontend + pytest + SQL runner) approved in D-022/T-040 §16.10.8/§16.10.10; install/pin/run under T-010; no PASS yet |
| F-32 | **Open** | Production `sourcemap: false` default; verify build artifacts/secrets in T-033/T-034 |
| F-33 | **Open** | New Supabase publishable/secret keys and rotation; legacy keys not used; verify in T-027 |
| F-34 | **Open** | Plan rate-limit/WAF features still plan-dependent; app-level Postgres limits primary; load/429 tests; verify paid-tier features |
| F-35 | **Updated** | REQ-060 still descoped; **Anti-Knight is selected via REQ-091 and specified in §16.10.7**; all other variants and REQ-074–079 remain unapproved proposals; enforce via task scope |
| **F-36** | **New — Open (Medium–High)** | Render rewrite-proxy pass-through of cookie/header/body/origin/cache unverified; if it can cache API responses or mutates security headers/cookies, auth/session integrity fails. Verify or use single-service fallback; tests before auth; API `no-store` |
| **F-37** | **New — Open (High)** | `bff_private` role/SECURITY DEFINER helper could be over-privileged or misconfigured; custom role/pooler/TLS connectivity unverified; never substitute postgres/owner silently. SQL/role proofs in T-027/T-034 |
| **F-38** | **New — Open (Medium)** | Deletion/retention cleanup scheduler secret exposure or missed runs could exceed 30-day purge/24-month inactivity; status `deleting` retry and manual fallback; bounded/no-PII logs; scheduler review T-028/T-033/T-034 |
| **F-39** | **New — Open (Medium)** | Free-tier cold start/pause/quota/0.1 CPU/no SLA can cause outages and break OAuth/autosave expectations; accepted for dev/prototype only; production gate and measured capacity in T-035/T-034 |
| **F-40** | **New — Resolved as requirement/risk noted** | No backups/restore/tombstone; deletion cannot be re-applied after a provider restore; provider backups on later paid plans not relied on; privacy notice must disclose; residual data-loss risk accepted by user (D-022) |
| **F-41** | **New — Open (Medium)** | Callback query codes/state and tokens/PII could leak through uvicorn/Render/Supabase logs; redaction/whitelist logging, disabled access log; vendor logs residual; tests T-028/T-034 |
| **F-42** | **New — Open (Medium–High)** | Anti-Knight parity between TS and Python/server completion trust could allow invalid or non-unique completion; shared fixture parity, independent server verification with uniqueness, fail closed on budget; tests T-011/T-028/T-037/T-034 |
| **F-43** | **New — Open (Medium)** | 12×12/Anti-Knight generation and server completion may exceed 5 s / 2 s budgets on Q8/Render plans; benchmarks required; pause/review if missed, no weakening uniqueness |
| **F-44** | **New — Open (Medium)** | Strict CSP/header deployment across Render static + FastAPI/fallback: fallback or API responses could miss headers; inline styles/source maps conflict; verify both modes and all 144 cells; T-026/T-033/T-034 |
| **F-45** | **New — Open (Medium)** | Schema v2/variant fields and `deleting` profile gating could be inconsistently enforced across BFF/RPC/RLS; v1 compatibility, unknown version rejection, IDOR/variant tests T-013/T-027/T-034 |
| **F-46** | **New — Open (Medium–Low)** | Client IP for rate limits from Render trusted proxy chain could be spoofed/misread; forged `X-Forwarded-For` tests; fallback trusted bucket if unreliable; never trust arbitrary headers |

### 7.7.6 Residual risks (active design stage — acceptance status explicit)

- **Vendor/admin compromise (High impact):** Render, Supabase, Google,
  Cloudflare/GitHub or DB superuser/operator compromise can access/alter data/
  config outside application controls. Least privilege, 2FA, scoped tokens,
  restricted admin access, logs/audits and rotation are operator assumptions;
  not verifiable from this repo.
- **Browser/endpoint compromise (Medium):** malicious extensions/malware/
  shared device/XSS in a trusted dependency can act via the HttpOnly cookie or
  read displayed data despite CSP/CSRF; HttpOnly prevents token theft but not
  same-origin actions. Lifetimes/revocation/cache clearing limit exposure.
- **Free-tier availability/data risk (accepted for prototype only):**
  Render Free spin-down/0.1 CPU/512 MB/750 h/ephemeral FS and Supabase Free
  1-week pause/500 MB/5 GB egress/no backups/no SLA can make sign-in/cloud sync
  unavailable; guest/offline play mitigates. Production requires paid upgrade
  or user continued risk acceptance; 99.9 % is not achievable/claimed on Free.
- **No backup guarantee/data loss (accepted by user, D-022):** deletion or an
  incident cannot be recovered from backups; deleted data in any provider
  backup (if a plan later enables backups) is not selectively deletable and
  may persist per provider retention; primary purge ≤30 days is unaffected.
  If a provider restore ever occurs, deletion state is not guaranteed to be
  re-applied; no tombstone/restore guarantee exists.
- **Anti-Knight/performance risk (open):** 12×12/Anti-Knight generation or
  server uniqueness verification may miss budgets on the reference device/
  Render plan; measured benchmarks must pass or the feature/parameters pause
  for review. Rule drift is mitigated by shared fixtures/tests but not yet
  verified.
- **Dependency/supply-chain/CI risk (open):** pinned locks, audits and
  workflow hardening reduce but do not eliminate dependency compromise; legacy
  AWS keys/auto-deploy remain until decommission approval.
- **Provider OAuth/identity behavior risk (open):** exact Supabase/Google
  state/PKCE/JWT/`sub`/linking/redirect behavior must be verified; mistakes
  could cause login CSRF, account mix-up or lockout; tests before enabling
  auth are mandatory.
- **Logging/privacy/DPA risk (open):** vendor request logs (Render/Supabase/
  Google) may record callback URLs/IPs outside app redaction; DPAs/regions/
  privacy notice require user/orchestrator/legal review (not legal advice).
- **Availability/vendor outage (Medium):** even on paid plans, Render/
  Supabase/Google outages block cloud sign-in/sync; no multi-region failover;
  guest/offline play degrades gracefully; no SLA guarantee.
- **Risk acceptance record:** D-022 accepted free-tier limitations for
  development/prototype and removal of the backup requirement; all other
  risks require explicit user/orchestrator acceptance in `DECISION_LOG.md`
  before production/release. The architect accepts none on the user's behalf.

### 7.7.7 Updated pre-release verification checklist (T-040; all items open)

1. **Platform/topology verified (T-027/T-034):** Render static rewrite proxy
   passes method/body/cookie/header/Origin/query/no-cache tests **or**
   single-service fallback is in use; if proxy fails, fallback evidence
   recorded; direct BFF host enforces `APP_ORIGIN`/Origin and cannot be used
   cross-site; exact regions recorded and privacy notice updated.
2. **S1 session/auth verified:** OAuth start/callback with state/PKCE/cookie
   binding; callback replay/tamper/expired/redirect-allowlist negatives;
   server-side JWT/`sub`/identity-linking tests; S1 cookie flags/host-only/
   expiry; session fixation prevented; refresh rotation/reuse/race; sign-out
   immediate revocation; no tokens/keys in browser JS/storage/IndexedDB/URLs;
   CSRF/Origin/JSON/content-type tests on **every** mutation route; no CORS.
3. **Least privilege/DB verified:** `bff_private` grants proof (only
   `app_private` DML + two narrow helper EXECUTEs; no public/auth/DDL/role
   escalation); helper `search_path` pinned and reviewed; secret key only
   narrow Auth admin calls; RLS/grants/IDOR/two-account tests across all
   endpoints; `deleting` profile blocked; migration review and linter output.
4. **Backup removal/deletion/retention verified:** no backup/export/tombstone
   code or claims; deletion immediate block + admin cascade/retry ≤30 days;
   inactive threshold 23 m 15 d/daily cleanup ≤24 months; cleanup scheduler
   least privilege/no secrets in logs/manual fallback; privacy notice honest
   no-backup statement and processors/retention/regions.
5. **CSP/headers/XSS verified:** strict CSP exact policy + security headers on
   static/fallback/API and all pages before auth enabled in shared env; no
   `unsafe-inline`/`unsafe-eval`/wildcards; inline grid style removed;
   production source maps disabled; browser CSP-violation tests; no
   `dangerouslySetInnerHTML`/`eval`; dependency review.
6. **Input/abuse limits verified:** strict Pydantic/JSON allowlists; 65,536 B
   cap incl. chunked/Content-Length lies; moves ≤5,000; size/variant/version
   validation; 20/100 caps; idempotency/409 conflict; Postgres rate limits
   429+Retry-After; forged `X-Forwarded-For` tests; fail-closed limiter;
   payload/load/429/503 tests.
7. **Variant (REQ-091) verified:** selector/rule text/instructions accessible,
   Classic default, Anti-Knight only 9/12 and Easy/Hard; shared fixture parity
   in TS and Python; uniqueness/rule validity generation; classic 4/6/9/12
   regression; schema v1 read/v2 save variant/version; resume/check/undo/
   progress per-variant; server rejects knight-conflict/incomplete/clue-tamper/
   non-unique/wrong-variant/version/size; server verification ≤2 s p95 or fail
   closed; benchmarks Q8 for 9×9/12×12 classic+Anti-Knight ≥95 % in 5 s/p95 ≤5 s/
   no >250 ms task; failure/retry/cancel UX.
8. **Performance/availability/capacity verified:** Q8 benchmark evidence with
   device/browser versions; list/resume ≤2 s; paid load profile (50 concurrent,
   10 req/s 10 min, ≤0.1 % errors, p95 ≤500 ms) actual environment; Free-tier
   cold start/spin-down/pause/size observed and documented as limits; 99.9 %
   measured only on paid production or not claimed; no public launch on Free
   without paid upgrade/explicit risk acceptance recorded.
9. **Accessibility/privacy/offline verified:** axe 0 critical/serious; manual
   keyboard/focus/live region/screen reader/320–1440 px/200 % zoom/dark mode;
   offline unsynced labels/retry, guest draft preserved, auth expiry draft
   preserved, delete cancel default, no silent overwrite/delete; no
   analytics/third-party scripts.
10. **Logging/secret/supply-chain verified:** log-capture tests show no
    codes/tokens/cookies/bodies/PII/raw IPs/SQL in app logs; uvicorn callback
    logging disabled/redacted; repo/bundle/build/workflow secret scans; env
    separation (no prod secrets in preview/dev); locks/`npm ci`/pinned Python;
    dependency/vuln audit; actions SHA-pinned; protected environment/manual
    approval; no auto-deploy; CI lint/type-check (`tsc --noEmit`, Python check)
    /tests gates pass with actual output.
11. **Threat-model sign-off/release control:** QA/architect walk §7.7.3–§7.7.7;
    record any accepted residual risk in `DECISION_LOG.md`; no High/Critical
    open defect; separate `CHANGE REVIEW PACKAGE` and approval before
    deployment/DNS cutover; AWS decommission only after cutover verification
    + separate approval; existing AWS/CDK/workflow files untouched until then.
    No `PASS`/release claim without evidence in `QA_REPORT.md`.

**T-040 security review status:** active Option C design stage; S1, CSP design,
backup removal, Anti-Knight scope and free-tier prototype use recorded as
approved; implementation, accounts, dependencies, tests and deployments were
not performed by the architect. F-25/F-40 backup conflict resolved by
requirement removal; F-24 design choice resolved, implementation still open;
all other findings/checklist items remain open/unverified until evidence is
recorded in `QA_REPORT.md`.



