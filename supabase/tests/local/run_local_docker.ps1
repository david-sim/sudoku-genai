# =============================================================================
# T-003 local SQL integration runner (Windows / PowerShell).
#
# Starts a THROWAWAY postgres:16-alpine Docker container, applies the Supabase
# role stubs + every file in supabase/migrations in order, then executes
# supabase/tests/local/integration_assertions.sql against it, and removes the
# container. Nothing here connects to the real Supabase project or Render.
#
# Preferred suite when available: `supabase test db` (pgTAP files in
# supabase/tests/database/). This script is the fallback for environments
# without the Supabase CLI.
#
# Usage:  powershell -ExecutionPolicy Bypass -File supabase\tests\local\run_local_docker.ps1
# =============================================================================
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$container = 't003-sql-integration'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$supaDir  = Join-Path $repoRoot 'supabase'
$fail = $null

function Invoke-Psql([string]$filePath) {
    docker exec $container psql -v ON_ERROR_STOP=1 -U postgres -v client_min_messages=notice -f $filePath
    if ($LASTEXITCODE -ne 0) { throw "psql failed on $filePath (exit $LASTEXITCODE)" }
}

try {
    docker rm -f $container 2>$null | Out-Null
    Write-Host "==> starting throwaway $container (postgres:16-alpine)"
    docker run -d --name $container -e POSTGRES_PASSWORD=localtest `
        -v "${supaDir}:/tests:ro" -p 0:5432 postgres:16-alpine
    if ($LASTEXITCODE -ne 0) { throw 'docker run failed (is Docker Desktop running?)' }

    # wait for readiness (max ~60s)
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        docker exec $container pg_isready -U postgres *> $null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'postgres container never became ready' }

    Write-Host '==> loading Supabase role stubs (local-only)'
    Invoke-Psql '/tests/tests/local/roles_stub.sql'

    Write-Host '==> applying migrations in filename order'
    Get-ChildItem (Join-Path $supaDir 'migrations') -Filter '*.sql' |
        Sort-Object Name |
        ForEach-Object { Invoke-Psql "/tests/migrations/$($_.Name)" }

    Write-Host '==> running integration assertions'
    Invoke-Psql '/tests/tests/local/integration_assertions.sql'

    Write-Host 'T-003 SQL INTEGRATION: PASS'
    exit 0
}
catch {
    Write-Host "T-003 SQL INTEGRATION: FAIL - $($_.Exception.Message)"
    exit 1
}
finally {
    docker rm -f $container 2>$null | Out-Null
}
