# Technical Specification — sudoku-genai

Owner: architect. This document records the verified baseline architecture
(sections 1–4) and the T-008 design proposals (sections 5–13). No product
feature is approved for implementation by this document alone; implementation
requires the approvals and requirements decisions recorded in section 13.
Every feature task must keep requirement IDs, interface contracts, security
controls, testing requirements and acceptance criteria traceable.

**Design status (T-008, 2026-12-19) — HISTORY:** T-008 design proposal
superseded in part; requirements readiness was `BLOCKED` for identity/persistence
pending `REQUIREMENTS.md` §13 Q9–Q24 and `CONDITIONAL` for grid expansion. Its
recommended Option A (AWS-native Cognito/API Gateway/Lambda/DynamoDB) and
16×16 grid target were subsequently **rejected/descoped by the user** (T-024);
sections 5–15 are retained as history and are not the active design where
conflicting with §16.

**Design status (T-025, 2026-12-19) — ACTIVE REVISION (DESIGN PROPOSAL, NOT
APPROVED FOR IMPLEMENTATION):** `REQUIREMENTS.md` readiness is `READY` at the
requirements level (T-024 confirmed Q9–Q24 with overrides; REQ-046 guest-draft
migration confirmed; 12×12 replaces 16×16; rule-changing variants are proposals
only). This revision evaluates cheaper non-AWS platforms (Options B/C/D),
recommends **Option B: Vercel (static SPA + same-origin Functions BFF) +
Supabase (Auth with Google OAuth + Postgres/RLS)** pending user approval,
replaces the 16×16 design with **12×12** (3 rows × 4 columns boxes, 1–12,
≈40 % Easy / ≈55 % Hard), reframes creative variants as **rule-changing
Sudoku variants** with a proposed initial set, and folds in guest-draft
migration. **§16 is the authoritative active design**; §5–§15 are retained for
history with supersession notices. Implementation remains gated on: platform
and plan approval; token/session handling model (pending user item 4, secure
default recommended in §16.4); CSP prerequisite F-01; backup/retention
decision; dependency approval; external account creation; and deployment
approval. No code, account, dependency, deployment or external action was
performed by T-025.

## 1. Baseline Architecture (verified from source)

### 1.1 Application

- **Type:** Client-only React 18 + TypeScript SPA built with Vite 5.
- **Entry:** `index.html` loads `src/main.tsx`, which mounts `App`.
- **State ownership:** `App.tsx` owns `gameState: GameState | null` and
  `initialGrid: Cell[][] | null`. No Redux/Zustand/router.
- **Data structures (`src/types.ts`):**
  - `GridSize = 4 | 6 | 9`; `Difficulty = 'easy' | 'hard'`.
  - `Cell { value: number; isFixed: boolean; row: number; col: number }`.
  - `Move { row; col; previousValue; newValue }`.
  - `GameState { grid; size; difficulty?; startTime; elapsedTime; isComplete;
    moveHistory }`.
- **Modules and boundaries:**
  - `sudokuGenerator.ts` → `generateSudoku(size, difficulty?)` returns
    `Cell[][]`; pure generation logic, no UI.
  - `sudokuSolver.ts` → `isGridValid(grid, size)` plus solving helpers; pure
    validation logic.
  - `App.tsx` → orchestration: start game, cell change with move history,
    completion detection, check solution, reset, undo, back to setup, timer
    interval effect (`setInterval` 1000ms, cleared on completion/unmount).
  - `components/*` → presentation and local input state only; callbacks
    supplied by `App`.
- **Error handling:** `handleCheckSolution` uses `window.alert` messages for
  four outcomes; no error boundaries, no logging.
- **Persistence/network:** none in application source (no fetch, storage,
  cookies, dynamic HTML APIs found on 2026-12-19).

### 1.2 Infrastructure and Delivery

- **Hosting:** `cdk/lib/sudoku-genai-stack.ts` creates a private S3 bucket
  (block public access, S3-managed encryption, versioned, retain policy),
  CloudFront distribution with OAI, HTTPS redirect, TLS 1.2+ policy, response
  headers policy, optional ACM certificate and Route 53 alias; deploys `dist/`
  via `BucketDeployment`.
- **CI/CD:** `.github/workflows/deploy.yml`:
  - `test` job (all pushes/PRs): `npm ci`, `npm run lint`, `npm run build`.
  - `deploy` job (push to `main` or `production`, after `test`): `npm ci`,
    `npm run build`, AWS credentials from repository secrets, S3 sync with
    `--delete`, CloudFront invalidation.
  - `deploy-cdk` job (push to `main` with `[deploy-infra]` in commit message):
    CDK diff and deploy with `--require-approval never` using the same secrets.

### 1.3 Testing Baseline

- No automated test framework or test files exist.
- `npm run lint` and `tsc`/`npm run build` are the only automated quality
  gates; `npm run verify` checks environment/setup.
- Future feature specs must state which automated checks apply and how new
  tests will be run; introducing a framework requires approval.

## 2. Feature Specifications

_No accepted/approved feature specifications yet._ T-008 adds design proposals
under sections 7–8 (`SPEC-001` and `SPEC-002`). They are pending requirements
answers and approvals; they do not approve implementation. Future approved
specifications must use this structure:

```
### SPEC-### — <feature>
Requirement IDs:
Objective:
Affected modules / files:
Functional design:
Interface contracts (props, function signatures, API schemas, error types):
Data structures:
External dependencies:
Security controls (or NOT APPLICABLE with justification):
Threats and mitigations:
Implementation sequence:
Testing requirements (automated/manual):
Acceptance criteria:
Risks / assumptions:
```

## 3. Baseline Technical Decisions / Constraints

- Keep React + Vite and plain CSS; do not introduce a UI framework, state
  library, router or dependency without approval.
- Preserve pure separation of generator/solver logic from React components.
- Keep client-side-only Phase 1 architecture unless a Phase 2 backend is
  explicitly approved.
- Existing interface names used by `App.tsx` (`generateSudoku`,
  `isGridValid`, `GameState`, etc.) are established contracts; changes require
  impact analysis recorded in the spec.
- Security control baseline and identified gaps are in
  `docs/harness/SECURITY_REVIEW.md`.

## 4. Open Design Items (require approved requirements first)

1. Test framework/strategy selection (none exists). **T-008:** prerequisite
   for all implementation tasks; recommendation in section 11, Q5 approval
   required.
2. Difficulty definition (clue count/removal strategy) for spec-level
   acceptance criteria. **T-008:** proposal in SPEC-001; Q3/Q14 approval
   required; 9×9 existing counts are preserved.
3. CSP/security header addition to CDK response headers policy. **T-008:**
   required prerequisite change in section 9 and SECURITY_REVIEW F-01.
4. Any Phase 2/3 design (auth, payments, backend, AI) — requires requirements
   readiness plus dedicated threat model. **T-008:** auth/persistence design
   proposal and expanded threat model added; still blocked on requirements and
   approvals. Payments and AI remain out of scope.

## 5. Current Architecture Cost and Scalability Assessment (T-008)

> **T-025 NOTICE — PARTIALLY SUPERSEDED.** §5.1 baseline bottleneck
> measurements remain valid historical context (multi-size/16×16 statements are
> re-scoped to 12×12 in §16.5). The AWS component prices, Option A cost model
> and 16×16 performance/UI scope in §5.2–§5.5 are **history**: Option A (AWS)
> was rejected by the user (T-024) and 16×16 was descoped. The **active**
> cost model P, verified non-AWS pricing (Vercel, Supabase, Render, Cloudflare)
> and Option B/C/D estimates are in §16.2–§16.3.

### 5.1 Verified bottlenecks and scalability limits

| Area | Evidence in source | Assessment / impact |
| --- | --- | --- |
| Grid solver | `src/sudokuSolver.ts:12-28` hard-coded box maps for 4/6/9 only; `:30-54` `isValid` scans row/column/box (`O(N)`); `:56-106` row-major recursive `solve`/`countSolutions` with no candidate sets or MRV. | Correct for existing sizes, but 12/16 return `undefined` box dimensions. 16×16 has 16 candidates per empty cell and a much larger search tree; uniqueness checks can become unpredictably slow. |
| Puzzle generator | `src/sudokuGenerator.ts:19-45` row-major randomized `fillGrid`; `:56-88` removes cells one by one and calls `new SudokuSolver(...).countSolutions(2)` from scratch for every candidate (up to N² full solves; `:76-80`); `:138-141` synchronous export. | Up to 256 uniqueness solves for 16×16 on the browser main thread: high risk of exceeding REQ-085 (no long task >250 ms, complete ≤5 s p95) and freezing input/rendering. |
| Size/clue configuration | `src/sudokuGenerator.ts:94-108` `removalRates` has only 4/6/9; `:100-103` dereferences `rates.default` (runtime error for missing sizes). Box geometry duplicated at `src/sudokuSolver.ts:12-28`, `src/sudokuGenerator.ts:94-98`, `src/components/SudokuGrid.tsx:19-26`. | Adding 16×16 (and optional 12×12) requires central configuration (REQ-062) and defined clue bands (REQ-063); otherwise runtime errors and geometry drift. |
| State and timer | `src/types.ts:1` `GridSize = 4 \| 6 \| 9`; `src/App.tsx:12` `initialGrid` outside `GameState`; `:15-27` timer derives elapsed from `Date.now() - startTime`; `:41` deep copy via JSON. | Saved sessions cannot currently represent the original puzzle or accurate resume without changing state shape; resume must store elapsed seconds/ms, not a wall-clock start (REQ-051/REQ-058). |
| Cell updates and UI | `src/App.tsx:44-77` recreates the entire grid on each edit; `src/components/SudokuCell.tsx:37-46` renders an `<input>` for every cell including fixed cells; `src/components/GameSetup.tsx:13-19` lists only 4/6/9; `src/components/SudokuGrid.css:19-29` has no size-12/16 templates; `src/App.tsx:89-113` uses blocking `alert`. | 256-cell rendering/editing needs memoized rows/cells and selected-cell/number-pad input for legibility and accessibility (REQ-066/086/087). Alerts are not suitable accessible notifications. |
| Persistence/auth | No fetch/storage/auth code in `src/`; `GameState` has no schema version, session ID, or persistence metadata. | Identity, cloud persistence, autosave, conflict handling, deletion and retention are greenfield (Sections 6 and 8). |
| Hosting/security headers | `cdk/lib/sudoku-genai-stack.ts:31-37` S3 CORS `*`; `:53-89` headers policy has no CSP; `:101-142` CloudFront/S3 deployment. `.github/workflows/deploy.yml:61-66,98-103` long-lived AWS keys; `:84-115` CDK deploy on commit-message token with `--require-approval never`. | Static delivery itself scales well, but CSP/F-01, CORS/F-02, CI credentials/F-03 and deploy gates/F-04 must be addressed before adding auth-bearing APIs. Workflow `aws s3 sync --cache-control max-age=31536000,public` applies to all files, including `index.html`; hashed assets need immutable caching, `index.html` needs no-cache for safe releases. |
| Tests/CI | `package.json:6-11` has lint/build/verify only; `cdk/package.json:6-12` no tests; workflow has no test/audit step. | No automated regression safety for solver/generator changes or security controls (F-06). Test framework approval (Q5) is a prerequisite. |

**Scalability conclusion (current):** the static S3/CloudFront delivery scales
for any expected audience at effectively fixed cost, and puzzle computation is
distributed to each player's browser (no server CPU). The application-level
limits are algorithmic (solver/generator) and stateful (in-memory-only game,
no resume), not CDN capacity. 16×16 must not be exposed with the current
synchronous generator/solver without a worker and a bounded-time algorithm.

### 5.2 Current static-site cost (all prices verified 2026-12-19 access)

The existing architecture has no per-user backend cost. For 100 / 1,000 /
10,000 / 100,000 monthly visitors, the following apply subject to traffic
volume and free-tier limits:

- **CloudFront (pay-as-you-go):** always-free tier includes 1 TB data transfer
  out per month, 10,000,000 HTTP(S) requests per month, 2,000,000 CloudFront
  Function invocations, free origin fetches from S3 and free SSL. HTTPS
  requests beyond the free allowance are listed at $0.01 per 10,000
  (US/EU example); data transfer out beyond 1 TB at $0.085/GB for the next tier
  (US/EU example). Flat-rate plans also exist (Free $0/mo, Pro $15/mo, Business
  $200/mo, Premium $1,000/mo) but are not required for baseline assumptions.
  At 100k visitors with ~30 asset requests and ~1–5 MB per visitor, monthly
  usage is roughly 3–5M requests and 100–500 GB, still inside the always-free
  tier. Exceeding 1 TB or 10M requests adds usage-based charges.
- **S3:** the pricing page confirms 100 GB/month of data transfer out to the
  internet free and free data transfer from S3 to CloudFront; storage/request
  unit tables were not reliably extracted from the fetched page — specific S3
  storage/request rates are **UNVERIFIED** (check the AWS S3 pricing page
  before relying on them). Website payload is small (well under 1 GB) and has
  no user uploads.
- **Route 53:** $0.50/month per hosted zone for the first 25 hosted zones;
  $0.40 per million queries; alias queries to CloudFront/API Gateway are free.
  Domain registration varies by TLD and was **UNVERIFIED** (not extracted).
- **ACM:** public certificates used with CloudFront/API Gateway have no
  additional charge.
- **GitHub Actions:** standard runners are free for public repositories;
  GitHub Free private repositories include $12/month of compute (for example
  Linux 2-core at $0.006/min, 1-core at $0.002/min; Windows $0.010/min; macOS
  $0.062/min). The repository is public (`PROJECT_PROFILE.md`), so CI cost is
  $0 assuming it remains public.

**Baseline total:** $0/month if the default CloudFront domain is used and
free tiers hold; approximately $0.50/month with a Route 53 hosted zone for a
custom domain. Optional GitHub private-repo minutes, S3 request/storage
charges, domain registration and CloudFront overage are extra.

### 5.3 Cost assumptions used for backend options (section 6)

All option estimates are order-of-magnitude planning figures, **not quotes**,
in USD per month, US East (N. Virginia) on-demand/list prices accessed
2026-12-19, excluding taxes, support plans, free-tier expiration, Google
OAuth/Google Cloud verification costs and domain registration. Model profile
`P`:

- Signed-in monthly active users (MAU); guest play adds only static CDN
  traffic (covered above).
- 40 authenticated API calls/MAU/month (20 reads, 20 writes); this is a
  planning assumption, not a measured workload. Sync traffic is linear in
  calls; write-heavy use (200+ calls/MAU) can multiply infrastructure cost
  by ~5–10× while Cognito MAU charges stay unchanged.
- Average stored data per signed-in MAU: 3 active sessions × 4 KB + 10
  completed-game summaries × 1 KB + profile/progress 2 KB ≈ 24 KB (enforced
  limits: ≤20 active sessions, ≤64 KB per active session, ≤100 completed
  summaries).
- Lambda execution: 128 MB, 50 ms average, x86; API Gateway HTTP API priced
  without assuming the 12-month new-account free tier (steady state).
- Shared static hosting/Route 53 cost from section 5.2 is shown separately as
  $0–$0.50/month.

### 5.4 Verified pricing inputs (accessed 2026-12-19)

| Service | Verified input | Source URL |
| --- | --- | --- |
| AWS Cognito | Lite/Essentials free tier: 10,000 MAU/month per account for sign-in via Cognito or social IdP (Google federation); SAML/OIDC federation is 50 MAU free. Essentials (default for new pools) $0.015/MAU above free; Plus $0.020/MAU with no free tier; Lite tiered at $0.0055/MAU for the first paid tier (example in pricing page) then lower tiers. Essentials supports refresh-token rotation; multi-region add-on $0.0045/MAU (not assumed). Tier details must be verified during implementation. | https://aws.amazon.com/cognito/pricing/ |
| AWS Lambda | Free tier 1M requests + 400,000 GB-s/month; $0.20/million requests; x86 $0.0000166667/GB-s; Arm $0.0000133334/GB-s; 512 MB ephemeral storage included; free same-region data transfer to S3/DynamoDB. | https://aws.amazon.com/lambda/pricing/ |
| Amazon DynamoDB (on-demand) | Standard table examples: $0.6250/million writes, $0.125/million reads, $0.25/GB-month storage; free tier includes 25 GB storage (and provisioned 25 WCU/25 RCU + 2.5M stream reads; some example terms differ — verify account-level free-tier applicability). PITR $0.20/GB-month, on-demand backups $0.10/GB-month, restore $0.15/GB; no charge for inbound or same-region AWS data transfer; Streams $0.02/100k after 2.5M free reads. | https://aws.amazon.com/dynamodb/pricing/on-demand/ |
| Amazon API Gateway | HTTP API $1.00/million requests for the first 300M, then $0.90/million (page example); REST API $3.50/million; new AWS customers have a 1M HTTP API calls/month free tier for 12 months (not assumed in steady state); new AWS customers from July 15, 2025 may receive up to $200 credits. | https://aws.amazon.com/api-gateway/pricing/ |
| Amazon CloudFront | Always-free: 1 TB DTO/month, 10M HTTP(S) requests/month, 2M function invocations, free S3 origin fetches, free SSL; US/EU HTTPS requests $0.01 per 10,000 after allowance; DTO $0.085/GB for next 9 TB (US/EU); invalidations first 1,000 paths/month free then $0.005/path. | https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/ |
| Amazon Route 53 | $0.50/hosted zone/month first 25 zones; $0.40/million queries; alias queries to CloudFront/API Gateway free; domain registration TLD-dependent (**UNVERIFIED**). | https://aws.amazon.com/route53/pricing/ |
| AWS Certificate Manager | Public ACM certificates for ACM-integrated services at no additional charge; paid ACM plans (Essentials $500/mo, Pro $2,000/mo) are not required. | https://aws.amazon.com/certificate-manager/pricing/ |
| GitHub Actions | Standard runners free for public repos; GitHub Free private repos include $12/month compute; Linux 2-core $0.006/min, Linux 1-core $0.002/min, Windows $0.010/min, macOS $0.062/min; artifact storage $0.25/GB-month; cache $0.07/GB-month; 500 MB artifact storage on Free. | https://docs.github.com/en/billing/concepts/product-billing/github-actions |
| Amazon S3 | Free tier 100 GB/month DTO to internet; free S3→CloudFront transfer; per-GB storage and request unit rates **UNVERIFIED** from fetched page. | https://aws.amazon.com/s3/pricing/ |
| Supabase | Free $0/mo: unlimited API requests, 50,000 MAU, 500 MB DB, 5 GB egress, 1 GB storage, projects paused after 1 week inactivity, 2 active projects, no automatic backups. Pro from $25/mo: includes 100,000 MAU then $0.00325/MAU, 8 GB disk then $0.125/GB, 250 GB egress then $0.09/GB, 7-day daily backups, not paused, $10 compute credit; Team $599/mo; PITR add-on listed from $100/mo per 7 days (verify exact tiering); SAML SSO $0.015/MAU after 50; Edge Functions 500k free/2M Pro; compute add-ons from $10. | https://supabase.com/pricing |
| Firebase | Spark no-cost: Auth 50,000 MAU (Tier 1, social/email), Firestore 1 GiB stored, 10 GiB/month egress, 20k writes/day, 50k reads/day, 20k deletes/day; Blaze is pay-as-you-go. Identity Platform Tier 1: 0–50k free, 50k–100k $0.0055/MAU, 100k–1M $0.0046/MAU, 1M–10M $0.0032/MAU, 10M+ $0.0025/MAU; OIDC/SAML federation $0.015/MAU after 50; Cloud Functions 2M invocations/month free then $0.40/M, 400K GB-s free. Firestore paid unit rates beyond Spark quotas were **UNVERIFIED** (page defers to Google Cloud pricing). | https://firebase.google.com/pricing and https://cloud.google.com/identity-platform/pricing |

### 5.5 Cost estimates at 100 / 1,000 / 10,000 / 100,000 signed-in MAU

**Option A — AWS-native (Cognito + API Gateway HTTP API + Lambda + DynamoDB), model P:**

| MAU | Cognito Lite | Cognito Essentials | API GW + Lambda + DynamoDB | Static/CDN/Route 53 | Total (range) |
| --- | --- | --- | --- | --- | --- |
| 100 | $0 (free tier) | $0 (free tier) | <$0.01 | $0–$0.50 | ~$0–$0.50 |
| 1,000 | $0 | $0 | ~$0.04–$0.10 | $0–$0.50 | ~$0.04–$0.60 |
| 10,000 | $0 | $0 | ~$0.40–$1.00 | $0–$0.50 | ~$0.40–$1.50 |
| 100,000 | $495 (90,000 × $0.0055) | $1,350 (90,000 × $0.015) | ~$5–$7 | $0–$0.50 | Lite ~$500–$505; Essentials ~$1,355–$1,360 |

Derivation at 100k: 4M API Gateway calls × $1/M = $4.00; Lambda requests
(4M − 1M free) × $0.20/M = $0.60 and compute ~25,600 GB-s (inside 400,000
GB-s free = $0); DynamoDB 2M writes × $0.625/M = $1.25, 2M reads ×
$0.125/M = $0.25, storage ~2.4 GB × $0.25/GB-month = $0.60; API Gateway free
tier for new accounts expires after 12 months and was not assumed. At 10k,
API Gateway ~$0.40, Lambda in free tier, DynamoDB ~$0.15, storage inside free
tier (subject to free-tier caveat), total <$1.00. Cognito Lite/Essentials free
tier covers 10,000 social MAU; prices exclude tier feature differences (see
section 6.2).

**Option B — Supabase (Auth + Postgres/RLS, optional Edge Functions), model P:**

| MAU | Free plan (dev/eval only) | Pro plan | Notes |
| --- | --- | --- | --- |
| 100 / 1,000 / 10,000 | $0 if within 500 MB DB/5 GB egress, but pauses after 1 week inactivity and has no automatic backups | $25/mo | Production requires Pro for no pause and daily backups. |
| 100,000 | n/a for production | $25/mo base if within included 100k MAU, 8 GB disk, 250 GB egress | Beyond 100k: +$0.00325/MAU; storage beyond 8 GB $0.125/GB; egress beyond 250 GB $0.09/GB; PITR/longer backups extra. |

Model P storage (~2.4 GB) and expected egress (~10–20 GB) fit Pro's included
allowances at 100k. Price excludes additional compute add-ons beyond the $10
Pro credit, PITR (listed from $100/mo per 7-day increment; verify), and Team
$599/mo. Free plan is not production-suitable for this product because of
inactivity pausing, two-project limit and no automatic backups.

**Option C — Firebase (Auth/Identity Platform + Firestore), model P:**

| MAU | Spark / free quota | Paid entry estimate | Notes |
| --- | --- | --- | --- |
| 100 / 1,000 | $0 | $0 | Well inside Auth 50k MAU and Firestore daily quotas. |
| 10,000 | $0 | ~$0 | ~6.7k writes/day and ~6.7k reads/day in model P, inside 20k writes/day and 50k reads/day; storage ~0.24 GiB < 1 GiB. Heavier sync can exceed daily write quota. |
| 100,000 | n/a | ≥ $275/mo + Firestore overage (**UNVERIFIED**) | 50,000 paid MAU (100k − 50k free) × $0.0055 = $275/mo; model P writes (~66.7k/day) and reads (~66.7k/day) exceed free daily quotas and storage ~2.4 GiB > 1 GiB, so Firestore charges apply at rates not extracted from the fetched pricing page. Blaze has pay-as-you-go with no fixed platform fee; Identity Platform Tier 2 (SAML/OIDC) differs ($0.015/MAU after 50) but Google federation is Tier 1. |

**Option D — Custom Google OIDC + DynamoDB (no Cognito), model P:**

| MAU | Cognito | AWS API/Lambda/DynamoDB (+~50% auth/session traffic) | Total cloud bill | Notes |
| --- | --- | --- | --- | --- |
| 100 / 1,000 / 10,000 | $0 | <$0.01 / ~$0.10 / ~$1–$2 | ~$0–$0.50 / ~$0.10–$0.60 / ~$1–$2.50 | Small request volumes. |
| 100,000 | $0 | ~$10–$15 | ~$10–$15.50 | Assumes ~6M API calls/MAU-year basis (60 calls/MAU), ~3M writes/reads-equivalent, ~2.4 GB storage; Google OAuth has no per-MAU fee documented but Google Cloud OAuth verification/pricing was not reviewed (**UNVERIFIED**). Excludes substantial engineering, audit and incident-response cost of custom auth. |

Cloud bills are not total cost of ownership: options B/C/D introduce new
vendors, SDKs, consent/DPA review, vendor-specific token persistence defaults
and migration/lock-in considerations; option D adds custom authentication and
session-management code with the highest security burden.

## 6. Identity and Persistence Platform Options and Recommendation (T-008)

> **T-025 NOTICE — SUPERSEDED.** The T-008 recommendation (Option A, AWS
> Cognito/API Gateway/Lambda/DynamoDB) was **rejected by the user as too
> expensive** (T-024) and must not be implemented. §6 is kept as history and
> comparison context. The **active** platform options (B: Vercel + Supabase;
> C: Render FastAPI + Supabase; D: Cloudflare + Supabase/D1), component mapping
> and recommendation (Option B) are in §16.2–§16.3.

### 6.1 Evaluation criteria

Criteria, in priority order for this repository: (1) meets REQ-040–045 and
REQ-080–090 security/privacy requirements; (2) fit with existing React/Vite +
AWS CDK/S3/CloudFront delivery and maintainability; (3) secure Google OIDC
handling without shipping client secrets or browser-persisted refresh tokens;
(4) predictable operating cost at 100–100,000 MAU; (5) team operational
burden and available testability; (6) new accounts/dependencies requiring
user approval. Switching frameworks (React/Vite) or adopting payments/AI is
not justified by this scope.

### 6.2 Options compared

| Criterion | A — AWS native: Cognito + API Gateway HTTP API + Lambda + DynamoDB | B — Supabase Auth + Postgres/RLS | C — Firebase Auth + Firestore | D — Custom Google OIDC + DynamoDB |
| --- | --- | --- | --- | --- |
| Google federation | Cognito user pool with Google as social/OIDC IdP; Managed Login/hosted UI or OAuth code flow. | Supabase Auth Google provider, built-in OAuth. | Firebase Auth Google provider, built-in OAuth. | App-owned OAuth 2.0/OIDC code flow + PKCE with Google Cloud client. |
| Token verification / API auth | API Gateway HTTP API JWT authorizer validates Cognito JWT (issuer, audience, expiry, signature via JWKS); handlers check token-use/claims; mapping to Google `sub` must be implemented and tested (REQ-041). | Supabase JWT verified by PostgREST/RLS; Edge Functions verify JWT; trust anchored in RLS policies. | Firebase ID token verified by Firebase Security Rules and/or Admin SDK in Cloud Functions; rules are the authorization boundary. | Own Lambda verifies Google ID token (JWKS, iss, aud, exp, nonce) directly; own session cookie/token issuance and revocation required. |
| Storage / integrity model | DynamoDB single-table per owner; conditional writes for optimistic versioning; transactions for completion/limits/deletion; no direct client DB access. | Postgres relational schema with row-level security; constraints/transactions; direct client SDK writes unless a server layer is added. | Firestore document store with security rules; client SDK direct access common; atomic transactions available. | DynamoDB single-table like A, plus own session store. |
| Fit with existing repo | Highest: same AWS account/IAM/CloudFront/CDK; backend added as a separate CDK stack; backend IAM follows existing deployment model. | Medium: new vendor/account, separate dashboard, client SDK dependency; app stays on S3/CloudFront. | Medium: new Google/Firebase project and SDK; app stays on S3/CloudFront. | Medium-high infrastructure reuse, but largest custom code and security ownership. |
| Token handling fit with REQ-083 | Managed login supports Authorization Code + PKCE for public SPA client; recommendation below keeps access token in memory and does not store refresh token in browser-readable storage; app can discard refresh token and re-authenticate via Cognito session. Tier/feature verification needed. | Supabase JS defaults to browser storage for session/refresh token; must configure custom/in-memory storage or BFF, otherwise conflicts with REQ-083. | Firebase JS defaults to IndexedDB/localStorage persistence; `inMemoryPersistence` avoids persistence but loses session on reload; must be explicitly configured and verified. | Fully controllable (HttpOnly Secure SameSite cookie session or memory token), but must build rotation/revocation/CSRF/session-store logic. |
| Authorization security | No direct data-store credentials in browser; every request passes API authorizer; owner partition key derived server-side from validated claims; 404 for non-owned records. | Depends on correctness of every RLS policy and grants; misconfiguration is a data leak; must test two-account isolation with direct client calls. | Depends on correctness of Firestore rules; misconfiguration is a data leak; rules testing required against emulator. | Under our control but entirely our implementation risk; IDOR/authorization bugs are more likely without a proven framework. |
| Abuse/rate control | API Gateway throttles + WAF (verify HTTP API integration) + handler per-user fixed-window counter; Cognito quotas. | Supabase rate limits/abuse controls per plan; verify limits/SLA; client writes harder to throttle per-user. | Firebase/Identity Platform quotas and App Check options; verify service limits/SLA. | Build all throttling/abuse controls in Lambda/API Gateway/WAF; same AWS primitives but more custom logic. |
| Ops and security burden | Moderate: managed OIDC, JWT authorizer, DynamoDB backups/PITR, CloudWatch, CDK; need Cognito configuration and Google client secret handling. | Low-moderate DB ops (managed), but RLS design/review, backups (7-day on Pro; longer/PITR extra), vendor pause on Free. | Low-moderate managed ops; Firestore rules/indexes/quota management; paid rates need verification. | High: custom auth code, key rotation, session revocation, cookie/CSRF, audit, incident response. |
| Cost at 100 / 1k / 10k / 100k MAU (model P) | ~$0–0.50 / ~$0.04–0.60 / ~$0.40–1.50 / ~$500–505 (Lite) or ~$1,355–1,360 (Essentials) | Pro $25/mo up to 100k MAU if within disk/egress; free not production-suitable; beyond-100k and storage/egress extras | $0 within Spark quotas through ~10k; ≥$275/mo + Firestore overage (UNVERIFIED) at 100k | ~$0–0.50 / ~$0.10–0.60 / ~$1–2.50 / ~$10–15.50 cloud bill + large engineering cost |
| Lock-in / portability | Medium (Cognito + DynamoDB API); data export feasible; AWS existing vendor. | Medium-high (Postgres is portable; Auth/RLS/SDK integrations less so). | High (Firebase Auth/Firestore SDK/rules). | Low platform lock-in for data; high custom-code maintenance. |
| New approvals / dependencies | Google Cloud project/OAuth client; Cognito tier; Lambda bundler/auth client dependency; CDK stack. | New vendor, Supabase account/DPA, `@supabase/supabase-js`, SQL migrations. | New vendor, Firebase project, Firebase SDK; Firestore pricing verification. | Google Cloud OAuth client; custom backend session library/crypto code; all auth security owned by project. |

### 6.3 Recommendation

**Recommended: Option A, AWS-native**, with these selections to be explicitly
approved:

1. **Identity:** Amazon Cognito User Pool with **Google** as the only enabled
   identity provider (no email/password app sign-in, no additional IdPs).
   Prefer **Essentials** tier (new-pool default, offers refresh-token rotation
   and managed login) unless the user chooses **Lite** to reduce the cost above
   10k MAU; Lite feature differences (managed login/refresh-token rotation)
   must be verified against REQ-083 before selecting Lite. **Plus** is not
   required (no free tier and features not required by this scope).
2. **API:** API Gateway **HTTP API** with a Cognito JWT authorizer, exact-origin
   CORS and route throttles; five small Lambda handlers (or a single bundled
   handler with routes) for account/session/progress/completion/deletion and
   scheduled retention. Use Node.js 20 runtime to match CI (`PROJECT_PROFILE.md`).
3. **Data:** DynamoDB **on-demand** single table with owner-partitioned keys,
   point-in-time recovery (35-day maximum window; configure 35 days) and
   on-demand backup retention aligned to the approved backup window.
4. **Frontend auth:** Cognito Managed Login (or hosted UI) with Google
   federation and OAuth 2.0 Authorization Code + PKCE for a public SPA app
   client (no app-client secret). The app keeps access tokens in memory only
   and does not persist refresh tokens in browser-readable storage (REQ-083);
   on reload/expiry, re-authentication uses the Cognito/Google browser session
   via redirect. If seamless persistent login is required later, a BFF with
   HttpOnly/Secure/SameSite session cookies must be designed and approved
   separately.
5. **Frontend dependency:** obtain approval for one vetted OIDC/OAuth client
   library (candidate: `oidc-client-ts`) or an approved equivalent; do not
   hand-roll PKCE/token validation unless the user explicitly accepts that
   risk. Avoid a large framework (e.g., Amplify) unless bundle-size and
   dependency review justify it.
6. **Secret handling:** Google OAuth client secret is stored in AWS Secrets
   Manager and injected by reference into the Cognito IdP configuration so the
   plaintext is not committed, logged, echoed, or placed in frontend bundles;
   verify CloudFormation/template output contains no secret value and rotate
   on exposure. Google client ID, Cognito domain, app client ID and API URL are
   public configuration values delivered via build-time `VITE_*` variables.

**Why Option A:** it is the only option that fits the existing AWS/CDK,
CloudFront and GitHub deployment footprint without adding a new vendor/account
and still provides managed Google OIDC, standards-based JWT verification, a
no-direct-client-access data store with server-side owner enforcement, and
managed backups/retention primitives. It has a clear free tier through 10,000
social MAU and predictable scaling after that. Its main drawback is Cognito
cost at 100k+ MAU and AWS coupling; the Lite tier reduces the 100k MAU cost
from ~$1,350 to ~$495/month if its security features are acceptable. If cost
at 100k MAU dominates, Option B is the lowest-cost alternative (~$25/month at
100k within allowances) but requires new vendor onboarding, RLS security
review and non-default token-storage handling; Option C has unverified
Firestore overage costs and similar token/vendor considerations; Option D
saves Cognito fees but has the highest security and maintenance burden and is
not recommended for this small team. The recommendation does not approve any
option; section 13 lists approvals required.

## 7. SPEC-001 — Grid Expansion and Game Engine Extensibility

> **T-025 NOTICE — SUPERSEDED SCOPE.** The T-008 16×16 target in §7 is
> **descoped/deferred** (REQ-060 not required, T-024). **12×12 replaces 16×16**
> (REQ-061 confirmed: 3 rows × 4 columns boxes, symbols 1–12, ≈40 % Easy /
> ≈55 % Hard, selected-cell + number pad with 2-digit 10–12, WCAG 2.1 AA).
> The active 12×12 design (SPEC-001 Rev. T-025) is in **§16.5**; §7 is retained
> as the original 16×16 design history and general engine rationale.
> Rule-changing variants are not part of SPEC-001 (see §16.6).

**Status:** DESIGN PROPOSAL — CONDITIONAL. 16×16 is directed (REQ-060);
12×12 is proposed only (REQ-061, pending Q12/Q13); variants are proposals
only (REQ-070–079) and are not part of implementation tasks.

**Requirement IDs:** REQ-060 (16×16 confirmed), REQ-061 (12×12 conditional),
REQ-062–068, REQ-085–087; impacts REQ-001–011 regression (REQ-068).

**Objective:** Add 16×16 end-to-end (and make 12×12 a one-config addition if
approved) without regressing 4×4/6×6/9×9, while keeping generation on the
client, bounded in time, accessible, and testable.

**Affected modules / files (proposed ownership areas):**
`src/types.ts`; new `src/sudoku/config.ts` (central grid size configuration,
single source of box geometry and clue-removal bands); `src/sudokuSolver.ts`;
`src/sudokuGenerator.ts`; new `src/sudoku/solverCore.ts` (or equivalent pure
bitmask/MRV implementation) and `src/workers/puzzle.worker.ts`; new
`src/hooks/usePuzzleGeneration.ts` (worker lifecycle/loading/cancel/retry);
`src/App.tsx`; `src/components/GameSetup.tsx`, `SudokuGrid.tsx`,
`SudokuCell.tsx`, `GameControls.tsx`, new `NumberPad.tsx`/`StatusMessage.tsx`;
`SudokuGrid.css`/`SudokuCell.css`/`GameControls.css`; tests under `tests/` or
co-located `*.test.ts(x)`; `vite.config.ts` only if worker/test config needs
changes.

**Functional design:**

1. **Central size configuration (REQ-062).** One typed map, consumed by
   solver, generator, renderer and setup:
   ```ts
   export type GridSize = 4 | 6 | 9 | 16; // add 12 only after Q12 approval
   export interface GridConfig {
     size: GridSize;
     boxHeight: number;
     boxWidth: number;
     boxesPerRow: number;   // size / boxWidth
     symbols: number;       // 1..size
     removal: { easy: number; hard: number; default: number }; // cells removed
     allowDifficulty: boolean;
     generationBudgetMs: number;
   }
   export const GRID_CONFIGS: Record<GridSize, GridConfig> = { ... };
   ```
   Existing values preserved: 4×4 box 2×2, remove 4; 6×6 box 2×3, remove 12;
   9×9 box 3×3, remove 35 (easy) / 50 (hard) — matching current
   `src/sudokuGenerator.ts:94-98`. Proposed 16×16: box 4×4; removal targets
   Easy ≈ 40% (~102 cells) and Hard ≈ 55% (~141 cells), subject to Q14 and
   playability/uniqueness evaluation; if Q14 changes targets, only config
   changes. Proposed 12×12 when approved: box height 3 × width 4 (Q13),
   removal Easy ≈ 35% (~50) and Hard ≈ 50% (~72), also pending Q12–Q14.
   Every size must have an entry; no `rates.default` dereference on
   `undefined` (`src/sudokuGenerator.ts:100-103` bug removed).

2. **Bitmask + MRV pure solver (REQ-060/062/063).** Rewrite solver core with
   per-row, per-column and per-box bitmasks (32-bit JS numbers suffice for
   up to 16 symbols), candidate set = `FULL_MASK & ~(rowMask | colMask |
   boxMask)`, box index `(row / boxHeight) * boxesPerRow + (col / boxWidth)`.
   Choose the empty cell with the fewest candidates (MRV; deterministic
   tie-break row-major) for solve and solution counting. `countSolutions`
   exits at limit (default 2). Random complete-grid fill shuffles candidate
   symbols and uses MRV. Keep pure functions/classes separate from React
   (baseline constraint) and export compatibility wrappers if needed:
   `generateSudoku(size, difficulty?): Cell[][]` may remain for synchronous
   test/legacy use, while UI uses the worker API. `isGridValid` retains its
   signature. Input validation rejects wrong dimensions, non-integer or
   out-of-range values (0..size), and duplicate fixed clues; `isGridValid`
   handles empty (0) cells as today.

3. **Bounded generation and uniqueness (REQ-060/063/067/085).**
   Generator fills a complete valid grid, then removes cells in shuffled
   order while preserving unique solution via `countSolutions(2) === 1`.
   Add a monotonic operation/time budget per requested size/difficulty and a
   maximum attempt count; return either a unique-solution puzzle (achieving
   target removals or a clearly reported best feasible unique puzzle only if
   within approved policy) or a structured failure for retry. Never return a
   partially initialised grid or a non-unique puzzle. 9×9 removal counts and
   behaviour remain unchanged. If uniqueness cannot be achieved within
   budget, surface `GENERATION_FAILED` with Retry; optional pre-generated
   puzzle-pack fallback is a product/semantic change requiring approval and
   is not implemented by default. A seeded PRNG hook supports future daily
   challenge (REQ-075) without implementing it.

4. **Web Worker execution (REQ-085).** New module worker via Vite
   (`new Worker(new URL('../workers/puzzle.worker.ts', import.meta.url),
   { type: 'module' })`) with request IDs. Protocol:
   `{ type: 'generate'; requestId; size; difficulty? }` →
   `{ type: 'progress'; requestId; phase; percent? }` |
   `{ type: 'result'; requestId; puzzle: Cell[][] }` |
   `{ type: 'error'; requestId; code; message }`; client can send `cancel` and
   will `terminate()`/recreate the worker as needed. Selecting 16×16 must
   immediately show a loading state (<100 ms feedback) and keep the main
   thread responsive (no single long task >250 ms); complete target ≤5 s p95
   on the named reference device (to be defined with Q8) or fail gracefully.
   Worker creation/termination errors also produce a recoverable error.

5. **Setup and UI for 16×16 (REQ-060/064–066/085–087).**
   - `GameSetup` reads enabled sizes from config (initially 4, 6, 9, 16;
     include 12 only after Q12 approval); difficulty is shown when
     `config.allowDifficulty` (9 and 16; 12 if enabled), preserving 4/6 no
     difficulty. Starting a game disables duplicate starts, shows generating
     state, and handles retry/cancel/back without stale state.
   - `SudokuGrid` derives box geometry and CSS `--grid-size`, `--box-height`,
     `--box-width` from config; CSS uses `repeat(var(--grid-size), 1fr)` or
     explicit size classes generated from allowed sizes; border classes use
     config geometry (`getCellClasses`). Remove duplicated geometry maps.
   - `SudokuCell` supports values 1..size including 10–16; accepts only
     integer digits for the range, clears on empty, ignores invalid input, and
     replaces a value predictably (typing a new symbol). Use a selected-cell
     input plus a number pad (Q21 recommended) for all sizes or at minimum
     16×16: tap/click selects a cell; arrow keys move selection; the selected
     cell has an accessible editor (`inputMode="numeric"`, `maxLength=2` for
     >9) and number pad buttons 1..size + Clear, each ≥44×44 px touch target.
     Fixed clues are read-only and visually distinguishable by weight/border
     as well as color; values 10–16 are displayed in legible text
     (≥16 px effective or magnified selected-cell editor) with no horizontal
     page scroll at 320 px / 200% zoom except an explicitly scrollable/pannable
     grid container.
   - Rendering 256 cells: one cell per coordinate, stable keys, memoized
     cell/row components and stable callbacks; only the changed row/cell is
     recreated (`src/App.tsx:44-77` currently maps all cells). Target input
     update <100 ms (REQ-066/085).
   - Accessibility (WCAG 2.1 AA per Q24): grid semantics (`role="grid"` or
     equivalent), accessible names including row, column, editable state and
     value, visible focus, keyboard-only play, selected-cell state, fixed vs
     editable distinction not by color alone; replace `window.alert` with an
     inline `role="status"`/dialog live region for check/completion/errors
     (REQ-086). Automated axe criteria and a recorded manual screen-reader
     check are required.

6. **State/timer changes required for size expansion and resume.** Extend
   `GameState` migration in SPEC-002: include `initialGrid` inside saved game
   data (remove separate `initialGrid` state or derive from a canonical
   `puzzle` field), store `elapsedMs` + timer running/paused state instead of
   only wall-clock `startTime`, and keep `size` as the extended `GridSize`.
   Reset restores original puzzle and sets elapsed to 0; undo remains
   per-move and fixed cells immutable (REQ-003/005/007). Move history must be
   bounded/compactly serializable for 16×16 under the 64 KB session limit;
   completion detection remains "all cells filled and valid" (with
   fixed-clue preservation enforced by the UI/validator).

**Interface contracts:**
- Keep `generateSudoku(size, difficulty?): Cell[][]` and
  `isGridValid(grid: number[][], size: GridSize): boolean` signatures.
- New pure exports: `getGridConfig(size): GridConfig`;
  `solveGrid(grid: number[][], config: GridConfig): number[][] | null`;
  `countSolutions(grid: number[][], config: GridConfig, limit?: number):
  number`; `validateGridShape(...)`; worker messages above.
- Component props: `GameSetup` may accept optional `generating`/`error`
  callbacks/props; `SudokuGrid` keeps `grid, size, onCellChange` and may add
  `selectedCell`, `onSelectCell`, `readOnly`/`ariaLabel` support;
  `SudokuCell` keeps cell change contract, adding accessible label/selected
  state; new number pad callback `onPickNumber(value: number | 0)`.
- Error type: `{ code: 'GENERATION_FAILED' | 'GENERATION_TIMEOUT' |
  'UNSUPPORTED_SIZE' | 'INVALID_GRID'; message: string; retryable: boolean }`.

**Data structures:** `GridConfig` above; `Cell`, `Move`, `Difficulty`
unchanged; `GameState` extended with `puzzle`/`initialGrid` (or canonical
`puzzle: number[][]`), `elapsedMs`, `timerStatus`, `schemaVersion`,
`sessionId?`; existing UI properties `grid`, `size`, `difficulty`, `isComplete`,
`moveHistory` remain available through an adapter to avoid unnecessary
regressions. Compact move representation (array of `[row, col, previous,
next]` or equivalent) with a max length/payload guard; `Move` public type may
remain for compatibility.

**External dependencies:** none required for core solver/worker (browser Web
Worker API, TypeScript, React, Vite). Test framework/dependencies require Q5
approval; no new runtime dependency is needed for grid expansion.

**Security controls:**
- Input validation (client): size allowlist; grid coordinates in bounds;
  values integer 1..size or 0; fixed clues immutable; reject unsupported
  sizes and malformed persisted sessions.
- Output handling (client): React text rendering only (no innerHTML/eval);
  worker messages validated before use; generation errors show generic safe
  messages without stack traces; CSP in section 9 remains enforced.
- Availability/abuse: worker time budget + cancel + retry prevents main-thread
  freeze and runaway CPU; no network calls added; imposing a max supported
  size prevents arbitrary user-supplied N causing resource exhaustion.
- Data integrity: unique-solution guarantee checked before presenting puzzle;
  fixed cells preserved; regression tests for 4/6/9 clue counts.
- Threats/mitigations: malicious localStorage draft with oversized/invalid
  grid -> schema validation and size caps before hydration; worker error ->
  graceful failure, never partial game; XSS via corrupted saved state ->
  text-only rendering and validation. Residual: very slow devices may hit
  5 s budget, mitigated by retry/fallback (and optional puzzle pack if
  approved).

**Implementation sequence:** T-010 test baseline → T-011 config + bitmask/MRV
solver → T-012 worker generator/budget → T-013 state/timer/session model →
T-014 UI/accessibility (see section 10). T-011 and T-012 must land before
enabling 16×16 in setup; T-013/T-014 can proceed after config interfaces are
fixed.

**Testing requirements:** unit tests for config uniqueness/geometry all
sizes; solver validity, uniqueness counting, MRV correctness, invalid inputs;
generator unique-solution and clue-count bands for 4/6/9 (exact) and 16×16
(proposed bands, retries accounted); performance benchmark for 16×16 p95
generation and long-task check in browser; component tests for setup sizes,
256-cell rendering, border classes, multi-digit entry, number pad, keyboard
navigation, accessible labels and live-region messages; regression suite for
existing REQ-001–011; optional 12×12 tests only if approved. Manual checks:
320/768/1024/1440 px, 200% zoom, screen-reader walkthrough, touch targets.

**Acceptance criteria:**
- 16×16 appears in setup (only after approval to implement), generates
  unique-solution puzzles with values 1–16 and 4×4 boxes, all existing
  controls work, UI remains responsive (REQ-060, REQ-066, REQ-085–087).
- 4/6/9 `GRID_CONFIGS` box dimensions/removal counts match baseline
  (`src/sudokuGenerator.ts:94-98`, `src/sudokuSolver.ts:12-28`) and regression
  tests pass (REQ-068).
- Geometry lives only in config; adding a size requires one config entry plus
  CSS/tests (REQ-062); generation failure is recoverable (REQ-067).
- Generation bounds/feedback/accessibility criteria evidenced by tests; no
  automated test is claimed passed without evidence recorded in QAR_REPORT.

**Risks / assumptions:** 16×16 uniqueness generation may still be slow on
low-end devices; clue targets are unapproved proposals; Q21 input model and
Q24 accessibility target need confirmation; 12×12 and variants are not
approved; solution validation assumptions in save/completion depend on
SPEC-002.

## 8. SPEC-002 — Google Authentication, Persistence, Progress and Account Lifecycle

> **T-025 NOTICE — SUPERSEDED.** §8 designs the rejected Option A stack
> (Cognito, API Gateway, Lambda, DynamoDB, Secrets Manager, CDK). It is kept as
> history. Requirements Q9–Q24 are now confirmed (T-024) and guest-draft
> migration (REQ-046) is confirmed. The **active** SPEC-002 Rev. T-025 on the
> recommended Option B stack (Vercel Functions BFF + Supabase Auth/Postgres)
> — including the token/session model options and recommendation, Postgres
> schema/RLS, API contracts, guest migration, deletion and backup conflict —
> is in **§16.4**. AWS-specific components must not be implemented.

**Status:** DESIGN PROPOSAL — BLOCKED on requirements Q9–Q24 and approvals;
recommended platform is Option A from section 6. Assumed answers (recommended
answers in `REQUIREMENTS.md` §13) are explicitly assumptions, not approvals:
Q9 guest play preserved and sign-in optional only for cloud progress/saved
sessions; Q10 cross-device sync; Q11 recommended metric set; Q17 24-month
inactivity, 30-day primary deletion, 35-day backup expiry; Q18 debounced
autosave + Save & exit; Q19 20 active sessions/100 completed games; Q20 local
offline play; Q22 email + optional display name, no avatar; Q24 WCAG 2.1 AA.
Any different answer changes scope and requires re-review.

**Requirement IDs:** REQ-040–045, REQ-050–059, REQ-080–090; supports
REQ-050–059 schema versioning and REQ-042 token expiry; preserves REQ-024
(guest mode collects no personal data unless signed in) by keeping guest play
local-only by default. Open guest-to-account migration is noted in section 13.

**Objective:** Allow optional Google sign-in, save/resume and cross-device
progress in a secure, owner-scoped serverless backend, while preserving guest
play, offline/local resilience, bounded per-user data, accurate timer restore
and privacy-compliant deletion.

### 8.1 Target architecture (Option A)

```
Browser (React SPA on CloudFront/S3)
  |-- guest/local draft (IndexedDB/localStorage; no tokens)
  |-- sign-in redirect -> Cognito Managed Login domain -> Google OIDC
  |       callback code + PKCE -> SPA exchanges at Cognito token endpoint
  |       access token kept in memory; refresh token not persisted
  |-- HTTPS + Bearer access token
  v
API Gateway HTTP API (exact-origin CORS, throttles, JWT authorizer)
  |-- authorizer: Cognito issuer/audience/signature/expiry
  v
Lambda handlers (Node 20, least-privilege IAM)
  |-- validate claims (token_use=access, client_id) + derive owner from Google sub
  |-- validate/schema-check payloads, ownership, limits, idempotency
  |-- Cognito Admin APIs for account deletion/revocation (scoped)
  v
DynamoDB single table (on-demand, PITR 35 days)
  |-- PK USER#<googleSub> ; SK PROFILE | SESSION#<id> | GAME#<ts>#<id> | PROGRESS | RATE#<window>
CloudWatch logs/metrics/alarms (sanitized; no PII/tokens)
EventBridge scheduled Lambda (weekly inactive-account cleanup, backup hygiene)
Secrets Manager -> Cognito Google IdP client secret (server-side reference)
```

Responsibility boundaries: S3/CloudFront continues serving static assets and
applies security headers/CSP; Cognito and Google own authentication
credentials/session; API Gateway performs token signature/issuer/audience/
expiry enforcement; Lambda owns authorization/data validation; DynamoDB owns
persistence; the browser owns presentation and local guest/unsynced draft
state. No direct browser access to Cognito/API data stores exists; no AWS
credentials are exposed to the browser.

### 8.2 Authentication and identity flow (REQ-040–045, REQ-083)

1. **Google Cloud setup (approval required):** create a Google Cloud project
   and OAuth 2.0 Web application client; configure exact authorized redirect
   URIs (Cognito callback URL for prod/staging and localhost for dev as
   approved), OAuth consent screen, minimal scopes `openid email profile`.
   The Google client secret is stored in AWS Secrets Manager; never in the
   SPA, repo, CI logs or CloudFormation output. CloudFormation/Cognito config
   must reference the secret (e.g., dynamic reference) or use a proven
   server-side injection mechanism verified by inspection. The client ID is
   public configuration.
2. **Cognito user pool:** enable only Google as IdP; disable email/password
   sign-in and open self-registration unless required; app client is a public
   SPA client with **no client secret**, allowed OAuth flow
   `Authorization Code Grant` + PKCE (S256), no implicit flow; exact callback
   and sign-out URLs; short access/ID token lifetime (proposed 15 minutes);
   refresh-token rotation enabled only if Essentials tier approved and if a
   refresh token is used; enable token revocation. Cognito's federated flow
   exchanges the Google authorization code and validates the Google OIDC
   token (signature/issuer/audience/expiry/state) before issuing Cognito
   tokens; implementation tests must verify the exact nonce/state handling and
   confirm it satisfies REQ-041 (if application-level direct Google ID-token
   verification is required by the user/QA, that is a material architecture
   decision). Cognito's `sub` is not assumed to equal Google's `sub`.
3. **Google `sub` mapping (REQ-041):** account key must be the stable Google
   subject, never email. Implementation must capture Google `sub` from the
   verified federated identity claim (for example via a Cognito Pre Token
   Generation/Post Authentication trigger storing it in a `custom:google_sub`
   attribute from the `identities` claim, or a verified first-login mapping)
   and emit it to the API only in a validated token claim. Owner partition
   key is `USER#<googleSub>`; Cognito `sub` may be stored as a secondary
   lookup attribute if needed. The mapping must be tested: same Google
   account on two browsers yields one account; changing Google email does not
   create a new account; tokens without a verified Google sub are rejected
   (401). Trigger code is least-privilege and has no internet access unless
   required.
4. **SPA token profile (REQ-042, REQ-083):** use vetted OIDC client code
   (dependency approval required) to run code+PKCE, validate `state`/nonce,
   and call the Cognito token endpoint. Store only the access token (and
   optional display claims) in memory; never write tokens or refresh tokens to
   `localStorage`, `sessionStorage`, IndexedDB, cookies or URLs; discard any
   refresh token from the token response and rely on Cognito/Google browser
   session for silent re-authentication on reload/expiry. Clear tokens and
   protected cached data on sign-out and when a 401 occurs; keep an in-memory
   unsaved game plus local draft so re-authentication does not lose progress.
   If product UX requires persistent login across reload without redirect, a
   BFF with HttpOnly/Secure/SameSite cookies and server-side session storage
   must be separately designed/approved because it changes API authentication
   and CSRF controls. Tokens never appear in URLs/logs; authorization code is
   short-lived and the callback route removes query parameters with
   `history.replaceState`.
5. **Authorization header and logout:** the SPA sends
   `Authorization: Bearer <access token>` to API Gateway. Sign-out clears
   in-memory token/protected caches and redirects to Cognito's logout endpoint
   with exact `logout_uri`; tokens are not placed in query strings. Account
   deletion is described in 8.5.

### 8.3 API contract (proposed base `/v1`, JSON only)

All routes except CORS preflight require a valid Cognito access token;
API Gateway JWT authorizer validates signature, issuer, audience/client and
expiry. Handlers re-check `token_use === 'access'`, `client_id`, and the
presence of a verified Google `sub`; owner is derived solely from that claim,
never from a request body/query/header. Responses use a uniform error
envelope `{"error":{"code":string,"message":string,"requestId":string}}`.
Non-owned records return `404 NOT_FOUND` (allowed by REQ-082; avoids
enumeration). Request bodies are capped at 64 KB (actual byte length) and
validated before storage; JSON parse errors return 400.

| Method & path | Purpose / request | Success response | Errors / controls |
| --- | --- | --- | --- |
| `GET /v1/me` | Account display: `{email?, name?, createdAt}` (no tokens, no Google sub) | 200 `{user:{email?,name?,createdAt}}` | 401; no PII in logs |
| `DELETE /v1/me` | Request authenticated account deletion (idempotent) | 202/204; deletion status message | 401; rate-limited; confirmation in UI; immediate disable/revocation and cascade as 8.5 |
| `GET /v1/sessions?status=active\|completed&limit=&cursor=` | List saved session summaries; bounded to 120 total | 200 `{items:[{sessionId,size,difficulty,status,elapsedMs,updatedAt,isComplete}],nextCursor?}` | 400 invalid status/limit; 401; only owner's PK |
| `GET /v1/sessions/{sessionId}` | Load full session record | 200 `{session,version,updatedAt,schemaVersion}` | 404 missing/not owned; 400 malformed ID |
| `PUT /v1/sessions/{sessionId}` | Create/update session; body `{session:{...}, expectedVersion:number}`; header `Idempotency-Key` recommended; `expectedVersion:0` creates | 200/201 `{sessionId,version,updatedAt}` | 400/413/422 invalid/oversize; 409 VERSION_CONFLICT with `{currentVersion,updatedAt}` and no silent overwrite; 409/422 SESSION_LIMIT; 429 RATE_LIMITED; 404 if updating non-owned (server always prefixes owner PK) |
| `POST /v1/sessions/{sessionId}/complete` | Finalize an active session; body `{expectedVersion,elapsedMs,mistakes?,hintsUsed?}`; server validates session state/completion | 200 `{gameId,completedAt,progress}`; repeat idempotent 200 returns existing completion | 400/409 incomplete/invalid grid or version conflict; 404 missing/not owned; duplicate submission never creates a second game |
| `DELETE /v1/sessions/{sessionId}` | Delete an active session or completed record where allowed | 204 | 404 missing/not owned; adjusts counts atomically |
| `GET /v1/progress` | Per-user aggregate metrics (Q11 set) | 200 `{gamesStarted,gamesCompleted,completionPercent,bestBySizeDifficulty,averageBySizeDifficulty,currentStreak,mistakes,hintsUsed,updatedAt}` | 401; no cross-owner reads |

Notes: `POST /v1/sessions` is intentionally folded into `PUT` with
`expectedVersion:0` and a client-generated UUID session ID (validated format),
making retries idempotent; if orchestrator prefers POST, keep an equivalent
idempotency key. Pagination is cursor-based; a single user's bounded data
(≤120 records) must be returned/queried within 2 s (REQ-090). CORS allows only
exact site origins (`https://<prod-domain>`, staging if approved, localhost dev
origin only in dev config), methods `GET,POST,PUT,DELETE,OPTIONS`, headers
`Authorization,Content-Type,Idempotency-Key`; no `*`, no credentials cookies in
MVP. Preflight caching enabled.

**Validation rules:** UUID/opaque session IDs; `size ∈ GRID_CONFIGS`; grid and
puzzle are N×N arrays; values integers 0..N; fixed clues non-zero and identical
between puzzle and current grid; difficulty only allowed when config allows;
elapsedMs finite non-negative integer; moves bounded (proposed ≤5000 or
payload-constrained); `schemaVersion` integer with supported range; unknown
future fields preserved within size limit or rejected explicitly with a
version error (REQ-059); no HTML/script interpretation of strings; length
limits on optional fields. `complete` verifies the grid is full, rule-valid,
consistent with fixed clues and unique puzzle solution (shared pure solver in
Lambda bundle), and that status is active; invalid/incomplete grids are never
recorded as completed (REQ-056). Progress aggregates are updated server-side
in the completion transaction, not accepted from arbitrary client PUTs.

### 8.4 Data model and consistency (REQ-050–059, REQ-084, REQ-088–090)

Single DynamoDB table (name via CDK; on-demand; server-side encryption default;
PITR enabled 35 days; on-demand backup schedule/retention aligned to Q17;
CloudWatch alarms). Items:

| Item | Key | Content / limits | Notes |
| --- | --- | --- | --- |
| Profile | `PK=USER#<googleSub>`, `SK=PROFILE` | email (optional), display name (optional), createdAt, updatedAt, lastActiveAt, schemaVersion, accountStatus (`active`/`deleting`/`deleted`), counts or counters | Minimal PII (Q22); no avatar; no tokens; no Google password; email changes do not change key |
| Active session | `PK=USER#<googleSub>`, `SK=SESSION#<sessionId>` | schemaVersion, sessionId, size, difficulty, puzzle/initialGrid, current grid, elapsedMs, timerStatus, compact moves/undo history, isComplete=false, mistakes?, hintsUsed?, createdAt, updatedAt, version, idempotencyKey? | Max 20 active sessions per owner; max 64 KB each; conditional version writes; no TTL during active life |
| Completed game | `PK=USER#<googleSub>`, `SK=GAME#<completedAt>#<gameId>` | schemaVersion, gameId/sessionId, size, difficulty, elapsedMs, completedAt, mistakes?, hintsUsed?, final grid (or compact summary), version/idempotency key | Max 100 most recent; compact bounded summary (no full move history); completion archives from active session atomically |
| Progress aggregate | `PK=USER#<googleSub>`, `SK=PROGRESS` | counters, best/average times per size+difficulty, current streak, mistakes, hintsUsed, activeSessionCount, completedGameCount, updatedAt, schemaVersion | Updated transactionally on create/delete/complete; caps enforced here |
| Rate-limit bucket | `PK=USER#<googleSub>`, `SK=RATE#<minute-window>` | counter, expiresAt (TTL) | Proposed per-user write fairness; TTL cleanup; bounded by window |
| Deletion tombstone (optional/operational) | `PK=DELETED#<hash(googleSub)>`, `SK=META` or audit store | deletedAt, expiresAt (≥35 days) | Non-PII hash/timestamp for restore cleanup/idempotency; verify acceptable; TTL after backup window |

Session document (schemaVersion 1) canonical shape:
```ts
interface SavedSessionV1 {
  schemaVersion: 1;
  sessionId: string;            // UUID
  size: GridSize;               // 4|6|9|16 (12 only if approved)
  difficulty?: 'easy' | 'hard';
  puzzle: number[][];           // original clues, 0 = empty
  grid: number[][];             // current values
  elapsedMs: number;            // active play time, not wall clock
  timerStatus: 'running' | 'paused' | 'complete';
  isComplete: boolean;
  moves: Array<[number, number, number, number]>; // row,col,previous,next (bounded)
  mistakes?: number;
  hintsUsed?: number;
  createdAt: string; updatedAt: string;
  clientVersion?: string;
}
```
Server wraps the document with `ownerKey` derived from token, monotonic
`version`, and storage metadata. Fixed cells are derived from `puzzle !== 0`;
adapters convert to existing `Cell[][]`/`GameState` shapes. Timer resume uses
stored `elapsedMs` and sets a fresh local monotonic anchor; wall-clock gap
while closed is not counted (REQ-051/REQ-058). Undo stack restores to previous
values; reset restores puzzle and zero elapsed.

Consistency and limits:
- **Optimistic concurrency:** every update sends `expectedVersion`; DynamoDB
  `ConditionExpression` requires current `version = :expected` (and owner
  prefix). On conflict return 409 with current version/updatedAt; client
  fetches server state and resolves deterministically (last-writer with
  explicit version; never overwrite a newer version or a completed record
  without surfacing conflict). No silent discard of a completed game.
- **Limits:** create condition checks `activeSessionCount < 20` and updates
  counter in a transaction; completion transaction changes active→archived,
  adds completed summary, updates progress/counters, prunes oldest completed
  records beyond 100. Max payload 64 KB; max games/sessions bounded; no user
  action creates unbounded items.
- **Idempotency:** PUT/POST carry `Idempotency-Key`; repeated key with same
  session/version returns prior result instead of duplicating. Completion
  transaction condition requires session `status=active` and expected version;
  repeat returns existing game summary (no duplicate game/progress inflation).
- **Atomicity:** DynamoDB `TransactWriteItems` for limit increments, session
  archive/completion and counter updates; failures roll back all changes;
  timeouts do not leave partial records. Client retry with same idempotency
  key is safe.
- **Retention/deletion/backups:** see 8.5. DynamoDB TTL may assist cleanup of
  rate-limit and tombstone items but is not the sole retention control for
  user data; scheduled Lambda enforces inactivity/deletion.

### 8.5 Account deletion, retention, and backups (REQ-081, REQ-042)

- **Immediate access revocation:** `DELETE /v1/me` marks the profile
  `deleting` (blocking all data operations), calls Cognito `AdminDisableUser`
  and `AdminUserGlobalSignOut`/revokes refresh tokens (scoped IAM only), and
  deletes the Cognito user; access-token residual validity is bounded by short
  token TTL (proposed 15 min; minimum allowed by Cognito to verify). Handlers
  validate profile is active before returning data, so a deleted account
  cannot read/write even if a not-yet-expired JWT is presented. The operation
  is idempotent and returns a confirmation; no one else can invoke deletion for
  another user.
- **Primary purge:** delete all `USER#<googleSub>` items (profile, sessions,
  games, progress, rate buckets) in bounded batch deletes; maximum item count
  is bounded (~125 + rate items), so synchronous/asynchronous deletion within
  the approved window (recommended immediately or ≤30 days) is achievable.
  Remove local caches/tokens on the client and show confirmation. Errors are
  retried by a cleanup job; `deleting` profiles block access.
- **Inactive accounts:** weekly EventBridge scheduled Lambda finds profiles
  with `lastActiveAt` older than the approved period (recommended 24 months),
  disables/deletes the Cognito user and purges data like deletion. lastActiveAt
  is updated compaciously (e.g., at most once per day per user on activity) to
  avoid write amplification.
- **Backups:** enable DynamoDB PITR for 35 days and on-demand backups retained
  for the approved backup window (recommended 35 days); deletion cannot
  selectively purge immutable backups, so the residual retention window must
  be disclosed and approved (Q17). Restore runbook: after restoring a backup,
  reapply deletions using the deletion tombstone/audit list (retained for at
  least the backup window, non-PII hash/timestamp or deletion request log
  outside backups) and verify no deleted records remain. Backup deletion/turn
  off procedures are documented; backup access limited to operator roles.
- **Privacy notice:** state data categories (Google sub/email/optional name,
  gameplay/session/progress records), purpose, retention, deletion steps and
  contact/processor details per REQ-080; no analytics/tracking third-party
  scripts are added by this design.

### 8.6 Frontend behavior (REQ-040–045, REQ-050–059, REQ-080, REQ-089–090)

- **Guest mode:** preserved by default (Q9 assumption). Guest play remains
  fully offline/local; active draft saved locally (IndexedDB preferred for
  size/capacity; localStorage acceptable if bounded and schema-validated),
  debounced ≤10 s after committed moves and on `pagehide`/visibility change,
  with crash recovery and a "saved locally/unsynced" label. Signed-out
  state stores no tokens/PII. Guest data is not uploaded until the user
  signs in and explicitly chooses to save/import it; guest-to-account import
  is an open question (section 13), not assumed.
- **Signed-in sync:** after Google sign-in, load sessions/progress; autosave
  active sessions debounced ≤10 s and on Save & exit / visibility change;
  save failures show retry and keep local unsynced copy; 401 preserves current
  board, prompts re-authentication via redirect, then resumes/syncs without
  loss; 409 shows conflict resolution using explicit server/client version
  (completed games never silently discarded). Offline mode writes to local
  cache, labels unsynced, retries on reconnect; no progress silently lost.
- **Sessions UI:** list active and completed sessions with size, difficulty,
  elapsed time, updated time, status, Resume/Delete controls; delete requires
  confirmation; bounded to 20/100; resume restores puzzle, entries, size,
  difficulty, undo history, completion state and elapsed time exactly (no
  regeneration). Completion triggers one idempotent `complete` call and
  displays progress/stats once.
- **Progress view:** displays approved Q11 metrics from `GET /v1/progress`
  (games started/completed, completion %, best/average time per size+
  difficulty, current streak, mistakes, hints used); consistent after refresh
  across devices; handles loading/error/empty states accessibly. Metrics not
  approved are labelled assumptions and hidden behind confirmation; no
  leaderboard.
- **Account UI:** shows Google email and optional display name (REQ-043),
  Sign out and Delete my account with confirmation dialog (accessible focus
  management, typed/intent confirmation, cancel default); after deletion
  clear tokens, local caches and account data and return to signed-out home.
- **Auth module boundaries:** new `src/auth/` (OIDC config/client adapter,
  token memory provider, auth context) and `src/api/` (typed fetch client,
  error mapping, request ID/retry/idempotency header) separate from UI; state
  management remains React hooks/context (no new global state library unless
  approved). API base URL/Cognito domain/client ID come from public build-time
  env (`VITE_API_URL`, `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_CLIENT_ID`); no
  secrets in bundle. Feature code must not call `fetch` outside the API
  module.

### 8.7 Infrastructure and delivery changes

- Add a separate CDK stack/construct (e.g., `cdk/lib/sudoku-backend-stack.ts`
  or nested construct) containing Cognito User Pool/domain/app client and
  Google IdP, DynamoDB table (PITR/backups/encryption), HTTP API + JWT
  authorizer + stage/route throttles + CORS, Lambda functions and least-
  privilege roles, log groups with retention, EventBridge schedule for
  retention, WAF/throttle association (verify HTTP API support), CloudWatch
  alarms and budget alerts. Keep static stack `cdk/lib/sudoku-genai-stack.ts`
  for S3/CloudFront/Route 53; inject API/Cognito origins into CSP/env outputs.
  Lambda bundling: TypeScript Node 20, CDK `NodejsFunction` or equivalent;
  bundler dependency (e.g., esbuild) and shared pure solver import require
  approval and tests. Lambda code lives outside `src/` UI (e.g., `backend/`)
  or shared domain module with clear ownership so frontend and backend import
  one source of truth for grid validation where practical.
- **CSP/CORS prerequisite (section 9):** update `ResponseHeadersPolicy` to
  include restrictive CSP compatible with the SPA and Cognito redirect; update
  S3 bucket CORS (F-02), fix cache-control for `index.html` vs hashed assets,
  and keep OAI/private bucket. API Gateway CORS is exact origin only.
- **CI/CD hardening prerequisite (F-03/F-04):** move GitHub Actions from
  long-lived keys to OIDC-assumed environment-scoped deploy roles; separate
  frontend deploy (S3/CloudFront) and backend/infra deploy permissions; require
  protected `production` environment/manual approval for infra changes; stop
  automatic `[deploy-infra]` deploy with `--require-approval never` until
  approved; pin actions to commit SHAs; add `npm ci` lockfile audit and tests
  to the test job. No deployment occurs during implementation without explicit
  user approval. Existing `S3_BUCKET_NAME`/CloudFront outputs may remain
  secrets or be replaced by CDK outputs/SSM; secrets never echoed.
- **Secrets:** Secrets Manager secret for Google client secret; CloudFormation
  template synthesized by CDK must be checked for plaintext secret absence.
  Google OAuth client secret rotation procedure documented; least-privilege
  IAM for Lambda (DynamoDB table, Cognito admin actions limited to needed
  user pool, CloudWatch logs), API GW/throttles, CI deploy roles.
- **Observability:** API Gateway access logs and Lambda structured logs with
  requestId/route/status/latency only; never log Authorization headers, query
  strings containing OAuth codes, tokens, body content, email/name/Google sub
  in clear text; log retention e.g. 30 days; CloudWatch alarms for 5xx rate,
  Lambda errors/throttles, DynamoDB throttles and budget; no PII in logs.

### 8.8 Security controls, threats and mitigations (summary; full detail in SECURITY_REVIEW §6)

- **Authentication:** Google OIDC via Cognito, Authorization Code + PKCE,
  state/nonce validation, server-side token verification by API Gateway +
  handler claim checks; exact redirect/logout URLs; short token TTL.
- **Authorization:** owner key derived only from verified Google `sub`; path
  IDs scoped under owner PK; 404 for cross-user access; server-side admin
  actions require tokens with proper scope; two-account IDOR tests.
- **Input/output:** schema validation, 64 KB limit, range/enum checks,
  completion validation against puzzle; React escaping; CSP; JSON-only API;
  safe error messages; no stack traces or PII returned.
- **Secrets/confidentiality:** Google client secret in Secrets Manager only;
  no secret in bundle/repo/logs; TLS everywhere (CloudFront/API Gateway);
  DynamoDB/S3 encryption at rest; minimal PII; no tokens in URLs/logs or
  persistent browser storage; local caches cleared on logout/deletion.
- **Integrity/limits/abuse:** optimistic versioning/conditional transactions,
  idempotent completion, 20/100 caps, per-user/IP rate limits (API Gateway
  throttles + WAF if available + TTL rate bucket), request timeouts, budget
  alarms, bounded payloads.
- **Privacy/lifecycle:** deletion cascade + revocation, inactive cleanup,
  backup expiry/restore runbook, privacy notice, no analytics.
- **Threats:** token theft/XSS -> CSP, React text rendering, memory-only
  tokens, short TTL, dependency review; forged/expired/audience-confused JWT
  -> authorizer + `token_use`/`client_id` checks; email-change account
  takeover -> Google `sub` key; IDOR -> server-derived owner + tests; CSRF ->
  bearer header not cookies (if cookies later: SameSite + CSRF token);
  OAuth code interception/redirect hijack -> PKCE S256 + exact redirect URIs +
  no implicit flow; secret leak -> Secrets Manager/no logs + CI review;
  DoS/cost abuse -> throttles/WAF/rate bucket/budgets; data loss/corruption ->
  transactions/versioning/PITR + conflict handling; deletion/backup residual
  -> 35-day backup runbook and disclosure. Residual risks are recorded in
  SECURITY_REVIEW §6.6 (XSS in trusted dependencies/browser extensions, token
  exposure before TTL, backup retention window, vendor/Google availability,
  costs at scale).

**Dependencies (approval required):** Google Cloud project/OAuth client;
Cognito tier; AWS resources in existing account; new backend test/runtime
packages (test framework, vetted OIDC client, Lambda bundler/shared typing);
GitHub environment/OIDC setup; possible WAF. No payments/AI/analytics
dependencies are approved.

**Implementation sequence:** T-010 baseline → T-015 backend/CDK foundation →
T-016 handlers and deletion/retention (depends schema/IAM) → T-017 frontend
auth/account (depends T-015 outputs/interfaces) → T-013 state/timer schema →
T-018 persistence/sync/autosave/resume/local cache and T-019 progress view
(depends T-016/T-017/T-013) → T-020 CSP/CORS/CI hardening (may run parallel
with backend once interfaces fixed) → T-021 QA/security verification →
T-022 integration/traceability/release readiness. Details in section 10.

**Testing requirements:** see section 11. At minimum: unit tests for
validation/timer/serializer/handlers; integration tests with isolated test
table/user pool (or emulator/mocks) covering auth 401/403, two-account IDOR,
schema/size/caps, optimistic conflict 409, completion idempotency, deletion
cascade/retention, rate limiting, CORS exact origins, no secret/PII logging;
frontend tests for auth state, token memory/no storage, autosave/resume,
timer accuracy, conflicts, accessibility/axe; E2E auth with dedicated test
Google account/stub and manual evidence, never production credentials.
Security tests: CSP header assertion, npm audit, dependency review, header
scan, manual threat-model validation recorded in QA_REPORT.md.

**Acceptance criteria:** REQ-040–045, REQ-050–059, REQ-080–090 pass with
automated and manual evidence; Google `sub` keying and token verification
evidenced; no tokens in browser storage/URLs/logs; two-account IDOR returns
404; caps/conflicts/idempotency/deletion/retention verified; CSP/CORS/CI
prerequisites verified; 99.9% availability target (proposed) defined/tested
per approved scope. Any unanswered Q or approval blocks affected tasks.

**Risks / assumptions:** requirements BLOCKED pending Q9–Q24; Cognito tier
and Google-sub mapping/nonce interpretation need verification; memory-only
token UX may require redirects on reload (BFF alternative is a material
change); test framework and OIDC dependency approval required; cost jumps at
>10k MAU; account deletion backup residual; provider availability; Lambda
shared solver bundling; CI hardening prerequisite may be postponed only if
user explicitly accepts risk (not recommended).

## 9. Cross-Cutting Security Controls and Prerequisite Changes

> **T-025 NOTICE — PARTIALLY SUPERSEDED.** The security principles in §9
> (restrictive CSP before auth is live, exact-origin CORS, least-privilege CI,
> no secrets in bundle/logs, no unsafe-inline/wildcards) remain valid. The
> AWS implementation details (CloudFront `ResponseHeadersPolicy`, S3 CORS,
> `cdk synth`, GitHub OIDC roles for AWS) are history. The **active** controls
> for the Vercel + Supabase stack (`vercel.json` headers/CSP, same-origin BFF
> eliminating cross-origin API CORS, Vercel/Supabase env secrets, CI hardening
> without AWS keys) are in §16.4 and §16.7; the active threat model is
> `SECURITY_REVIEW.md` §7.

### 9.1 CSP/security headers reconciliation (F-01, F-02, F-05)

Adding token-bearing auth requires a CSP before authentication goes live.
Update the existing CloudFront `ResponseHeadersPolicy` in
`cdk/lib/sudoku-genai-stack.ts:53-89` with a dedicated CSP header (previously
absent; F-01) and align repository docs/REQ-021 claims. Proposed production
policy (exact hostnames injected from stack outputs; no wildcard):

```
default-src 'self';
script-src 'self';
style-src 'self';
img-src 'self' data:;
font-src 'self';
connect-src 'self' https://<api-id>.execute-api.<region>.amazonaws.com https://<cognito-domain>;
frame-ancestors 'none';
form-action 'self' https://<cognito-domain>;
base-uri 'self';
object-src 'none';
upgrade-insecure-requests
```

- Cognito sign-in is a top-level redirect; the SPA only fetches the token
  endpoint from `connect-src`. No Google-hosted scripts are loaded into the
  app origin (avoid embedding Google Identity Services for this flow), and no
  third-party CDN scripts are permitted. If a library/flow requires additional
  origins, add exact origins with review, never `*` or `unsafe-eval`.
- `style-src 'self'` should work with Vite external CSS; current
  `SudokuGrid.tsx:49-55` uses a React inline `style` object for CSS variables.
  Replace it with size CSS classes or verify in a browser that CSP does not
  block it; if inline style attributes are retained, document the narrowest
  required allowance rather than adding `unsafe-inline` globally.
- Add `frame-ancestors 'none'` (with existing X-Frame-Options DENY), keep
  HSTS, contentTypeOptions, referrerPolicy; consider removing obsolete
  X-XSS-Protection (F-05) when CSP is added.
- Restrict/remove S3 bucket CORS `allowedOrigins:['*']`/`allowedHeaders:['*']`
  (F-02; `cdk/lib/sudoku-genai-stack.ts:31-37`) because the SPA does not need
  direct S3 browser access; if retained for any reason, restrict to the site
  origin and GET/HEAD only.
- Fix S3 sync caching in `.github/workflows/deploy.yml:68-70`: hashed Vite
  assets can be immutable, but `index.html` must be no-cache/short-cache so
  auth/CSP changes roll out safely. Verify CDK `ResponseHeadersPolicy`
  `Cache-Control` override behavior and CloudFront invalidation on deploy.
- CSP applies to HTML/documents from CloudFront; API Gateway JSON responses use
  `Content-Type: application/json`, no-store for authenticated data, and CORS
  exact-origin headers. Add CDK assertions/header tests for production build.

### 9.2 Other cross-cutting controls and prerequisite tasks

- **CI/CD least privilege (F-03/F-04):** before backend deployment, replace
  long-lived AWS keys with GitHub OIDC roles scoped per environment/action;
  require protected environment/manual approval for infrastructure and
  production; remove automatic `[deploy-infra]` execution with
  `--require-approval never` or gate it behind approval; pin GitHub Actions to
  commit SHAs; keep `npm ci`, lint, build, tests and dependency audit in CI.
  Until approved, no deploys are performed by agents.
- **Dependency/supply chain:** lockfile required; review and pin new
  dependencies (OIDC client, test framework, Lambda bundler); enable
  Dependabot/npm audit in CI when approved; no third-party scripts; monitor
  Lambda Node runtime; F-06 remains open until tests added.
- **Logging/observability/privacy:** as 8.7; CloudWatch retention and alarms;
  no PII/tokens in logs; error responses include requestId only; CloudTrail/
  AWS account controls assumed but not verified from repository (baseline
  out-of-scope).
- **Threat-model maintenance:** SECURITY_REVIEW §6 is the design-stage threat
  model for this scope; implementation QA must re-verify controls and record
  evidence in `QA_REPORT.md`. Major design changes require architect review.

## 10. Implementation Sequence and Task Breakdown (T-010+)

> **T-025 NOTICE — SUPERSEDED TASK PLAN.** T-010–T-023 were the T-008 AWS/16×16
> plan and were never authorized. T-010–T-013 are retained (re-scoped to 12×12);
> T-014–T-023 are superseded/remapped; new tasks start at **T-026**. The active
> task breakdown and history mapping are in **§16.7**.

All tasks are proposals for the orchestrator; none are approved/ready until
section 13 prerequisites are resolved. “Owned area” is the proposed writable
scope, not a ledger assignment. Parallel tasks require disjoint file
ownership and fixed interfaces. QA verifies; implementers do not self-certify.

| Task ID | Objective / deliverables | Requirement IDs | Dependencies | Proposed owner / owned area | Exit evidence |
| --- | --- | --- | --- | --- | --- |
| T-010 | Establish test framework/config/scripts and baseline tests (unit, component, E2E, axe, security checks) | REQ-020, REQ-068; F-06; Q5 | User approves Q5 and test dependencies; no production code dependency | developer (config/scripts/tests; with qa review) | `npm test`/lint/build run with evidence; framework approval recorded |
| T-011 | Central `GRID_CONFIGS` + bitmask/MRV solver core + validation; preserve 4/6/9; tests | REQ-060,062,063,068 | T-010; Q3 (9×9 preserve) | developer: `src/sudoku/**`, `src/sudokuSolver.ts`, `src/sudokuGenerator.ts`, `src/types.ts` | Unit tests for geometry/solver/unique counts; 4/6/9 regression evidence |
| T-012 | Web Worker puzzle generation service with budget/cancel/retry/progress; structured errors | REQ-060,067,085 | T-011; Q8/Q14/Q21 targets | developer: worker/hook/generator files, tests | 16×16 generation benchmark/p95 evidence and failure/retry tests |
| T-013 | Extend `GameState`/timer to elapsed-based, canonical puzzle snapshot, schema v1 serializer/adapter, compact bounded moves | REQ-050,051,058,059, REQ-060 | T-010; SPEC-002 interfaces | developer: `src/types.ts`, `src/state/**`/serializer tests | Unit tests for timer resume, snapshot/reset, schema/version validation |
| T-014 | 16×16 UI: setup options, dynamic grid/borders/CSS, selected-cell + number pad, multi-digit input, responsive/accessible layout, replace alerts with live regions | REQ-060,064–068,085–087 | T-011/T-012 interfaces; T-013 if coupled | frontend: `src/components/**`, `src/App.tsx`, CSS | Component/E2E tests, axe scan, screenshots/measurements at 320/768/1024/1440, 200% zoom, keyboard/screen-reader evidence |
| T-015 | Backend/CDK foundation: separate stack with Cognito+Google IdP secret reference, DynamoDB (PITR/backups), API GW HTTP API+JWT authorizer+CORS/throttles, Lambda/runtime/least-privilege IAM, logs/alarms/EventBridge schedule; outputs for SPA config | REQ-040–045,050–059,080–090 | Approvals (Option A, tier, Google project, deps); T-010; T-020 can run parallel | developer: `cdk/**`, `backend/**`, backend tests | `cdk synth`/assertion tests; no plaintext secret; authorizer/IAM/CORS/PITR assertions; deployed only with explicit approval |
| T-016 | API handlers: me/delete, sessions GET/PUT/DELETE, complete, progress; Google-sub claim mapping verification; schema validation/limits/conflicts/idempotency; deletion cascade/retention job; rate limiting | REQ-040–045,050–059,080–084,088–090 | T-015; Q10/Q11/Q17/Q18/Q19/Q20/Q22 | developer: `backend/**` handlers/tests | Handler/unit/integration tests incl. 401/404 IDOR, 409, idempotency, caps, deletion/retention, rate limit, sanitized logs |
| T-017 | Frontend auth module + account UI: OIDC PKCE flow, memory-only token provider, re-auth/offline behavior, Sign in/out, account display/deletion confirmation, clear caches | REQ-040–045, REQ-080, REQ-083 | T-015 outputs; T-010; vetted client dependency approved | frontend: `src/auth/**`, account components, tests | Auth component tests; browser test no token in localStorage/sessionStorage/URL/logs; sign-out clear; re-auth preserves draft |
| T-018 | Frontend persistence: local guest draft, autosave debounce/Save & exit, session list/resume/delete, conflict handling, local unsynced cache and retry, completion submit | REQ-050–053,REQ-055,REQ-057,REQ-059,REQ-089 | T-013,T-016,T-017; Q18/Q19/Q20 | frontend: `src/api/**`, session UI/state, tests | Tests for autosave/resume exactness/timer, offline label/retry, 401/409 handling, no silent data loss |
| T-019 | Frontend progress view: approved metrics, loading/error/empty states, accessible display/update after completion | REQ-054, REQ-086, REQ-090 | T-016; Q11/Q24 | frontend: progress components, tests | Tests against API contract; metric consistency; axe/accessibility evidence |
| T-020 | Security header/CSP + CORS + caching + CI/CD hardening: add CSP/security headers in CDK, restrict S3 CORS, fix cache control, OIDC deploy roles/environments/action pinning/audit per approvals | REQ-021, REQ-080, REQ-083; F-01–F-06 | Approval for CI/security changes; T-015 outputs for exact API/Cognito origins | developer (CDK/workflow; CI edits may require orchestrator approval): `cdk/lib/sudoku-genai-stack.ts`, `.github/workflows/deploy.yml`, tests | CDK assertions for CSP/CORS/TLS/cache; workflow review; header test evidence; approval record |
| T-021 | Independent QA/security verification: execute tests/axe/CSP/IDOR/auth/retention/load checks and regression; update QA_REPORT | All T-010–T-020 requirement IDs; REQ-020–025, REQ-040–090 | T-010–T-020 implementation evidence | qa (verify only; write QA_REPORT) | QA_REPORT entries with actual commands/results; defects filed; no unverified PASS |
| T-022 | Integration, traceability and release-readiness review; docs/privacy notice; confirm open questions/decisions; no deploy without approval | All scoped REQs; REQ-059; REQ-080 | T-021; user approvals | orchestrator + researcher + qa (docs/ledger; no production deploy) | Traceability matrix updated, open items closed, change review package for any deploy |
| T-023 (conditional) | Enable 12×12 if approved: add config entry, setup option, CSS/tests and clue-band validation | REQ-061 | Q12/Q13/Q14 approved; T-011/T-014 complete | developer/frontend | Config/tests only after approval |
| Future (not scheduled) | Creative variants REQ-070–079, payments, AI hints, leaderboards | Proposed only | Explicit user selection + new requirements/architecture/security pass | TBD | No tasks until approved |

**Parallelization:** T-011/T-012/T-013 are sequential in solver/serializer
unless interfaces are fixed; T-015 can start once approvals exist and runs
parallel with T-011/T-012 (disjoint files) with API/data contracts frozen;
T-014 and T-017/T-018 can overlap only after interfaces and outputs are fixed.
No two parallel tasks may write the same file. All deployments/infrastructure
changes require explicit approval per PROTOCOL §8.

## 11. Testing Requirements

> **T-025 NOTICE — SUPERSEDED TEST TARGETS.** The test-framework gap (Q5) and
> layers remain valid, but 16×16/Cognito/DynamoDB/CDK test statements are
> history. The active test plan (12×12 benchmarks, Supabase RLS/pgTAP and
> two-account tests, BFF handler/auth tests, CSP/secret scans on Vercel,
> guest-draft migration, rule-changing variant gating) is in **§16.8** and
> `SECURITY_REVIEW.md` §7.6.

**Framework prerequisite (Q5, material decision):** no framework exists
(`package.json:6-11`; `PROJECT_PROFILE.md` tests section). Recommended
(requires approval): Vitest for unit/component tests (with jsdom/happy-dom),
React Testing Library for components, Playwright for browser E2E/accessibility,
and axe-core integration. Node built-in tests or manual scripts are not a
substitute for browser E2E/axe where required. Dependencies and scripts are
installed only after approval; until then acceptance evidence remains
unverified.

### 11.1 Automated test plan

- **Grid engine (unit):** `GRID_CONFIGS` covers all enabled sizes, equal-box
  partition math (no undefined, every cell exactly one box), 4/6/9 baseline
  values preserved; bitmask/MRV solver against known puzzles (unique,
  multiple, zero, invalid shapes/value ranges); randomized uniqueness tests;
  generator outputs N×N, fixed clues valid, exactly one solution, ≥1 empty
  cell; 9×9 clue removal counts 35/50 preserved; 16×16 proposed target band
  or documented retry failure; performance benchmark 16×16 generation and p95
  (run on named reference device per Q8); malformed input rejection.
- **State/serializer (unit):** schema v1 shape validation, unknown/future
  fields handled per REQ-059, oversized payload rejection, compact move
  bounds, timer elapsed/resume calculations (no wall-clock gap), reset/undo
  invariants, fixed clues immutable, adapter preserves existing GameState
  contracts.
- **Backend handlers (unit/integration with isolated test resources or
  approved local/mocked emulators):** auth authorizer missing/malformed/
  expired/wrong-issuer/wrong-audience/forged tokens → 401; valid token →
  owner derived from Google sub; two-account matrix for GET/PUT/DELETE/
  complete/progress returning 404 for other owner's IDs; validation of every
  field/size/dimension/range/payload limit; active-session cap 20 and
  completed cap 100 with oldest pruning; optimistic concurrency conflict 409
  (no silent overwrite); idempotent create/update/complete retries (double
  submit never duplicates game/progress); invalid/incomplete completion
  rejected; deletion cascade + immediate access block/idempotency; inactive
  cleanup; backup/restore deletion runbook dry-run; per-user/IP throttle 429;
  CORS exact-origin preflight; safe error envelope and log redaction (no
  tokens/email/PII/body in captured logs).
- **Frontend (component/E2E):** setup lists allowed sizes only; 16×16 renders
  256 unique cells with correct thick borders; values 10–16 entry/replacement/
  clear via keyboard/number pad/touch; fixed clues immutable/read-only;
  selected-cell focus/arrow navigation/accessible names; live status replaces
  alert; progress/account/session UI states; sign-in/out flows with test IdP
  or stub (not production credentials), callbacks/state errors; memory-only
  token check via browser storage inspection; autosave/save-exit/crash
  recovery; offline unsynced label/retry; 401 re-auth preserves draft; 409
  conflict surfaced; deletion confirmation/clear caches; axe scan no
  critical/serious violations for each size/form factor; manual
  screen-reader/walkthrough evidence recorded by QA.
- **Infrastructure/security:** CDK synth/assertion tests (CSP exact origins,
  no wildcard CORS, TLS/HTTPS, private S3/OAI, Cognito public SPA client/PKCE
  only/no secret, JWT authorizer on API routes, throttles, DynamoDB PITR 35
  days/backups/encryption, log retention, no plaintext Google secret in
  template/artifacts); `npm audit`/dependency review; production build header
  check (CSP present, HSTS etc.); load test at an approved concurrent-user
  profile (proposed: 100 concurrent API users, steady reads/writes; define
  with Q8/Q90, no error-rate increase and p95 API latency target to agree —
  propose ≤500 ms server-side) and per-user bounds listing/resume ≤2 s.
- **Security verification (QA):** execute negative auth/IDOR/schema/rate/
  deletion tests, verify secret/PII absence in logs/bundle, storage inspection
  for tokens, CSP behavior with a browser, and threat-model control checklist
  in SECURITY_REVIEW §6. Use dedicated test accounts/projects only; never
  production data or real user credentials.

### 11.2 Manual checks

Responsive layout at 320/768/1024/1440 px and 200% zoom (REQ-087/010/011),
keyboard-only full game per size, screen-reader announcement of cell/value/
completion/errors (REQ-086), touch target measurement ≥44×44 px, contrast
check, dark mode, browser compatibility (REQ-023), generation responsiveness
and failure/retry on low-end device if available. Record tool/version/device
and actual results; failures become QA defects.

## 12. Acceptance Criteria

> **T-025 NOTICE — SUPERSEDED ACCEPTANCE TARGETS.** The active design-stage
> and implementation acceptance criteria are in §16.9; the 16×16/Option A
> criteria below are history except the standing requirements that no
> unverified criterion is reported as passed and no deploy/account/external
> action occurs without explicit approval.

Design-stage acceptance (this T-008 deliverable): sections 5–13 written in
`TECHNICAL_SPEC.md` and threat model in `SECURITY_REVIEW.md`; baseline
preserved; requirements/assumptions/approvals labelled; cost figures sourced
with access date and unverified items marked; no application source/config
edited. This is a design deliverable, not implementation acceptance.

Implementation acceptance (future tasks) is per requirement:
- **Grid expansion:** REQ-060–068 and REQ-085–087 pass with automated/manual
  evidence; 4/6/9 regression passes; no unsupported size error; worker
  criteria measured; accessibility (Q24) evidenced; 12×12 only if Q12/Q13
  approved; variants untouched.
- **Auth/persistence/progress:** REQ-040–045, REQ-050–059, REQ-080–090 pass:
  Google sign-in/out works; server verifies token/identity and keys by Google
  `sub`; no tokens in browser-readable storage/URLs/logs; owner-scoped access
  proven with two accounts; schema/limits/caps/conflicts/idempotency proven;
  autosave/resume/timer/offline behavior proven; progress matches approved
  Q11 metrics across devices; deletion/revocation/retention/backup runbook
  proven; CSP/CORS/CI prerequisites verified; performance/load targets agreed
  and met.
- **Prerequisites/security:** Q5 test framework in place; Q9–Q24 answered;
  platform/tier/Google project/dependencies approved; F-01/F-02/F-03/F-04
  addressed or explicitly risk-accepted; QA evidence in `QA_REPORT.md`;
  traceability reviewed; no blocked requirement reported as passed.

## 13. Risks, Assumptions and Required Approvals

> **T-025 NOTICE — SUPERSEDED ASSUMPTIONS/APPROVALS.** Q9–Q24 are now confirmed
> (T-024) with overrides; Option A and 16×16 are rejected/descoped; guest-draft
> migration is confirmed; CI hardening is approved. The active assumptions,
> risks and approval list are in **§16.9**. §13 below is retained as history of
> the T-008 design-stage position.

### 13.1 Assumptions (pending confirmation; not approved requirements)

- A-T008-1: Q9 recommended answer (guest play preserved; optional sign-in for
  cloud features); if sign-in is mandatory, guest/local architecture and
  entry flow change.
- A-T008-2: Q10 cross-device sync with deterministic conflict handling; Q11
  recommended metrics set; Q17 24 months inactive/30-day primary deletion/
  35-day backup expiry; Q18 debounced autosave + Save & exit; Q19 20 active/
  100 completed; Q20 offline local play; Q21 selected-cell + number pad; Q22
  email + optional name, no avatar; Q24 WCAG 2.1 AA.
- A-T008-3: Google is the only IdP; no email/password, payments, AI hints,
  leaderboards, analytics or variants approved.
- A-T008-4: Option A (AWS native, Essentials preferred; Lite needs approval)
  is the assumed platform; section 6 alternatives are not selected.
- A-T008-5: 16×16 clue-removal targets (≈40% Easy / ≈55% Hard) and 12×12
  (3×4 boxes; ≈35%/50%) are proposals for Q14; 9×9 35/50 counts preserved.
- A-T008-6: Cloud cost model P (40 API calls/MAU, 24 KB/MAU, 128 MB/50 ms
  Lambda, steady-state no API GW 12-month free tier) is a planning assumption;
  actual usage, traffic distribution, free-tier eligibility and prices may
  differ.
- A-T008-7: Memory-only access token with no persisted refresh token is the
  recommended interpretation of REQ-083; if persistent login is required, a
  BFF/cookie design and approval are required.
- A-T008-8: Guest-to-account progress import is not assumed; requirements
  should confirm behavior when a guest with a local draft signs in.
- A-T008-9: Backup retention cannot selectively remove a single user's data;
  deletion is reflected after backup expiry (≤35 days proposed) with restore
  cleanup runbook. Primary purge target is within approved window (proposed
  immediate/≤30 days).

### 13.2 Risks and mitigations

| Risk | Likelihood/impact | Mitigation |
| --- | --- | --- |
| Requirements Q9–Q24 unresolved → rework | High / High | Keep identity/persistence tasks blocked until answers; grid work separated as CONDITIONAL |
| 16×16 generation too slow on low-end devices | Medium / High | Worker + MRV bitmask + time budget/cancel/retry; benchmark; optional approved puzzle pack fallback only if approved |
| Cognito cost jump above 10k MAU (~$495 Lite / ~$1,350 Essentials at 100k) | High at scale / Medium | Tier decision; budget alarms; usage limits; revisit Option B/custom if projected MAU grows; caching/avoid unnecessary requests |
| Token theft/XSS or token persistence violating REQ-083 | Medium / High | Strict CSP, memory-only token profile, no refresh token persistence, React text rendering, dependency review, short TTL, storage/log tests; BFF if persistent login required |
| Google `sub` mapping/Cognito federation does not satisfy REQ-041 as interpreted | Medium / High | Verify identity claims/trigger during T-015/T-016; test nonce/state/token validation; escalate if direct Google verification is mandated |
| IDOR/cross-user data leak | Low–Medium / Critical | Owner from token only; partition key prefix; 404; two-account tests; least-privilege IAM; QA security tests |
| Secret leak via CDK template/CI/logs | Low–Medium / High | Secrets Manager reference, template inspection, OIDC/scoped roles, log redaction, rotation procedure |
| Test framework/dependency additions rejected or delayed | Medium / Medium | Q5 approval prerequisite; isolate T-010; no implementation claims of PASS without tests |
| CI long-lived keys/auto-deploy amplify blast radius | Medium / High | F-03/F-04 hardening in T-020 before backend deploy; protected environment/manual approval; no agent deploys |
| Account deletion incomplete in backups | Medium / Medium | Disclose backup window; tombstone/audit + restore cleanup runbook; verify deletion in QA; privacy notice |
| Cost/free-tier assumptions wrong (S3/Firestore rates, exchange/taxes) | Medium / Low–Medium | Mark UNVERIFIED inputs; verify before commitment; use AWS budgets/alerts; revisit cost at scale |
| 12×12/variants scope creep | Medium / Medium | Explicitly unapproved; conditional task only after Q12/Q13/Q15; proposals documented only |
| Auth E2E test complexity / real Google credentials | Medium / Medium | Dedicated test project/stub, no production credentials; manual evidence recorded; never commit secrets |

### 13.3 Required approvals / decisions before implementation

1. Answer `REQUIREMENTS.md` §13 Q3–Q24 (at minimum Q5, Q8–Q15, Q17–Q24) and
   confirm recommended assumptions; sign-in gating, sync, metrics, retention,
   accessibility and 12×12 remain material.
2. Approve platform **Option A** (or select an alternative), Cognito tier
   (Essentials vs Lite), backend as separate CDK stack, and Google Cloud
   project/OAuth client/consent screen setup.
3. Approve new dependencies: test stack (Q5), vetted OIDC client, Lambda
   bundling/shared code approach, optional WAF/security tooling.
4. Approve security/privacy design choices: memory-only token profile vs BFF,
   Google `sub`/Cognito verification approach, deletion/backup periods, CI
   OIDC/branch/environment protection changes (F-03/F-04), CSP change.
5. Approve any deployment/external action separately per protocol; no
   infrastructure, S3, Cognito, Google Cloud or GitHub changes are authorized
   by this design.

## 14. T-008 Addendum — Task Gating, Test Pass Criteria, Traceability and Summary

> **T-025 NOTICE — SUPERSEDED WHERE CONFLICTING.** The T-008 addendum describes
> the AWS/16×16 plan. Retained historical reference only; the active task
> gating, traceability, risks and approvals are in §16.7–§16.9. Thresholds
> still quoted in §14.2 for 16×16/Cognito/DynamoDB do not apply.

This append-only addendum supplements sections 7–13 without rewriting them.
It records gating, concrete verification thresholds and requirement traceability
for the orchestrator.

### 14.1 Task gating and ownership summary (supplements section 10)

“Gate” states whether work may start under the recommended assumptions. No
task is authorized to edit source or deploy until the orchestrator records the
assignment and required approvals. Variants REQ-070–079 are excluded from the
implementation sequence and remain deferred proposals pending explicit user
selection (new requirements, architecture and security pass required).

| Task | Suggested owner | Can start now under recommended assumptions? | Gate / preconditions | Key deliverables and verification |
| --- | --- | --- | --- | --- |
| T-010 Test baseline | developer (qa reviews) | No | Q5 test-framework approval and dependency approval | Test config/scripts + baseline suite; evidence from lint/build/unit/component/E2E run; no unverified claims |
| T-011 Config + bitmask/MRV solver | developer | No | T-010; Q3 confirmation to preserve 9×9 35/50 counts | Central config, pure solver core, unit tests for all enabled sizes and 4/6/9 regression |
| T-012 Worker generator/budget | developer | No | T-011; Q8 reference device and Q14 clue targets | Worker protocol, time budget/cancel/retry, performance p95 and failure tests |
| T-013 State/timer/session schema | developer | No | T-010; SPEC-002 interfaces frozen (Q18/Q20 affect local behavior) | Elapsed-based timer, canonical puzzle snapshot, v1 serializer/adapter, compact bound tests |
| T-014 16×16 UI/accessibility | frontend | No | T-011/T-012 interfaces; T-013 if coupled; Q21/Q24 confirmed | Setup, grid/CSS/borders, number pad/multi-digit input, live regions; component/E2E/axe/screen-reader evidence |
| T-015 Backend/CDK foundation | developer (architect reviews design) | No | Option A + Cognito tier + Google Cloud project/OAuth client + backend/test deps approved; T-010 | CDK stack synth assertions (authorizer, CORS, secrets reference, PITR/backups, IAM, logs); no deploy without approval |
| T-016 Handlers/deletion/retention | developer | No | T-015; Q10/Q11/Q17/Q18/Q19/Q20/Q22 confirmed | API handlers + tests: 401, two-account IDOR 404, schema/size/caps, 409, idempotency, cascade/retention, rate limit, log redaction |
| T-017 Frontend auth/account | frontend | No | T-015 outputs and API contract; vetted OIDC client dependency approved; Q9 confirmed | PKCE sign-in/out, memory-only token, account/delete UI; tests for no storage tokens, re-auth preserving draft, cache clear |
| T-018 Persistence/sync/autosave/resume/local cache | frontend | No | T-013/T-016/T-017; Q18/Q19/Q20 confirmed | Guest draft/autosave/Save & exit/session list/resume/conflict/offline/completion; tests for timer exactness and no silent loss |
| T-019 Progress view | frontend | No | T-016; Q11/Q24 confirmed | Approved metrics UI with accessible loading/error/empty/completion states; API-contract and axe evidence |
| T-020 CSP/CORS/caching/CI hardening | developer (CI changes orchestrator approval) | Partial: design/tests can be prepared; edits require approval | CI/security change approval; exact API/Cognito origins from T-015 (F-01–F-06) | CSP/security headers, S3 CORS restriction, cache-control fix, OIDC deploy roles/environments/action pinning; CDK/header assertions |
| T-021 QA/security verification | qa (read-only code; writes QA_REPORT) | No | T-010–T-020 implemented with evidence | Independent execution of unit/integration/E2E/axe/CSP/IDOR/retention/load/regression; defects and evidence in QA_REPORT |
| T-022 Integration/traceability/release readiness | orchestrator + researcher + qa | No | T-021; user approvals | Traceability matrix, open items closed, docs/privacy notice, change review package if deploy requested; no production deploy without approval |
| T-023 (conditional) 12×12 enablement | developer/frontend | No | T-011/T-014 complete AND Q12/Q13/Q14 explicitly approve 12×12 | Config entry, setup option, CSS/tests only after approval |
| Deferred proposals REQ-070–079 | none (not assigned) | No | Explicit user selection + new requirements/architecture/security pass | Not in implementation sequence; first-wave proposal list only |

### 14.2 Test pyramid and concrete pass criteria (supplements section 11)

Introducing any test framework/tooling is a material decision requiring Q5
approval; the recommended stack (Vitest, React Testing Library, Playwright,
axe-core; backend unit/integration with mocked or isolated DynamoDB/Cognito)
is a proposal, not an approved dependency. Pass criteria:

- **Unit layer (fast, deterministic; passes = 0 failures, no skipped required tests):** solver accepts valid grids and rejects malformed/out-of-range/wrong-size grids; uniqueness count returns exactly 0/1/2+ as expected with early exit; generator outputs unique-solution puzzle for every enabled size; 4/6/9 geometry and clue counts match baseline; 16×16 clue band matches approved Q14 target or returns structured failure within budget (never invalid puzzle); serializer validates v1 and handles future/unknown fields; timer resume equals stored elapsed with no wall-clock jump; reset/undo invariants hold.
- **Backend handler/integration layer (isolated test table/user pool or approved mocks; passes = all scenarios green):** missing/expired/wrong-issuer/wrong-audience/forged token → 401; valid token owner derived from Google `sub`; two-account IDOR attempts on GET/PUT/DELETE/complete/progress → 404 and zero data leakage; schema/payload limits (64 KB, sizes, ranges, moves) → 400/413/422; active session >20 rejected and completed >100 pruned; stale version → 409 with no silent overwrite; duplicate create/update/complete idempotency keys → no duplicate records/progress; incomplete/invalid completion rejected; deletion blocks access immediately, cascades all owner items, and is idempotent; inactive cleanup deletes only past-threshold accounts; rate limit returns 429; CORS preflight allows only exact origins; logs contain no tokens/email/PII/request bodies. Artifacts must include actual test command output and fixture identities (non-production test accounts only).
- **Frontend component layer (passes = all scenarios green, axe 0 critical/serious):** auth state transitions (signed-out, loading, signed-in, expiry/re-auth, error); tokens kept in memory only — browser storage/cookie/URL inspection finds none; session autosave/Save & exit/resume/delete/conflict/offline labels; 256-cell 16×16 render with unique keys/correct borders; numbers 10–16 enter/replace/clear; keyboard navigation and accessible labels/status; alert removal; account/delete confirmation and cache clearing.
- **E2E layer (Playwright or approved equivalent; passes = core flows green on test deployment local/staging):** 4/6/9 and 16×16 core game generation/play/check/complete; sign-in via dedicated Google test account or approved IdP stub (never production credentials), sign-out, expiry re-auth without draft loss; cloud save on one browser/session visible on another; delete account confirmation; offline/reconnect path; CSP header present and no console CSP violations; responsive checks at 320/768/1024/1440 px and 200% zoom. Manual screen-reader/keyboard checklist recorded with tool/version/device.
- **Performance layer (passes = thresholds met on named reference device/browser per Q8):** 16×16 selection feedback ≤100 ms; generation p95 ≤5 s and no main-thread long task >250 ms during generation (or graceful retry failure within budget); cell edit visible ≤100 ms; listing/resume ≤2 s; agreed load profile shows no error-rate increase and p95 API latency within agreed target (proposed ≤500 ms server-side).
- **Security verification layer (passes = zero open high/critical findings and all checks evidenced):** production build/CSP header assertions exact origins and no `unsafe-eval`/wildcards; CORS exact origins; `npm audit` results triaged (no unapproved high/critical runtime issues); secret scan of repo/build artifacts/CDK synthesized template finds no Google client secret or AWS keys; log/PII redaction test passes; token storage check passes; threat-model controls in `SECURITY_REVIEW.md` §6 verified. All QA evidence, commands, tool versions and any unverified items go in `docs/harness/QA_REPORT.md`; no criterion is marked PASS without evidence.

### 14.3 Risks, assumptions and approvals (supplements section 13)

Risk owners: architect (design/security risk and threat-model drift), developer
(backend/infra/algorithm risks), frontend (UI/accessibility/token-storage
risks), qa (verification gaps/defects), orchestrator (approvals, scope, cost
and release gates). The likelihood/impact/mitigation table is in section 13.2;
key ownership assignments are: 16×16 performance and shared solver bundling →
developer; Google `sub`/token-flow interpretation and CSP design → architect
with developer; IDOR/auth/storage/CSP evidence → qa; cost growth and
requirements/approval blockers → orchestrator.

Assumptions: recommended answers Q9–Q24 are unconfirmed (notably Q9 guest
play, Q10 cross-device sync, Q11 metrics, Q12/Q13 12×12, Q14 clue targets,
Q17 retention, Q18 autosave, Q19 limits, Q20 offline, Q21 input model, Q22
display data, Q24 WCAG 2.1 AA); pricing is order-of-magnitude from pages
accessed 2026-12-19, not quotes, with S3 unit rates, Route 53 domain
registration, Firestore overage rates and Google OAuth verification costs
marked UNVERIFIED; the repository is public so GitHub Actions cost is assumed
$0; cloud cost model P (40 API calls/MAU, 24 KB/MAU, 128 MB/50 ms Lambda,
steady-state no API Gateway 12-month free tier, average 3 active/10 completed
records) is a planning profile, not measured traffic; tokens are memory-only
with no persisted refresh token unless BFF approved; backup deletion cannot
selectively purge immutable backups within the retention window.

Decisions/approvals required from the user before implementation: (1) platform
Option A and separate backend CDK stack; (2) Cognito tier Lite vs Essentials
(Essentials recommended for refresh-token rotation/managed-login features;
verify Lite feature fit); (3) OIDC client library dependency and OAuth flow
choice (memory-only token profile vs separately designed BFF); (4) backend
dev/test dependencies, Lambda bundler/shared solver approach, optional WAF;
(5) Google Cloud project/OAuth consent screen/client and redirect URIs;
(6) CI hardening timing (GitHub OIDC roles, protected environments/manual
approval, removing automatic `[deploy-infra]`, SHA-pinned actions) — required
before backend deploy per recommendation; (7) optional guest-to-account
migration (not assumed); (8) 12×12 approval and box layout; (9) first-wave
variants only when reached (REQ-070–079 remain deferred, unapproved
proposals); (10) Q9–Q24 requirement answers and retention/privacy periods.
No external accounts, deployments, pushes or infrastructure changes are
authorized by this design.

### 14.4 Requirements traceability summary

| Requirement group | Status / scope | Technical spec sections | Planned task IDs | Verification / security reference |
| --- | --- | --- | --- | --- |
| REQ-001–011 baseline gameplay | Existing, unverified; regression baseline (REQ-068) | §1, §5, §7, §14.2 | T-010, T-011, T-014, T-021 | Unit/component/E2E regression evidence in QA_REPORT.md |
| REQ-020–025 baseline quality/security/delivery | Existing claims; F-01–F-06 open | §1, §4, §5.1, §9, §14.1 | T-010, T-020, T-021 | Lint/build/tests, CDK header/CORS assertions, CI review |
| REQ-040–045 Google identity | Directed; blocked pending Q9/Q10 assumptions | §6, §8.1–8.2, §8.7 | T-015, T-016, T-017, T-021 | Auth/IDOR/token-storage tests; SECURITY_REVIEW §6 |
| REQ-050–059 persistence/save/progress/resume | Directed; blocked pending Q10/Q11/Q17–Q20 | §8.3–8.6 | T-013, T-016, T-018, T-019, T-021 | Handler/component/E2E tests; data integrity/retention checks |
| REQ-060–068 grid expansion (16×16 confirmed; 12×12 proposed) | CONDITIONAL; 12×12 gated Q12–Q14 | §5.1, §7, §14.1 (T-023) | T-011, T-012, T-013, T-014, T-023 (conditional), T-021 | Solver/generator/UI/performance/accessibility tests |
| REQ-080–090 privacy/authz/token/input/performance/accessibility/scalability | Directed; blocked pending Q11/Q17/Q24 and approvals | §8.3–8.8, §9, §11–§14 | T-015–T-021 | Security verification, load/axe/CSP/retention tests; SECURITY_REVIEW §6 |
| REQ-070–079 creative variants | Proposals only; NOT approved | §7 (assessment/deferral), §14.1 (deferred) | None; deferred until explicit selection | No verification until requirements pass |

Threat-model detail referenced from §8.8 is now written in
`docs/harness/SECURITY_REVIEW.md` §6 (design-stage; not yet implemented or
verified).

**T-008 addendum summary (≤120 words):** T-008 technical design is complete in
`TECHNICAL_SPEC.md` §§1–15: baseline/cost analysis, Option A recommendation
(Cognito+API Gateway+Lambda+DynamoDB), 16×16 engine/worker/UI plan, auth,
persistence, API/data/security/CSP controls, T-010–T-023 gated task sequence,
test pass criteria, risks/approvals, requirement traceability and a proposals-
only creative-variant roadmap. Identity and persistence remain blocked on
Q9–Q24 and approvals; 12×12 and variants remain unapproved. No source or
configuration was modified. The design-stage security review is now written
in `docs/harness/SECURITY_REVIEW.md` §6.

## 15. Creative Variant Assessment and Phased Roadmap (PROPOSALS ONLY - NOT APPROVED)

> **T-025 NOTICE — SUPERSEDED FRAMING AND ROADMAP.** The user clarified
> (T-024) that **variants mean rule-changing Sudoku variants** (changes to the
> rules that create additional game types alongside classic Sudoku). The
> T-008 roadmap below mixed supporting features/modes (pencil marks, daily
> challenge, themed symbols) into "first wave" variants; that is superseded.
> REQ-074–079 (themed symbols, daily challenge, pencil marks, hints, zen/timed/
> streak modes, multiplayer/Samurai split) are **supporting features/modes**, not
> rule-changing variants, and remain unapproved/deferred. No rule-changing
> variant is selected yet. The active assessment, candidate comparison,
> recommended initial set (proposal only) and gating are in **§16.6**.

**Status:** PROPOSALS ONLY. None of REQ-070–079 or the additional ideas below
is approved or authorized; no requirement status changes, no implementation
task is created, and no variant may be implemented without explicit user
selection plus a requirements/spec/security pass. Effort ratings are early
estimates, not commitments. All variants are subject to the directed-scope
constraints in section 15.3.

### 15.1 Assessment of proposed requirements REQ-070–079

| Variant (REQ ID) | Player fun / value | Implementation impact (domain/data, solver, UI, backend/persistence) | Dependencies | Effort / risk | MVP fit | Recommendation / wave |
| --- | --- | --- | --- | --- | --- | --- |
| Diagonal / X-Sudoku (REQ-070) | Medium–high; familiar twist adds challenge | Domain: one boolean constraint; solver adds diagonal masks to candidate checks; UI shows diagonal styling/explanation; persistence stores `variant` + rules version | Central config/solver (T-011); cell/session schema version; validation and completion server-side | Low–medium; small solver/config risk if diagonal checks omitted in completion | Good after core | **First wave** (after grid-engine work/approvals) |
| Jigsaw / irregular regions (REQ-071) | High novelty, niche appeal | Domain: explicit region map per puzzle instead of boxes; solver/box indexing generalized; UI region borders/rendering; persistence stores region map (size/limits) | Config/solver refactor; region-aware generator/uniqueness; CSS/layout work | Medium–high; rule geometry/generation complexity, accessibility/visual clarity | Weak for MVP | **Second wave** only if feasible after feedback |
| Killer Sudoku (REQ-072) | High for enthusiasts; complex rules | Domain: cages with sums; solver needs sum/combination constraints; generator/unique-solution validation harder; UI cage input/rendering; persistence larger payloads | New cage data model, solver, generator; performance budget; server completion validation | High; generation time/CPU and session-size risk | Poor for MVP | **Deferred / not recommended for MVP** |
| Hyper Sudoku (REQ-073) | Medium; extra regions for challenge | Domain: extra region definitions (e.g., four 3×3 windows on 9×9); solver adds region masks; UI highlights extra regions; persistence stores variant config | Config/solver extension; rendering/explanation | Medium; moderate rule clarity/accessibility | Moderate | **Second wave** after first-wave feedback |
| Themed symbols / Wordoku (REQ-074) | Medium–high; personalization/accessibility-friendly | Presentation maps 1..N to letters/shapes/emoji; numeric model stays; UI symbol set/theme selector, accessible labels/text alternatives; persistence stores theme preference only | Existing numeric model/config; WCAG 2.1 AA symbol contrast/labels; auth prefs for sync | Low; symbol legibility, emoji rendering and accessibility risk | Good after core | **First wave** (presentation-only variant) |
| Daily challenge (REQ-075) | High; habit-forming, shared experience | Deterministic seeded puzzle per day; seed/date handling, verification of puzzle identity; backend may store result/completion summary; daily cache/offline behavior | Seeded generator design; server/UTC date policy before implementation; persistence/progress additions | Medium; determinism/date-boundary and offline consistency risk | Good after save/stats foundation | **First wave** (after grid-engine work/approvals) |
| Pencil marks / notes mode (REQ-076) | High player value, low rules overhead | Domain: candidate-notes per cell; UI note mode/grid rendering/input; persistence stores notes (bounded); solver unchanged; move history/undo extends to notes | State/session schema v1 extension; 16×16 legibility/number pad; autosave | Low–medium; payload size and undo/legibility edge cases | Strong fit | **First wave** |
| Hint / learning mode (rule-based) (REQ-077) | High educational value; differentiator (non-AI) | Domain: logical technique detection/explanation engine; UI step explanation/highlights; persistence tracks hints used/explanations version; no new model training | Solver core technique hooks; progress metrics; server completion validation if hints counted | Medium; logic breadth/explanation accuracy, CPU budget on large grids | Moderate | **Second wave** after first-wave feedback |
| Zen / timed / streak modes (REQ-078) | Medium–high; flexible play styles | Domain: mode/timing flags and streak aggregation; timer pause/zen rules; UI mode selection/status; persistence/progress stores mode and streak metrics | Timer/state model (T-013); progress aggregates/API (T-016/T-019); Q11/Q17 timing metrics | Low–medium; pause/resume and streak date semantics | Good once progress exists | **Second wave** after first-wave feedback |
| Multiplayer co-op or Samurai multi-grid (REQ-079) | High novelty but niche; large scope | Shared/overlapping grids, real-time or turn coordination; solver/generator multi-grid; heavy UI; backend concurrency/rooms/invites, abuse controls and cost | New real-time/coordination architecture, auth/authorization, persistence, moderation/abuse design, load/cost review | High; concurrency, data leakage and cost risks | Poor for MVP | **Deferred / not recommended for MVP** |

### 15.2 Additional creative ideas (proposed / unapproved)

These ideas would each require new/confirmed requirement IDs and acceptance
criteria before any design or implementation task; they are not part of
REQ-070–079.

- **Mistake-limited / perfect mode:** optional mistake budget (e.g., 3
  mistakes) or no-mistake "perfect" flag on completion; low implementation
  complexity (counter in session/progress) but needs rule definition, count
  semantics, undo interaction and accessible feedback.
- **Personal goals / achievement tiers:** user-defined goals or milestone
  tiers (e.g., completions by size, streak milestones) within the existing
  progress view; medium-low UI/domain impact, requires progress schema/API
  extension and privacy-neutral storage.
- **Seeded weekly/monthly challenge with shared results:** deterministic
  period seed plus shareable personal result summary; no leaderboard unless
  separately approved and server-validated. Needs period/timezone policy,
  seed determinism and bounded persistence; sharing must avoid PII.
- **Learning/coach progression:** guided sequence of techniques/tutorials with
  per-user progress; builds on rule-based hints (REQ-077) and progress
  tracking; medium-high content/UX effort and requires accessible explanation
  content; no AI dependency.

### 15.3 Phased roadmap (proposals only)

- **First wave (recommended, after grid-engine work T-011–T-014 and explicit
  approvals):** pencil marks (REQ-076), daily challenge (REQ-075), diagonal
  X-Sudoku (REQ-070), themed/Wordoku symbols (REQ-074). Rationale: these are
  low–medium complexity, preserve the numeric model/central config, need
  limited solver changes (only diagonal adds one constraint; the others are
  notes/seeding/presentation), appear in existing persistence/progress with
  small schema additions, and offer high fun/learning value. Daily challenge
  and notes benefit from the planned autosave/session/progress foundation.
  Each still requires Q15 selection, spec and threat-model delta.
- **Second wave (after first-wave feedback and metrics):** zen/timed/streak
  modes (REQ-078), rule-based hint/learning mode (REQ-077), hyper Sudoku
  (REQ-073), and jigsaw/irregular (REQ-071) only if feasible. These add richer
  modes, logic explanations or new region models; schedule after first-wave
  evidence, performance/accessibility validation and budget review.
- **Deferred / not recommended for MVP:** killer (REQ-072), multiplayer/
  Samurai (REQ-079), leaderboards, payments and AI hints (REQ-034). Killer
  requires cage/sum solving/generation that risks performance and payload
  limits; multiplayer/Samurai introduces high concurrency, authorization,
  moderation and cost complexity; leaderboards require trusted server-side
  validation/anti-cheat; payments add financial/PII compliance; AI hints add
  vendor, prompt-injection, content-safety and cost concerns outside the
  directed scope.
- **Directed-scope interaction:** every variant must work for the relevant
  enabled grid sizes (at least 16×16 where applicable and 4/6/9 regression),
  follow WCAG 2.1 AA and accessible symbol/text alternatives (REQ-086/087),
  use the single central grid/size configuration and pure solver core
  (REQ-062), and persist only through the same owner-scoped API/data limits
  (64 KB/session, 20 active/100 completed, versioning/idempotency, deletion/
  retention). Daily/periodic challenge determinism and server date/timezone
  handling (including offline/clock skew) must be designed and tested before
  implementation; any variant adding server computation must remain within
  low-cost/serverless and performance budgets (REQ-085/REQ-090), otherwise
  client/worker generation or approved puzzle packs are preferred.
- **Explicit next step:** the user answers **Q15** selecting desired variants
  (or none); then the researcher adds/confirms requirement IDs and measurable
  acceptance criteria, the architect produces a variant spec and threat-model
  delta, and the orchestrator creates tasks only after explicit approval. No
  variant task exists today.

---

# 16. T-025 Revision — Active Design (T-040 Approved Option C revision; supersedes §5–§15 where conflicting)

**Status:** ACTIVE DESIGN — **T-025 content preserved as the historical Option B
analysis; the T-040 revision in §16.10 governs.** Prepared by the architect
from `docs/harness/REQUIREMENTS.md` (T-024/T-039, requirements `READY`) and
the user's 2026-12-19 decisions recorded by the orchestrator (D-019 for T-025;
D-022/T-039 for the approvals in §16.10). §5–§15 are preserved as history
with supersession notices at their headings; where any statement in §5–§15 or
§16.1–§16.9 conflicts with §16.10, **§16.10 governs**. Option B (Vercel +
Supabase) and Option D (Cloudflare + Supabase/D1) are **not selected and are
historical analyses only**; **Option C (Render FastAPI BFF + Supabase
Auth/Postgres) is the user-selected platform** under D-022. Nothing in this
design is implemented, installed, deployed or externally created; no external
accounts were created and no source, configuration, workflow, dependency or
ledger file was modified by this revision.

**Requirement IDs:** REQ-040–046 (identity, Google `sub` keying, session
expiry, account area, optional sign-in/guest play, guest-draft migration);
REQ-050–059 (saved sessions, resume, autosave, limits, progress metrics,
cross-device consistency, once-only completion, offline, timer, schema
versioning); REQ-060 (descoped/deferred), REQ-061–068 (12×12 core, central
config, generator/difficulty bands, multi-digit 10–12, setup, rendering,
failure recovery, 4/6/9 regression); REQ-070–079 (reclassified proposals);
REQ-080–090 (privacy/minimisation, deletion/retention, server-side ownership,
token/secret handling, validation/abuse, performance, accessibility,
integrity, degradation, scalability); REQ-001–025, 068 preserved baseline.

## 16.1 What changed (T-024/T-025 decision summary)

| Topic | T-008 position (history) | T-025 active position | Status |
| --- | --- | --- | --- |
| Platform | Option A: AWS Cognito + API Gateway + Lambda + DynamoDB + CDK | **Option B recommended: Vercel (static SPA + same-origin Functions BFF) + Supabase Auth (Google OAuth) + Supabase Postgres/RLS**; Options C (Render FastAPI + Supabase) and D (Cloudflare + Supabase/D1) compared | **Recommendation only; NOT approved.** Option A **REJECTED** by user as too expensive. No platform selected yet |
| Hosting / delivery | S3 + CloudFront via CDK; GitHub Actions long-lived AWS keys, auto-deploy | Vercel static hosting/CDN + `vercel.json` headers/CSP; CI hardening (protected environment/manual approval, provider-scoped credentials, SHA-pinned actions, no AWS keys) | CI hardening **approved in principle**; implementation gated. Existing AWS/CDK files untouched until decommission approval |
| Grid expansion | 16×16 directed (REQ-060); 12×12 conditional (Q12/Q13/Q14) | **12×12 directed (REQ-061)** — 3 rows × 4 columns boxes, symbols 1–12, 144 cells, ≈40 % Easy / ≈55 % Hard, selected-cell + number pad incl. 10–12, WCAG 2.1 AA; **16×16 descoped/deferred** | 12×12 confirmed for scope; implementation gated on design approval |
| Q9–Q24 | Recommended answers assumed | **Confirmed** (T-024) with overrides: 12×12 replaces 16×16; "variants" = rule-changing variants only; Q22 email + optional name (no avatar); Q24 WCAG 2.1 AA; Q17 24-month inactivity/30-day primary deletion/35-day backup expiry | Confirmed; backup period conflicts with recommended Supabase plan (see §16.4.6, needs user decision) |
| Creative variants | "First wave" of pencil marks, daily challenge, diagonal, themed symbols | **Rule-changing variants only** (Diagonal/X-Sudoku, Anti-Knight, Consecutive, Thermo, Arrow, Sandwich, Little Killer, Windoku, Killer, Jigsaw, Samurai); supporting features/modes (REQ-074–079) reclassified and unapproved | **Proposals only; none selected.** Proposed initial set: Diagonal/X-Sudoku + Anti-Knight (§16.6) |
| Guest-draft migration | Open question (A-T008-8) | **Confirmed YES (REQ-046):** on sign-in with a local guest draft, offer import to the account; no silent overwrite; conflict user choice; cancel preserves guest draft | Confirmed; not implemented |
| Password sign-in/other IdP | None | Google only (no email/password or additional IdP) | Confirmed (A5) |
| Token/session handling | Memory-only token, no persisted refresh token (assumed) | Two options analysed (§16.4.2); **recommended default: same-origin BFF with HttpOnly/Secure/SameSite opaque session cookie and server-side session/refresh handling**; direct browser SDK with memory-only storage as alternative | **Pending user approval (item 4)** |
| CSP (F-01) | CDK headers policy addition | `vercel.json` restrictive CSP + security headers on Vercel; **prerequisite before auth is live** | **Still required; pending approval as separate security choice** (item 4) |
| Backup/deletion | DynamoDB PITR 35 days | Supabase Pro daily backups 7 days (PITR 7/14/28 days add-on; Team 14 days; Free none). Strict 35-day expiry needs off-provider encrypted exports | **Material user decision required** (§16.4.6) |
| Test framework (Q5) | Recommended, pending approval | Recommended stack unchanged (Vitest + RTL + Playwright + axe-core; plus SQL/RLS tests, e.g. pgTAP) | Pending dependency approval |

**Requirements-state note:** `REQUIREMENTS.md` T-024 says requirements are
`READY`, implementation gated on the revised platform/architecture, open
security choices (token model, CSP), and task-level design approval. The
researcher noted planned task IDs T-014 (16×16 UI) and T-023 (conditional
12×12) need remapping; §16.7 maps them.

## 16.2 Platform evaluation and recommendation (non-AWS)

### 16.2.1 AWS component → non-AWS replacement mapping

| AWS component (Option A, rejected) | Non-AWS replacement choices (evaluated) | Notes / trade-offs |
| --- | --- | --- |
| Cognito + Google social IdP | **Supabase Auth (Google OAuth provider)** — recommended; Firebase Auth (not preferred); custom Google OAuth/OIDC code (highest burden) | Supabase Auth: hosted Google OAuth, OAuth 2.1 server/SSR/PKCE support, social OAuth included, 50,000 MAU Free / 100,000 MAU Pro included (accessed 2026-12-19). Firebase Auth: client SDK persistence defaults and rules; pricing UNVERIFIED for Firestore overage (§5.4 history). Custom OIDC: own state/PKCE/session/revocation code — not recommended for a small team |
| API Gateway HTTP API + Lambda | **Vercel Functions (`/api/*`, Node runtime)** — recommended BFF; Render Web Service (FastAPI/Python or Node) — Option C; Cloudflare Workers/Pages Functions — Option D | Vercel same-origin BFF removes cross-origin API CORS, simplifies CSP (`connect-src 'self'`), co-locates static+BFF deploys; Node functions default 300 s max duration on Hobby/Pro. Render adds a separate long-running service (Free spins down after 15 min idle, ~1 min cold start; paid from $7/mo 0.5 CPU/512 MB; $25/mo 1 CPU/2 GB). Cloudflare Workers CPU limits (Free 10 ms/request; Paid 30M CPU-ms included) and separate runtime; Pages Functions count as Workers requests |
| DynamoDB | **Supabase Postgres (with RLS)** — recommended; Cloudflare D1 (SQLite, no Postgres RLS) — Option D variant; Firestore (previous alternative) | Postgres gives transactions, constraints, advisory locks and RLS for defense in depth. D1 Free 5 GB / 5M rows read/day / 100k rows written/day can fit model P but requires custom auth and app-side authorization without Postgres RLS. Firestore charges UNVERIFIED from prior page. DynamoDB 35-day PITR is replaced by Supabase backup options |
| S3 + CloudFront | **Vercel static hosting/CDN** — recommended; Cloudflare Pages — Option D; Render static sites — Option C optional | Vercel Hobby: 1M CDN requests/mo, 100 GB fast data transfer, 10 GB fast origin transfer (verified page; fair-use limits apply, projects can be paused). Pro $20/mo includes $20 usage credit and pay-as-you-go. No permanent free Postgres on Vercel |
| S3 bucket CORS/OAI/private origin | Provider-managed static hosting; no S3 bucket/CORS to misconfigure | Browser makes no direct storage calls; data only via same-origin `/api/*` |
| Route 53 + ACM | Provider-managed domains/TLS on Vercel/Cloudflare (domain registration cost varies by TLD; custom domain on Vercel is normally included; **verify terms**). Supabase custom domain noted as $10/domain/mo add-on on its pricing page — not required (app is on Vercel domain/own domain) | Domain registration fees excluded from estimates and UNVERIFIED |
| CDK / infra-as-code | **Supabase SQL migrations in repo** (`supabase/migrations/*.sql`) + `vercel.json`/repo config; optionally Supabase CLI or owner-run SQL editor (tooling approval required) for Cloudflare: Wrangler config | Lightweight config reduces AWS CDK surface; no AWS account needed |
| Secrets Manager | Vercel environment variables (server-only, scoped per environment) + Supabase provider settings for Google client secret; Cloudflare/Render secret env vars for other options | Supabase publishable key (`sb_publishable_...`) is browser-safe but **not needed** in the browser under the BFF design; secret key (`sb_secret_...`) bypasses RLS and must stay server-side; legacy `anon`/`service_role` deprecated early 2027 — use new keys |
| CloudWatch / EventBridge / WAF | Vercel function logs + Supabase logs (Pro 7-day log retention) + scheduled cleanup (Vercel Cron or Supabase `pg_cron`; plan feature availability must be verified) + platform rate limiting/usage alerts; Cloudflare has WAF/rate limiting on paid plans (not evaluated) | WAF/rate-limiting features and plan entitlements are **UNVERIFIED**; do not assume enterprise WAF. Application-level per-user/IP limits + Supabase Auth rate limits + budget/spend alerts are the primary controls |

### 16.2.2 Options compared (active)

| Criterion | **B — Vercel (static + Functions BFF) + Supabase Auth/Postgres** | C — Render (FastAPI BFF) + Supabase Auth/Postgres | D — Cloudflare Pages/Workers + Supabase Auth/Postgres (or D1) |
| --- | --- | --- | --- |
| Google federation | Supabase Auth Google provider (hosted OAuth); BFF runs server-side PKCE/state exchange | Same Supabase Auth, BFF on Render | Same Supabase Auth, BFF on Workers (or custom OIDC if D1) |
| Token handling fit (REQ-083) | Strong: BFF holds Supabase session tokens server-side; browser gets only an opaque HttpOnly/Secure/SameSite cookie; no Supabase SDK in the browser | Same BFF pattern on FastAPI; cookies/CSRF/encryption implemented in Python service | Workers BFF can do the same; runtime/crypto APIs differ; session storage still Supabase Postgres (or KV/D1) |
| Authorization model | Postgres RLS + grants + server-side owner derivation from Supabase user id; user-scoped DB client for data (RLS active) + secret key limited to auth admin | Same Postgres/RLS | Supabase variant same; D1 variant has no Postgres RLS (authorization only in Worker/SQL code; higher risk) |
| Fit with existing React/Vite repo | High: static SPA unchanged; BFF as `api/*` functions; `vercel.json`; Git-based preview/prod; same-origin API simplifies CSP | Medium: static SPA can stay on Render static sites or Vercel; FastAPI service adds Python runtime, second dependency ecosystem, separate deploy/health monitoring | Medium-high: static on Pages; Workers JS/TS runtime (V8, no Node APIs); more runtime constraints if reusing Node libs |
| Ops/security burden | Low–moderate: two vendors; RLS/migration review; BFF session table/encryption/CSRF; Pro plans for no-pause/backups | Low–moderate but extra service lifecycle (cold start, instance sizing, Python CVE patching, FastAPI middleware/CSRF/session libs) | Moderate: Workers runtime restrictions, KV/D1 consistency semantics, RLS absent on D1; still Supabase for Auth/Postgres in recommended variant |
| Free / prototype ($0) | Vercel Hobby + Supabase Free; **Hobby can pause projects when limits exceeded; commercial use may require Pro (terms UNVERIFIED); Supabase Free pauses after 1 week inactivity and has no backups** | Render Free web (spins down after 15 min idle, ~1 min cold start; ephemeral filesystem; 750 free hours/mo) + Supabase Free; prototypes only | Workers Free (100k req/day) + Supabase Free; or D1 Free + custom auth (not recommended) |
| Production-recommended cost at 100 / 1k / 10k / 100k MAU (model P) | **$45** (Vercel Pro $20 + Supabase Pro $25) at 100/1k/10k; **~$45–$56** at 100k (Vercel usage ≈ $10.70 likely within Pro $20 credit; if not, ≤ ~$31; Supabase Pro covers 100k MAU, 8 GB disk, 250 GB egress) | **$32–$50** (Render paid web $7–$25 + Supabase Pro $25) at 100/1k/10k; **~$33–$52** at 100k (adds Render bandwidth overage $0.75–$2.25 for 5–15 GB over 5 GB); FastAPI compute sizing must be benchmarked | **$25–$30**: Workers Paid $5 + Supabase Pro $25 at 100k (or Workers Free $0 + Supabase Pro $25 at ≤10k within limits); at 100/1k/10k prototype $0 possible on Workers Free + Supabase Free (caveats) |
| Lock-in / portability | Medium-high: Postgres portable; Supabase Auth/RLS + Vercel functions/headers config specific; standard SQL/HTTP makes migration feasible | Medium-high: Python BFF portable; Supabase auth/DB specific | Medium-high: Workers code not Node-portable; D1 variant migration harder |
| New approvals/dependencies | Vercel + Supabase accounts/projects; `@supabase/supabase-js`/`@supabase/ssr` server-only dependencies; Vercel CLI (optional); plans; region; DPA | Above + Render account + FastAPI/Python dependencies/uvicorn; Python tooling in CI | Above + Cloudflare account/Workers; Wrangler; if D1: D1 schema + custom auth code |

**Other alternatives (brief):** Firebase Auth + Firestore (T-008 history):
free Spark tier through ~10k MAU under model P, but ≥ $275/mo + UNVERIFIED
Firestore overage at 100k and client-SDK persistence/rules misconfiguration
risk; not preferred. Custom Google OIDC + Supabase/Render/Cloudflare storage:
lowest vendor auth fee but highest security/implementation burden (own
state/PKCE/session/revocation/CSRF/audit); not recommended for this small
team.

### 16.2.3 Recommendation

**Recommended: Option B — Vercel (static SPA + same-origin Node Functions
BFF) + Supabase (Auth with Google OAuth + Postgres with RLS), with the BFF
session-handling pattern described in §16.4.** This is a recommendation only;
the platform is **not approved** and no account has been created.

Why Option B (and why BFF rather than direct browser Supabase SDK):

1. **Security/ownership:** the BFF keeps Supabase access/refresh tokens
   server-side; the browser holds only an opaque HttpOnly/Secure/SameSite
   cookie, satisfying REQ-083 without relying on browser-storage configuration.
   Authorization is enforced twice: server-side owner derivation from the
   authenticated Supabase user id (never trusting client `user_id`), plus
   Postgres RLS grants/policies as defense in depth. The browser never receives
   the Supabase secret key or direct database credentials.
2. **Simplicity of cross-origin/CSP:** API is same-origin `/api/*`, so no
   cross-origin API CORS or Supabase origin in `connect-src`; CSP stays
   `'self'`-only and strict, consistent with the F-01 prerequisite.
3. **Data integrity:** Postgres constraints/transactions/advisory locks
   enforce 20 active/100 completed caps, optimistic `version` conflicts,
   idempotent completion and cascade deletion more naturally than DynamoDB
   single-table transactions or D1.
4. **Cost and operations:** $45/mo recommended production for 100–100,000 MAU
   within model P limits (Vercel Pro $20 + Supabase Pro $25), $0 prototype on
   free tiers for dev/eval only; two vendors, no server patching or container
   sizing (versus Render/FastAPI), and managed Google OAuth (versus custom OIDC
   on Cloudflare/D1).
5. **Direct browser Supabase SDK alternative rejected as default:** it removes
   the BFF and server session code, but Supabase JS defaults to persisting the
   session in browser storage (must override to memory-only, causing re-auth
   redirects on reload/expiry); tokens remain JavaScript-readable during a
   session; RLS becomes the sole authorization barrier (any policy mistake is
   a cross-user data leak); the publishable key is client-visible (safe by
   design, but the browser calls the Supabase origin directly, needing CSP
   `connect-src` to the project and cross-origin handling); client writes are
   harder to rate-limit/validate centrally. It would require a fresh security
   review if chosen.
6. **Option C** is viable if the team prefers Python/FastAPI, but adds a
   long-running service, cold-start/free-tier spin-down, extra runtime
   patching and bandwidth/instance sizing for no security gain. **Option D** is
   cheapest at 100k on Workers Paid, but Workers runtime constraints and (for
   D1) the loss of managed Google auth/Postgres RLS raise security and
   engineering burden; it is a reasonable fallback if Cloudflare expertise
   exists and Supabase Postgres+Auth is retained.

**Recommendation caveats:** Vercel Hobby fair-use/commercial terms, Hobby
pausing after limits (30-day wait reported), function CPU/memory/time limits
(Node default 300 s max on Hobby/Pro), Supabase Free pause/no-backups, and
exact rate-limit/firewall features must be verified before commitment. Real
accounts and production quality require the **Pro plans ($20 + $25 = $45/mo)**
unless the user accepts the free-tier risks for a prototype.

## 16.3 Cost model P and verified non-AWS pricing (accessed 2026-12-19)

All figures are **order-of-magnitude planning estimates, not quotes**, in USD
per month, excluding taxes, exchange-rate variation, domain registration,
support plans and legal/DPA costs. Prices and entitlements were fetched by the
orchestrator on 2026-12-19 from the URLs listed below; region-dependent unit
rates (e.g., Vercel Active CPU) and terms of service are approximate or
**UNVERIFIED** where noted. No measured production traffic exists.

**Model P (unchanged planning assumptions):**

- 40 API calls per signed-in MAU per month (20 reads, 20 writes) → 4,000 /
  40,000 / 400,000 / 4,000,000 calls/month at 100 / 1,000 / 10,000 / 100,000
  signed-in MAU. Guest play adds only static CDN traffic.
- ~24 KB stored per signed-in MAU (3 active sessions × ~4 KB + 10 completed
  summaries × ~1 KB + profile/progress ~2 KB; hard caps 20 active × ≤64 KB,
  100 completed) → ~2.4 MB / 24 MB / 240 MB / 2.4 GB.
- **Egress assumption (planning, unmeasured):** ~100–200 KB per MAU/month
  (mixture of 40 read/write calls) → ~10–20 MB / 0.1–0.2 GB / 1–2 GB /
  10–20 GB per month. This is an assumption, not measured.
- **Vercel Function planning:** Node, 50 ms average **Active CPU** per call,
  512 MB provisioned memory, ~200 ms wall duration (for memory GB-hr); active
  CPU is billed from $0.128/hr (region-dependent, approximate) and provisioned
  memory from $0.0106/GB-hr (region-dependent, approximate). Invocation
  $0.60 per 1M beyond included/credit.
- **Cloudflare Workers planning:** ~5 ms CPU per request (under the 10 ms
  Free per-request cap). **Render:** one small web service; FastAPI CPU
  consumption not benchmarked (UNVERIFIED sizing).
- Static hosting/CDN traffic is assumed within free/Pro CDN allowances under
  normal SPA use (Vercel Hobby 1M CDN requests + 100 GB fast data transfer;
  Pro included allowances/credit; not independently measured).
- GitHub Actions: repository is public, so standard runners are assumed $0
  (per T-008 §5.4); if private, billing applies. Supabase/Vercel/Firebase
  prices exclude Google Cloud OAuth consent/verification costs (not fetched;
  **UNVERIFIED**; standard Google OAuth for `openid email profile` is
  generally free, verify before launch).

### 16.3.1 Verified pricing inputs (2026-12-19)

| Vendor | Verified inputs (planning) | Sources (accessed 2026-12-19) |
| --- | --- | --- |
| Vercel | **Hobby $0/mo:** 1M function invocations/mo, 4 h Active CPU, 360 GB-hrs provisioned memory, 1M CDN requests, 100 GB fast data transfer, 10 GB fast origin transfer; fair-use limits apply and Hobby projects can be paused if limits are exceeded (30-day wait reported); commercial-use eligibility is **UNVERIFIED** (check terms). **Pro $20/mo:** includes a $20 usage credit and pay-as-you-go; function invocations $0.60/1M; Active CPU from ~$0.128/hr (region-dependent); Provisioned Memory from ~$0.0106/GB-hr (region-dependent). Node functions default 300 s max duration on Hobby/Pro. Supports static SPA + `/api/*` functions + `vercel.json` headers/CSP + cron jobs. **No permanent free Postgres.** | https://vercel.com/pricing ; https://vercel.com/docs/limits/fair-use-guidelines ; https://vercel.com/docs/functions/usage-and-pricing ; https://vercel.com/docs/functions/configuring-functions/duration |
| Supabase | **Free $0/mo:** 50,000 MAU included, 500 MB DB per project, 5 GB egress, 1 GB file storage, 2 active projects, unlimited API requests, social OAuth included; **pauses after 1 week of inactivity; no backups**; community support. **Pro from $25/mo** (first project): 100,000 MAU included then $0.00325/MAU; 8 GB DB disk then $0.125/GB; 250 GB egress then $0.09/GB; 100 GB file storage; 7 days daily backups; not paused; 7-day log retention; email support; compute Micro $10/mo covered by $10 monthly credit. **PITR add-on** from $100/mo per 7 days retention (~$100 7 d, ~$200 14 d, ~$400 28 d per docs). **Team $599/mo:** 14-day backups, SOC2/ISO. Custom domain add-on $10/domain/mo (not required here). Edge Functions 500k Free / 2M Pro included. Auth sessions: access JWT default 1 h; refresh tokens single-use with reuse detection; Supabase JS default persists session in browser storage; server-side `@supabase/ssr` cookies recommended for SSR/server apps; time-box/inactivity/single-session controls only on Pro+. API keys: publishable `sb_publishable_...` safe for browsers (restricted by RLS); secret `sb_secret_...` **bypasses RLS** and must stay server-side only; legacy anon/service_role deprecated early 2027. RLS must be enabled on every exposed table with explicit grants + policies. | https://supabase.com/pricing ; https://supabase.com/docs/guides/auth/social-login/auth-google ; https://supabase.com/docs/guides/auth/sessions ; https://supabase.com/docs/guides/platform/backups ; https://supabase.com/docs/guides/deployment/going-into-prod ; https://supabase.com/docs/guides/database/postgres/row-level-security ; https://supabase.com/docs/guides/api/api-keys |
| Render | Hobby workspace $0 + compute; Pro workspace $25/mo optional. **Web Service Free:** 0.1 CPU, 512 MB RAM, spins down after 15 min idle and cold-starts in ~1 min, 750 free instance hours/mo, ephemeral filesystem, can be restarted/limited. Paid compute from $7/mo (0.5 CPU/512 MB) and $25/mo (1 CPU/2 GB). Bandwidth 5 GB included on Hobby then $0.15/GB. Static sites free. **Free Postgres:** 1 GB, expires 30 days after creation, no backups, single instance; paid Postgres from $6/mo (0.5 CPU/256 MB) or $19/mo (0.5 CPU/1 GB). Runs FastAPI/Python or Node web services. | https://render.com/pricing ; https://render.com/docs/free |
| Cloudflare | **Workers Free $0:** 100,000 requests/day, 10 ms CPU time/request. **Workers Paid $5/mo:** 10M requests included + $0.30/M extra; 30M CPU-ms included + $0.02/M extra. KV Free 1 GB, 100k reads/day. R2 Free 10 GB storage, 1M Class A ops, 10M Class B ops; then $0.015/GB-mo, $4.50/M Class A, $0.36/M Class B (egress rates not extracted — **UNVERIFIED**). **D1 Free:** 5 GB storage, 5M rows read/day, 100k rows written/day, 10 databases. Pages Functions count as Workers requests. | https://www.cloudflare.com/plans/developer-platform/ ; https://developers.cloudflare.com/pages/functions/pricing/ ; https://developers.cloudflare.com/d1/platform/pricing/ |
| Firebase / Google Cloud Identity Platform | Retained from T-008 §5.4: Auth 50,000 MAU Spark; Identity Platform Tier 1 $0.0055/MAU over 50k up to 100k; Firestore paid rates **UNVERIFIED**. | https://firebase.google.com/pricing ; https://cloud.google.com/identity-platform/pricing (2026-12-19) |
| GitHub Actions | Standard runners free on public repos; GitHub Free private repos include $12/mo compute (Linux 2-core $0.006/min, 1-core $0.002/min, Windows $0.010/min, macOS $0.062/min); artifact storage $0.25/GB-mo, cache $0.07/GB-mo. | https://docs.github.com/en/billing/concepts/product-billing/github-actions |

### 16.3.2 Cost estimates at 100 / 1,000 / 10,000 / 100,000 signed-in MAU (model P)

**Option B — Vercel (static + Functions BFF) + Supabase (Auth + Postgres):**

| MAU | Calls/mo; storage | Vercel Hobby+Supabase Free (dev/eval) | Production recommended (Vercel Pro + Supabase Pro) | Notes |
| --- | --- | --- | --- | --- |
| 100 | 4k; 2.4 MB | **$0** (subject to pause/no-backup caveats) | **$45** ($20 + $25) | Hobby well within limits; Free project risks |
| 1,000 | 40k; 24 MB | **$0** (Hobby Active CPU ≈ 0.56 h < 4 h; Free quotas fit) | **$45** | Free: 1-week inactivity pause, no backups |
| 10,000 | 400k; 240 MB | **Not viable for production** — Active CPU ≈ 5.6 h > 4 h Hobby limit at 50 ms/call (≈288k calls → ~7.2k MAU Hobby headroom); Supabase Free storage/egress fit but pause/no backups | **$45** | Hobby+Free usable only for low-use eval; Pro required for real users |
| 100,000 | 4M; 2.4 GB | Not viable | **~$45–$56** (Vercel $20–~$31 + Supabase Pro $25) | Vercel usage: invocations $2.40 + Active CPU 4M×50 ms=200,000 s=55.6 h×$0.128≈$7.11 + memory 4M×0.2 s×0.5 GB=400,000 GB-s≈111 GB-hr×$0.0106≈$1.18 ≈ **$10.70**, likely covered by Pro's $20 credit → $20; if credit does not apply to all items, ≤ ~$31. Supabase Pro covers 100k MAU, 8 GB disk (2.4 GB used), 250 GB egress (10–20 GB used). Beyond 100k MAU: +$0.00325/MAU. |

**Option C — Render (FastAPI BFF) + Supabase (Auth + Postgres):**

| MAU | Prototype (Render Free + Supabase Free) | Production recommended | Notes |
| --- | --- | --- | --- |
| 100 / 1,000 / 10,000 | **$0** but Free web spins down after 15 min idle (~1 min cold start; poor autosave UX), ephemeral FS, Free DB pause/no backups | **$32–$50** (Render paid web $7–$25 + Supabase Pro $25) at 100/1k/10k | Bandwidth 5 GB included (1–2 GB at 10k) |
| 100,000 | Not viable | **~$33–$52** (Render $7–$25 + bandwidth overage $0.75–$2.25 for 10–20 GB → 5–15 GB over + Supabase Pro $25) | FastAPI/CPU sizing not benchmarked. If Render Postgres used instead of Supabase Postgres ($6–$19/mo), a separate auth solution (custom OIDC) is still needed — not recommended; Supabase Auth requires a Supabase project |

**Option D — Cloudflare Pages/Workers + Supabase (Auth + Postgres):**

| MAU | Prototype (Workers Free + Supabase Free) | Production recommended | Notes |
| --- | --- | --- | --- |
| 100 / 1,000 | **$0** (caveats) | **$25–$30** (Workers Free $0 or Paid $5 + Supabase Pro $25) | Calls 4k/40k far below 100k req/day (≈3 M/mo) |
| 10,000 | **$0** possible (400k calls ≈ 13.3k/day < 100k/day; ~2M CPU-ms < 10 ms/req assumption) but Supabase Free pause/no backups | **$30** (Workers Paid $5 + Supabase Pro $25), or **$25** if Workers Free retained | Workers Free CPU cap 10 ms/request |
| 100,000 | Not viable (Supabase Free) | **$30** (Workers Paid $5 + Supabase Pro $25) | 4M calls/mo ≈ 133k/day > 100k/day Free → Paid ($5: 10M req + 30M CPU-ms; assumed 4M×5 ms=20M CPU-ms within 30M). **D1 variant** (Workers Paid $5 + D1 Free, custom auth): cloud bill ≈ $5/mo at 100k under model P (reads/writes ≈ 66.7k/day within 5M/100k/day; 2.4 GB < 5 GB) but **requires custom auth and lacks Postgres RLS**; higher security/engineering burden, not recommended |

**Lowest-cost vs production summary:** lowest-cost **prototype** is **$0/mo**
on free tiers (Option B Hobby+Free for dev/eval, Option D Workers Free+Free,
Option C only if cold starts/data loss risk accepted) — **not suitable for
real user accounts** because of Supabase Free inactivity pausing and no
backups, Vercel Hobby caps/pausing and commercial-use uncertainty, and Render
spin-down. **Recommended production** is **~$45/mo** (Option B: Vercel Pro
$20 + Supabase Pro $25) at 100–100,000 MAU under model P (≈$45–$56 at 100k
depending on Vercel credit application), or ~$25–$45/mo if staying on Workers
Paid + Supabase Pro / Vercel Pro + Supabase Free (not recommended). Domain
registration, taxes, DPAs, backup/export add-ons and usage beyond model P are
extra.

### 16.3.3 Migration from the existing AWS footprint (design only — do not execute without approval)

- **Untouched until approval:** `cdk/**`, `.github/workflows/deploy.yml`, S3/
  CloudFront resources, repository secrets and the live site are **not
  modified** by this design. Any edit/deploy/decommission requires explicit
  orchestrator-recorded user approval (PROTOCOL §8).
- **Target shape (Option B):** add `vercel.json` (headers incl. CSP, output/
  build settings), `api/**` (Vercel Functions BFF, Node), `supabase/migrations/
  **.sql` (schema, functions, RLS, grants), `supabase/tests/**` (RLS/SQL tests,
  e.g. pgTAP), a shared pure validation/rules module imported by `src/` and
  `api/` (bundling approach approved during implementation), and env var
  examples without values. Keep `src/` React/Vite SPA; Vite build output
  unchanged except CSP-compatible styling (no inline style attributes if
  avoidable).
- **Cutover sequence (after approvals/accounts/dependencies):** local/dev
  implementation and tests → Vercel preview project with a dedicated **test**
  Supabase project and test Google account → staging verification (headers/
  CSP, auth, RLS, two-account IDOR, deletion, retention, performance) →
  production project/domain + DNS cutover with explicit deployment approval →
  post-cutover verification and monitoring. Only after a successful cutover
  and separate explicit approval: decommission the AWS stack (destroy/retain
  S3/CloudFront/Route 53 per approval; remove AWS secrets from GitHub; rotate
  any exposed keys). Until then, keep a rollback path; do not delete CDK code.
- **CI/CD hardening (approved in principle, adapted from F-03/F-04):** remove
  automatic deployment on push; require GitHub protected `production`
  environment with required reviewers/manual approval for production deploys;
  keep `npm ci` (lockfile), lint, type check/build and tests as required gates;
  pin GitHub Actions to commit SHAs; replace long-lived AWS keys with
  provider-scoped credentials (Vercel Git integration or a scoped project
  token in protected environment secrets; Supabase migrations applied via
  reviewed workflow/owner-run tooling with a scoped token — **verify Vercel
  OIDC/token capabilities before relying on them**); no production secrets in
  preview environments; never echo secrets; no `[deploy-infra]` auto-deploy;
  optional dependency audit/Dependabot. GitHub workflow edits remain subject
  to orchestrator approval per role permissions.

## 16.4 SPEC-002 (Rev. T-025) — Google Auth, Sessions, Persistence, Progress and Account Lifecycle on the Non-AWS Stack

**Status:** DESIGN PROPOSAL (Rev. T-025) — NOT APPROVED, NOT IMPLEMENTED. This
subsection **supersedes §8** and supersedes §6's Option A recommendation.
Grounded in confirmed requirements Q9–Q24 and REQ-046 (T-024) and the
recommended Option B stack (§16.2–§16.3). The token/session model and CSP
(F-01) remain pending user decisions (item 4); this section adopts a secure
recommended default for approval. The backup/retention period conflict
(§16.4.6) requires a user decision. No accounts, dependencies or deployments
were created.

**Requirement IDs:** REQ-040–046, REQ-050–059, REQ-080–090; supports REQ-021
(headers/CSP), REQ-024 (guest privacy), REQ-061/064/087 (12×12 sessions and
multi-digit values), REQ-068 (baseline preservation). Guest mode remains
local-only and collects no PII (REQ-024).

**Objective:** Optional Google sign-in through Supabase Auth, saved sessions
with exact resume/autosave/offline behaviour, cross-device consistency and
confirmed progress metrics on a low-cost, same-origin BFF over Supabase
Postgres, with defence-in-depth authorization (server-derived owner + RLS),
privacy-compliant deletion/retention, guest-draft migration without silent
loss, and a security model verifiable before release.

### 16.4.1 Architecture and trust boundaries

```
Browser (React/Vite SPA served by Vercel static CDN)
  - No Supabase SDK, no tokens in JS/storage; holds HttpOnly session cookie automatically
  - In-memory CSRF token (from GET /api/auth/session); guest draft/unsynced cache in IndexedDB (no tokens/PII)
  - same-origin fetch('/api/...', credentials: 'same-origin', JSON)   [no cross-origin API; CSP connect-src 'self']
        |
        v   HTTPS + HttpOnly/Secure/SameSite cookie + Origin/CSRF header
Vercel Functions BFF (Node runtime, /api/*)
  - /api/auth/*  : OAuth start/callback via Supabase Auth (Google), PKCE/state, session issue/refresh/revoke
  - /api/v1/*    : schema validation, owner derivation, caps/conflicts/idempotency, rate limits, completion rules
  - app_private.bff_sessions: opaque session hash -> user_id, encrypted Supabase refresh token, expiry/revocation
  - Data path: user-scoped Supabase client (user's access token) -> Postgres RLS + SQL RPC functions
  - Admin path (secret key, server-only): Auth admin deleteUser, private tables (sessions/rate limits/tombstones)
        |
        v
Supabase project (region chosen; Pro recommended)
  - Supabase Auth: Google provider ONLY (no email/password); OAuth 2.1/PKCE supported; JWT 1 h; refresh rotation
  - Postgres public schema: profiles, saved_sessions, completed_games, progress (RLS enabled, explicit grants)
  - Postgres app_private schema (not exposed via API): bff_sessions, rate_limits, idempotency_keys, deletion_tombstones
  - Daily backups 7 days (Pro) / PITR optional; 7-day logs (Pro); usage/spend controls
        |
        v
Google Identity / Google Cloud OAuth client (consent screen; redirect URI -> Supabase Auth callback; client secret stored in Supabase provider settings)
```

Responsibility boundaries: Vercel serves the SPA and applies CSP/security
headers and hosts the BFF; the browser holds only an opaque cookie, renders
UI and keeps local guest/unsynced state; the BFF owns OAuth session exchange,
server-side token handling, CSRF/Origin checks, input validation, owner
derivation, completion/caps logic and rate limits; Supabase Auth owns Google
federation and token issuance/refresh/revocation; Postgres owns data
integrity, constraints, transactions and RLS; Google owns the user's Google
identity and consent. The browser has **no direct access** to Supabase
PostgREST/Auth APIs, the Supabase secret key or database credentials.

### 16.4.2 Identity, Google OAuth flow and token/session handling

**Google Cloud setup (approved in principle T-024; creation requires separate
external-action approval):** one Google Cloud project, OAuth 2.0 Web
application client, OAuth consent screen with minimal scopes `openid email
profile`, exact authorized redirect URI = Supabase Auth callback
(`https://<project-ref>.supabase.co/auth/v1/callback`; confirm exact URI from
Supabase Google-provider docs during setup), plus app origin(s) in Supabase's
redirect URL allowlist (`https://<prod-origin>/api/auth/callback`,
`https://<staging-origin>/api/auth/callback`, and `http://localhost:5173/...`
dev only if approved). No wildcard redirect URLs. The Google client secret is
stored **only** in Supabase Auth provider settings (server-side vendor
config), never in the SPA, repo, Vercel `VITE_*` variables, CI logs or
screenshots. Client ID is public configuration. Rotation procedure documented.

**Sign-in flow (recommended BFF):**

1. `GET /api/auth/start` (user clicks "Sign in with Google"): BFF creates a
   random `state`, PKCE `code_verifier` and stores them in a short-lived
   HttpOnly/Secure/SameSite=Lax cookie scoped to `/api/auth` (Max-Age ~10 min)
   or `app_private` attempt row; redirects (302) to Supabase Auth's Google
   authorize URL with PKCE challenge and exact `redirectTo`.
2. User consents at Google. Google → Supabase Auth callback. Supabase Auth
   validates the Google OIDC response (signature/issuer/audience/expiry/nonce
   — verify exact behaviour and record tests; do not assume without evidence),
   creates/links the `auth.users` row for the single enabled Google provider
   and redirects to `/api/auth/callback?code=...&state=...` (Supabase auth
   code, single-use).
3. `/api/auth/callback`: BFF validates `state` and PKCE verifier; exchanges the
   code server-side for a Supabase session; reads the authenticated user;
   extracts the **verified Google `sub`** from the user's Google identity
   (`provider = 'google'`, provider subject/provider_id; read server-side with
   the secret key/admin API or a restricted function — not from client input);
   upserts `profiles` keyed by Supabase `auth.users.id` with `google_sub`
   UNIQUE (first sign-in) or verifies it matches (subsequent sign-ins; mismatch
   rejects with an error and alert); creates `app_private.bff_sessions` row
   with a new random opaque session ID (≥256-bit), stores the **hash** of the
   ID and the Supabase refresh token **encrypted** (AES-256-GCM, server-side
   key from env); sets `__Host-session` cookie (HttpOnly; Secure;
   SameSite=Lax; Path=/; no Domain); redirects 303 to the app root with **no
   tokens or codes in the app URL**.
4. Every protected API request: BFF reads the cookie, hashes and looks up
   `bff_sessions` (not revoked, not expired), verifies profile status
   `active`, derives `ownerId = user_id` **server-side only**, refreshes the
   Supabase access token server-side if needed (refresh tokens are single-use
   with reuse detection; refresh failure revokes the BFF session → 401
   `REAUTH_REQUIRED`), performs the data operation with the user-scoped
   Supabase client (RLS active), and updates `last_seen_at`/idle expiry at most
   once per ~10 minutes to avoid write amplification.
5. Sign-out (`POST /api/auth/signout`, CSRF-protected): revoke/delete the BFF
   session row, call Supabase sign-out/refresh revocation server-side, clear
   the cookie, return 204. The client clears protected account caches and
   shows signed-out state; an unrelated **guest** local draft is not deleted
   without the user's action (REQ-046).
6. Re-authentication/expiry: if refresh fails or session expires, protected API
   calls return 401 `REAUTH_REQUIRED`; the client keeps the in-progress board
   in memory/unsynced local draft, prompts sign-in, and after redirect flow
   resumes/syncs without discarding the game (REQ-042). Tokens never appear in
   URLs, logs or client storage.

**Identity keying and account linking (REQ-041, REQ-045):** internal owner key
is the immutable Supabase `auth.users.id` UUID, with a one-to-one, unique,
server-verified `profiles.google_sub` mapping to the Google subject. Email is
never the key; changing the Google email does not create or merge accounts.
Only Google is enabled; no email/password; disable/verify Supabase automatic
identity-linking settings so two different Google accounts/emails never merge;
if a Google identity already linked to another user is presented, sign-in is
rejected/reviewed, not auto-merged. Display data: Google email plus optional
display name only, no avatar (Q22). Tests: same Google account on two
browsers = one account; repeated sign-in no duplicate; different Google
accounts never share data; email change keeps account.

**Token/session handling — options analysed (pending user decision item 4):**

| Option | Design | REQ-083 fit / security | UX (reload/expiry) | Complexity / operations | Rate/abuse control |
| --- | --- | --- | --- | --- | --- |
| **S1 (recommended) — same-origin BFF with opaque HttpOnly session cookie** | As above: browser holds only an opaque session id cookie; Supabase access/refresh tokens stay server-side; `bff_sessions` row stores encrypted refresh token; PKCE/state in short-lived HttpOnly cookie; CSRF token + Origin checks; server-side refresh/revocation | **Strongest:** no tokens in browser-readable storage/JS; token exposure requires server compromise; immediate revocation by deleting session row; RLS + server owner derivation defence in depth; CSP `connect-src 'self'` | Persistent login across reloads until idle/absolute expiry; transparent refresh; on expiry, one redirect, draft preserved | More server code: session table, envelope encryption/key rotation, CSRF, OAuth callback handling; Vercel Function cold starts; still modest with Supabase server SDK | Centralized per-user/IP limits, validation, body caps; platform rate limits/plan features unverified |
| S2 — direct browser Supabase SDK with RLS and custom memory-only storage | SPA calls Supabase Auth/PostgREST directly with publishable key; session kept in memory only (no localStorage); reload/expiry → redirect re-auth | Satisfies "not persisted" but tokens are JS-readable during a session (XSS theft); RLS is the sole data boundary (policy bug = data leak); publishable key in bundle; CSP must allow Supabase origin (and websocket if used); CSRF not applicable (bearer header) | No silent persistence across reload/expiry; more redirects; loses in-memory board unless draft kept | Fewer server components initially, but RLS/db-function work is critical; rate limiting, validation and completion checks must live in DB functions or edge functions | Client-direct writes harder to throttle/validate; Supabase API/auth rate limits only |

**Recommendation:** adopt **S1** (BFF with opaque HttpOnly session cookie;
server-side Supabase session/refresh; PKCE/state; Origin+CSRF checks;
server-side revocation) as the default security/privacy model **pending the
user's approval of pending item 4**. A lighter "S1-lite" variant (Supabase
session tokens stored in an HttpOnly/Secure/SameSite cookie via a server cookie
adapter instead of opaque server-side sessions) is acceptable if the user
prefers less server state, but S1 gives immediate revocation and keeps token
material out of the client entirely. S2 is **not recommended**; if chosen,
the threat model and data-access design must be re-reviewed before
implementation. Session idle/absolute lifetimes (proposed: 14-day idle,
30-day absolute, configurable) are product details to confirm; BFF enforces
them independently of Supabase plan features (Supabase's built-in time-box/
inactivity/single-session controls are noted as Pro+ only).

**Secrets and config:** Supabase secret key (`sb_secret_...`, bypasses RLS) and
session-encryption key exist only in Vercel server environment variables
(production/preview scoped separately; never `VITE_*`, never client bundle or
logs). Publishable key (`sb_publishable_...`) is not needed in the browser
under S1; if used server-side it is non-privileged. Legacy `anon`/
`service_role` keys are deprecated early 2027 — use the new keys. Rotate the
Google client secret, Supabase secret key and session-encryption key per
documented procedure; encrypt refresh tokens with a key identifier to support
rotation.

### 16.4.3 BFF API contract (same-origin, JSON only; `/api/auth/*`, `/api/v1/*`)

All `/api/v1/*` routes require a valid BFF session cookie; the owner is derived
only from the server-side session and profile (never from body/query/header
`user_id`). Mutations (POST/PUT/DELETE) require exact `Origin` match, JSON
`Content-Type`, and `X-CSRF-Token` header matching the session's CSRF token
(returned by `GET /api/auth/session`; held in memory). GET routes have no
side effects. Responses `Cache-Control: no-store`; uniform error envelope
`{"error":{"code":string,"message":string,"requestId":string}}`. Non-owned or
missing records return **404 `NOT_FOUND`**; unauthenticated/expired → **401
`REAUTH_REQUIRED`**; CSRF/Origin failure → **403 `CSRF_FAILED`**. Request bodies
capped at **64 KB** (actual byte length) and schema-validated. No wildcard CORS
(same-origin only; no CORS headers needed beyond same-origin; `OPTIONS`
rejected or minimal as appropriate).

| Method & path | Purpose / request | Success | Errors / controls |
| --- | --- | --- | --- |
| `GET /api/auth/start` | Begin Google sign-in (state+PKCE cookies) | 302 to Supabase/Google | Rate-limited per IP; no tokens in URL beyond standard OAuth code/state handled by Supabase |
| `GET /api/auth/callback` | Validate state/PKCE; exchange code server-side; create session; set `__Host-session` | 303 to `/` (clean URL) | 400 invalid/expired state/code; 409/401 identity mismatch; no tokens/cookies in logs |
| `GET /api/auth/session` | SPA bootstrap: auth state + user display + CSRF token | 200 `{authenticated:true,user:{email?,name?,createdAt},csrfToken}` or 200 `{authenticated:false}` | no-store; no tokens; rate-limited |
| `POST /api/auth/signout` | Revoke session + Supabase sign-out; clear cookie | 204 | CSRF/Origin; idempotent |
| `GET /api/v1/me` | Account display `{user:{email?,name?,createdAt}}` | 200 | 401 |
| `DELETE /api/v1/me` | Request account deletion (idempotent; immediate revocation) | 202/204 with status/confirmation | 401; CSRF; rate-limited; confirmation in UI; deletion per §16.4.6 |
| `GET /api/v1/sessions?status=active\|completed&limit=&cursor=` | List own session summaries (≤120 total) | 200 `{items:[{sessionId,size,difficulty,status,elapsedMs,updatedAt,isComplete?}],nextCursor?}` | 400 bad status/limit/cursor; 401; owner-scoped; cursor-based |
| `GET /api/v1/sessions/{sessionId}` | Load full active session (or completed summary) | 200 `{session,version,updatedAt,schemaVersion}` | 400 malformed UUID; 404 missing/not owned; 401 |
| `PUT /api/v1/sessions/{sessionId}` | Create (`expectedVersion:0`) or update active session; body `{session:{...},expectedVersion}`; header `Idempotency-Key` | 200/201 `{sessionId,version,updatedAt}` | 400/413/422 validation/size; 401; 403 CSRF; 404 non-owned on update; 409 `VERSION_CONFLICT` with `{currentVersion,updatedAt}` (no silent overwrite); 409/422 `SESSION_LIMIT_REACHED` (>20 active); 429 `RATE_LIMITED` |
| `POST /api/v1/sessions/{sessionId}/complete` | Finalize active session; body `{expectedVersion, elapsedMs?, mistakes?, hintsUsed?}`; server validates completion | 200 `{gameId,completedAt,progress}`; idempotent repeat returns existing result | 400/409 incomplete/invalid grid or version conflict; 404 non-owned; 422 invalid; duplicate never creates second game |
| `DELETE /api/v1/sessions/{sessionId}` | Delete own active or completed record | 204 | 404 non-owned/missing; atomic count adjust |
| `GET /api/v1/progress` | Own aggregate metrics (Q11 set) | 200 `{gamesStarted,gamesCompleted,completionPercent,bestBySizeDifficulty,averageBySizeDifficulty,currentStreak,mistakes,hintsUsed,updatedAt}` | 401; owner-scoped only |

**Validation rules (server-side, allowlist):** `sessionId` UUIDv4 (client
generated for idempotent create); `expectedVersion` integer ≥ 0; `schemaVersion`
integer supported range (currently 1; future/unknown versions rejected with
422 `UNSUPPORTED_SCHEMA_VERSION` and handled gracefully by UI per REQ-059);
`size ∈ {4,6,9,12}`; `difficulty` only `easy|hard` when the size allows
difficulty and else absent/null; `variant` allowlisted (`classic` only now;
future variants only after approval — never accept arbitrary rule definitions
from the client); `puzzle` and `grid` N×N arrays of integers 0..N; fixed clues
(puzzle ≠ 0) immutable and identical in `grid`; `elapsedMs` finite
non-negative integer; `timerStatus ∈ running|paused|complete`; active
`isComplete=false`; `moves` bounded array of `[row,col,previous,next]` integer
4-tuples (max length/payload guard; proposed ≤5000 or byte-bounded by 64 KB);
`mistakes`/`hintsUsed` bounded non-negative ints; strings length-limited; no
HTML interpretation. Unknown client-supplied owner/status/version/counters/
timestamps are ignored or rejected; server assigns `owner_id`, `version`,
`updated_at`. Completion requires: stored session is active, version matches,
grid complete (all cells 1..N), rule-valid under the size/variant rules (shared
pure solver logic; server-side copy validated by tests), fixed clues match
`puzzle`, and puzzle is unique-solution (bounded check). Invalid/incomplete
grids are never recorded as completed (REQ-056). Progress aggregates are
updated only server-side in the completion transaction.

**Idempotency:** `PUT` create/update and `POST .../complete` accept
`Idempotency-Key` (client UUID per logical operation, stored in
`app_private.idempotency_keys` scoped to owner + endpoint + session or inline
unique constraints); repeating a key with the same payload/version returns the
prior result; conflicting reuse returns 409/422 without double-writing.
Completion also has DB unique `(owner_id, session_id)` in `completed_games`.

**Rate limits / abuse controls (application-level, configurable defaults
proposed pending load tests):** per-user write limit (e.g. 60 writes/min),
per-user read limit (e.g. 300 reads/min), per-IP auth-start/callback limits
(e.g. 20 starts/10 min, hashed IP keys, short retention), payload 64 KB,
request/function timeouts, max records (20 active/100 completed); **429** with
`Retry-After`; DB-based atomic counters in `app_private.rate_limits` (no raw IP
stored long-term; hash + short window, cleanup). Note: platform features
(Supabase Auth built-in rate limits, Vercel Firewall/rate limiting/WAF,
spend caps) are plan-dependent and **UNVERIFIED**; do not claim WAF
protection; verify before relying on them and keep app-level limits as
primary. Budget/spend alerts configured on both vendors.

### 16.4.4 Postgres data model, RLS and grants

Postgres (Supabase) is authoritative. Schemas: `public` for user data exposed
through PostgREST to the user-scoped BFF client (RLS enforced on every table,
explicit grants); `app_private` for server-only tables (not exposed through
the Supabase Data API; no grants to `anon`/`authenticated`; accessed by the
BFF with the server-only secret key or `SECURITY DEFINER` functions with
pinned `search_path`).

**`public.profiles`** (one per auth user): `id uuid PK references
auth.users(id) on delete cascade`, `google_sub text not null unique`,
`email text`, `display_name text null` (length limit), `status text not null
default 'active' check (status in ('active','deleting'))`, `schema_version int
not null default 1`, `created_at timestamptz not null default now()`,
`updated_at timestamptz not null default now()`, `last_active_at timestamptz
not null default now()`. Email/name are display data; key is `id`/`google_sub`.
No tokens or avatar. RLS: select own (`id = auth.uid()`); profile creation/
Google-sub update only via server-side service path; display-name update via
constrained RPC (owner only). Grants: `revoke all from anon`; `grant select on
profiles to authenticated` only (writes via RPC). Index: unique `google_sub`,
index `last_active_at` (retention job).

**`public.saved_sessions`** (active sessions; max 20 per owner):
`owner_id uuid not null references public.profiles(id) on delete cascade`,
`session_id uuid not null`, `schema_version int not null`, `size int not null
check (size in (4,6,9,12))`, `difficulty text null check (difficulty in
('easy','hard'))`, `variant text not null default 'classic' check (variant in
('classic'))`, `puzzle jsonb not null`, `grid jsonb not null`, `elapsed_ms
bigint not null check (elapsed_ms >= 0)`, `timer_status text not null check
(timer_status in ('running','paused','complete'))`, `is_complete boolean not
null default false check (is_complete = false)`, `moves jsonb not null`
(bounded array), `mistakes int not null default 0 check (mistakes >= 0)`,
`hints_used int not null default 0 check (hints_used >= 0)`, `version int not
null default 1 check (version >= 1)`, `created_at timestamptz not null
default now()`, `updated_at timestamptz not null default now()`, primary key
`(owner_id, session_id)`. Size guard: RPC rejects when
`octet_length(row_payload::text) > 65536` (or `pg_column_size` on the
serialized document). Index `(owner_id, updated_at desc)`. RLS: four owner
policies (`owner_id = auth.uid()` for select/insert/update/delete); grants:
`revoke all from anon`; `grant select` to `authenticated` only; **no direct
write grants** — all writes through `SECURITY INVOKER` RPC functions that
enforce version, caps, payload/size and owner checks.

**`public.completed_games`** (max 100 most recent per owner; summary):
`owner_id uuid not null references public.profiles(id) on delete cascade`,
`game_id uuid not null unique default gen_random_uuid()`, `session_id uuid not
null`, `size int not null check (size in (4,6,9,12))`, `difficulty text null`,
`variant text not null default 'classic' check (variant in ('classic'))`,
`elapsed_ms bigint not null check (elapsed_ms >= 0)`, `mistakes int not null
default 0`, `hints_used int not null default 0`, `completed_at timestamptz not
null default now()`, `idempotency_key text`, primary key `(owner_id, game_id)`,
**unique `(owner_id, session_id)`** (prevents duplicate completion). No full
move history (bounded summary; optional final grid omitted/derived if
needed). Index `(owner_id, completed_at desc)`. RLS/grant: select own only;
inserts only via completion RPC function.

**`public.progress`** (one row per owner): `owner_id uuid PK references
public.profiles(id) on delete cascade`, `games_started int not null default 0`,
`games_completed int not null default 0`, `best_by_size_difficulty jsonb not
null default '{}'::jsonb`, `average_by_size_difficulty jsonb not null default
'{}'::jsonb`, `current_streak int not null default 0`, `mistakes bigint not
null default 0`, `hints_used bigint not null default 0`, `updated_at
timestamptz not null default now()`, `schema_version int not null default 1`.
`completion_percent` computed as `games_completed / games_started * 100` (0
if none; capped 100) at read time/derived. Metric definitions proposed:
games started = sessions created including completed ones; best/average per
size+difficulty from completed games; current streak = consecutive UTC days
with ≥1 completed game ending today or yesterday (confirm definition);
mistakes/hints summed from session/completion inputs. RLS: select own only;
no client writes; updated only inside DB RPC functions (recomputable from
`completed_games` for integrity checks/repair). 

**RPC functions (in `public`, `SECURITY INVOKER`, `set search_path = ''`,
EXECUTE granted to `authenticated` only; SQL migrations reviewed):**
`app_create_or_update_session(p_session_id uuid, p_expected_version int,
p_payload jsonb, p_idempotency_key text)` — validates session payload shape
server-side too (defense in depth), derives `owner_id = auth.uid()`, locks
per owner (`pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0))`),
enforces create cap `<20` active, version match, updates version/updated_at,
records idempotency; `app_complete_session(p_session_id uuid,
p_expected_version int, p_elapsed_ms bigint, p_mistakes int, p_hints_used int,
p_idempotency_key text)` — locks owner, verifies active session+version, inserts
`completed_games` (unique prevents duplicates; on conflict returns existing),
deletes active session, updates `progress` atomically, prunes oldest completed
beyond 100; `app_delete_session(p_session_id uuid, p_status text)` — deletes
own active/completed record and adjusts counters; `app_update_display_name(...)`;
`app_delete_my_data()` optional helper for bounded owner deletes (actual Auth
user deletion is via Supabase admin API server-side). Functions never accept an
owner id parameter. Error signalling via distinct SQLSTATE/error codes mapped
by BFF to 409/422/404.

**`app_private` tables (not exposed via Data API; revoke usage from
anon/authenticated; server/service-role only):**
- `bff_sessions` (`id_hash text PK` = SHA-256 of opaque cookie value,
  `user_id uuid not null references auth.users(id) on delete cascade`,
  `refresh_token_ciphertext bytea not null`, `encryption_key_id text not null`,
  `created_at timestamptz`, `last_seen_at timestamptz`, `idle_expires_at
  timestamptz`, `absolute_expires_at timestamptz`, `revoked_at timestamptz
  null`, `revoke_reason text null`; index `user_id`). Contains no plaintext
  token. On account deletion rows cascade/are deleted immediately.
- `rate_limits` (`key_hash text`, `window_start timestamptz`, `count int`,
  primary key `(key_hash, window_start)`; short retention; hashed keys only).
- `idempotency_keys` (`owner_id uuid`, `endpoint text`, `key text`,
  `request_hash text`, `response_status int`, `response_body jsonb`,
  `created_at`, `expires_at` (e.g. 24–72 h), primary key `(owner_id, endpoint,
  key)`; cleanup job).
- `deletion_tombstones` (`id_hash text PK` = non-PII hash of auth user id/
  google sub, `deleted_at timestamptz`, `purge_after timestamptz` = backup
  window end; used to re-apply deletions after a restore; no plaintext PII;
  retained at least the approved backup window then purged).
- Optional `auth_attempts` if state/PKCE is stored server-side instead of
  cookie (not required with signed HttpOnly attempt cookie).

**RLS and grants verification:** every table in `public` has `ENABLE ROW LEVEL
SECURITY`; all grants explicit (`anon` revoked; `authenticated` only SELECT +
EXECUTE on approved RPCs; no TRUNCATE/ALL); `app_private` not in exposed
schemas. SQL/pgTAP-style tests (tool pending approval) must assert: RLS enabled
on every `public` table; anon denied; two authenticated users cannot select/
update/delete each other's rows or call functions to touch another owner;
direct inserts/updates outside RPCs are denied; caps/version/idempotency/
completion uniqueness enforced; `owner_id` default/validation = `auth.uid()`;
cascade deletion from `auth.users` removes profiles → sessions/games/progress/
bff_sessions. Supabase database linter/security advisors checked during
implementation.

### 16.4.5 Persistence behaviour: autosave, offline, conflicts, completion, guest migration

- **Guest mode (REQ-044, Q9):** fully playable without sign-in; no PII/tokens
  stored; guest draft kept locally (IndexedDB preferred; bounded, schema-
  validated, ≤64 KB, versioned) with debounced save (≤10 s after a committed
  move) and pagehide/visibility-change best-effort; "saved locally/unsynced"
  label; crash recovery.
- **Guest-draft migration on sign-in (REQ-046, confirmed):** when a guest
  local draft exists and the user signs in, the UI offers import (states what
  will be imported: size, difficulty, elapsed time, entries, last updated).
  **Accept:** convert the draft client-side to the session schema and create a
  new session via `PUT /api/v1/sessions/{newUuid}` (`expectedVersion:0`,
  Idempotency-Key); on success the draft becomes an account session and the
  local guest copy may be cleared with a visible confirmation; it remains
  playable. **Cancel/dismiss:** guest draft is preserved locally untouched;
  account data is unchanged. **Conflict (account already has a session for the
  same puzzle):** show both and require an explicit choice (import as
  additional session if under the 20-active cap; keep account version and keep
  guest draft locally until the user explicitly discards it; or replace the
  account session with the guest draft after explicit confirmation) — no
  silent overwrite or deletion. **Cap reached (20 active):** explain and
  require deleting an account session or cancelling; guest draft preserved.
  No path deletes guest data without explicit user confirmation. Imported
  session follows normal autosave/sync; offline sign-in cannot happen, so
  sign-in-while-offline simply keeps the guest draft.
- **Autosave/sync (REQ-052, Q18):** debounced save ≤10 s after committed moves
  plus immediate **Save & exit**; best-effort flush on pagehide/visibility
  change; each save sends `expectedVersion` and an Idempotency-Key; local
  pending/unsynced copy retained until server acknowledges; failures show
  retry/error without discarding the board.
- **Conflict (REQ-055/088):** 409 VERSION_CONFLICT returns current version/
  updatedAt; client fetches latest, presents deterministic resolution
  (server newer ⇒ offer keep server/overwrite with explicit user choice; never
  silently discard a completed game); retry with fresh version; no lost local
  draft without confirmation. Cross-device: a session saved on device A
  appears on device B after refresh/list; completed sessions are immutable.
- **Resume (REQ-051, REQ-058):** stored record includes puzzle (`initialGrid`),
  current grid, size, difficulty, undo/move history, completion state and
  `elapsed_ms` (not wall-clock start); resume continues timer from stored
  elapsed with a fresh monotonic anchor; Reset restores puzzle and elapsed 0;
  Undo restores previous values; closing/offline gaps are not counted as play
  time.
- **Completion (REQ-056):** completion detected locally when all cells are
  filled and valid; one `POST .../complete` call with idempotency key; server
  independently validates (active, version, full, rule-valid, fixed clues,
  unique puzzle) and records exactly one completed game + progress update;
  retries/double-submits/duplicate tabs return the existing completion; invalid/
  incomplete grids rejected and never recorded. A completed game is never
  silently overwritten by an autosave.
- **Offline (REQ-057, Q20):** guest/local play works offline; signed-in play
  continues and queues unsynced state locally labelled unsynced; on reconnect
  syncs or prompts; 401 prompts re-auth preserving draft.
- **Schema versioning (REQ-059):** session schema v1 (fields above; supports
  all active sizes 4/6/9/12); `schemaVersion` on every stored record; clients
  can read previous versions via adapter; unknown future versions/fields
  rejected explicitly (422) with a clear message and no corruption; future
  rule-changing variants add `variant`/`variantVersion` with a schema version
  bump (only `classic` allowed now).

### 16.4.6 Deletion, retention, backups and privacy

- **Account deletion (REQ-081, REQ-042):** in-app "Delete my account" with
  accessible confirmation (explicit intent, cancel default). Server:
  (1) mark `profiles.status='deleting'` and delete all `bff_sessions` for the
  user (immediate loss of BFF access; in-flight requests re-check status);
  (2) revoke Supabase sessions/refresh tokens and delete the Supabase Auth user
  via admin API (secret key server-side); `ON DELETE CASCADE` removes profiles
  → saved_sessions, completed_games, progress, bff_sessions; (3) write a
  non-PII deletion tombstone (hash + timestamp) for restore cleanup;
  (4) clear client caches/cookie state and confirm. Idempotent; bounded rows
  (≤120 records) so primary purge is immediate (well within the ≤30-day
  requirement); failures are retried while status `deleting` blocks access.
  No user can delete another's account.
- **Inactive accounts (Q17):** scheduled job (daily/weekly Vercel Cron or
  Supabase `pg_cron` — verify plan feature) deletes accounts with
  `last_active_at` older than **24 months** using the same deletion flow;
  `last_active_at` updated at most daily per user. Tombstones retained for the
  approved backup window, then purged.
- **Backup retention conflict (material decision needed):** Q17 confirmed
  **35-day backup expiry**, but verified Supabase plans give: Free = **no
  backups**; Pro $25/mo = **7 days daily backups**; PITR add-on ≈$100/mo
  (7 days), ≈$200/mo (14 days), ≈$400/mo (28 days); Team $599/mo = 14 days.
  **No plan offers 35 days.** Backup snapshots cannot selectively delete a
  single user's rows. Options for user decision:
  - **(a) Recommended:** change the backup expiry to **7 days** to match
    Supabase Pro daily backups ($25/mo included), with primary deletion
    immediate and access revoked immediately; disclose that deleted data may
    persist in daily backups for up to 7 days; restore runbook re-applies
    deletions from tombstones. Requires user approval to amend confirmed Q17.
  - **(b) Keep 35-day backup expiry via off-provider encrypted logical
    exports** (e.g., scheduled encrypted full/differential exports to
    Cloudflare R2 with object lifecycle expiry at 35 days; R2 Free 10 GB /
    1M Class A / 10M Class B ops, then $0.015/GB-mo; egress rates UNVERIFIED;
    encryption key stored separately with restricted access; restore tested).
    Adds operational complexity, PII-in-export risk and cost/complexity; a
    Supabase PITR 28-day add-on (~$400/mo) still does not reach 35 days and is
    not a complete substitute. Deletion from backups remains expiry-based plus
    restore cleanup.
  - Either option: deletion is immediate in primary storage (≤30 days
    requirement met immediately) and in backups only when the backup/export
    expires; the privacy notice states the backup window honestly. Restore
    runbook documented and dry-run in QA (restore to isolated project, apply
    tombstones/deletion list, verify removal, rotate credentials, resume).
- **Privacy notice (REQ-080):** states data collected (Supabase user id,
  Google `sub`, email, optional display name, puzzle/grid/moves, elapsed time,
  completed summaries, progress aggregates, BFF session metadata, encrypted
  refresh token server-side, hashed rate-limit keys, tombstones), purposes,
  retention (24 months inactivity; deletion cascade; backup window per
  decision), processors (Vercel, Supabase, Google), rights and contact; no
  avatars, analytics, tracking, ads, payments or sensitive data. Choose
  Supabase/Vercel regions considering users; DPAs/subprocessors review pending
  (not legal advice).

### 16.4.7 Frontend behaviour and UI

- **Auth module boundaries:** `src/auth/` (session bootstrap via
  `GET /api/auth/session`, CSRF token memory, sign-in redirect, sign-out,
  auth context) and `src/api/` (typed same-origin fetch client with
  credentials, `X-CSRF-Token`, error mapping, request IDs, retry/
  Idempotency-Key) separate from UI; no direct Supabase/token code in
  components; no new global state library (React hooks/context).
- **Guest mode:** default; sign-in optional; prompt appears only when a cloud
  feature is used (save to account/progress); dismissing keeps guest play.
- **Guest migration UI:** post-sign-in detection of local guest draft →
  accessible modal describing what will be imported with Import / Keep
  account / cancel choices; conflict and cap handling per §16.4.5; never
  auto-deletes local draft.
- **Sessions UI:** list active/completed with size, difficulty, elapsed time,
  last updated, status, Resume/Delete; confirmation on delete; bounded 20/100;
  Resume restores exactly (puzzle, entries, undo history, elapsed timer).
  "Save & exit" saves immediately and returns to the setup/session list;
  sign-out is a separate action.
- **Progress view (REQ-054):** confirmed metric set (Q11): games started,
  games completed, completion %, best/average time per size+difficulty, current
  streak, mistakes, hints used (0 until hints feature approved); accessible
  loading/error/empty states; consistent across devices after refresh;
  definitions documented in-app.
- **Account UI (REQ-043):** shows account email and optional display name;
  Sign out and Delete my account with accessible confirmation; after deletion
  clear caches/cookies and return to signed-out home; after sign-out clear
  protected caches.
- **Auth expiry/offline:** 401 `REAUTH_REQUIRED` preserves in-progress draft
  and prompts re-auth; offline shows unsynced status; conflicts surfaced;
  never silently discard progress.
- **Accessibility:** WCAG 2.1 AA (Q24) for auth/dialogs/lists/status/progress;
  focus management, live regions, keyboard operability, 44 px targets, no
  colour-only state.

### 16.4.8 Infrastructure, configuration, logging and observability

- **Vercel:** project from Git; static build + `api/**` Node Functions (Node
  version aligned with CI; verify supported runtime); `vercel.json`: CSP
  (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'
  data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none';
  form-action 'self'; base-uri 'self'; object-src 'none';
  upgrade-insecure-requests`) — delivered to HTML/static responses; add HSTS,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  strict-origin-when-cross-origin`, frame denial via CSP, `Permissions-Policy`;
  API `Cache-Control: no-store`; long-cache hashed assets, no-cache
  `index.html`; preview deployments protected and not allowed as OAuth
  redirect origins (exact allowlist prod/staging/localhost dev only). Avoid
  inline styles for grid dimensions (use classes/CSS variables) so
  `style-src 'self'` holds; verify F-01/F-18 in T-033.
- **Supabase:** project region chosen; Auth Google provider only;
  email/password disabled; redirect allowlist exact; verify session/JWT
  settings, refresh rotation, rate limits; RLS enabled; Pro plan for no-pause
  and 7-day backups; daily backup schedule/PITR decision; log retention 7 days
  (Pro); spend caps/usage alerts; database SSL enforced; secret key never in
  browser.
- **Env vars:** server-only secrets in Vercel environment settings scoped to
  production/preview/development (separate preview Supabase project if
  previews need auth; do not expose production secrets to previews). No
  secrets in `VITE_*`; client bundle carries no keys needed. Examples (names
  only, no values): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (server use),
  `SUPABASE_SECRET_KEY`, `SESSION_ENCRYPTION_KEY`, key id,
  `APP_ALLOWED_ORIGINS`.
- **Logging:** structured JSON with requestId/route/method/status/duration
  only; never log cookies, Authorization/CSRF, OAuth codes/state, tokens,
  Supabase secret key, request bodies, email/name/Google sub, raw IPs; error
  envelope exposes requestId only; log retention provider defaults; no
  third-party analytics or log drains without review; client source maps:
  keep production source maps non-public or verify no secrets (source maps
  are not secrets but reduce code obscurity; build currently enables them —
  review in T-033).
- **Monitoring/alarms:** 5xx rate, function errors/duration, Supabase DB size/
  egress/MAU/rate-limit failures, auth failure spikes; budget/spend alerts;
  no PII in alerts. Free/starter plan observability is limited — note as
  limitation.

### 16.4.9 Security controls, threats and residual risks (summary; full model in SECURITY_REVIEW §7)

- **Authentication:** Supabase Auth Google OAuth via BFF; server-side
  PKCE/state; exact redirect allowlist; Google ID token validation by
  Supabase (verify in tests); Google `sub` unique mapping; Supabase user id
  owner key; no email-based linking; short access JWT (1 h default), refresh
  rotation/reuse detection; BFF opaque session cookie HttpOnly/Secure/
  SameSite=Lax; idle/absolute expiry; revoke on sign-out/deletion.
- **Authorisation:** owner derived server-side from session; user-scoped
  Supabase client so RLS applies to data operations; RLS enabled on all
  public tables with explicit grants; writes only via RPC functions; secret
  key only for auth admin/private tables; 404 for non-owned; two-account
  tests.
- **Input/output:** schema allowlist, 64 KB, range/size/grid validation,
  server-side completion/rule validation, RLS/SQL parameterised queries/RPCs,
  React text rendering only, CSP, JSON-only API, safe errors without stack
  traces.
- **Secrets/confidentiality:** Google client secret in Supabase provider
  settings; Supabase secret key + session encryption key only in Vercel server
  env; refresh token encrypted server-side; no tokens in browser storage/JS/
  URLs/logs; HTTPS; vendor at-rest encryption; minimal PII.
- **Integrity/abuse:** optimistic version + SQL transactions/advisory locks;
  idempotency keys + unique constraints; caps 20/100; per-user/IP rate limits;
  body caps; function timeouts; budget/spend alerts; platform limits verified
  before reliance.
- **Lifecycle:** deletion cascade/revocation/idempotency; 24-month inactivity
  cleanup; backup conflict decision; tombstones + restore runbook; privacy
  notice; DPA/region review.
- **Threats:** RLS misconfiguration, secret-key leak, token/cookie theft/
  CSRF/session fixation, XSS/CSP prerequisite, OAuth state/nonce/PKCE/redirect
  issues, dependency supply chain, free-tier pause/data loss, backup/retention
  conflict, abuse/cost exhaustion, vendor compromise/availability, PII in
  logs, IDOR/mass assignment, injection/oversized payloads, deletion failure
  — mitigations and residual risk in SECURITY_REVIEW §7.

### 16.4.10 Testing, acceptance criteria, assumptions and dependencies

**Testing requirements (details in §16.8 and SECURITY_REVIEW §7.6):** unit
tests for validation/serializer/timer/completion rules/session crypto; SQL/RLS
tests (pgTAP or approved equivalent) for every table/function and two-account
isolation; BFF handler tests with an isolated/local Supabase test project
(approval required; no production credentials) covering 401/403/404/409/413/
422/429, CSRF/Origin, idempotency, caps, completion, deletion/retention, log
redaction; frontend component/E2E tests for auth states, guest-draft migration
(accept/cancel/conflict/cap), autosave/resume/offline/conflict, progress,
account deletion, cookie/token-storage inspection (no tokens in
localStorage/sessionStorage/IndexedDB/URLs, cookie HttpOnly), CSP/header
checks, axe scans and manual screen-reader checks; performance/load tests for
list/resume ≤2 s and API p95 target (proposed ≤500 ms server-side; profile to
be agreed) and rate-limit 429; backup/restore runbook dry-run.

**Acceptance criteria (future implementation tasks; design only here):**
REQ-040–046, REQ-050–059, REQ-080–090 pass with recorded automated/manual
evidence; sign-in via Google works and guest play remains optional; same
Google account maps to one account by verified `sub`/Supabase user id and
email change does not fork accounts; no tokens in browser-readable storage,
URLs or logs; HttpOnly/Secure/SameSite cookie and CSRF/Origin checks verified;
two-account IDOR attempts return 404 and RLS tests pass; caps 20/100, version
conflicts, idempotent completion, offline/unsynced, exact resume/timer,
guest-draft migration (accept/cancel/conflict) verified; progress matches Q11
metrics across devices; deletion revokes access immediately, cascades within
the approved window and backup handling matches the approved decision; CSP and
security headers verified before auth is enabled; CI hardening verified;
no secret in bundle/repo/logs; WCAG 2.1 AA evidence; agreed load targets met.

**Assumptions / dependencies (approval required):** Option B platform and
Vercel/Supabase accounts/projects/region; Supabase Pro (and Vercel Pro)
plans; token/session model S1 (pending item 4); CSP F-01 (pending);
backup/retention option (a) or (b); Google Cloud OAuth client creation and
redirect URIs (approved in principle, external action pending); dependencies
`@supabase/supabase-js` (server-only), optional `@supabase/ssr`, test stack
(Q5), pgTAP/SQL-test tooling, Vercel CLI/config, shared code bundling; CI
hardening implementation; AWS decommission after cutover. Session lifetime
values, rate-limit thresholds, streak definition, and 99.9 % availability
target (proposed) are product/architecture details to confirm; free-tier
limitations, vendor pricing/features, Supabase region/DPA and legal review are
unverified/pending. No implementation task may start before the orchestrator
records approvals; see §16.7–§16.9.

## 16.5 SPEC-001 (Rev. T-025) — 12×12 Grid Expansion and Game Engine Extensibility

**Status:** DESIGN PROPOSAL (Rev. T-025) — NOT APPROVED FOR IMPLEMENTATION;
gated on design/platform approval and dependency approval. **Supersedes §7
(16×16) where conflicting.** 12×12 is confirmed for scope (REQ-061; Q12–Q14,
Q21, Q24 confirmed T-024); **16×16 is descoped/deferred** (REQ-060) and is not
implemented or required; its design remains history in §7.

**Requirement IDs:** REQ-061 (12×12), REQ-062 (single config), REQ-063
(difficulty bands), REQ-064 (multi-digit 10–12), REQ-065 (setup), REQ-066
(144-cell rendering), REQ-067 (recoverable failure), REQ-068 (4/6/9
regression), REQ-085 (performance), REQ-086 (accessibility), REQ-087
(responsive/legibility); impacts REQ-001–011 baseline.

**Objective:** Add 12×12 end-to-end on the central size configuration and
pure bitmask/MRV solver core (kept generic for 4/6/9/12), generated off the
main thread within a bounded budget, unique-solution guaranteed, with
selected-cell + number-pad input for 1–12 (2-digit 10–12), WCAG 2.1 AA
accessibility and 4/6/9 regression preservation.

**Affected modules / files (proposed ownership areas, no edits yet):**
`src/types.ts` (`GridSize = 4 | 6 | 9 | 12`); new `src/sudoku/config.ts`
(single `GRID_CONFIGS`); `src/sudokuSolver.ts`; `src/sudokuGenerator.ts`; new
pure `src/sudoku/solverCore.ts` (bitmask/MRV) and
`src/workers/puzzle.worker.ts`; new `src/hooks/usePuzzleGeneration.ts`;
`src/App.tsx`; `src/components/GameSetup.tsx`, `SudokuGrid.tsx`,
`SudokuCell.tsx`, `GameControls.tsx`, new `NumberPad.tsx`/`StatusMessage.tsx`;
CSS (`SudokuGrid.css`, `SudokuCell.css`, `GameSetup.css`, `GameControls.css`);
tests (framework pending Q5); `vite.config.ts` only if worker/test config
needs changes. Session schema for 12×12 is in §16.4.4 (server) and T-013
(client serializer).

### 16.5.1 Functional design

1. **Central configuration (REQ-062).** One typed map consumed by solver,
   generator, renderer, setup, serializer and server validation:
   ```ts
   export type GridSize = 4 | 6 | 9 | 12; // 16 removed (descoped)
   export interface GridConfig {
     size: GridSize;
     boxHeight: number;       // rows per box
     boxWidth: number;        // columns per box
     boxesPerRow: number;     // size / boxWidth
     boxesPerColumn: number;  // size / boxHeight
     symbols: number;         // 1..size
     removal:
       | { default: number }                               // 4, 6
       | { easy: number; hard: number; default: number };  // 9, 12 (cells removed)
     allowDifficulty: boolean;
     generationBudgetMs: number;
   }
   ```
   Values: **4×4** box 2×2 (2 boxes/row, 2/col), symbols 4, remove 4,
   no difficulty. **6×6** box 2×3 (2 boxes/row, 3/col), symbols 6, remove 12,
   no difficulty. **9×9** box 3×3 (3/row, 3/col), symbols 9, remove **35 easy /
   50 hard** (default 35), difficulty enabled — exact baseline preserved
   (`src/sudokuGenerator.ts:94–98`). **12×12** box **height 3 rows × width 4
   columns** (confirmed Q13; 3 boxes/row × 4 box rows = 12 boxes of 12 cells),
   symbols **12**, 144 cells, **removal bands ≈40 % Easy / ≈55 % Hard**
   (confirmed Q14): targets `Math.round(144 × 0.40) = 58` removed (≈86 clues)
   Easy and `Math.round(144 × 0.55) = 79` removed (≈65 clues) Hard, default
   Easy; uniqueness always required — the generator retries within the
   budget and never returns a non-unique puzzle; if the target band cannot be
   met while unique, return a recoverable error (retry) rather than an
   out-of-band puzzle (a documented tolerance may be agreed during QA/
   playability review and recorded here before implementation). Difficulty
   shown for sizes with `allowDifficulty` (9 and 12). No `rates.default`
   dereference on missing entries (bug removed); all sizes have entries.

2. **Bitmask + MRV pure solver (REQ-061–063, 068).** Rewrite the solver core
   with row/column/box bitmasks (12 symbols fit comfortably in a 32-bit
   integer; keep generic up to 32), candidate mask `FULL_MASK & ~(rowMask |
   colMask | boxMask)`; box index `(row / boxHeight) * boxesPerRow + (col /
   boxWidth)` derived from config; choose minimum-remaining-values cell
   (deterministic row-major tie-break); propagate on placement/backtracking.
   `countSolutions(grid, config, limit = 2)` exits at the limit (returns 0, 1
   or 2) — uniqueness check requires exactly 1. Random complete-grid fill
   uses shuffled candidates + MRV. Input validation: dimensions N×N, integers
   0..N, duplicate fixed clues rejected, unsupported sizes rejected. Keep pure
   functions independent of React; `generateSudoku(size, difficulty?)` may
   remain as a synchronous compatibility wrapper for tests/legacy, while the
   UI uses the worker API. 4/6/9 solving behaviour and outputs remain
   compatible (REQ-068).

3. **Bounded generation and uniqueness (REQ-061/063/067/085).** Fill a
   complete valid grid, then remove cells in shuffled order while preserving
   a unique solution (`countSolutions(2) === 1`), aiming for the configured
   target. Per-request time budget (`generationBudgetMs`, proposed 5,000 ms for
   the worker/operation) and maximum attempts guard against runaway CPU;
   return either a unique-solution puzzle meeting the configured target/band
   or a structured failure (`GENERATION_FAILED`/`GENERATION_TIMEOUT`, retry
   allowed) — never a partial garden, non-unique puzzle, or out-of-range
   clue. 9×9 uses the existing exact counts (35/50) and 4/6 their counts.
   Optional pre-generated puzzle pack fallback is a product change requiring
   approval (not designed in). A seeded PRNG hook may be exposed for future
   features (not implementing daily challenge; REQ-075 unapproved).

4. **Web Worker generation (REQ-085).** Module worker via Vite
   (`new Worker(new URL('../workers/puzzle.worker.ts', import.meta.url),
   { type: 'module' })`); request-ID protocol:
   `{type:'generate', requestId, size:12, difficulty}` →
   `{type:'progress', requestId, phase, percent?}` |
   `{type:'result', requestId, puzzle: Cell[][]}` |
   `{type:'error', requestId, code, message}`; client `cancel` terminates/
   recreates the worker. Selecting 12×12 shows a generating state within
   100 ms and keeps the main thread responsive (no single long task >250 ms);
   target completion ≤5 s p95 on a named reference device (Q8 method/profile
   still open; define and benchmark in T-012) or graceful failure with Retry.
   Worker creation/termination/runtime errors produce recoverable errors.

5. **Setup and UI for 12×12 (REQ-061/064–066/085–087).**
   - `GameSetup` reads enabled sizes from config: **4, 6, 9, 12**; difficulty
     selector for 9 and 12; 4/6 keep no difficulty. Duplicate starts disabled;
     generating/error/retry/cancel/back navigation handled without stale
     state; default difficulty sensible (e.g., Easy).
   - `SudokuGrid` derives box geometry and CSS from config (no duplicated
     maps); 12×12 renders exactly 144 cells once with stable keys; thick box
     borders after every 4 columns and every 3 rows (box width 4, height 3);
     memoized cell/row components and stable callbacks so only changed cells/
     rows update (target <100 ms input update).
   - **Input model (Q21 confirmed):** selected-cell plus number pad for all
     sizes; pointer/touch selects a cell; arrow keys move selection; the
     number pad has buttons **1–12 plus Clear**, each ≥44×44 px, single press
     enters that exact value (no ambiguity for 10–12). Keyboard: selected cell
     has an accessible editor; for sizes ≤9 digits 1..size commit immediately
     (existing UX preserved); for 12×12, digits 2–9 commit immediately, digit
     `1` enters a **pending prefix** state (announced via live region): a
     following `0`, `1` or `2` completes 10, 11 or 12; `Enter`/`Space` commits
     pending `1`; moving selection commits pending `1`; `Backspace`/`Delete`
     clears pending/current value; an invalid second digit commits the pending
     `1` and is processed as the next input; values >12 or <1 are rejected
     and never stored; direct text entry/paste of "10"/"11"/"12" is accepted
     and validated; number-pad buttons bypass prefix ambiguity. Replacing a
     value or clearing works by keyboard, touch and number pad. (No timers
     for prefix resolution — deterministic for accessibility.)
   - **Rendering legibility (REQ-064/087):** two-digit values 10–12 displayed
     unambiguously (≥16 px effective text or magnified selected-cell editor);
     no horizontal page scroll at 320 px width or 200% zoom except an
     explicitly scrollable/pannable grid container; layout checked at
     320/768/1024/1440 px. Fixed clues are read-only and distinguishable by
     weight/border plus colour; selected cell clearly indicated; responsive
     and dark-mode compatible.
   - **Accessibility (REQ-086, Q24 WCAG 2.1 AA):** grid semantics
     (`role="grid"`/rows/gridcells or equivalent), accessible names with row,
     column, editable/fixed state and value (including two-digit values),
     visible focus, keyboard-only full play, selected-cell state, live-region
     announcements for pending prefixes, value entry, check/conflict/
     completion/errors; replace `window.alert` with inline `role="status"`/
     accessible dialog; contrast AA; automated axe scan zero critical/serious
     violations; manual screen-reader check recorded. Avoid inline style
     attributes where possible (classes/CSS variables) to satisfy strict CSP
     (§16.4.8/§16.7).

6. **State, timer and session schema (REQ-050–059, T-013).** Extend
   `GameState`/session data with canonical `puzzle`/`initialGrid` inside the
   stored record, `elapsedMs` (not wall-clock start), `timerStatus`, schema
   version (v1 supports sizes 4/6/9/12; optional `variant` = `classic`),
   bounded compact move history (ensure session payload ≤64 KB for 12×12;
   bound move count or encode compactly). Reset restores the puzzle and zero
   elapsed; Undo restores previous values; fixed clues immutable; completion
   = all cells filled and rule-valid (verified by the solver with the size
   config). Resume restores exactly per §16.4.5.

### 16.5.2 Interface contracts and data structures

- Preserve `generateSudoku(size, difficulty?): Cell[][]`,
  `isGridValid(grid, size): boolean`, `GameState` fields used by components
  via adapters, and existing component prop contracts where possible.
- New pure exports: `getGridConfig(size): GridConfig`;
  `solveGrid(grid, config): number[][] | null`;
  `countSolutions(grid, config, limit?): number`; grid-shape validation;
  worker message types above. Error type:
  `{code:'GENERATION_FAILED'|'GENERATION_TIMEOUT'|'UNSUPPORTED_SIZE'|
  'INVALID_GRID'; message:string; retryable:boolean}`.
- `SudokuGrid` keeps `grid, size, onCellChange`; adds optional selected-cell/
  read-only/label props; new number pad callback `onPickNumber(value: number |
  null)`; live-region component props.
- Data structures: `GridConfig` above; `Cell`, `Difficulty` unchanged;
  `GridSize = 4 | 6 | 9 | 12`; session schema fields per §16.4.4/16.4.5.

**External dependencies:** none new for core solver/worker/UI (browser Web
Worker, TypeScript, React, Vite). Test framework/tooling requires Q5 approval
(§16.8). No network calls added by the grid engine.

**Security controls:** client allowlist for size (4/6/9/12 only; reject
arbitrary N to prevent CPU/memory exhaustion); validate worker messages and
persisted/local drafts (schema, bounds, ≤64 KB) before hydration; text-only
React rendering (no `dangerouslySetInnerHTML`/`innerHTML`/`eval`); generic
safe errors without stack traces; CSP remains enforced (no inline scripts/
styles); generation time budget + cancel/retry prevents main-thread freeze/
runaway CPU; integrity: unique-solution verified before presenting, fixed
clues immutable, 4/6/9 regression tests; threats: malicious local draft with
oversized/invalid grid → validation/caps before hydration; corrupted state
XSS → text rendering + validation; very slow device → bounded failure with
retry (residual). Full threats in SECURITY_REVIEW §7.

**Implementation sequence:** T-010 test baseline → T-011 config + bitmask/MRV
solver (4/6/9/12) → T-012 worker generator/budget/benchmarks (12×12) → T-013
state/timer/schema adapter → **T-026** 12×12 UI/accessibility (replaces
superseded T-014; T-023 conditional task is superseded). T-011/T-012 interfaces
must land before T-026; T-013 can run in parallel with T-011/T-012 once
interfaces are fixed. See §16.7.

**Testing requirements:** unit tests for config completeness/geometry
(every cell in exactly one box; 4/6/9 baseline values; 12×12 box 3×4/12
boxes), solver validity/uniqueness/MRV correctness/invalid input rejection,
generator outputs N×N unique-solution with ≥1 empty cell for 4/6/9/12, 4/6/9
exact removal counts preserved (4, 12, 35/50), 12×12 target bands ≈58/≈79
removed (tolerance recorded if agreed; failure within budget returns
structured error), randomized uniqueness tests, 12×12 performance benchmark
on named reference device (selection feedback ≤100 ms; no main-thread long
task >250 ms; generation p95 ≤5 s target or documented failure), serializer
round-trip/validation (12×12 payload ≤64 KB), component tests for setup
options, 144 cell render/keys/borders, number pad, 2-digit pending-prefix
entry/commit/clear/range rejection, keyboard navigation, accessible names/
live regions, alert replacement, axe scan, manual checks 320/768/1024/1440 px
and 200% zoom, screen-reader walkthrough. Regression suite for REQ-001–011
and REQ-068.

**Acceptance criteria:**
- 12×12 appears in setup; generation yields a 12×12 unique-solution puzzle
  with 3-row × 4-column boxes, values 1–12, target removal bands ≈40 % Easy
  (≈58 removed) / ≈55 % Hard (≈79 removed) or a recoverable structured
  failure within budget; check/reset/undo/completion work (REQ-061/063/067).
- Values 10–12 can be entered, displayed, replaced and cleared via number pad
  and keyboard without ambiguity; out-of-range rejected (REQ-064); rendering
  144 cells correct borders/keys; update <100 ms (REQ-066).
- One `GRID_CONFIGS` source for geometry/removal (REQ-062); 4/6/9 baseline
  counts/geometry preserved (REQ-068); 9×9 removal stays 35/50.
- UI meets REQ-085/086/087 criteria with benchmark, axe and manual evidence;
  selection feedback ≤100 ms; no long task >250 ms during generation; p95
  ≤5 s target validated or escalated to architect; WCAG 2.1 AA evidence
  recorded; no criterion reported PASS without evidence in `QA_REPORT.md`.
- No active 16×16 requirement or UI; 16×16 remains descoped history.

**Risks / assumptions:** 12×12 generation time on low-end devices is not yet
measured (benchmark in T-012; target may need architect review if p95 >5 s);
clue-band targets vs uniqueness may occasionally miss the target (retry/
failure policy); two-digit prefix entry and 12×12 legibility/accessibility are
design assumptions requiring component/screen-reader verification; test
framework Q5 and reference device Q8 remain open; CSP strictness may require
CSS refactor (F-18); `GameSetup`/session changes depend on T-013/§16.4
interfaces. 16×16 is not required; no work should be scheduled for it.

## 16.6 Creative Variants — Rule-Changing Variant Assessment (Rev. T-025; supersedes §15 where conflicting)

**Status:** PROPOSALS ONLY — NOT APPROVED, NOT IMPLEMENTED. No rule-changing
variant is selected or authorized. Any variant requires explicit user
selection (requirements confirmation, measurable acceptance criteria), an
architect variant spec/security delta, and orchestrator-created tasks before
implementation. Supporting features/modes remain a separate, also-unapproved
category.

**Reclassification (T-024):** "Variants" means **rule-changing Sudoku
variants** — changes to the rules that create additional game types alongside
classic Sudoku, as listed in `REQUIREMENTS.md` §6.4. **Supporting features/
modes are NOT rule-changing variants:** themed symbols/Wordoku (REQ-074),
daily challenge (REQ-075), pencil marks/notes (REQ-076), hint/learning mode
(REQ-077), zen/timed/streak modes (REQ-078) and multiplayer co-op (social mode
part of REQ-079) are reclassified as supporting features/modes and remain
unapproved/deferred — they are not in any variant wave. Samurai multi-grid
(REQ-079 structural part) is a structural rule variant (deferred). The T-008
§15 "first wave" mixing pencil marks/daily challenge/themed symbols with
diagonal is superseded.

### 16.6.1 Candidate assessment

Candidates marked "new candidate" have no requirement ID yet; an ID is
assigned only if the user selects one. "Sizes" indicates where rules are
well-defined and compatibility still needs fixture/generation verification;
unsupported size/variant combinations must be disabled in config (allowlist),
never fail at runtime.

| Candidate | Rule change | Compatible sizes (to verify) | Solver/generator impact | State/API/DB impact | UI/accessibility impact | Perf. risk | Complexity | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Diagonal / X-Sudoku** (REQ-070) | Each main diagonal also contains 1..N once | 4 (2×2 box), 6, 9, 12 (all square) — verify 4/6 feasibility/uniqueness; primary 9/12 | Low: add two diagonal bitmasks in candidate/placement checks; seed/generator uniqueness uses variant config; pure solver parameterised by variant | Low: `variant='diagonal'` allowlisted; `variantVersion`; schema version bump; no new document structures | Low: rule name + short description (accessible text); optional diagonal shading not required, not colour-only | Low–medium (diagonal constraint can prune or restrict; benchmark 12×12) | **Low** | **Proposed initial wave** (with Anti-Knight) — pending user selection |
| **Anti-Knight** (new candidate, no ID) | No repeated symbol in cells a knight's move apart | 4/6/9/12 geometrically defined; 4×4 may be over-constrained/trivial — verify fixtures; primary 9/12 | Low: precomputed knight-neighbour peer masks/placement check; variant-aware candidate mask; generator/uniqueness | Low: `variant='anti_knight'`; no new document structure | None beyond rule explanation; optional hint overlay not required | Low–medium (more constraints; benchmark 12×12) | **Low** | **Proposed initial wave** — pending user selection |
| Windoku / Hyper (REQ-073) | Extra window regions (4 extra 3×3 windows on 9×9) | **9×9 only** with canonical definition; no canonical 12×12/4/6 windows | Medium: extra region masks; region index in config; generator uniqueness | Low–medium: static region definitions per size+version | Medium: region outlines/shading; legibility/contrast; explanation | Low–medium | **Medium** | Defer/second choice (9×9 only) |
| Consecutive (new candidate) | Marked orthogonal neighbours hold consecutive values; unmarked pairs do not | 4/6/9/12 possible; edge markers crowded at 12×12 | Medium: edge-constraint data + propagation; generator must choose markers | Medium: new edge/marker data in puzzle/session schema; validation endpoint | Medium–high: markers between cells at 144-cell density; contrast/zoom | Medium | **Medium** | Defer (needs UI legibility design) |
| Thermo (new candidate) | Values strictly increase along each thermometer | 4/6/9/12 possible | Medium: path constraints/ordering propagation; generator | Medium: path overlay data in schema | Medium–high: overlay legibility (bulbs/lines) at 12×12; accessible description | Medium | **Medium** | Defer |
| Arrow (new candidate) | Digits along an arrow sum to the circled digit | 4/6/9/12 possible | Medium–high: path + sum propagation | Medium–high: path/sum data; validated generation | Medium–high: overlay legibility | Medium–high | **Medium–high** | Defer |
| Sandwich (new candidate) | Outside clue = sum of digits between 1 and N in a row/column | 4/6/9/12, but outside-clue layout needs design at 12×12 | Medium: outside sum constraints | Medium: outside clue data (row/col) | High: outside clues around grid + responsive 320 px/zoom | Medium | **Medium–high** | Defer |
| Little Killer (new candidate) | Outside diagonal-sum clues | 9/12 primarily (outside-clue space) | Medium: diagonal sum constraints | Medium: diagonal clue data | High: outside clues with arrows | Medium | **Medium–high** | Defer |
| Killer (REQ-072) | Cages with target sums | all sizes possible; generation hard | High: cage data model, sum/combination constraints; uniqueness/generation time | High: cage payload sizes/moves; schema; validation | High: cage borders/legibility/accessibility | High (CPU/generation budget, 12×12 payload) | **High** | Deferred / not recommended now |
| Jigsaw / irregular regions (REQ-071) | Irregular regions replace boxes | per-puzzle region maps; define per size | High: region maps, region-aware solver/generator/uniqueness | Medium–high: region map payload; schema validation | High: irregular borders, colour/line redundancy | High | **High** | Deferred |
| Samurai / multi-grid (REQ-079 structural) | Overlapping grids form a composite board | composite; separate board model | High | High: multi-grid state/API | High | High | **High** | Deferred / not recommended for MVP |

### 16.6.2 Recommended initial set (proposal for user approval only)

**Recommendation: propose Diagonal/X-Sudoku (REQ-070) and Anti-Knight as
the initial rule-changing variants to weave alongside classic Sudoku**,
selectable per game (Classic remains the default and always available). Both
are pure rule constraints using the existing numeric model and central
`GridConfig`/pure solver: no new region/cage/path payload structures, no
overlay rendering required, minimal UI (variant selector plus accessible rule
explanation), low implementation/security risk, and they reuse the 12×12/9×9
engine/worker/session/progress foundations. Suggested enabled sizes: 9×9 and
12×12 first, with 6×6/4×4 enabled only if generation/uniqueness benchmarks and
fixtures pass (per-variant/per-size allowlist in config). If the user wants a
second step, Windoku on 9×9 is the next-lowest structural complexity. All
remaining candidates require new data models/overlays or heavy generation and
are deferred. **No variant is approved by this recommendation.**

### 16.6.3 Impact analysis if a variant is selected (design delta)

- **Config/domain/solver:** extend pure solver/config with an allowlisted
  variant definition parameter (e.g., extra candidate peer masks/diagonal
  masks); `GRID_CONFIGS` or a variant registry keyed by `variant +
  variantVersion`; generation/validation/uniqueness use the same variant
  rules on client (worker) and server (completion validation). Shared pure
  module or equivalent tested implementations (bundling approach approved
  during implementation); no arbitrary client-supplied rule definitions.
- **State/session/API/DB:** add `variant` (allowlist `classic`, plus selected
  variants) and `variantVersion` to saved-session/completed-game schema and
  local drafts; bump schema version with migration/adapter (REQ-059); server
  validates allowlist/schema (unknown variant → 422); completion uses the
  stored variant's rules (a classic-only check would accept invalid variant
  completions); no new PII; payload limits unchanged (overlay/cage data would
  need per-variant size caps).
- **UI/accessibility:** setup shows variant choices only when approved/
  enabled; rule explanation as readable text (no reliance on colour/overlay);
  accessible labels announce variant/rule on grid and controls; any
  diagonal/region/overlay styling has sufficient contrast and non-colour cues;
  WCAG 2.1 AA applies; existing 12×12 number pad/selected-cell unchanged.
- **Progress/metrics:** completed games record the variant; propose storing
  per-variant results and showing a breakdown while preserving classic
  metrics (Q11 set) comparability; combined vs per-variant aggregation needs
  product confirmation; streak semantics across variants must be defined.
- **Tests/QA:** known-solution fixtures per variant and size (valid/invalid/
  multiple-solution), solver/validator correctness, generator uniqueness +
  config bands, server completion rejection of variant-invalid grids,
  cross-variant payload validation, regression for classic 4/6/9/12,
  performance benchmarks (12×12 within §16.5 targets), accessibility/axe and
  screen-reader checks for rule text/overlays; 2-digit input unaffected.
- **Security:** variant/version allowlist (never accept rule definitions or
  region maps from the client beyond validated schema); server-side completion
  rules; bounded payloads/timeouts (variant solving must stay within BFF
  function CPU/time limits — otherwise client-only validation would be a
  trust gap and is not acceptable for recorded completions); logging/PII
  unchanged; CSP unchanged unless new assets (none expected).
- **Dependencies:** none expected for diagonal/anti-knight; other candidates
  may need UI/SVG or data-model review.

### 16.6.4 Gating and proposed acceptance criteria (for future variant spec)

- **Gate:** explicit user selection of specific variant(s) + new/confirmed
  requirement IDs/acceptance criteria + architect variant spec and security
  delta + orchestrator task creation. No variant task exists today;
  **T-037** is a placeholder task gated on selection (see §16.7).
- **Proposal-level acceptance criteria (example for an approved rule-only
  variant):** variant selectable alongside classic on approved sizes; generated
  puzzles satisfy variant rules and remain unique-solution within budget;
  completion is accepted only if the variant rules hold (server-verified);
  classic mode and 4/6/9/12 regression unchanged; rule explanation accessible
  without colour; persisted sessions record variant/version and reject unknown
  variants; tests/benchmarks/axe/manual evidence recorded.
- **Supporting features/modes REQ-074–079** are not in scope here; each would
  need separate selection/requirements/spec/security review (e.g., daily
  challenge determinism/time-zone handling, arrow/sandwich overlays,
  multiplayer coordination/moderation). No implementation tasks.

## 16.7 Task Breakdown and Gating (T-026+; supersedes §10/§14.1)

All tasks are proposals for the orchestrator; **none is approved, started or
authorized to edit source/config or create accounts/deploy**. External account
creation, dependency installation, deployment and decommission require
explicit user approval recorded by the orchestrator. "Owned area" is the
proposed writable scope for a future ledger assignment, not a grant. QA
verifies; implementers do not self-certify.

### 16.7.1 T-008 task history mapping (IDs never reused/renumbered)

| Old ID | T-008 objective | T-025 disposition |
| --- | --- | --- |
| T-010 | Test framework/config/baseline | **Retained** (unchanged objective; pending Q5/dependency approval) |
| T-011 | Central config + bitmask/MRV solver | **Retained, re-scoped** to 4/6/9/**12** (12×12 box 3×4; 16×16 removed) |
| T-012 | Web Worker generator/budget | **Retained, re-scoped** to 12×12 performance/benchmarks |
| T-013 | State/timer/schema v1 | **Retained** (includes 12×12 sizes and optional `variant` field; guest draft compatibility) |
| T-014 | 16×16 UI/accessibility | **Superseded → T-026** (12×12 UI/accessibility) |
| T-015 | Backend/CDK/Cognito/DynamoDB foundation | **Superseded → T-027** (Vercel + Supabase foundation) |
| T-016 | Lambda API handlers/deletion/retention | **Superseded → T-028** (BFF handlers/retention) + **T-036** (backup/retention implementation) |
| T-017 | Frontend OIDC auth/account (Cognito) | **Superseded → T-029** (BFF auth/session/account, HttpOnly cookie) |
| T-018 | Persistence/sync/autosave/local cache | **Superseded → T-030** (persistence/sync/autosave/offline/conflict) + **T-031** (guest-draft migration REQ-046) |
| T-019 | Progress view | **Superseded → T-032** |
| T-020 | CDK CSP/CORS/CI hardening | **Superseded → T-033** (Vercel headers/CSP, CI hardening, AWS decommission plan) |
| T-021 | QA/security verification | **Superseded → T-034** (re-scoped verification) |
| T-022 | Integration/traceability/release readiness | **Superseded → T-035** |
| T-023 | Conditional 12×12 enablement | **Superseded** — 12×12 is core, folded into T-011/T-012/T-026; no conditional task |

### 16.7.2 Active task table (T-010–T-013 retained; T-026–T-037 new)

| Task | Objective / deliverables | Requirement IDs | Dependencies / gate | Proposed owner / owned area | Exit evidence |
| --- | --- | --- | --- | --- | --- |
| T-010 | Approved test framework/config/scripts and baseline tests (unit, component, E2E, axe, SQL/RLS tooling approval) | REQ-020, 068; Q5; F-06/F-17 | **Gate:** Q5/test dependency approval. No prod account needed for baseline | developer (qa reviews): `package.json`, test configs, test dirs | Lint/build/`npm test` actual output; framework approval recorded |
| T-011 | Central `GRID_CONFIGS` (4/6/9/12) + bitmask/MRV solver core + validation; 4/6/9/12 fixtures; **12×12 box 3×4**; 16×16 removed | REQ-061–063, 068 | Gate: T-010; preserve 9×9 35/50 (Q3 open detail). Design approval (§16.5) | developer: `src/sudoku/**`, `src/sudokuSolver.ts`, `src/sudokuGenerator.ts`, `src/types.ts` | Unit tests: geometry, solver, uniqueness, 4/6/9/12, malformed input; 4/6/9 regression |
| T-012 | Web Worker generation service: budget/cancel/retry/progress; structured errors; 12×12 benchmarks | REQ-061, 063, 067, 085 | Gate: T-011 interfaces; Q8 reference device/benchmark profile (open) | developer: `src/workers/**`, `src/hooks/**`, generator integration/tests | 12×12 p95/long-task benchmark, failure/retry/cancel tests; 12×12 target bands ≈58/≈79 |
| T-013 | State/timer/session schema: elapsed-based timer, canonical puzzle snapshot, schema v1 adapter, compact bounded moves, optional `variant` field, guest draft schema | REQ-050, 051, 058, 059 | Gate: T-010; §16.4.5 interfaces | developer: `src/types.ts`, `src/state/**`, serializer tests | Timer/resume/reset/undo tests; schema v1 validation incl. 12×12 ≤64 KB |
| T-014 | ~~16×16 UI~~ | — | **Superseded** | — | History only |
| T-015–T-023 | ~~AWS/Cognito/CDK/Lambda/Cognito OIDC tasks~~ | — | **Superseded** (see 16.7.1) | — | History only |
| **T-026** | **12×12 UI/accessibility** (replaces T-014): setup options from config (4/6/9/12), dynamic grid/borders/CSS (144 cells), selected-cell + number pad 1–12 + Clear, deterministic 2-digit pending-prefix keyboard entry, legibility ≥16 px, live regions replacing alerts, WCAG 2.1 AA, CSP-safe styling | REQ-061, 064–068, 085–087 | Gate: T-011/T-012 interfaces; T-013 if coupled; Q21/Q24 confirmed; design approval | frontend: `src/components/**`, `src/App.tsx`, CSS | Component/E2E tests, axe scan, manual 320/768/1024/1440 px + 200 % zoom + screen-reader evidence; 144-cell render |
| **T-027** | **Platform foundation (Vercel + Supabase)** per §16.4.1/16.4.4/16.4.8: Vercel project config `vercel.json` skeleton + `api/` layout; Supabase project (region) + Auth Google-only settings/redirect allowlist; SQL migrations for `public` tables/progress/RPC functions + RLS/grants/indexes and `app_private` tables; session crypto helper; env var wiring (no values in repo); RLS/SQL tests | REQ-040–045, 050–059, 080–090 | **Gate:** Option B platform approval; Vercel/Supabase account + project creation approval; Pro plan approval; Google Cloud OAuth client/redirect approval + creation; dependency approval; T-010. **External accounts by user/orchestrator, not agent** | developer: `supabase/migrations/**`, `supabase/tests/**`, `api/lib/**` core, `vercel.json` (non-header parts), config/tests | Migration/RLS/SQL tests pass; auth/config assertions; no secrets in repo/logs; preview only with approval |
| **T-028** | **BFF API handlers** per §16.4.3/16.4.5/16.4.6: auth start/callback/session/signout; me/delete; sessions GET/PUT/DELETE/complete; progress; CSRF/Origin, validation, caps, conflicts, idempotency, completion verification (shared solver rules), rate limits, deletion/revocation flow, inactive-account cleanup, restore cleanup hooks | REQ-040–046, 050–059, 080–084, 088–090 | Gate: T-027; **token/session model S1 approval (item 4)**; Q10/Q11/Q18/Q19/Q20/Q22 confirmed; backup decision for retention hooks (T-036) | developer: `api/**` handlers, shared validation/rules module, tests | Handler/integration tests: 401/403/404/409/413/422/429, CSRF/Origin, two-account IDOR, caps, idempotency, completion, deletion/revocation, log redaction; RLS exercised |
| **T-029** | **Frontend auth/session/account UI**: bootstrap via `/api/auth/session`, sign-in redirect, sign-out, in-memory CSRF token, account display (email/optional name), delete-account accessible confirmation, cache/cookie clearing, re-auth/offline handling | REQ-040–045, 080, 083 | Gate: T-027/T-028 contracts; token model approval; Q9/Q22 confirmed | frontend: `src/auth/**`, `src/api/**`, account components/tests | Component/E2E tests: no tokens in JS/storage/URLs; cookie flags; sign-out clears protected caches; re-auth preserves draft; deletion UX |
| **T-030** | **Frontend persistence/sync**: guest local draft + offline unsynced cache (IndexedDB, bounded/validated), debounced autosave ≤10 s + Save & exit, session list/resume/delete, conflict (409) handling, offline/retry, completion submit | REQ-050–053, 055, 057, 059, 088, 089 | Gate: T-013, T-028, T-029; Q18/Q19/Q20 confirmed | frontend: `src/state/**`, `src/api/**` clients, session UI/tests | Tests: exact resume/timer, autosave/Save & exit, offline label/retry, 409 surfaced, no silent data loss; 12×12 session round-trip |
| **T-031** | **Guest-draft migration UI** (REQ-046): post-sign-in detection/offer, import via PUT (new UUID), conflict choice, cap handling, cancel preserves guest draft, no silent overwrite/deletion | REQ-046 | Gate: T-029, T-030, T-013; REQ-046 confirmed | frontend: guest-migration component/state/tests | Component/E2E tests for accept, cancel/dismiss, same-puzzle conflict choice, 20-cap, import failure/retry; guest draft preserved on cancel; server session created on accept |
| **T-032** | **Progress view**: Q11 metrics (games started/completed, completion %, best/avg per size+difficulty, current streak, mistakes, hints used), accessible loading/error/empty states, update after completion | REQ-054, 086, 090 | Gate: T-028, T-029; Q11/Q24 confirmed | frontend: progress components/tests | Tests against API contract; consistency across devices; axe/accessibility evidence |
| **T-033** | **Security headers/CSP + caching + CI hardening + AWS decommission plan**: `vercel.json` CSP/security headers, no-store API, cache split, preview protection; remove auto-deploy, protected environment/manual approval, SHA-pinned actions, keep lint/build/tests/audit, provider-scoped Vercel/Supabase credentials (verify capabilities), source-map review; draft decommission/rollback plan for AWS (execution separately approved) | REQ-021, 080, 083; F-01–F-06, F-10/F-18/F-21–F-26 | Gate: **CSP (F-01) approval**; CI hardening changes approved in principle, workflow edits orchestrator-approved; T-027/T-028 outputs for exact origins; **CSP must be verified before auth is enabled** | developer (CI/workflow edits require orchestrator approval): `vercel.json`, `.github/workflows/**`, tests/plan | Header/CSP browser tests, no wildcard/unsafe-eval, workflow review, secret scan, preview protection evidence; decommission plan approved separately before any AWS change |
| **T-034** | **Independent QA/security verification** per §16.8 and SECURITY_REVIEW §7.6 across T-010–T-033 and T-036 | All scoped REQs; REQ-020–025, 040–090 | Gate: T-010–T-033/T-036 implemented with evidence | qa (verify only; writes `QA_REPORT.md`) | QA_REPORT entries with actual commands/tool versions/results; defects; no unverified PASS; threat-model checklist sign-off |
| **T-035** | **Integration, traceability and release readiness**: traceability matrix update, privacy notice/DPA/region check, open items closure, change review package, deployment approval request (no deploy without approval) | All scoped REQs; REQ-059, 080 | Gate: T-034; user approvals; separate deployment approval | orchestrator + researcher + qa (docs/ledger; no production deploy) | Updated traceability, closed open items, privacy notice, change review package for any cutover |
| **T-036** | **Backup/retention implementation and restore runbook** per user's backup decision (§16.4.6): Supabase backup/PITR settings (option a) or encrypted export pipeline/lifecycle (option b); tombstones, inactive cleanup job, restore cleanup runbook/dry-run | REQ-080, 081, 083 | Gate: T-027/T-028; **backup/retention decision (a) or (b)** required | developer (storage/export credentials approval if option b) | Runbook; dry-run restore/deletion evidence; retention tests match approved periods; cost/access review |
| **T-037** | **Rule-changing variant enablement (GATED PLACEHOLDER)** per §16.6: e.g., Diagonal/X-Sudoku and/or Anti-Knight support in config/solver/generator/server completion/schema/UI/tests | REQ-070 (if selected), future IDs for new variants | Gate: **explicit user variant selection**; requirement IDs/acceptance criteria; variant spec + security delta; T-011/T-012/T-026/T-028/T-034 | developer/frontend (to be assigned) | Only after selection: fixtures/uniqueness tests, server completion rejection tests, UI/a11y/perf evidence, classic regression |
| **Deferred/unscheduled** | Supporting features/modes REQ-074–079, other rule-changing variants, payments, AI hints, leaderboards | Proposals only | Explicit user selection + requirements/architecture/security pass; not scheduled | none | No tasks until approved |

**Parallelization:** T-010 first for test tooling; T-011→T-012→T-026 form the
grid chain with T-013 parallel once client schema interfaces are fixed;
T-027→T-028→T-029→T-030/T-031/T-032 form the cloud chain (T-013 can start in
parallel); T-033 after T-027/T-028 outputs and approvals; T-036 after
T-028 and the backup decision; T-034 only after implementation evidence.
No two parallel tasks may write the same file. No deployments, account
creation, dependency installs or AWS changes occur without explicit approval
(PROTOCOL §8).

## 16.8 Testing Requirements (Rev. T-025; supersedes §11 where conflicting)

**Framework precondition (Q5, still pending approval):** recommended stack
remains Vitest + React Testing Library (jsdom/happy-dom) + Playwright + axe-core
for unit/component/E2E/accessibility; add SQL/RLS test tooling (e.g., pgTAP or
an approved SQL runner) and an isolated/local Supabase test environment or
dedicated test project (dependency/account approval; **never** production data
or credentials). Test scripts/dependencies are installed only after approval;
until then all criteria remain unverified.

### 16.8.1 Automated test plan

- **Grid engine (unit):** `GRID_CONFIGS` completeness for 4/6/9/12; box
  partition math (every cell in exactly one box; 12×12 box height 3/width 4,
  3 boxes/row × 4 rows); 4/6/9 baseline values preserved (remove 4/12/35/50);
  bitmask/MRV solver correctness against known unique/multiple/zero-solution
  and invalid fixtures; randomized uniqueness; generator outputs N×N, valid
  fixed clues, unique solution, ≥1 empty cell for each size; 12×12 removal
  targets ≈58 (40 %) / ≈79 (55 %) or structured failure within budget;
  12×12 benchmark p95/long-task; malformed input rejection (dimensions/range/
  duplicate clues/unsupported size).
- **State/serializer/timer (unit):** schema v1 round-trip for 4/6/9/12
  (payload ≤64 KB, 12×12 bounded moves); unknown/future schema handling
  (REQ-059); timer elapsed/resume without wall-clock gap; reset/undo
  invariants; fixed clues immutable; guest draft schema validation/caps;
  optional `variant` field defaults to `classic`; adapters preserve UI
  contracts.
- **SQL/RLS layer (against local/isolated Supabase):** pgTAP-style assertions:
  RLS enabled on every `public` table; `anon` denied; minimal grants
  (`authenticated` SELECT + RPC EXECUTE only; no direct writes); owner policy
  isolation for profiles/sessions/completed_games/progress; RPCs enforce
  `auth.uid()` ownership, version, 20 active/100 completed caps, idempotency,
  completion uniqueness, pruning oldest completed; cascade delete from
  `auth.users`; `app_private` tables/functions inaccessible to
  `anon`/`authenticated`; search_path pinned; `security invoker` semantics
  verified.
- **BFF handlers (unit/integration with isolated test Supabase/local stack):**
  auth start/callback state/PKCE validation (valid, tampered, reused, expired),
  cookie flags (`HttpOnly; Secure; SameSite=Lax; Path=/`), session revocation;
  missing/expired/revoked session → 401 `REAUTH_REQUIRED`; CSRF/Origin failure
  → 403; two-account IDOR matrix (sessions GET/PUT/DELETE/complete/progress/
  me/delete) → 404 with no leakage; schema/size/range validation → 400/413/422;
  caps 20/100; version conflict 409; idempotent create/update/complete retries
  (no duplicate records/progress); invalid/incomplete completion rejected;
  deletion immediate revocation + cascade + idempotency; inactive cleanup
  deletes only past-threshold accounts; rate limits → 429 without bypass; CORS/
  same-origin behavior; error envelope with requestId only; captured logs
  contain no tokens/cookies/email/name/Google sub/secret keys/bodies.
- **Frontend (component/E2E):** setup lists 4/6/9/12 only; 12×12 renders 144
  unique cells and correct thick borders; number pad 1–12 + Clear; two-digit
  pending-prefix keyboard entry (10/11/12, pending 1 commit, invalid rejection,
  clear/replace); selected-cell focus/arrow navigation; accessible names/live
  regions; alert replacement; auth states with test IdP/account or approved
  stub (never production credentials); browser storage/JS/URL/cookie
  inspection: no tokens in `localStorage`/`sessionStorage`/IndexedDB/URLs/
  `document.cookie`, session cookie attributes, CSRF token memory-only;
  sign-out/deletion clears protected caches; guest-draft migration accept/
  cancel/conflict/cap/import-failure; autosave/Save & exit/crash recovery/
  offline unsynced/retry; 401 re-auth preserves draft; 409 conflict surfaced;
  progress view states; axe scan zero critical/serious; manual 320/768/1024/
  1440 px, 200 % zoom, keyboard-only and screen-reader walkthrough recorded.
- **Infrastructure/security:** `vercel.json` header assertions (restrictive
  CSP with `connect-src 'self'`, `frame-ancestors 'none'`, no wildcard/
  `unsafe-eval`/`unsafe-inline`; HSTS; nosniff; referrer policy; no-store API;
  cache split index vs hashed assets); production-build browser header check;
  secret scans of repo/build artifacts/`vercel.json`/Vercel env names/CI logs
  (no Supabase secret key, Google client secret, session key or AWS keys);
  `npm audit`/dependency review; GitHub workflow inspection (SHA-pinned
  actions, protected environment/manual approval, no auto-deploy/long-lived
  AWS keys, deployed only with approval); Supabase Auth settings check
  (Google-only, redirect allowlist exact, RLS linter); load test at an
  approved concurrent profile (proposed p95 ≤500 ms server-side, no
  error-rate increase; profile to be agreed) including 429 behavior; backup/
  restore runbook dry-run; free-tier limit review.

### 16.8.2 Manual checks and evidence

Responsive 320/768/1024/1440 px, 200 % zoom, keyboard-only play (4/6/9/12),
screen-reader announcements, touch targets ≥44 px, contrast, dark mode,
browser compatibility (REQ-023), 12×12 generation responsiveness/failure/retry
on a named reference device (Q8), OAuth consent/sign-in with a dedicated test
Google account, account deletion confirmation and post-deletion signed-out
state, guest-migration UX. Record tool/version/device and actual results in
`docs/harness/QA_REPORT.md`; failures become QA defects; never report PASS
without evidence. Pre-release security checklist is `SECURITY_REVIEW.md` §7.6.

## 16.9 Risks, Assumptions, Required Approvals and Traceability (Rev. T-025)

### 16.9.1 Assumptions (design-stage; not approvals)

- Q9–Q24 are confirmed (T-024) with overrides: 12×12 replaces 16×16; variants
  are rule-changing only; Q17 periods confirmed (24 months inactivity, 30-day
  primary deletion, **35-day backup expiry**) — the backup expiry conflicts
  with recommended Supabase Pro (7 days) and needs a decision (§16.4.6).
- Platform Option B is the recommended assumption only; Options C/D remain
  valid alternatives if the user prefers them; no platform is approved.
- Token/session model S1 (BFF opaque HttpOnly cookie, server-side session) is
  the recommended default pending item 4; session lifetimes (proposed 14-day
  idle, 30-day absolute), CSRF implementation, rate-limit thresholds, streak
  definition, and 99.9 % availability target (proposed) are design
  assumptions/parameters to confirm or tune; not approved requirements.
- Backup/retention: recommendation to amend backup expiry to 7 days
  (Supabase Pro daily backups) pending user approval; strict 35-day expiry
  requires encrypted off-provider exports (R2 lifecycle) with added
  complexity/cost.
- Cost estimates use planning model P (40 calls/MAU, ~24 KB/MAU, ~100–200 KB
  egress/MAU, 50 ms Active CPU, 512 MB, ~5 ms Worker CPU); they are
  order-of-magnitude from vendor pages accessed 2026-12-19, not quotes;
  region-dependent rates, taxes/exchange, domain registration, DPAs, Google
  OAuth verification costs and some plan features/limits are **UNVERIFIED**;
  Vercel Hobby commercial-use terms, Hobby pausing, Pro credit application,
  Supabase rate limits/PITR tiering, Render/Cloudflare plan details should be
  verified before commitment.
- Existing baseline (4/6/9) must not regress (REQ-068); 9×9 removal 35/50
  preserved; 12×12 removal bands ≈40 %/≈55 % (targets rounded; tolerance/retry
  policy to be recorded during implementation/playability review).
- Reference device/benchmark profile for Q8 and 9×9 difficulty thresholds (Q3)
  remain open; Q4/CSP and Q6/`type-check` also remain open per REQUIREMENTS
  §13; Q5 test stack pending.
- Rule-changing variant initial set (Diagonal/X-Sudoku + Anti-Knight) is a
  proposal only; supporting features/modes REQ-074–079 and all variants stay
  unapproved.
- No legal/DPA/region decision has been made; no external account, dependency,
  install, deploy, commit or push was performed by T-025.

### 16.9.2 Risks and mitigations

| Risk | Likelihood / impact | Mitigation | Proposed owner |
| --- | --- | --- | --- |
| Supabase Free pauses after 1 week inactivity / no backups; Vercel Hobby caps/pausing/commercial-use limits; Render spin-down → downtime/data loss | Medium / High | Use Pro plans ($20 + $25) for real accounts; free tiers dev/eval only; monitoring/budget alerts; graceful guest/offline degradation; export/backup decision; verify terms | orchestrator (plan), developer |
| Backup expiry conflict (Q17 35-day vs Supabase 7-day; backups cannot selectively delete) | High / Medium | User decision (a) 7-day alignment or (b) encrypted 35-day exports; disclose honestly; tombstones + restore cleanup runbook; test dry-run | architect/orchestrator/user; developer (T-036) |
| RLS misconfiguration/missing policy → cross-user data exposure | Medium / Critical | RLS enabled on every public table + explicit grants; writes via RPCs; BFF user-scoped client + server owner derivation; secret key not used for user queries; pgTAP/RLS + two-account IDOR tests; linter review; migrations reviewed | developer/qa/architect |
| Supabase secret key leak (bypasses RLS) via `VITE_*`, repo, bundle, logs, preview env | Low–Medium / High | Server-only env scoped; never `VITE_*`; no logs; scans of repo/bundle/logs; separate preview/prod projects if needed; rotation procedure; least use | developer/qa |
| OAuth state/nonce/PKCE failure, redirect hijack/open redirect, account linking/email change takeover, preview URL abuse | Medium / High | Supabase-hosted PKCE/state; exact redirect allowlist (prod/staging/localhost dev only), no wildcards; restrict preview auth; verify Google token validation/config; disable unsafe auto-linking; unique `google_sub`; negative tests | developer/qa/architect |
| Cookie theft, CSRF, session fixation | Medium / High | Opaque ≥256-bit session ID hashed server-side; HttpOnly/Secure/SameSite=Lax cookie; rotate on sign-in; idle/absolute expiry; Origin + CSRF token + JSON-only mutations; no state-changing GET; revoke on sign-out/delete; CSP mitigates XSS | developer/qa |
| Token/session model (item 4) not approved or user selects S2 (direct SDK) | Medium / High | Present S1 vs S2 trade-offs (§16.4.2); S1 recommended; S2 requires re-review/threat-model delta; don't implement before approval | architect/orchestrator/user |
| CSP absent/XSS/token theft; F-01 prerequisite | Medium / High | `vercel.json` restrictive CSP before auth enabled; React text rendering; no inline styles/scripts; dependency review; browser header tests; leakage checks | developer/qa |
| Vercel Function limits/cold starts/CPU; 12×12 generation in worker still slow on low-end devices | Medium / Medium | Benchmarks (T-012), worker time budget/cancel/retry; graceful failure; CPU/limit review; optimize solver; escalate if p95 >5 s | developer |
| Abuse/cost exhaustion; rate-limit/vendor feature gaps (WAF/rate limits UNVERIFIED) | Medium / Medium | App-level per-user/IP hashed limits, body caps, caps 20/100, function timeouts, Supabase Auth rate limits, budget/spend alerts; load/429 tests; verify plan features | developer/qa |
| Dependency/supply-chain compromise (Supabase SDK, test stack, server bundle) | Medium / Medium | Lockfile/`npm ci`; minimal deps; SHA-pinned actions; audit/Dependabot; review server-only deps; no third-party scripts | developer/qa |
| CI/deploy credentials; AWS decommission risk | Medium / High | Remove auto-deploy and long-lived AWS keys; protected environment/manual approval; provider-scoped tokens; SHA pinning; separate preview/prod secrets; decommission only after cutover + separate approval, keep rollback until verified | orchestrator/developer |
| Vendor/DPA/data-residency/privacy notice not reviewed; PII in logs | Medium / Medium | Minimal PII (Q22), region selection, DPA/subprocessor review, privacy notice, log redaction tests, no analytics; legal review pending | architect/orchestrator |
| Account deletion incomplete in backups or deletion failure | Medium / Medium | Immediate revocation/BFF access block, cascade delete, idempotent retry, tombstones + restore cleanup runbook matching approved backup window; honest disclosure; tests | developer/qa |
| Pricing/feature assumptions wrong (Hobby commercial, Pro credit, Active CPU, MAU/backup tiers) | Medium / Medium | Verify before commitment; budget alerts; re-cost at scale; alternatives C/D evaluated | orchestrator/architect |
| 12×12 scope creep / 16×16 revival / variant scope creep | Medium / Medium | 16×16 descoped; 12×12 gated design; variants proposals only behind T-037 selection; requirement changes via researcher | orchestrator |
| Test framework (Q5) not approved/delayed | Medium / Medium | T-010 isolated gate; no implementation PASS claims without tests | orchestrator |
| Google OAuth consent/verification/test-user setup delays | Medium / Low | Dedicated test project/account; verify consent-screen requirements early; use test users during dev | orchestrator/user |

### 16.9.3 Required approvals / decisions before implementation (T-025)

1. **Platform:** approve **Option B** (Vercel + Supabase) or select Option C
   (Render FastAPI + Supabase) / Option D (Cloudflare + Supabase/D1); approve
   using the recommended BFF architecture.
2. **Vendor accounts/projects/plans:** approve creating Vercel and Supabase
   projects (external account action; region choice) and paying for **Vercel
   Pro $20/mo** and **Supabase Pro $25/mo** (production recommendation;
   prototype free tiers only with risk acceptance). If Option C/D: Render or
   Cloudflare accounts/plans.
3. **Token/session model (pending item 4):** approve **S1** BFF opaque
   HttpOnly session cookie + server-side Supabase session (recommended) or
   choose S1-lite/S2 with re-review.
4. **CSP / F-01 (pending item 4):** approve `vercel.json` restrictive CSP and
   security headers as a **release prerequisite before auth goes live**;
   approve replacing inline grid styles if needed.
5. **Backup/retention decision (material, amends Q17):** choose (a) **7-day
   backup expiry** aligned to Supabase Pro daily backups (recommended) or
   (b) strict **35-day backup expiry** via encrypted off-provider exports
   (e.g., Cloudflare R2 account/lifecycle; added cost/complexity).
6. **Google Cloud/OAuth execution:** creation of Google Cloud project, OAuth
   client, consent screen, exact redirect URIs and test users (approved in
   principle T-024; execution of external action requires approval).
7. **Dependencies/tooling:** approve test framework stack (Q5), SQL/RLS test
   tooling, server-only Supabase libraries (`@supabase/supabase-js`, optional
   `@supabase/ssr`), Vercel CLI/config/bundling approach, shared validation
   module approach, any backup-export/encryption libraries.
8. **CI hardening specifics (approved in principle):** approve workflow
   changes (protected `production` environment/manual approval, removal of
   auto-deploy and long-lived AWS keys, SHA-pinned actions, provider-scoped
   deploy/migration credentials, tests/audit gates). CI file edits require
   orchestrator approval per role rules.
9. **AWS decommission:** separate explicit approval after Vercel/Supabase
   cutover and verification to remove/modify `cdk/**`, destroy/retain AWS
   resources and delete/rotate AWS secrets (no change before approval).
10. **Deployment/domain cutover:** explicit approval for any Vercel/Supabase
    project creation, migration application to non-test projects, deploy,
    DNS change or production operation (PROTOCOL §8 change review package).
11. **Rule-changing variants:** explicit selection of variants (proposed:
    Diagonal/X-Sudoku and Anti-Knight) — none approved; requires requirement
    IDs/spec/security delta before T-037. Supporting features/modes REQ-074–079
    remain unapproved.
12. **Design approval:** approve this T-025 revised SPEC-001/SPEC-002 as the
    basis for implementation tasks (T-010–T-013, T-026–T-036); confirm
    parameters (session/idle/absolute lifetimes, rate-limit thresholds, streak
    definition, 12×12 tolerance policy if needed, 99.9 % availability target
    if desired, Q8 reference device/benchmark, Q3 9×9 detail, Q4/Q6 open
    baseline items).

### 16.9.4 Requirement traceability (T-025 active)

| Requirement group | Scope status | TECHNICAL_SPEC sections | Planned tasks | Verification / security reference |
| --- | --- | --- | --- | --- |
| REQ-001–011 baseline gameplay | Existing, unverified; regression baseline (REQ-068) | §1, §5.1 (history), §16.5, §16.8 | T-010, T-011, T-026, T-034 | Unit/component/E2E regression evidence in QA_REPORT.md |
| REQ-020–025 baseline quality/security/delivery | Existing claims; F-01–F-06 open; hosting migration pending | §1, §5.1, §16.3.3, §16.4.8, §16.7 (T-033) | T-010, T-033, T-034 | Lint/build/tests; Vercel header/CSP assertions; CI review |
| REQ-040–046 Google identity/auth/session/guest migration | Confirmed (T-024), not implemented; gated on platform/token model | §16.2–§16.4, §16.7 (T-027/T-028/T-029/T-031) | T-027, T-028, T-029, T-031, T-034 | Auth/IDOR/token-storage/CSRF/OAuth tests; SECURITY_REVIEW §7 |
| REQ-050–059 persistence/save/resume/progress/limits | Confirmed (T-024); not implemented; gated | §16.4.3–§16.4.7 | T-013, T-028, T-030, T-032, T-036, T-034 | Handler/component/E2E tests; RLS/consistency/retention checks |
| REQ-060 | **Descoped/deferred** (16×16) | §7 (history), §16.1, §16.5 | None | Historical criteria only if ever revived |
| REQ-061–068 grid expansion | **12×12 confirmed** (REQ-061); implementation gated on design approval | §16.5, §16.7 (T-011/T-012/T-026) | T-011, T-012, T-026, T-034 | Solver/generator/config/UI/performance/accessibility tests; 4/6/9 regression |
| REQ-070–079 variants/proposals | **Proposals only; none approved**; REQ-074–079 supporting features/modes reclassified; T-024 reclassification | §16.6, §16.7 (T-037 gated) | None until selection; T-037 gated | No verification until requirements/spec/security pass |
| REQ-080–090 privacy/authz/token/input/perf/a11y/scale | Confirmed (T-024), not implemented; token model/CSP/backup open | §16.4, §16.8, §16.9 | T-027–T-036, T-034 | Security verification, RLS/axe/CSP/retention/load tests; SECURITY_REVIEW §7 |

**T-025 summary (≤120 words):** T-025 replaces rejected AWS Option A with a
cheaper non-AWS recommendation: Vercel static + same-origin Functions BFF over
Supabase Auth (Google) + Postgres/RLS (~$45/mo production; $0 dev prototypes),
Options C (Render FastAPI) and D (Cloudflare) compared with 2026-12-19
pricing. 16×16 is descoped; 12×12 (3×4 boxes, 1–12, ≈40 %/≈55 %, number pad)
is designed. Rule-changing variants are reframed as proposals (Diagonal and
Anti-Knight suggested). Guest-draft migration, Q9–Q24 confirmations, BFF
session model (pending item 4), Postgres/RLS schema, API contracts, backup
conflict, task remap T-026–T-037 and tests are documented. No code, accounts,
dependencies, commits or deployments were made.

---

# 16.10 T-040 Revision — Approved Option C Baseline (D-022/T-039; governs over conflicting parts of §16.1–§16.9)

**Status:** DESIGN BASELINE FOR APPROVED IMPLEMENTATION — **not implemented, not
verified.** Prepared by the architect on 2026-12-19 from the user approvals in
D-022 (recorded by the orchestrator) and the researcher's T-039 updates in
`REQUIREMENTS.md` (readiness `READY`; REQ-091 added). §16.1–§16.9 remain as
the T-025 Option B analysis where not conflicting; **where they conflict with
this section, this section governs.** Option B (Vercel + Supabase) and Option D
(Cloudflare + Supabase/D1) are historical comparisons only. No source, config,
workflow, dependency, account, migration or deployment was changed.

**Requirement IDs (active):** REQ-001–025 baseline; REQ-040–046 identity,
Google `sub`, optional sign-in, guest-draft migration; REQ-050–059 saved
sessions/progress; REQ-060 descoped (16×16); REQ-061–068 12×12; REQ-070–079
still proposals only; REQ-080–090 privacy/deletion/authz/tokens/validation/
performance/accessibility/integrity/degradation/scale; **REQ-091 Anti-Knight**
(selected). REQ-074–079 supporting features/modes remain unapproved.

## 16.10.1 Approvals incorporated (D-022)

| D-022 item | Approved decision | Exact design consequence / remaining gate |
| --- | --- | --- |
| 1. Platform | **Option C: Render FastAPI BFF + Supabase Auth (Google OAuth) + Supabase Postgres/RLS** | Final static-hosting/same-origin topology fixed in §16.10.2; execution/account creation still needs a change review package (PROTOCOL §8) |
| 2. Accounts/plans | Vendor accounts approved; **start on Render Free + Supabase Free** for development/prototype; free-tier limits/risks accepted for that stage | Public/production launch requires either paid plans or explicit continued risk acceptance by the user (§16.10.5). Production recommendation: Render paid Web Service + Supabase Pro ≈ **$32–$50/mo** (plan-dependent; pricing accessed 2026-12-19, not a quote) |
| 3. Session model | **S1 approved**: BFF opaque `HttpOnly`/`Secure`/`SameSite` cookie + server-side session; no browser-readable tokens; cookie contains no token material | Concrete FastAPI/OAuth/CSRF/crypto/rate-limit design in §16.10.3; implementation and verification remain open (F-24 design choice resolved, implementation evidence open) |
| 4. Backup | **Backup requirement removed** (amends Q17); no backup-retention/expiry guarantee or claim | Former 35-day conflict closed (F-25 resolved by removal). Primary deletion immediate + purge ≤30 days and 24-month inactivity remain; privacy notice must state no backup guarantee honestly (§16.10.6) |
| 5. Variant | **Anti-Knight selected** as the only approved rule-changing variant (REQ-091) | Full variant design in §16.10.7; T-037 is enablement, dependent on T-011/T-012/T-013/T-026/T-028. 12×12 and 9×9 required; 4×4/6×6 not required; Diagonal/X-Sudoku and every other variant remain unapproved |
| 6. Execution/parameters | Google OAuth project/client creation, dependency/test-stack installation, CI hardening specifics, T-025 design and proposed parameters approved subject to architect recording exact defaults | Exact defaults recorded in §16.10.8; installation may proceed only under approved local tasks. External account creation, production deploy and DNS cutover remain execution-gated |
| 7. AWS decommission | **Approved in principle**, execution only after Render/Supabase cutover verification + `CHANGE REVIEW PACKAGE` | `cdk/**`, `.github/workflows/deploy.yml` and AWS resources/secrets remain **untouched** until then (§16.10.11) |

**Supersession map (for readers of §16.1–§16.9):**

- §16.1–§16.3 (Option B recommendation, vendor comparisons, Vercel/Supabase
  topology, pricing): historical comparison; Option C topology/pricing in
  §16.10.2/§16.10.5 governs.
- §16.4.2 (S1/S2 options, "pending item 4"): S1 approved; §16.10.3 governs
  cookie/OAuth/session/crypto/rate-limit detail.
- §16.4.3–§16.4.5 (API contracts, schema, RLS, payloads, idempotency): remain
  valid as the contract baseline **except** where they reference Vercel
  Functions, `vercel.json`, backup tombstones, pending parameters or the old
  variant proposal. Additions/deltas are in §16.10.3–§16.10.8.
- §16.4.6/§16.7.2 T-036 (backup/35-day exports/backup tombstones): **removed**;
  §16.10.6 governs deletion/retention; T-036 is cancelled.
- §16.4.8/§16.5 (CSP via `vercel.json`, source maps, inline styles, 12×12
  parameters): CSP now applies to Render/FastAPI delivery (§16.10.8); 12×12
  design stays, with exact defaults/tolerance recorded in §16.10.8.
- §16.6 (variant proposals): Anti-Knight is now approved via REQ-091 and
  §16.10.7; all other variants and REQ-074–079 remain proposals only.
- §16.7.2 task table, §16.9.3 pending approvals, §16.9.4 traceability:
  superseded by §16.10.9–§16.10.12 as applicable; T-025 text preserved.

## 16.10.2 Final Option C topology

### 16.10.2.1 Selected topology (preferred): Render Static Site + Render Web Service

```
Browser (same origin https://<APP_ORIGIN>)
  │  GET /, /assets/*, SPA routes, security headers
  ├──────────────► Render Static Site (global CDN, managed TLS)
  │                    • serves Vite build (dist/)
  │                    • SPA fallback /* → /index.html
  │                    • rewrites/proxies /api/* → https://<bff-host>/api/*  (same path)
  │                    • CSP + security headers on document/assets
  │
  └── fetch /api/* (same-origin cookies, CSRF header)
          └────────► Render Web Service (Docker/uvicorn, Python FastAPI, e.g. BFF)
                         • owns /api/* only; no SPA/static dependency
                         • session cookie issuance, OAuth, CSRF/Origin checks,
                           validation, rate limits, completion verification
                         ├─(1) PostgREST /rest/v1/* with user's Supabase access JWT
                         │      + publishable key → RLS-enforced user data
                         ├─(2) direct Postgres (least-privilege role bff_private)
                         │      → app_private.session/rate-limit/oauth-state only
                         └─(3) Supabase Admin API (secret key, narrow use)
                                → Auth user lookup/admin deletion only
```

**Why this topology:** it keeps a single browser origin (`APP_ORIGIN`) with no
CORS, so the approved S1 `__Host-session` cookie (host-only, `Secure`,
`SameSite=Lax`) and exact-`Origin` + CSRF-token design work unchanged; static
assets stay on a CDN independent of BFF compute; and FastAPI remains a small,
testable Python service. The rewrite-proxy semantics of Render Static Sites
(see verification gate below) determine whether the preferred topology or the
fallback in §16.10.2.2 ships.

**Fixed design rules for the preferred topology:**

- Public origin is one HTTPS origin (`APP_ORIGIN`, e.g. `https://sudoku.example`);
  API is same-origin `/api/*`. **No separate `api.` subdomain** is used in this
  design: it would complicate cookies/`__Host-` prefix, require CORS, and widen
  CSP `connect-src`.
- Static site rewrites `/api/*` to the BFF's `/api/*` without changing the
  browser-visible path/method/body/query/cookies. The BFF does not serve the SPA
  in this topology. Static assets use content-hashed filenames with immutable
  caching; `index.html` is `no-cache`/short-lived so CSP/deploy updates take
  effect.
- Worker/build settings: frontend build `npm ci && npm run build` → `dist/`;
  BFF is a separate `api/` Python package with pinned lockfile
  (`requirements.lock` or equivalent generated from an approved toolchain).
- Proposed region defaults (both selected at creation; **verify slugs/options
  at project creation**): Render BFF in **Virginia (`virginia`, us-east)** and
  Supabase project in **`us-east-1`**; Render Static Site CDN serves globally.
  Region choice is a data-residency assumption (SECURITY_REVIEW §7.7), not a
  legal opinion.
- Files expected (created only by approved implementation tasks): `api/`
  (FastAPI app, maintenance CLI, tests), `supabase/migrations/`,
  `shared/` variant fixtures, `render.yaml` (blueprint for services/headers/
  routes), updated frontend build config; existing `cdk/**` and
  `.github/workflows/deploy.yml` stay until decommission approval.

### 16.10.2.2 Fallback (same security properties): FastAPI serves API and SPA

If T-027/T-028 verification finds that Render Static Site rewrites do **not**
faithfully proxy all of the following, the fallback is one Render Web Service
(FastAPI) serving both the API and the built SPA from the same origin:

- All API methods including `POST`/`PUT`/`DELETE` with JSON bodies up to
  65,536 bytes, query strings, and raw status codes.
- `Set-Cookie` headers pass through unmodified (`__Host-session` requires the
  browser-visible host to match and no rewriting of `Secure`/`Path`/`SameSite`
  or injection of `Domain`), and `Origin`/`Referer` reach FastAPI without
  spoofable rewriting.
- Security headers/CSP from the static site do not conflict with FastAPI
  response headers; `/api/*` responses are not cached or transformed; errors
  are not replaced by provider pages; 413/429/401/403/409 pass through.
- Rewrite latency/body limit is at least 65,536 bytes plus OAuth header/URL
  handling (`/api/auth/callback?code=...&state=...` preserves the query string
  and does not cache/log it).

In the fallback, FastAPI mounts the SPA build at `/` with SPA fallback and
applies the same headers/CSP itself; no rewrite dependency and still no CORS or
separate API origin. **No architecture change is needed to switch between the
two forms**; both preserve the S1 cookie/CSRF/Origin contract. Verification
evidence must be recorded in `QA_REPORT.md` (T-028/T-034) before authentication
is enabled for any non-local environment. If neither form can satisfy cookie
and same-origin requirements, work pauses and the design returns for approval.

### 16.10.2.3 Deployment and configuration surface (design; not executed)

- Render services: static site (frontend) + private/internal-by-URL BFF web
  service (public ingress via the same-origin rewrite; direct `<bff>.onrender.com`
  URL must still enforce exact `APP_ORIGIN`/Origin checks and never accept a
  session cookie issued for another origin — host-only `__Host-` cookies are
  not sent cross-site, and `Origin` must equal `APP_ORIGIN`; BFF rejects
  unknown `Origin` on mutations and uses `APP_ORIGIN` to build OAuth redirects).
- Environment variables (server-only unless noted): `APP_ENV`,
  `APP_ORIGIN` (exact HTTPS origin, no trailing slash), `SUPABASE_URL`,
  `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (narrow admin use only),
  `BFF_DATABASE_URL` (direct Postgres connection for least-privilege
  `bff_private` role, TLS required if supported; prefer pooler/session mode as
  verified), `SESSION_ENCRYPTION_KEY` (32 random bytes), `IP_HASH_KEY`
  (distinct random pepper for IP hashing), `SUPABASE_JWT_JWKS`/issuer/audience
  configuration as verified needed, `MAINTENANCE_RUN_TOKEN` only if needed for
  CLI triggers. No secrets in any `VITE_*` variable or static build.
  Frontend needs only a relative API base (`/api`) and no Supabase client SDK
  or key in the browser.
- Provider DNS/TLS: Render-managed TLS; custom domain/TLS is part of the
  cutover approval. No DNS or account changes in this task.
- Logs: Render service logs must not include query strings, cookies, headers,
  request bodies, tokens, codes, emails or names. Uvicorn access logging must
  be disabled or redacted (OAuth callback query contains `code`/`state`);
  vendor request logs are outside app control (residual risk, §7.7).

## 16.10.3 S1 implementation in FastAPI (approved model; exact detail)

**Dependencies (to be installed under approved T-010/T-027; pin versions in a
lockfile):** FastAPI + uvicorn (BFF), Pydantic v2 (strict schemas), HTTP client
(`httpx`) for Supabase Auth/REST, Postgres driver with pooling for the
`bff_private` connection (`asyncpg` or `psycopg` v3 — choose one and pin), and
`cryptography` for AES-256-GCM. No Supabase client SDK is required in the
browser; none is loaded there. All packages are server-side only.

### 16.10.3.1 Cryptography and token/session storage

- **Opaque session ID:** 32 random bytes from the OS CSPRNG (`secrets`),
  base64url-encoded (≥256 bits), sent only in the cookie. The database stores
  only `SHA-256(session_id)` (`id_hash`); a leaked table dump does not yield
  usable cookies. On every sign-in a **new** session ID is created (never reuse
  a pre-existing ID — no session fixation). There is no session data in the
  cookie value.
- **Cookies:** `__Host-session` value = random session ID; attributes
  `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000` and **no `Domain`**
  (host-only). `__Host-oauth-state` value = random OAuth state; `HttpOnly;
  Secure; SameSite=Lax; Path=/; Max-Age=600`, no `Domain`. Both rely on the
  `__Host-` prefix rules enforced by browsers (Secure, Path=/, no Domain).
  Cookie clearing on sign-out/expiry sets the same name/path with `Max-Age=0`.
  There is no cookie shared with an API subdomain and no cross-site cookie.
- **Session storage (`app_private.bff_sessions`; supersedes the T-025 column
  list by adding access-token/CSRF metadata):** `id_hash text PK`,
  `user_id uuid not null references auth.users(id) on delete cascade`,
  `access_token_ciphertext bytea not null`, `access_token_key_id text not null`,
  `access_token_expires_at timestamptz not null`, `refresh_token_ciphertext
  bytea not null`, `refresh_token_key_id text not null`, `csrf_token_hash text
  not null`, `created_at timestamptz not null`, `last_seen_at timestamptz not
  null`, `idle_expires_at timestamptz not null`, `absolute_expires_at
  timestamptz not null`, `revoked_at timestamptz null`, `revoke_reason text
  null`; index `(user_id)`, `(absolute_expires_at)`. No plaintext tokens or
  CSRF tokens are stored.
- **Encryption:** AES-256-GCM with a 32-byte key from
  `SESSION_ENCRYPTION_KEY` (base64 in Render server env, never in client,
  repo, logs or database); fresh 96-bit nonce per encryption; associated data
  binds the ciphertext to the session row (`id_hash`) and token type so
  ciphertexts cannot be moved between rows/fields. Store `encryption_key_id`
  for rotation: deploy new key alongside old, re-encrypt active rows in a
  bounded batch job, then retire the old key. Key rotation procedure documented
  and tested in T-034 (T-025 §16.4.8 rotation intent retained).
- **CSRF token:** 32 random bytes, base64url; returned only by the
  authenticated `GET /api/auth/session` response; only `SHA-256` stored in
  `bff_sessions`. The browser keeps it in memory (never localStorage/
  sessionStorage/IndexedDB). It rotates with every new session. Missing,
  malformed or mismatched token on any authenticated mutation → `403
  CSRF_FAILED` before business logic.

### 16.10.3.2 OAuth flow in FastAPI (state, PKCE, callback)

Endpoint contracts remain the T-025 §16.4.3 contract (`GET /api/auth/start`,
`GET /api/auth/callback`, `GET /api/auth/session`, `POST /api/auth/signout`)
with these concrete mechanics:

1. **Start** (`GET /api/auth/start`, rate-limited per hashed IP): generate
   `state` (32 random bytes, base64url), PKCE `code_verifier` (43–128 URL-safe
   chars) and `code_challenge = BASE64URL(SHA-256(verifier))` (S256); create
   `app_private.oauth_states` row with `state_hash`, encrypted `code_verifier`,
   `created_at`, `expires_at = now() + 10 minutes`, `consumed_at null`, no PII;
   set `__Host-oauth-state` cookie to `state`; redirect (302) to the Supabase
   Auth authorize endpoint for the single enabled **Google** provider with
   `redirect_to=https://<APP_ORIGIN>/api/auth/callback` and PKCE parameters.
   The exact Supabase authorize URL/parameters are verified against vendor docs
   in T-027 and recorded; no other IdP is enabled.
2. **Google consent and Supabase callback:** Google redirects to the Supabase
   Auth callback URI registered exactly in Google Cloud (no wildcards).
   Supabase verifies the Google ID token (signature/issuer/audience/expiry/
   nonce — behaviour **UNVERIFIED** until T-027/T-028 tests) and redirects the
   browser to `/api/auth/callback?code=...&state=...`; the `code` is a
   single-use Supabase auth code.
3. **Callback** (`GET /api/auth/callback`, rate-limited per hashed IP, never
   cached, query never logged): read the `__Host-oauth-state` cookie; validate
   `state` equals URL `state` (constant-time) and matches an unexpired
   `oauth_states` row; consume it atomically
   (`UPDATE ... SET consumed_at=now() WHERE state_hash=$1 AND consumed_at IS
   NULL AND expires_at > now() RETURNING ...`) so replay fails; exchange the
   Supabase code + decrypted PKCE verifier server-side at the Supabase token
   endpoint over TLS using the publishable key; validate the returned access
   token (signature via Supabase JWKS, `iss`, `aud`, `exp`, `role=authenticated`,
   `sub` = auth user id) and verify user via `/auth/v1/user`; require exactly
   one Google identity and read the server-verified Google `sub` from that
   identity (not from client input or unverified user metadata). Upsert/match
   `public.profiles` by `auth.users.id` with unique `google_sub`; on mismatch
   reject (401/409) and alert without leaking details; reject if profile
   `status <> 'active'`. Create a new `bff_sessions` row storing encrypted
   access + refresh tokens and a new CSRF hash, set `__Host-session`, clear
   `__Host-oauth-state`, and 303 redirect to `/` with **no code/token in the
   app URL**. Failure responses map to the error envelope; no stack traces,
   tokens, emails or codes in responses/logs.
4. **Per-request authentication:** hash cookie value, load `bff_sessions` row;
   reject if missing, revoked, or `now() >= idle_expires_at` or
   `now() >= absolute_expires_at` (clear cookie + `401 AUTH_REQUIRED`).
   Confirm `public.profiles.status = 'active'` through a narrow
   `app_private` helper (§16.10.4). Derive `owner_id = user_id` from the row
   only. Update `last_seen_at`/`idle_expires_at` at most once per 10 minutes
   (sliding idle expiry capped at `absolute_expires_at`). If the access token
   is expired/expires within 60 s, refresh it server-side under a row lock
   (`SELECT ... FOR UPDATE`): use single-use refresh token; if refresh fails
   or reuse/invalid-grant is reported, mark session revoked, delete/clear
   cookie and return `401 REAUTH_REQUIRED`. Persist the rotated refresh token
   encrypted. Never call PostgREST with an expired token; never let a refresh
   race rotate a token twice.
5. **Access-token transport to Supabase:** call PostgREST
   (`https://<project>.supabase.co/rest/v1/rpc/...` or table reads) with
   `Authorization: Bearer <user access token>` and `apikey: <publishable key>`
   from server env. The browser never sees the Supabase URL/keys/JWT. Tokens
   are not placed in URLs or logs.
6. **Sign-out** (`POST /api/auth/signout`; Origin/CSRF checked): delete the
   session row and revoke/delete it server-side (best-effort Supabase logout
   with the access token to revoke the refresh token; local deletion is
   authoritative for BFF access); clear the cookie; return 204. Idempotent.
   Client clears protected caches/state; guest local draft is untouched unless
   the user separately discards it (REQ-046).
7. **Lifetimes (defaults, approved parameters):** idle expiry 14 days
   (`IDLE_TTL = 1209600 s`) with sliding update at most every 10 minutes;
   absolute expiry 30 days (`ABSOLUTE_TTL = 2592000 s`) never extended;
   OAuth state 10 minutes; access token refreshed as above (Supabase JWT
   lifetime is bounded by vendor config, verified in T-027; BFF never extends
   its own session beyond idle/absolute limits). All values are server config,
   not client-supplied.

### 16.10.3.3 CSRF, Origin, CORS, response and error contract

- **No CORS middleware.** FastAPI does not emit `Access-Control-Allow-Origin`
  and does not answer permissive preflights. The SPA is same-origin.
- **Unsafe-method gate:** for `POST`/`PUT`/`PATCH`/`DELETE` on `/api/v1/*` and
  `/api/auth/signout`, require `Origin == APP_ORIGIN` (exact string, no suffix
  match), `Content-Type: application/json` when a body is present (reject
  form/plain/multipart with 415), and valid `X-CSRF-Token`; if
  `Sec-Fetch-Site` is present it must be `same-origin`. Requests without
  `Origin` on mutations are rejected (non-browser clients must not mutate
  cookie-authenticated endpoints). Missing/invalid → `403 CSRF_FAILED`;
  wrong media type → `415 UNSUPPORTED_MEDIA_TYPE`. Safe methods have no
  side effects except the documented OAuth start/callback/session bootstrap
  (start/callback are protected by OAuth state cookie + single-use state, not
  CSRF token, because no session exists yet).
- **Cache headers:** all `/api/*` responses `Cache-Control: no-store` and
  `Pragma: no-cache` (where applicable); `GET /api/auth/session` no-store;
  static assets immutable hashed; `index.html` no-cache. No response body or
  header contains tokens, cookies echo, emails except the authenticated
  user's own session response, or internal error details.
- **Error envelope:** every non-2xx JSON response is
  `{"error":{"code":"...","message":"<safe generic message>","requestId":"<uuid>"}}`
  with codes/status mapping: `AUTH_REQUIRED` 401, `REAUTH_REQUIRED` 401,
  `CSRF_FAILED` 403, `FORBIDDEN` 403 (non-owned/unknown actions may prefer
  404), `NOT_FOUND` 404 (missing **or not owned**), `VALIDATION_FAILED` 400,
  `PAYLOAD_TOO_LARGE` 413, `UNSUPPORTED_MEDIA_TYPE` 415, `VERSION_CONFLICT`
  409 with `currentVersion`/`updatedAt`, `SESSION_LIMIT_REACHED` 409,
  `IDEMPOTENCY_CONFLICT` 409, `ACCOUNT_DELETING` 403/404,
  `RATE_LIMITED` 429 plus `Retry-After: <seconds>`, `DEPENDENCY_UNAVAILABLE`
  503, `INTERNAL_ERROR` 500. No stack traces, SQL/vendor messages, table/
  column names, or PII. `X-Request-ID` echoes the generated UUID. Success
  contracts remain T-025 §16.4.3.
- **Input validation:** Pydantic v2 strict models (`extra='forbid'`, explicit
  bounds); raw JSON body read with a hard 65,536-byte cap enforced before
  parsing (reject if `Content-Length` exceeds or actual bytes exceed, including
  chunked bodies → 413); reject invalid JSON → 400; `moves` array length
  ≤ 5,000; grid dimensions `size × size` with values integers `0..size`;
  `size ∈ {4,6,9,12}`; `difficulty ∈ {easy,hard}` (and only where required);
  `schemaVersion` allowlist; UUIDs canonically parsed; all string fields
  length-bounded; `variant`/`variantVersion` allowlist (§16.10.7). Server
  re-validates everything the DB RPC validates (defense in depth); client
  validation is never trusted.
- **Logging/redaction:** structured JSON logs with requestId, route template
  (no raw path with tokens/codes), method, status, duration; never headers,
  cookies, query strings, request/response bodies, tokens, codes, emails,
  names, Google `sub`, raw IPs or SQL parameters. Uvicorn access logs disabled
  or replaced with a path-template-only logger so `/api/auth/callback?code=...`
  never appears. Exception handlers log sanitized exception type/requestId
  only at server side; generic error body. Render platform request logs are a
  residual risk (vendor-side) recorded in SECURITY_REVIEW §7.7.

### 16.10.3.4 Rate limits and abuse defaults (exact)

Rate limits are Postgres-backed in `app_private.rate_limits` (fixed windows;
atomic upsert) so they apply across process restarts/instances; keys are
HMAC-SHA-256 hashes (`IP_HASH_KEY` for IP, session/user id hash for users); raw
IPs are never stored/logged. Exceeded limits return `429 RATE_LIMITED` with
`Retry-After` and do not execute business logic. If the limiter/data store is
unavailable, protected endpoints fail closed with `503 DEPENDENCY_UNAVAILABLE`
(no unlimited fallback).

| Bucket (approved defaults) | Limit | Key | Notes |
| --- | --- | --- | --- |
| Authenticated writes (`PUT` sessions, `POST complete`, `DELETE` session, display-name update, `DELETE /me`) | **60 / minute / user** | user id | includes idempotent retries; 429 with Retry-After; `GET` not counted |
| Authenticated reads (`GET /api/v1/*`) | **300 / minute / user** | user id | list/get/progress |
| `GET /api/auth/session` | **120 / minute / client IP hash** | IP hash | cheap bootstrap; also covered by general abuse limits |
| `GET /api/auth/start` | **20 / 10 minutes / IP hash** | IP hash | plus global provider limits; 10-min window |
| `GET /api/auth/callback` | **10 / 10 minutes / IP hash** | IP hash | invalid state/code also consumes; no token hints |
| Sign-out | included in writes bucket (60/min/user) | user id | idempotent |
| Payload size | 65,536 bytes per request body | — | hard cap before parse (413) |
| Active/completed caps | 20 active sessions; 100 completed summaries per owner | owner id | enforced in DB RPC; conflicts return 409/422 |
| Moves bound | ≤ 5,000 move entries per session payload | — | schema + DB validation |
| Idempotency records | 72-hour TTL | owner+endpoint+key | request hash mismatch → `409 IDEMPOTENCY_CONFLICT`; cleanup job |

Client IP for auth buckets must come from the provider-trusted proxy chain
(Render), verified by forged-`X-Forwarded-For` tests in T-034; if reliable
client IP cannot be obtained in the chosen topology, the auth buckets fall
back to a single trusted bucket plus provider-level controls and the
limitation is recorded (never trust arbitrary client-supplied headers).
Supabase Auth's own rate limits are an additional vendor layer whose exact
thresholds are verified during T-027.

## 16.10.4 Data path, least privilege and `bff_private`

- **Two access paths, deliberate split:**
  1. **User data** (`public.profiles` display fields, saved_sessions,
     completed_games, progress and RPCs) is accessed **only** through Supabase
     PostgREST using the user's short-lived Supabase access JWT (decrypted
     server-side from `bff_sessions`) plus the publishable key. RLS and the
     owner-derived RPCs remain the enforcing boundary; the BFF never uses the
     secret key for these reads/writes and never sets `owner_id` from client
     input.
  2. **BFF-private state** (`app_private.bff_sessions`, `oauth_states`,
     `rate_limits`, `idempotency_keys`) is accessed by FastAPI over a direct
     Postgres connection (TLS) as the least-privilege login role
     **`bff_private`**: `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
     NOBYPASSRLS`; CONNECT on the database; USAGE on schema `app_private`; DML
     only on those four tables/sequences; **no** privileges on `public`,
     `auth`, extensions or other schemas; cannot create/alter roles, schemas
     or extensions; no `SET ROLE` to privileged roles; default privileges
     revoked. Role password is generated by the operator and stored only in
     Render server env (never in migrations/repo/records).
  3. **Narrow helper functions** for the two operations that touch
     `public.profiles` from the BFF-private path:
     `app_private.get_profile_status(p_user_id uuid) returns text` and
     `app_private.begin_account_deletion(p_user_id uuid)` — `SECURITY DEFINER`
     functions owned by a dedicated non-login owner role with only the
     required grants, `SET search_path = ''`, fully schema-qualified static
     SQL, no dynamic SQL, EXECUTE granted only to `bff_private`. The first
     reads only `status` for one id; the second sets
     `status='deleting', updated_at=now()` and deletes that user's
     `bff_sessions` rows in one transaction and returns the count. Neither
     exposes user data or accepts arbitrary SQL/owner parameters. (If review
     finds a simpler equally least-privilege pattern during T-027, record the
     change in the ledger/spec delta before use.)
  4. **Supabase secret key (`sb_secret_...`)** is used only server-side for
     the narrow Admin API operations: looking up the authenticated user's
     identities during callback if not available via user JWT endpoint, and
     deleting the Auth user (`DELETE /auth/v1/admin/users/{id}`) for deletion/
     purge. Never for ordinary data access; never in browser, preview, logs or
     URLs. The BFF validates the access JWT/JWKS independently where needed.
- **Projection/compatibility verification gate (T-027):** Supabase custom
  login roles through the direct connection/pooler (Supavisor) and TLS
  (`sslmode=require` or stricter, certificate verification) are **UNVERIFIED**
  until exercised against a real Supabase project. If the custom role/known
  pooler mode cannot be used safely, do **not** substitute the database owner
  or `postgres` role silently; stop and report the limitation for an approved
  design adjustment. Prefer the direct connection host or a verified session
  pooler in transaction mode as appropriate for the chosen driver; test
  prepared-statement compatibility.
- **Schema/RLS deltas from T-025 §16.4.4:** (a) `saved_sessions` adds
  `variant text not null default 'classic' check (variant in
  ('classic','anti_knight'))` and `variant_version int not null default 1
  check (variant_version >= 1)`; `completed_games` adds the same `variant` and
  `variant_version`; `progress` adds per-variant breakdown fields as in
  §16.10.7; (b) remove `app_private.deletion_tombstones` from the design (no
  backup guarantee; §16.10.6); (c) add `app_private.oauth_states`
  (`state_hash text PK`, `code_verifier_ciphertext bytea not null`,
  `key_id text not null`, `created_at`, `expires_at`, `consumed_at null`;
  expired rows purged); (d) extend `bff_sessions` columns as §16.10.3.1;
  (e) `profiles.status` remains `active|deleting` and is included in RLS/RPC
  gating so a `deleting` profile cannot read/write through PostgREST even if
  a previously issued JWT is replayed (verify in SQL/IDOR tests — defense in
  depth; primary block is session deletion).
- RLS remains enabled on every `public` table with owner-only policies and
  explicit grants (no `anon`, no direct writes); `app_private` is not exposed
  via PostgREST and has no grants to `anon`/`authenticated`. The BFF database
  role adds no new exposure to the Data API.
- **Cloud regions:** Render BFF `virginia` (proposed; verify) + Supabase
  `us-east-1` (verify slug/availability at project creation); static site CDN
  global. Changing region later is a new project/data-migration decision.

## 16.10.5 Free-tier constraints, production gate and cost

**Honest free-tier posture (verified from vendor docs 2026-12-19; re-verify
before relying):**

| Service | Free-tier limits relevant to this design | Design consequence |
| --- | --- | --- |
| Render Free Web Service (FastAPI) | 0.1 CPU / 512 MB RAM; **spins down after 15 minutes without inbound traffic**; next request incurs a cold start (commonly around a minute, not guaranteed); single instance; 750 instance-hours/month; **ephemeral filesystem**; provider-initiated/keep-alive traffic may not reset idle reliably; Free instances may be limited in concurrency/throughput | No local disk state (all state in Postgres; no uploads); cold starts make first sign-in/API call slow → frontend shows loading/timeout-safe retry; no 99.9% availability claim; background cleanup cannot rely on an always-on process (use external schedule, §16.10.6); ephemeral logs not an audit store |
| Supabase Free | 500 MB database, 5 GB egress/month, 50,000 MAU, limited shared compute; project **pauses after 1 week of inactivity**; **no backups/PITR**, no guaranteed SLA | Prototype/test accounts only; no production launch; pausing breaks sign-in/cloud sync (guest/offline still works per REQ-089); no backup guarantee to disclose; egress/database usage monitored; avoid storing media/large blobs (only bounded session JSON) |
| Render Static Site (free) | Global CDN, managed TLS, static requests/bandwidth subject to provider terms; blueprint headers/rewrites | SPA assets; no secrets in build; verify header/rewrite behavior; provider terms reviewed before public launch |
| Vendor availability | Free tiers provide **no SLA**; even paid plans do not guarantee 99.9% end-to-end | **The proposed 99.9% availability target applies only to an upgraded production deployment (paid Render Web Service + Supabase Pro) or to explicit user risk acceptance of remaining vendor downtime.** It is not achievable or claimed on Free tiers |

- **No public/production launch on free tiers without a new explicit decision.**
  Development/prototype use of test accounts is accepted (D-022). Before any
  public launch, either (a) upgrade to paid plans (recommended: Render paid Web
  Service — Starter ~$7/mo or Standard ~$25/mo depending on load, plus Supabase
  Pro $25/mo; static site hosting; domain/TLS costs excluded → roughly
  **$32–$50/mo**, vendor pricing accessed 2026-12-19 and subject to
  verification/no SLA guarantee) with operational monitoring/alerts, or (b)
  obtain explicit user acceptance in `DECISION_LOG.md` of free-tier pause/
  spin-down/no-backup/no-SLA risks for a limited launch. Paid plans reduce but
  do not eliminate outage risk; backups are not relied upon for recovery.
- **Cost/abuse safeguards:** vendor usage/budget alerts where available
  (Render/Supabase dashboards), no paid add-ons provisioned without approval;
  app-level rate limits/payload caps (§16.10.3.4) as primary abuse control;
  provider DDoS/firewall features plan-dependent (UNVERIFIED).
- **Resilience/degradation:** static SPA remains playable as guest while BFF
  or Supabase is down/unreachable; local unsynced draft preserved and clearly
  labelled; retry with backoff on 429/503/network, bounded and user-visible;
  no silent data loss; sign-in unavailable during BFF/Supabase/Google outage
  (accepted residual risk).
- **Capacity/load test profile (defines REQ-090 default):** production paid-plan
  target: **50 concurrent authenticated clients**, 80 % reads / 20 % writes at
  a sustained **10 requests/second for 10 minutes** (plus autosave bursts),
  no increase in 5xx/error rate, and **p95 API latency ≤ 500 ms** server-side
  excluding intentional 429s; per-user listing/resume ≤ 2 s on the reference
  device (§16.10.8). Free-tier prototype: functional smoke only (≤ 10
  concurrent/2 req/s), not a production capacity claim. If the paid plan
  cannot meet this, record actual measured capacity and adjust with approval.
- **Monitoring/logging:** vendor dashboards/alerts for 5xx, cold starts, DB
  size/egress, pause warnings; app logs contain no PII/tokens (§16.10.3.3);
  no third-party analytics/tracking or log drains without review.

## 16.10.6 Backup removal, account deletion, retention and privacy notice

**Backup requirement removed (D-022/REQ-081/T-039):** there is **no**
backup-retention or backup-expiry guarantee, no 35-day requirement, no
automatic backup export, no restore guarantee, and **no reliance on provider
backups** for recovery or deletion. On Supabase Free there are no backups; if
a paid plan is later used and includes provider backups, they are a vendor
feature not relied on here, and the privacy notice must still state honestly
that no backup guarantee is provided and that deleted data may persist in
provider backups for the provider's retention period if backups exist. Any
future decision to add backups/restore obligations requires a separate
approval and threat-model update. The user accepted the risk that data lost
after deletion or an incident cannot be recovered from backups.

**Account deletion (approved flow; exact implementation):**

1. User triggers "Delete my account" with an accessible confirmation (explicit
   intent; cancel is default focus). Client calls `DELETE /api/v1/me` with
   Origin + CSRF token.
2. FastAPI authenticates the BFF session; calls
   `app_private.begin_account_deletion(user_id)` in a direct-DB transaction:
   sets `public.profiles.status = 'deleting'`, updates `updated_at`, deletes
   all `app_private.bff_sessions` rows for the user (and `oauth_states` has no
   user link), returns count. This **immediately revokes BFF access** and
   makes future BFF requests fail; any in-flight request re-check/row lock
   prevents writes after commit; RLS/RPC checks reject a `deleting` profile.
3. FastAPI calls Supabase Admin API `DELETE /auth/v1/admin/users/{user_id}`
   with the secret key (server-side) to delete the Auth user. `ON DELETE
   CASCADE` from `auth.users(id)` removes `public.profiles` and all
   owned rows (`saved_sessions`, `completed_games`, `progress`,
   `bff_sessions` already gone). If the admin call succeeds, primary data is
   purged immediately (well within the ≤ 30-day requirement).
4. If the admin call fails (network/vendor error), the request still returns
   success only for the revocation step; the profile remains
   `status='deleting'` (access blocked) and the **deletion-retry job** (below)
   retries the admin deletion until it succeeds, within the 30-day bound.
   If the user retries `DELETE /api/v1/me`, it is idempotent and repeats the
   admin delete if needed. Response: `202` if purge pending or `204` once
   deleted; body/status message never reveals internal errors; cookie cleared
   and client caches cleared. No user can delete another account (owner always
   derived from session; no target user id accepted).
5. The old `deletion_tombstones` table is **not created** and restore-based
   deletion cleanup is not part of the design. There is no guarantee that a
   provider-initiated restore can restore deletion state; no restore runbook
   is promised.
6. Client clears protected local caches/cookie state and shows signed-out
   confirmation; any unrelated guest draft is not deleted without explicit
   user action.

**Inactive-account retention (24 months):** maintain
`profiles.last_active_at` updated by authenticated activity at most once per
day (server-side; not client-supplied timestamps). The scheduled deletion job
selects accounts where `last_active_at < now() - threshold`. To guarantee the
requirement "kept no longer than 24 months" even if a job run is missed, the
job starts cleanup at **23 months 15 days** after last activity (a deliberate
15-day operational buffer before the 24-month limit) and retries failures
through the same `deleting` flow; this buffer is an implementation default
recorded for traceability and does not shorten the stated 24-month policy
materially. Accounts in `deleting` with failed admin deletion are retried.

**Retention/deletion job (replaces cancelled T-036; minimal cleanup folded
into T-028):**

- A maintenance entry point in the API package, e.g.
  `python -m app.maintenance cleanup-inactive --batch-size=50` (also
  `retry-deletions --batch-size=50` or a combined `cleanup` command) using the
  same server-only env/role; bounded batches, per-item error isolation,
  structured non-PII counters logged (processed/deleted/retry counts only,
  never emails/ids in logs); idempotent; no schema changes at run time.
- Schedule: **daily** via a protected external scheduler — preferred a
  dedicated GitHub Actions scheduled workflow limited to the default branch
  with least-privilege configuration and secrets scoped to the server
  environment (no repository-level cloud keys; authenticate to the runner via
  approved mechanism or run from an operator-approved environment), or
  Supabase `pg_cron` **only if** plan availability and safe secret handling
  are verified; manual operator fallback documented (`workflow_dispatch` or
  CLI from a secure admin environment). Render cron jobs are paid beyond the
  free tier and not assumed. The chosen runner and its credential exposure
  must be reviewed in T-028/T-033/T-034; no secrets in workflow logs. If the
  scheduler is unavailable, manual run completes the same idempotent command
  within the 30-day/24-month windows. Cleanup also purges expired
  `oauth_states`, expired `idempotency_keys`, stale `rate_limits` windows, and
  expired/revoked `bff_sessions` rows in bounded batches.
- Purge of primary stored user data occurs via auth cascade within 30 days of
  deletion request (normally immediately). No backup-guaranteed copy exists;
  no backup expiry/tombstone policy remains.

**Privacy notice (REQ-080, REQ-081; must be published before any real-user
launch; legal review remains the user's/orchestrator's responsibility):**
states what is stored (Supabase auth user id, Google `sub`, email, optional
display name, puzzle/grid/moves JSON, elapsed time, completed summaries,
progress aggregates, BFF session metadata and encrypted tokens server-side,
hashed rate-limit keys, `last_active_at`, deletion status), purposes, lawful
basis/contact as advised, retention (active until deletion; inactive accounts
cleaned at 24 months; primary deletion immediate and within 30 days; no backup
guarantee and deleted data may persist in provider backups for the provider's
retention if backups exist), processors (Render, Supabase, Google), regions
(proposed Render Virginia + Supabase us-east-1; verify), user rights
(access/correction via display-name, deletion in-app, contact), and the fact
that no avatars, analytics, tracking, ads, payments or sensitive categories
are collected. No claims of backup availability or 99.9% availability on free
tiers.

## 16.10.7 Anti-Knight variant design (REQ-091, approved T-039/D-022)

**Scope and selection:** **Anti-Knight** is the only approved rule-changing
variant. Classic Sudoku remains the default and unchanged for 4×4, 6×6, 9×9 and
12×12 (REQ-068 regression). Anti-Knight is selectable for **9×9 and 12×12**
only, with Easy and Hard difficulty; **4×4 and 6×6 do not offer Anti-Knight**
(no requirement; excluding them minimizes surface and avoids pointless
combination testing). The API rejects `variant='anti_knight'` for size 4 or 6
(`422 VALIDATION_FAILED`/`UNSUPPORTED_VARIANT`) and rejects any unknown
variant. Diagonal/X-Sudoku and all other rule-changing variants remain
unapproved proposals; supporting features/modes REQ-074–079 remain
unapproved. Implementation is gated by T-011/T-012/T-013/T-026/T-028 and
enabled end-to-end by T-037.

**Rule definition (`anti_knight`, version `1`):** In addition to standard
Sudoku row, column and box constraints (3×3 boxes for 9×9; 3 rows × 4 columns
boxes for 12×12), **no two cells that are a knight's move apart may contain
the same symbol**. A knight's move is `(|Δrow|, |Δcol|) ∈ {(1,2), (2,1)}` for
all eight signed offsets. The constraint applies to all given clues and all
player entries (complete grid). Symbols remain integers `1..N`; no new symbol
set or UI glyphs. Cell coordinates are 0-based internally (`row`, `col`).

**Rule parity and shared fixtures:** Create `shared/variants/anti_knight-v1.json`
(plus a small schema/readme) containing `variant: "anti_knight"`,
`variantVersion: 1`, `enabledSizes: [9, 12]`, the eight knight offsets, and
golden test cases: peer-list hashes/fixtures for 9×9 and 12×12, valid/invalid
partial grids with specific knight conflicts, classic-valid/anti-knight-invalid
grids, unique-solution puzzles with solution grids, and multi-solution/unsolved
fixtures. **Both** the TypeScript implementation/tests (T-011/T-012) and the
Python server rule implementation/tests (T-028) consume the same fixture file;
a parity test (run in both test suites/CI) asserts identical accept/reject
results and peer counts on every fixture. Neither implementation is blindly
trusted by the other: the client computes for UX only; the server independently
recomputes for acceptance.

**Solver and generator changes (T-011/T-012):**

- Extend the pure bitmask/MRV solver core with a variant rule interface.
  `classic` uses row/column/box peer masks; `anti_knight` adds a knight-peer
  candidate mask maintained/updated on placement and backtracking (or computed
  from precomputed peer lists per size — choose the simplest correct structure;
  for 12×12 each cell has at most 8 knight neighbours). Solver API accepts
  `{size, variant, variantVersion}`; unsupported combination returns a
  validation error. `countSolutions(limit=2)` counts solutions under the
  active rule set only (anti-knight uniqueness is not classic uniqueness).
- Complete-grid fill for Anti-Knight: randomized MRV/backtracking fill with
  row/column/box + knight constraints; bounded by the same generation budget.
  Removal phase: existing shuffled-order removal using the **variant** solver's
  `countSolutions(2) === 1`; never returns a puzzle that is unique only under
  classic rules or non-unique under Anti-Knight rules.
- Removal targets: same bands as classic for the size — **9×9 Easy 35 / Hard
  50 removed** (46/31 clues) and **12×12 Easy 58 / Hard 79 removed** (86/65
  clues), with the §16.10.8 tolerance rule for 12×12. Anti-Knight clues must
  themselves satisfy the knight constraint. Exact target attempts first; if
  uniqueness/budget prevents completion, return the documented §16.10.8
  band-valid unique result when within tolerance for 12×12, otherwise return
  the structured recoverable failure (`GENERATION_FAILED`/`GENERATION_TIMEOUT`)
  with Retry — never a non-unique or rule-invalid puzzle. 9×9/4×6 classic
  removal behaviour is preserved; no forced failure if the existing 9×9
  best-effort removal stops short, as long as it remains unique and valid.
- Web Worker protocol gains `variant`/`variantVersion` in the generate
  request and result metadata; cancel/retry/failure handling unchanged.
  Selecting Anti-Knight for 9/12 uses the same worker path and the same
  `generationBudgetMs = 5000`; a variant benchmark is required (T-012/T-037)
  on the Q8 reference profile: ≥95 % of generation attempts complete within
  one 5,000 ms budget with a unique valid puzzle in the target/tolerance band,
  p95 completion ≤5,000 ms, no main-thread task >250 ms; failures are
  recoverable with Retry. If benchmarks fail these targets on the reference
  profile, record measured results and stop for product/parameter review; do
  not raise budgets or weaken uniqueness silently.
- Seed/randomness remains non-cryptographic gameplay randomness (`Math.random`
  is acceptable for puzzle generation; F-07), not security material.

**State, schema and persistence (T-013/T-027; schema v2):**

- `GameState`/session records gain `variant: 'classic' | 'anti_knight'` and
  `variantVersion: number` (`1` for both current variants), with `classic`
  default. Session `schemaVersion` becomes **2** for records that include
  explicit variant metadata; **schemaVersion 1 records (no variant/version)
  remain readable and are treated as `classic` / version `1`**, migrated in
  memory and written back as v2 on the next save (REQ-059). Unknown future
  `schemaVersion` or unknown `variant`/`variantVersion` values are rejected
  gracefully with a clear unsupported-version message (no silent
  reinterpretation, no corruption).
- `public.saved_sessions` and `public.completed_games` add `variant text not
  null default 'classic' check (variant in ('classic','anti_knight'))` and
  `variant_version int not null default 1 check (variant_version >= 1)`; RPCs
  validate allowed `(variant, variantVersion, size)` combinations:
  `classic` allowed for 4/6/9/12; `anti_knight` only for 9/12; version 1 only;
  anything else rejected. `completed_games` rows carry variant for progress
  breakdown; no change to the unique `(owner_id, session_id)` duplicate
  prevention.
- `public.progress` keeps the combined totals (all variants) and adds a
  bounded per-variant breakdown, e.g. `by_variant jsonb not null default
  '{}'::jsonb` with keys `classic` and `anti_knight` containing
  `{gamesStarted, gamesCompleted, bestBySizeDifficulty,
  averageBySizeDifficulty}` (no unbounded keys; validated/recomputed in the
  completion RPC, derived from `completed_games`/sessions; no client writes).
  `GET /api/v1/progress` response adds `byVariant` with the same shape;
  existing combined fields remain. Streak remains account-wide across
  variants (any valid completed game counts for the single daily streak).
- API contract deltas (T-025 §16.4.3 otherwise unchanged): session create/
  update and list/read include `variant` and `variantVersion` (default values
  accepted for backward-compatible classic requests, but responses always
  include them); `POST /api/v1/sessions/{id}/complete` derives the variant from
  the stored session and rejects a mismatched/missing required variant
  metadata with `422`; completion servers verify under the stored variant/rule
  version, never trusting a client-supplied "valid" flag.

**Server-side completion verification (T-028, REQ-091(5)):**

- On completion, the BFF loads the stored session by owner and validates:
  (a) schema/shape and bounds; (b) `size`/`variant`/`variantVersion` allowed;
  (c) fixed clues from the stored original puzzle are unchanged; (d) all grid
  values are `1..N` and complete; (e) row, column and box constraints hold;
  (f) for `anti_knight` version 1, all knight-peer pairs hold; (g) the stored
  original puzzle itself satisfies the variant constraints and has **exactly
  one solution** under the variant rules (Python bitmask/MRV solver bounded;
  if the solver cannot establish uniqueness within its verification budget,
  fail closed with `422 INVALID_COMPLETION`/`503` and do not record
  completion — never accept an unverified or invalid completion); the final
  grid must equal a valid solution consistent with the clues.
- Verification budget: target p95 ≤2,000 ms server-side at the production
  target plan for 9×9/12×12 completion; measure in T-028/T-034. If exceeded,
  the request fails closed (no completion recorded) and the limit is reviewed;
  no timeout bypass.
- Client-side "Check Solution" remains a UX helper only; it can never create
  a completed record. Invalid, incomplete or rule-violating completion returns
  `400/422` (with safe envelope), stores nothing, and does not change
  progress. Classic completion is verified by the same pipeline (variant
  classic: row/column/box + uniqueness) so regression/security is uniform.

**UI, accessibility and behaviour (T-026/T-037):**

- Setup: variant selector shows **Classic (default)** and **Anti-Knight**;
  Anti-Knight option is available only when size is 9 or 12 (if the user
  switches to 4/6 while Anti-Knight is selected, selection resets to Classic
  and the option is hidden/disabled with accessible explanation). Difficulty
  Easy/Hard applies to both variants at 9/12; Classic remains default on
  first load.
- The active game displays the variant name and a visible, plain-language
  rule explanation linked to the grid via `aria-describedby`: "Anti-Knight:
  no two cells a knight's move apart (one cell across and two cells down/up,
  or two cells across and one cell down/up) may contain the same number."
  The rule text is accessible text (not colour/icon only) and is announced
  or available via the existing accessible description; screen-reader cell
  names include row/column/value and grid instructions identify the variant.
  Reset/undo/check/completion/timer/back-to-setup work identically; anti-knight
  knight conflicts may be surfaced by "Check Solution" as a generic invalid
  message without leaking solutions. Session/progress lists label the variant;
  progress view displays the per-variant breakdown alongside totals, with
  empty/loading/error states accessible. 12×12 rendering/layout obligations
  from REQ-087 apply unchanged to Anti-Knight 12×12.
- Guest play: variant selectable locally for 9/12, stored in the guest draft
  schema; guest-draft import carries variant/variantVersion and validates the
  same way as signed-in sessions (REQ-046).

**Out of scope for Anti-Knight:** daily challenge, seeded variants, hint/AI
solver, score/leaderboard validation, other variants, 4×4/6×6 Anti-Knight,
custom symbol glyphs, server-side generation. No server computation of
puzzles is planned beyond validation/verification at completion.

## 16.10.8 Exact approved parameter defaults (D-022 item 6)

These defaults are recorded from the T-025 proposals; they may be changed only
by a recorded approval. They do not assert implementation.

| Parameter | Exact default (approved subject to this record) | Verification / note |
| --- | --- | --- |
| Session idle lifetime | **14 days (1,209,600 s)** sliding, extended at most once per 10 minutes | Unit tests at boundary; cookie/server-enforced; absolute cap below |
| Session absolute lifetime | **30 days (2,592,000 s)** from sign-in, never extended | Boundary tests; 401 `REAUTH_REQUIRED` after expiry |
| Cookie `Max-Age` | 30 days for `__Host-session`; 10 minutes for `__Host-oauth-state` | Browser/cookie header tests; server expiry authoritative |
| OAuth state lifetime | **10 minutes**, single-use, hashed lookup + cookie binding | Replay/expired/tampered tests |
| Access token refresh | refresh server-side when expired or <60 s remaining; single-use refresh tokens; failure/reuse revokes BFF session | Integration tests incl. refresh race/reuse; vendor behaviour verified T-027/T-028 |
| CSRF token | 32 random bytes, per-session, memory-only in browser, `X-CSRF-Token` on all mutations + exact `Origin` | Tests missing/mismatch token/Origin, cross-site |
| Rate limits | Writes **60/min/user**; reads **300/min/user**; `GET /api/auth/session` **120/min/IP hash**; auth start **20/10 min/IP hash**; auth callback **10/10 min/IP hash** | 429 + `Retry-After`; Postgres-backed; forged IP header tests |
| Payload cap | **65,536 bytes** per request body (hard before parse) | 413 tests at boundary and chunked/oversized |
| Moves bound | **5,000** move entries per session payload | 400/422 tests; 12×12 autosave fits under 64 KB |
| Session/game caps | **20** active sessions, **100** completed summaries per owner | 409/422 tests; pruning oldest completed in completion RPC |
| Idempotency | 72-hour TTL; request hash mismatch → 409; repeat with same key returns original result | Replay/duplicate completion tests |
| Progress list pagination | cursor-based, default page size 20, max 100, total ≤120 records | Invalid limit/cursor → 400 |
| Streak definition | UTC calendar days with ≥1 completed game (any size/variant); current streak = consecutive UTC days ending at latest completion date, and only reported >0 if latest completion date is **today or yesterday (UTC)**; otherwise 0; multiple completions same UTC day count once; updated on completion | Frozen-clock unit/integration tests around UTC midnight; no client timezone input |
| 9×9 classic targets (Q3) | Preserve **35 removed Easy / 50 removed Hard** (46/31 clues) with existing best-effort unique removal behaviour | Regression tests; 9×9 Easy/Hard output unique and preserved |
| 4×4 / 6×6 targets | Preserve remove **4** (4×4) and **12** (6×6), no difficulty selection | Baseline regression tests |
| 12×12 targets and tolerance | Easy target **58 removed** (≈40 %, 86 clues); Hard target **79 removed** (≈55 %, 65 clues); **tolerance ±2**: accept a unique puzzle with 56–60 removed (Easy) or 77–81 removed (Hard) only when the exact target cannot be achieved within the budget; if even the tolerance band cannot be met while unique, fail gracefully with Retry (no out-of-band puzzle) | Unit/property tests; final clue counts measured; Q14 percentage bands preserved; applies to classic and Anti-Knight 12×12 |
| Generation budget | **5,000 ms** per operation (worker, 9/12 incl. Anti-Knight); UI feedback within 100 ms; no long task >250 ms | Benchmark on Q8 profile; recoverable failure with Retry |
| Q8 reference profile | **Mobile:** Motorola Moto G Power (2022), 4 GB RAM, Android 12, current stable Chrome; or DevTools emulation with **4× CPU throttle, 1.6 Mbps down / 750 Kbps up / 150 ms RTT**. **Desktop:** 4-core CPU / 8 GB RAM, current stable Chrome/Firefox/Safari/Edge. Record exact browser/OS versions with results. **Assumption:** if the user nominates different hardware, record the substitute and re-benchmark; results are valid only for the recorded profile | FLAG: this is the architect's concrete reference profile (previously Q8 open); no test hardware was accessed by the architect |
| Load/performance profile (REQ-090) | Paid production target: **50 concurrent authenticated clients, 80 % reads / 20 % writes, 10 requests/s sustained 10 minutes**; no increase in 5xx/error rate; **p95 API latency ≤500 ms server-side** excluding intentional 429s; list/resume ≤2 s on reference device. Free-tier prototype: functional smoke only (≤10 concurrent/2 req/s), not a capacity claim | Load test T-034 on paid-class environment or recorded limitation; do not claim free-tier capacity |
| Availability target (REQ-088) | **99.9 % monthly** successful-request target **only for an upgraded production deployment** (paid Render Web Service + Supabase Pro or equivalent approved), defined as non-5xx responses on a lightweight synthetic check across BFF + Supabase path, excluding announced maintenance; **NOT achievable or claimed on Free tiers**; no vendor SLA guarantee | Measurement tool/profile and result recorded before any availability claim; free tier risk explicitly accepted only for development/prototype |
| CSP (Q4, F-01) | **Strict Content-Security-Policy** on HTML/documents and API responses: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests`. No `unsafe-inline`, `unsafe-eval`, wildcards or external origins. Supporting headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000` (add `includeSubDomains` only after verifying every subdomain is HTTPS-only). `X-Frame-Options: DENY` may be added as legacy defense; `frame-ancestors 'none'` is authoritative. Remove inline grid styles (`SudokuGrid.tsx` style props/CSS variables) to CSS classes/stylesheet rules; production build source maps **disabled** (`sourcemap: false`) unless a debugging build is explicitly approved. Not applied to local Vite HMR dev server unless verified; production/preview must match | Header assertions + browser CSP-violation tests in T-033/T-034; CSP verified before auth enabled in any shared environment |
| Type-check (Q6) | Add `package.json` script **`"type-check": "tsc --noEmit"`** and document it in README/DEVELOPMENT; keep `npm run build` type-checking and lint stable. Python side: `pytest` unit/integration tests + static type check (e.g., mypy/pyright) as installed/recorded by T-010 | Script output recorded; fix README discrepancy; CI runs it |
| Region defaults | Render Web Service **`virginia`** (US East) + Supabase project **`us-east-1`**; static CDN global | Verify exact provider slugs/availability at project creation; record chosen regions in privacy notice/decision log |
| Error envelope | `{"error":{"code":"...","message":"...","requestId":"<uuid>"}}`; status mapping as §16.10.3.3; `Retry-After` on 429; `X-Request-ID` header | Contract tests; no internals/PII |
| Account deletion / retention | Primary access revoked immediately; primary data purge immediately on success and **≤30 days** via retry on failure; inactive cleanup starts at **23 months 15 days** after `last_active_at` with daily/retry job ensuring purge by **24 months**; **no backup guarantee/expiry/tombstone** | Deletion/retention job tests; privacy notice text review |
| Test stack | Vitest + React Testing Library + Playwright + axe-core (frontend); **pytest** + HTTP test client (FastAPI); SQL/RLS assertions (pgTAP or approved runner) against an isolated test Supabase/local stack; shared JSON fixture parity runner | T-010 records installed versions/commands; real output in QA_REPORT; no production data/credentials |
| CI/deploy | No auto-deploy from push; protected deployment environment and manual approval; actions pinned to commit SHAs; provider-scoped credentials least privilege; lint + type-check + tests + audit gates; scheduled cleanup workflow (if used) least-privilege/default-branch only and reviewed | Workflow review by orchestrator/QA; decommission of AWS only after cutover approval |

## 16.10.9 T-040 task-map delta (orchestrator updates the ledger; no task started here)

This table replaces conflicting T-025 task rows in §16.7.2 and pending items in
§16.9.3. History of T-014–T-023 remains; task IDs are not reused. No task is
claimed started by the architect. **Proposed ledger state changes:**
**T-036 → CANCELLED** (backup requirement removed; minimal cleanup folded into
T-028); **T-037 → selected/not blocked on variant selection** (implementation
gated on T-011/T-012/T-013/T-026/T-028); **T-010–T-033 remain not started** and
may become `READY` per dependency/gate once the orchestrator records the T-040
baseline. External account creation, deployment/DNS cutover and AWS
decommission remain execution-gated (Change Review Package + explicit
approval).

| Task | Change from T-025 | Updated objective / deliverables | Requirement IDs | Dependencies / gate | Proposed owned area | Exit evidence |
| --- | --- | --- | --- | --- | --- | --- |
| **T-010** | Extended: Python/test stack + type-check + shared fixture harness | Frontend Vitest/RTL/Playwright/axe; **Python pytest + HTTP test client + type check**; SQL/RLS runner; shared TS/Python fixture parity harness; `type-check` script; baseline tests/config/CI-local commands | REQ-020, 068; F-06/F-17/F-31 | Dependency/test stack approved in principle (D-022); pin versions/lockfile in task; no prod credentials | developer (qa reviews): `package.json`, `api/pyproject.toml`/lock, test configs, `scripts/**`, test dirs | Installed tool versions and actual lint/build/type-check/test command output; baseline green; no secrets |
| **T-011** | Re-scoped: variant-aware solver + Anti-Knight + shared fixtures; Q3 resolved | Central config (4/6/9/12, 9×9 **35/50**, 12×12 box 3×4 targets 58/79, tolerance per §16.10.8); bitmask/MRV solver with pluggable classic/Anti-Knight constraints; peer/precomputed fixtures; `shared/variants/anti_knight-v1.json`; input validation; 4/6/9 classic regression | REQ-061–063, 068, **091** (rule core) | T-010; D-022/T-039; Q3 fixed to 35/50; T-040 recorded | developer: `src/sudoku/**`, `src/sudokuSolver.ts`, `src/sudokuGenerator.ts`, `src/types.ts`, `shared/variants/**` | Unit tests geometry/solver/uniqueness/classic regression/12×12/Anti-Knight conflicts/malformed input; fixture parity vector generated |
| **T-012** | Extended: Anti-Knight worker generation + concrete Q8/Q14 defaults | Web Worker generation with budget 5,000 ms/cancel/retry/progress; structured errors; classic + Anti-Knight 9×9/12×12 uniqueness; 12×12 target/tolerance behavior; benchmarks on Q8 default profile; no non-unique/invalid output | REQ-061, 063, 067, 085, **091** | T-011 interfaces; Q8 profile recorded (assumption); T-040 | developer: `src/workers/**`, `src/hooks/**`, generator integration/tests/benchmark scripts | Benchmarks 9×9/12×12 classic & Anti-Knight (≥95 % within budget, p95 ≤5 s, no >250 ms task; record actual); failure/retry/cancel tests; 9×9 regression |
| **T-013** | Updated: schema v2 + variant fields/v1 compatibility | State/timer/session schema: elapsed timer, canonical puzzle snapshot, compact bounded moves, **schema v2 with variant + variantVersion**, v1 records read as classic/v1, unknown-version handling, guest draft schema v2; timer/resume/reset | REQ-050, 051, 058, 059; REQ-091(7) | T-010; T-011 interfaces; §16.10.7/§16.10.8 | developer: `src/types.ts`, `src/state/**`, serializer tests | Round-trip v1/v2 tests (4/6/9/12, ≤64 KB); timer/resume/reset/undo; variant preservation/unknown rejection |
| **T-026** | Extended: variant selector/instructions + CSP-safe styles | 12×12 setup/grid/CSS/keyboard/number-pad as T-025; **variant selector Classic default / Anti-Knight for 9/12**, visible + accessible rule explanation, labels; remove inline grid styles for strict CSP; 144-cell render, WCAG 2.1 AA, 320–1440 px/200 % zoom | REQ-061, 064–068, 085–087, **091**(2,6,8); REQ-021 | T-011/T-012 interfaces; T-013 if coupled; T-040 CSP defaults | frontend: `src/components/**`, `src/App.tsx`, CSS | Component/E2E/axe/manual accessibility + responsive/layout evidence; variant setup/instructions; CSP-safe build (no inline style) |
| **T-027** | **Replaced platform (Option B → Option C Render + Supabase) and scope** | Render foundation per §16.10.2: `render.yaml`/services or approved layout, regions; **verify static rewrite proxy or switch to single-service fallback** with evidence; Supabase project region, Auth Google-only + exact redirect allowlist; SQL migrations v2 (public tables/RPCs/RLS/grants + schema v2 variant fields, no tombstones) and `app_private` (bff_sessions extended, oauth_states, rate_limits, idempotency_keys); **`bff_private` role + narrow profile helper functions + TLS/pooler verification**; session crypto helper; env wiring; RLS/SQL tests | REQ-040–045, 050–059, 080–090 (foundation), **091** (schema) | T-010; **Option C approved (D-022)**; Supabase/Render account & project creation under execution approval (user/orchestrator; agents never create accounts/hold secrets) | developer: `supabase/migrations/**`, `supabase/tests/**`, `render.yaml`, `api/lib/**` core/config, tests | Migration/RLS/SQL tests; proxy/cookie/header verification or fallback decision recorded; bff_private least-privilege proof; no secrets in repo/logs; region/config recorded |
| **T-028** | **Replaced BFF runtime; S1 approved; folds minimal T-036 cleanup; no backup hooks** | FastAPI BFF per §16.10.3–§16.10.4/§16.10.7: OAuth start/callback/session/signout (state/PKCE/cookies/encrypted tokens/CSRF/Origin); `/api/v1` me/delete, sessions CRUD/complete, progress; validation/caps/conflicts/idempotency; rate limits + error envelope; log redaction; **completion verification for classic + Anti-Knight** (Python rule module + shared fixture parity, uniqueness, fail-closed budget); deletion/revocation + **cleanup CLI (inactive/retry/purge, bounded, no tombstones) and its schedule (protected workflow or verified safe pg_cron; manual fallback)** | REQ-040–046, 050–059, 080–084, 088–090, **091**(4,5,7,8) | T-027; T-011 fixture contract; T-013 interfaces; S1 approved (item 3); Google/Deps execution approved in principle | developer: `api/**` (handlers, rules, maintenance, tests); follow-up migration files if needed after T-027 | Handler/integration tests: 401/403/404/409/413/415/422/429; CSRF/Origin; two-account IDOR; caps; idempotency; refresh/reuse/replay; cookies; Anti-Knight invalid-completion rejection + uniqueness; deletion immediate/retry; cleanup threshold; log redaction |
| **T-029** | Runtime changed to FastAPI/Render only; no token/browser changes | Frontend auth/session/account UI: `/api/auth/session` bootstrap, sign-in redirect, sign-out, **memory-only CSRF token**, account display, delete confirmation, cache/cookie clearing, re-auth/offline handling; no browser-readable tokens; no Supabase SDK/key | REQ-040–045, 080, 083 | T-027/T-028 contracts; S1 approved | frontend: `src/auth/**`, `src/api/**`, account components/tests | Component/E2E: no tokens in JS/storage/URLs; cookie flags; sign-out clears caches; re-auth preserves draft; delete UX |
| **T-030** | Updated for schema v2/variant + FastAPI same-origin | Frontend persistence/sync: guest local draft + offline unsynced cache (bounded/validated), autosave ≤10 s + Save & exit, session list/resume/delete, conflict handling, offline/retry, completion submit; variant fields preserved; 64 KB cap respected | REQ-050–053, 055, 057, 059, 088, 089, **091**(7) | T-013, T-028, T-029 | frontend: `src/state/**`, `src/api/**` clients, session UI/tests | Tests: exact resume/timer, autosave/Save & exit, offline label/retry, 409 surfaced, no silent data loss; 12×12/Anti-Knight session round-trip; ≤64 KB |
| **T-031** | Updated: migration carries variant fields | Guest-draft migration UI: post-sign-in offer, import via PUT (new UUID), conflict choice, cap handling, cancel preserves guest draft, import failure/retry; validates classic/Anti-Knight variant fields | REQ-046; REQ-091(7) | T-029, T-030, T-013; REQ-046 confirmed | frontend: guest-migration component/state/tests | Component/E2E accept/cancel/dismiss/same-puzzle conflict/20-cap/failure-retry; guest draft preserved on cancel; server session created on accept |
| **T-032** | Extended: per-variant breakdown + UTC streak | Progress view: Q11 totals + **per-variant breakdown** (classic/Anti-Knight), UTC streak display semantics, accessible loading/error/empty, update after completion | REQ-054, 086, 090, **091**(7) | T-028, T-029; Q11/Q24 confirmed | frontend: progress components/tests | API contract tests; cross-device consistency; variant breakdown; axe/accessibility evidence |
| **T-033** | Replaced Vercel with Render/FastAPI headers + CI hardening + decommission plan | Render static + FastAPI (or fallback) security headers/CSP per §16.10.8; API no-store/cache split; inline-style/source-map checks; CI hardening: remove push-to-deploy/long-lived AWS keys, protected env + manual approval, SHA-pinned actions, provider-scoped Render/Supabase credentials, lint/type-check/test/audit gates, preview isolation; optional scheduled cleanup workflow review; **draft AWS decommission/rollback plan only** | REQ-021, 080, 083; F-01–F-06/F-21–F-26/F-32/F-33/F-36 | T-027/T-028 outputs; CSP approved (Q4); CI edits orchestrator-approved; **no AWS changes until decommission approval** | developer (workflow edits require orchestrator approval): `render.yaml` headers/routes, FastAPI middleware config, `.github/workflows/**`, tests/plan | Browser/header/CSP assertions before auth live; no wildcard/unsafe-inline/unsafe-eval; workflow review; secret scan; preview protection evidence; decommission plan for separate approval |
| **T-034** | Removed T-036; added Option C/Anti-Knight/backup-removal checks | Independent QA/security verification across T-010–T-033 and **T-037** per §16.10.10/SECURITY_REVIEW §7.7: requirements, RLS/IDOR, OAuth/cookies/CSRF, token secrecy, deletion/retention/no-backup disclosure, Anti-Knight server rejection/parity/perf, accessibility, load/free-tier limits, CI/headers, actual evidence in `QA_REPORT.md` | All scoped REQs incl. REQ-040–090, **091**; baseline REQ-020–025 | T-010–T-033/T-037 implemented with evidence | qa (verify only; writes `QA_REPORT.md`) | QA_REPORT with commands/tool versions/results, defects, no unverified PASS, threat-model checklist sign-off |
| **T-035** | Updated: no backup window, Option C, privacy notice | Integration, traceability, release readiness: update matrix, privacy notice (no backup guarantee; deletion/retention; regions/processors), DPA/legal check by user/orchestrator, open items, load/capacity/availability measurement plan, `CHANGE REVIEW PACKAGE`, deployment/cutover approvals; **AWS decommission only after cutover verification + separate approval** | All scoped REQs; REQ-060/070–079 excluded | T-034; user approvals; separate deployment approval | orchestrator + researcher + qa (docs/ledger; no production deploy) | Updated traceability, privacy notice, closed items, change review package; release verdict with evidence; no deploy performed |
| **T-036** | **CANCELLED** | ~~Backup/retention implementation/restore runbook~~ — backup requirement removed (D-022); no backup/export/PITR/tombstone work; minimal retention cleanup folded into T-028 | REQ-080, 081 (no backup guarantee) | Cancelled per T-040 | none | History only; ledger records cancellation |
| **T-037** | **Selected (was gated placeholder); scoped to Anti-Knight only** | **Anti-Knight enablement (REQ-091)**: end-to-end integration of variant from T-011/T-012/T-013/T-026/T-028; shared TS/Python fixture parity in CI; variant persistence/resume/progress breakdown; accessible rule text/selector finalization; benchmarks 9×9 & 12×12 on Q8 profile; ensure 4×4/6×6 classic unchanged and unsupported combination rejected; update docs/instructions | **REQ-091** (all criteria); REQ-068 regression; REQ-086/087 | T-011, T-012, T-013, T-026, T-028; D-022 selection; T-040 spec; T-034 verifies after | developer/frontend (orchestrator assigns; no overlap — integration/tests/docs only) | Parity + solver/generator + server rejection + persistence + UI/a11y + benchmark evidence; classic regression; T-034 re-verification |
| **Deferred/unscheduled** | Unchanged scope gate | Other rule-changing variants (Diagonal/X-Sudoku etc.), supporting features/modes REQ-074–079, payments, AI hints, leaderboards | Proposals only | Explicit user selection + new requirements/architecture/security pass; not scheduled | none | No tasks until approved |

**Parallelization (updated):** T-010 first for tooling; grid chain
T-011 → T-012 → T-026 with T-013 parallel once interfaces are fixed; cloud
chain T-027 → T-028 → T-029 → T-030/T-031/T-032 with T-013 parallel;
T-037 after T-011/T-012/T-013/T-026/T-028; T-033 after T-027/T-028;
T-034 after all implementation tasks including T-037 with evidence; T-035
after T-034. T-036 is cancelled. No two parallel tasks write the same files.
Any step that would deploy, create external accounts/resources, change DNS,
alter CI secrets or touch AWS requires explicit execution approval per
PROTOCOL §8 and the applicable change review package.

## 16.10.10 Testing and acceptance delta (T-040; supplements §16.8 and SECURITY_REVIEW §7.7)

No test is executed or passed by this design; every item below requires actual
evidence recorded in `QA_REPORT.md` with commands/tool versions/results.

1. **Unit/parity (frontend + Python):** grid geometry and configuration for
   4/6/9/12; baseline 4/6/9 counts; 12×12 targets/tolerance; solver
   known-solution/multiple/none; Anti-Knight constraints and peer fixtures;
   shared JSON fixture parity between TS and Python (identical result on every
   case); malformed input; schema v1/v2 adapters; timer/resume/undo/reset;
   UTC streak calculations across midnight/time zones; error envelope shapes.
2. **Generation/worker/performance:** 12×12 and Anti-Knight 9×9/12×12 unique,
   rule-valid output, ≥1 empty cell, ≤64 KB serialized, within target/tolerance
   or recoverable failure; cancel/retry/timeout; Q8 benchmark evidence for
   classic/Anti-Knight 9×9/12×12 (≥95 % within 5,000 ms budget, p95 ≤5,000 ms,
   no long task >250 ms; record actual device/emulator versions); render
   feedback 100 ms / cell update <100 ms; 144-cell render.
3. **Database/RLS/authorization:** SQL assertions for RLS on every `public`
   table, no `anon`, explicit grants, no direct writes; RPC version/caps/
   idempotency/completion uniqueness/pruning; owner isolation via two accounts
   on every endpoint (GET/PUT/DELETE/complete/progress/me/delete) returning
   404/non-disclosure; `app_private` inaccessible to `anon`/`authenticated`;
   `bff_private` role least privilege (cannot read/write `public` except via
   reviewed narrow helpers; cannot access `auth`; no DDL); profile `deleting`
   blocks PostgREST/RPC access; `auth.users` cascade deletes all owned rows;
   `oauth_states` single-use/expiry; no `deletion_tombstones` table exists;
   migration up/down review; Supabase linter/advisor results.
4. **Auth/session/CSRF security (FastAPI):** OAuth start/callback state/PKCE
   valid + tampered/replayed/expired/missing cookie; exact redirect allowlist,
   no open redirect; Google identity `sub` extraction/mapping, email change,
   two distinct Google accounts, mismatch rejection, no auto-linking; session
   IDs random/rotated on login; cookies `__Host-` attributes/absence of Domain;
   server-side expiry idle(14 d)/absolute(30 d) with frozen time; refresh
   rotation/reuse detection, concurrency race, access-token refresh;
   sign-out/idempotency/revocation; token/CSRF storage inspection (no browser
   tokens in JS/storage/IndexedDB/URLs); CSRF missing/mismatch, Origin
   mismatch/absent, cross-site/form content-type rejection, no CORS headers;
   error responses contain no stack traces/SQL/PII; log capture asserts no
   codes/tokens/cookies/emails/names/bodies/raw IPs; uvicorn/proxy callback
   logs redacted.
5. **Deletion/retention/privacy:** delete confirmation/cancel; immediate
   session revocation and access block; admin deletion success → cascade
   purge; admin failure → status `deleting`, retries succeed, ≤30-day bound
   logic; idempotent repeated delete; inactive job selects only past-threshold
   accounts (23 m 15 d) and handles failed purge; cleanup batches/limits/
   non-PII logs; manual fallback works; privacy notice text contains honest
   no-backup language, retention periods, processors, regions, contact;
   check no backup/export/tombstone code exists.
6. **Anti-Knight end-to-end (T-037 + QA):** selector only for 9/12, rule text
   accessible, classic default; generation uniqueness/validity; check/reset/
   undo/completion; save/resume preserves variant + version; progress totals +
   breakdown; server rejects knight-conflict completion, duplicate/wrong
   values, clue tampering, non-unique/multi-solution puzzle, wrong variant/
   version/size, incomplete grid; classic invalid completion rejection
   regression; 4×4/6×6 cannot select/submit anti_knight; fixture parity in CI;
   classic 4/6/9/12 unchanged.
7. **Platform/deployment verification (before auth live):** Render static
   rewrite proxy test OR fallback single-service evidence (methods, bodies up
   to 65,536 B, statuses, Set-Cookie unmodified, query strings, no caching);
   exact `APP_ORIGIN`/host-only cookie behavior; provider-trusted client IP
   with forged `X-Forwarded-For` test; CSP/security headers and `connect-src
   'self'` browser validation; no inline grid styles; no production source
   maps; Supabase OAuth/redirect/JWKS/revocation verification; custom role/
   pooler/TLS connectivity; provider rate limits; secret scans of repo/client
   bundle/logs/build; environment isolation (no production secrets in
   preview/dev).
8. **Accessibility/UX:** axe 0 critical/serious; manual keyboard/focus/live
   region/screen reader, 320/768/1024/1440 px, 200 % zoom, dark mode; auth/
   deletion/guest migration/offline unsynced labels/session/progress/Anti-
   Knight instructions; accessible error/retry; guest draft preserved on
   cancel/401; no silent overwrite/delete.
9. **Load/free-tier observation:** paid-plan load profile (50 concurrent,
   10 req/s, 80/20, 10 min, ≤0.1 % unexpected errors, p95 ≤500 ms) with
   actual environment; record Free-tier cold start/spin-down/size limits as
   observed, not as SLA; 99.9 % availability only after paid deployment and
   measurement; verify no capacity claim is made for Free.
10. **CI/supply chain:** lockfiles + `npm ci`/pinned Python lock; installed
    dependency review; `npm audit`/Python audit (e.g., pip-audit if approved)
    results; action SHA pins; protected environment/manual approval; no
    auto-deploy; least-privilege credentials; no secrets in workflow/logs;
    lint/type-check/tests gates wired and passing locally/CI where executed.
11. **Acceptance criteria summary:** implementation is acceptable only when
    all requirements in §16.10.12 have passing evidence, no open High/Critical
    security defect remains, every threat mitigation in SECURITY_REVIEW §7.7
    is evidenced or explicitly risk-accepted by the user/orchestrator in
    `DECISION_LOG.md`, and the pre-release checklist is signed off. No `PASS`
    without recorded evidence; unimplemented/free-tier limitations must be
    reported honestly.

## 16.10.11 Remaining approvals, assumptions and risks

**Already approved (D-022/T-039):** Option C platform; vendor accounts
starting on free tiers for development/prototype with limitations accepted;
S1 session model; backup requirement removal; Anti-Knight selection
(REQ-091); test/dependency stack installation; Google OAuth project/client
creation execution; CI hardening specifics in principle; design/parameters
subject to T-040 exact defaults (recorded in §16.10.8); AWS decommission in
principle. These approvals do not verify implementation and do not authorize
production deployment.

**Still execution-gated / required before external action (orchestrator
coordinates; no credentials in records; no agent creates accounts):**

1. **Execution of external vendor setup:** create Render services/projects,
   Supabase project, Google Cloud OAuth client/consent screen/test users,
   configure redirect allowlists/secrets; record regions/plan and verify
   provider-policy acceptance (free-tier terms). Actual creation is an
   external-action step under D-022/PROTOCOL §8; no task in this design
   performs it without explicit execution approval.
2. **Topology verification gate:** T-027 verifies Render static rewrite proxy
   semantics; if not satisfied, use the same-origin FastAPI-served SPA
   fallback (§16.10.2.2) — no new approval needed for that fallback, but the
   verification evidence is required before auth is enabled.
3. **Supabase custom role/pooler/TLS and OAuth specifics:** `bff_private`
   direct/pooler connectivity must be proven; OAuth/PKCE/state/Google `sub`/
   identity-linking/JWKS/revocation behavior must be tested; do not substitute
   over-privileged credentials or assume vendor behavior.
4. **Public/production launch:** free tiers are for development/prototype
   only. Before public launch, user must approve paid plans (Render paid Web
   Service + Supabase Pro recommended ≈$32–$50/mo, pricing not a quote) or
   explicitly accept free-tier pause/cold-start/no-backup/no-SLA risks in
   `DECISION_LOG.md`. No 99.9 % availability or backup claims on Free.
5. **Deployment/DNS/change review:** a `CHANGE REVIEW PACKAGE` (rollback,
   post-deploy smoke checks for headers/cookies/OAuth/callback/cloud sync/
   delete) and explicit approval are required before deployment, domain/DNS
   cutover or production data operation.
6. **AWS decommission:** after Render/Supabase cutover verification and
   separate approval; a change review package covers removal of `cdk/**`,
   AWS secrets rotation/deletion and resource destruction; files remain
   untouched until then.
7. **Privacy/DPA/legal review:** user/orchestrator to review privacy notice,
   DPAs/subprocessors and region/data residency (proposed Render Virginia +
   Supabase us-east-1); not legal advice; no real-user launch before notice is
   published.
8. **Remaining product/parameter checks:** Q8 reference profile is recorded
   as an assumption using named hardware/emulation; replace/re-benchmark if
   user hardware differs. Anti-Knight 12×12 generation/verification
   benchmarks may force parameter/UX review if targets fail. Dedicated test
   accounts/projects and test tool versions recorded by T-010/T-027/T-034.

**Key risks (design stage; detailed in SECURITY_REVIEW §7.7):** Render
rewrite proxy behavior/cookie pass-through; free-tier spin-down/pause/no
backups/no SLA; secret key exposure/overuse; `bff_private`/SECURITY DEFINER
helper misconfiguration; OAuth identity/linking/PKCE vendor behavior; CSRF/
Origin/cookie misconfiguration; XSS/CSP/inline-style refactor; RLS/RPC defects;
deletion/retention job failure or scheduler secret exposure; provider log
leakage; Anti-Knight generator/ solver performance/parity drift; 12×12
server verification cost; dependency/supply-chain and CI credential risk;
vendor DPA/region/legal gaps. Each requires test evidence or explicit
risk-acceptance before release; none is accepted by the architect.

## 16.10.12 Requirement traceability (T-040 active baseline)

| Requirement group | Scope/status | Design sections | Planned tasks | Verification / security |
| --- | --- | --- | --- | --- |
| REQ-001–011, REQ-020–025 baseline gameplay/quality/security | Existing, unverified; regression baseline (REQ-068) | §1, §5.1 (history), §16.10.8 | T-010, T-011, T-026, T-033, T-034 | Unit/component/E2E/build/lint/CSP regression; QA_REPORT |
| REQ-040–046 identity/Google OAuth/session/guest migration/account deletion | Confirmed; S1 approved; not implemented | §16.10.2–§16.10.4, §16.10.6, §16.10.8 | T-027, T-028, T-029, T-030, T-031, T-034 | Auth/IDOR/cookie/CSRF/OAuth/token-secrecy/deletion tests; SECURITY_REVIEW §7.7 |
| REQ-050–059 sessions/resume/autosave/progress/limits/schema | Confirmed; schema v2 with variant fields; not implemented | §16.10.3–§16.10.4, §16.10.7, §16.10.8 | T-013, T-028, T-030, T-031, T-032, T-034 | Round-trip/conflict/idempotency/caps/RLS/timer tests |
| REQ-060 | Descoped/deferred (16×16) | §7 history, §16.1, §16.5 | None | Historical only |
| REQ-061–068 12×12 grid/config/generator/UI/perf/a11y | Confirmed; design approved T-039; T-040 default 58/79 ±2, 5 s Q8 | §16.5, §16.10.7–§16.10.8 | T-011, T-012, T-026, T-034 | Solver/generator/config/UI/perf/accessibility/regression evidence |
| REQ-070–079 other variants/supporting features/modes | Proposals only; unapproved | §16.6 (proposal history) | None; T-037 does not cover them | No verification until selected/specified |
| REQ-080–090 privacy/deletion/authz/tokens/validation/perf/a11y/integrity/offline/scale | Confirmed; backup requirement removed; free-tier limits accepted for prototype only | §16.10.3–§16.10.8 | T-027–T-034, T-035 | RLS/IDOR/token/log/retention/privacy/axe/load/headers/secret-scan tests; QA_REPORT |
| REQ-091 Anti-Knight | Confirmed for scope (T-039/D-022); only approved rule-changing variant; 9×9/12×12; implementation gated | §16.10.7–§16.10.8 | T-011, T-012, T-013, T-026, T-028, T-037, T-034 | Fixture parity/uniqueness/server rejection/persistence/UI/a11y/benchmark/classic-regression evidence |

**T-040 summary (≤120 words):** T-040 records the approved Option C baseline:
Render Static Site + FastAPI Web Service same-origin (fallback: FastAPI serves
SPA + API), Supabase Auth Google OAuth + Postgres/RLS, S1 opaque `__Host-`
cookie session with server-side encrypted tokens, CSRF/Origin, Postgres-backed
rate limits, exact defaults, honest free-tier limits (no 99.9 %/backups;
paid upgrade before public launch), removed backup requirement with deletion
≤30 days and 24-month inactive cleanup (T-036 cancelled, cleanup in T-028),
Anti-Knight only for 9×9/12×12 with shared TS/Python fixtures and server
verification (T-037 selected, dependent), updated task map/tests/risks. No
code, accounts, dependencies, deployments or ledger edits were produced; all
implementation/security evidence remains pending.










