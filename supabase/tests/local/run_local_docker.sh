#!/usr/bin/env bash
# T-003 local SQL integration runner (bash / Linux / macOS).
# See run_local_docker.ps1 for the Windows equivalent and the header of
# integration_assertions.sql for what is asserted. Throwaway container only —
# never the real Supabase project.
set -euo pipefail

CONTAINER=t003-sql-integration
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUPA_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

psql_f() {
  docker exec "$CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres \
    -v client_min_messages=notice -f "$1"
}

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
echo "==> starting throwaway $CONTAINER (postgres:16-alpine)"
docker run -d --name "$CONTAINER" -e POSTGRES_PASSWORD=localtest \
  -v "$SUPA_DIR:/tests:ro" -p 0:5432 postgres:16-alpine >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" pg_isready -U >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$CONTAINER" pg_isready -U postgres >/dev/null || {
  echo "T-003 SQL INTEGRATION: FAIL — container never became ready"; exit 1; }

echo "==> loading Supabase role stubs (local-only)"
psql_f /tests/tests/local/roles_stub.sql

echo "==> applying migrations in filename order"
for f in $(cd "$SUPA_DIR/migrations" && ls *.sql | sort); do
  psql_f "/tests/migrations/$f"
done

echo "==> running integration assertions"
psql_f /tests/tests/local/integration_assertions.sql

echo "T-003 SQL INTEGRATION: PASS"
