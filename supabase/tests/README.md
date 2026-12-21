# Database tests (T-003)

Two complementary suites encode the same acceptance criteria; keep them in
sync when migrations change.

## 1. pgTAP suites — `supabase/tests/database/` (preferred, CI path)

- `01_schema_v2.sql` — schema v2 columns/constraints (variant, variant_version,
  by_variant), bounds (65,536 B, moves ≤ 5,000, sizes 4/6/9/12, anti-knight on
  9/12 only), tombstone-free table set, C2 default-privilege probe (no silent
  re-grants to anon/authenticated on future public tables).
- `02_rls_isolation.sql` — owner isolation for every table, anon has nothing,
  column-level update grant (display_name yes, google_sub/status no),
  deleting-status gate.
- `03_rpc_enforcement.sql` — SECURITY INVOKER RPC behaviour: caps
  (20 active / 100 completed), optimistic concurrency 45002,
  45001/45003/45004/45007/45008 SQLSTATE contract, completion move + progress
  recompute, idempotent double-complete.
- `04_bff_private_privileges.sql` — role attributes (NOLOGIN/NOSUPERUSER/
  NOBYPASSRLS, pinned `search_path`), app_private-only DML, the two narrow
  SECURITY DEFINER helpers, zero privileges on `public`, `pg_read_server_files`
  etc. not a member.

Run with the Supabase CLI against a local project copy (never the live
project):

```bash
supabase db start --local     # or: supabase start && supabase db reset
supabase test db
```

Requires the Supabase CLI + Docker. If that is unavailable, use suite 2.

## 2. Plain-SQL integration fallback — `supabase/tests/local/`

Runs the exact migrations plus behavioural assertions on vanilla
`postgres:16-alpine`, with no Supabase CLI:

- `roles_stub.sql` — creates `anon`/`authenticated`/`service_role`,
  `auth.users` and `auth.uid()` from the `request.jwt.claims` GUC, mirroring
  Supabase provisioning semantics for these tests only (NOT applied to the
  real project; it is not a migration). Also emulates Supabase's
  `ALTER DEFAULT PRIVILEGES ... GRANT ... TO anon, authenticated` bootstrap so
  migration 1's C2 revokes are exercised against the same pre-condition.
- `integration_assertions.sql` — seeds three identities through the same
  shapes the BFF uses, then asserts: RLS bypass flags, create/update/delete/
  complete RPC behaviour, 45002/45007/45008/45001/45004 error contract,
  cross-owner isolation, bff_private privilege boundary + definer helpers,
  auth.users cascade purge (no tombstones), session cap 20 and slot release,
  column-grant immutability of `google_sub`, the C1 deleting-profile gate
  (blocks + un-blocks), R1 narrowed saved_sessions UPDATE grant with the
  version = old + 1 trigger guard, the C2 default-privilege revoke (control +
  probe), and the R2 helper WITH CHECK plus R4 31-byte ciphertext blob boundary.
- `run_local_docker.ps1` / `run_local_docker.sh` — throwaway container
  harness: load stubs → apply `supabase/migrations/*.sql` in filename order →
  run assertions → destroy container. Exit code 0 ⇔ `ALL PASSED`.

```powershell
powershell -File supabase\tests\local\run_local_docker.ps1
```

The container is disposable and fully local; the real project
(`pijsryregejdyjwbzeym`) is never contacted. Rollback reference for cleaning an
accidentally-migrated local DB: `supabase/rollback/0001_revert_all.sql`.
