"""Retention & maintenance jobs (REQ-081..REQ-084): purges, 705-day inactivity
deletion, deletion retries, counters-only reports, CLI exit codes."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import timedelta

import pytest

from app.db import IdempotencyRow, OauthStateRow
from lib.config import LIMITS
from maintenance import cli
from maintenance.runner import (
    BoundedBatches,
    CleanupReport,
    run_cleanup,
    run_cleanup_inactive,
    run_retry_deletions,
)
from support.app_factory import START, build_bundle


def arun(coro):
    return asyncio.run(coro)


def oauth_row(hash_: str, *, expires_after: int) -> OauthStateRow:
    return OauthStateRow(
        state_hash=hash_,
        code_verifier_ciphertext=b"\x00\x01ciphertext",
        key_id="v1",
        created_at=START,
        expires_at=START + timedelta(seconds=expires_after),
    )


# ---------------------------------------------------------------------------
# run_cleanup: expired housekeeping rows
# ---------------------------------------------------------------------------


def test_cleanup_purges_expired_oauth_idempotency_rate_and_sessions():
    bundle = build_bundle()
    db = bundle.db
    now = bundle.clock.now()

    # one expired + one still-valid oauth state (consumed rows are purged too)
    arun(db.insert_oauth_state(oauth_row("a" * 64, expires_after=-1)))
    arun(db.insert_oauth_state(oauth_row("b" * 64, expires_after=300)))
    arun(db.insert_oauth_state(oauth_row("c" * 64, expires_after=600)))
    arun(db.consume_oauth_state("c" * 64, now=now))  # consumed, not yet expired

    db.idempotency[("u1", "PUT /x", "old-key")] = IdempotencyRow(
        owner_id="u1", endpoint="PUT /x", key="old-key", request_hash="h",
        response_status=200, response_body={},
        created_at=START - timedelta(seconds=LIMITS.IDEMPOTENCY_TTL_SECONDS - 60),
        expires_at=START - timedelta(seconds=60),
    )
    db.idempotency[("u1", "PUT /x", "live-key")] = IdempotencyRow(
        owner_id="u1", endpoint="PUT /x", key="live-key", request_hash="h",
        response_status=None, response_body=None,
        created_at=START, expires_at=START + timedelta(days=2),
    )
    db.rate[("rh-1", START - timedelta(seconds=700))] = 4
    db.rate[("rh-2", now)] = 1  # current window: not older than now

    bundle.login("alice")
    sid = bundle.client.cookies.get("__Host-session")
    from lib.crypto import sha256_hex

    active_hash = sha256_hex(sid)

    report = arun(run_cleanup(db, bundle.clock, batch_size=10))

    assert report.oauth_states == 3          # expired 'a' + consumed 'c' + consumed login row
    assert set(db.oauth_states) == {"b" * 64}
    assert report.idempotency_keys == 1
    assert set(db.idempotency) == {("u1", "PUT /x", "live-key")}
    assert report.rate_limits == 1
    assert ("rh-2", now) in db.rate
    assert report.bff_sessions == 0          # alice's session is still fresh
    assert active_hash in db.sessions


def test_cleanup_signout_revoked_session_is_purged():
    bundle = build_bundle()
    csrf = bundle.login("alice")
    from lib.crypto import sha256_hex

    sid_hash = sha256_hex(bundle.client.cookies.get("__Host-session"))
    assert bundle.client.post("/api/auth/signout", headers=bundle.headers(csrf)).status_code == 204
    assert bundle.db.sessions[sid_hash].revoked_at is not None

    report = arun(run_cleanup(bundle.db, bundle.clock, batch_size=10))
    assert report.bff_sessions == 1
    assert sid_hash not in bundle.db.sessions


def test_cleanup_drains_multiple_batches_until_empty():
    bundle = build_bundle()
    for i in range(5):
        arun(bundle.db.insert_oauth_state(oauth_row(f"{i:064x}", expires_after=-1)))
    report = arun(run_cleanup(bundle.db, bundle.clock, batch_size=2))
    assert report.oauth_states == 5
    assert bundle.db.oauth_states == {}


def test_bounded_batches_respects_max_batches_cap():
    bounds = BoundedBatches(batch_size=500, max_batches=3)
    total = bounds.drain(lambda size: size)  # never drains -> cap applies
    assert total == 3 * 500


# ---------------------------------------------------------------------------
# run_cleanup_inactive: 705-day boundary (23 months + 15 days)
# ---------------------------------------------------------------------------


def _seed_profile_activity(bundle, name: str, last_active):
    uid = bundle.sb.create_user(name)
    bundle.sb.profiles[uid] = {
        "id": uid,
        "google_sub": f"google-sub-{name}",
        "email": f"{name}@example.test",
        "display_name": name,
        "status": "active",
        "created_at": START,
        "updated_at": last_active,
        "last_active_at": last_active,
    }
    return uid


def test_inactive_cutoff_is_705_days_and_deletes_across_boundary():
    assert LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS == 705 * 86400
    bundle = build_bundle()
    cutoff = START - timedelta(seconds=LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS)

    stale = _seed_profile_activity(bundle, "stale", cutoff - timedelta(seconds=60))
    edge = _seed_profile_activity(bundle, "edge", cutoff + timedelta(seconds=60))

    gateway = bundle.ctx.gateway
    report = arun(
        run_cleanup_inactive(bundle.db, gateway, bundle.clock)
    )
    assert report.inactive_scanned == 1          # 'edge' is still inside the window
    assert report.inactive_deleted == 1
    assert stale not in bundle.sb.users          # auth user removed
    assert stale not in bundle.sb.profiles       # cascade
    assert edge in bundle.sb.users               # untouched
    assert report.retry_failed == 0


def test_inactive_deletion_revokes_bff_sessions_first():
    bundle = build_bundle()
    bundle.login("dormant")
    session_before = set(bundle.db.sessions)
    assert session_before

    stale_uid = next(iter(bundle.sb.profiles))
    bundle.sb.profiles[stale_uid]["last_active_at"] = START - timedelta(
        seconds=LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS + 1
    )

    report = arun(
        run_cleanup_inactive(bundle.db, bundle.ctx.gateway, bundle.clock)
    )
    assert report.inactive_deleted == 1
    assert bundle.db.sessions == {}              # begin_account_deletion revoked+removed
    assert stale_uid not in bundle.sb.users      # auth user gone -> data cascade


def test_inactive_failure_records_retry_failed_without_abort():
    bundle = build_bundle()
    _seed_profile_activity(
        bundle, "boom",
        START - timedelta(seconds=LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS + 3600),
    )

    gateway = bundle.ctx.gateway

    async def failing_delete(user_id: str) -> None:
        from app.errors import ApiError

        raise ApiError("DEPENDENCY_UNAVAILABLE")

    gateway.admin_delete_user = failing_delete
    report = arun(run_cleanup_inactive(bundle.db, gateway, bundle.clock))
    assert report.inactive_deleted == 0
    assert report.retry_failed == 1              # account stays for retry-deletions
    assert report.inactive_scanned == 1


# ---------------------------------------------------------------------------
# run_retry_deletions: 600 s grace, then retry
# ---------------------------------------------------------------------------


def _mark_deleting(bundle, uid, *, age_seconds: int):
    p = bundle.sb.profiles[uid]
    p["status"] = "deleting"
    p["updated_at"] = START - timedelta(seconds=age_seconds)


def test_retry_deletions_honours_grace_window():
    bundle = build_bundle()
    old = _seed_profile_activity(bundle, "old-deletion", START)
    _mark_deleting(bundle, old, age_seconds=601)

    fresh = _seed_profile_activity(bundle, "fresh-deletion", START)
    _mark_deleting(bundle, fresh, age_seconds=599)

    report = arun(
        run_retry_deletions(bundle.db, bundle.ctx.gateway, bundle.clock)
    )
    assert report.retry_deleted == 1
    assert report.retry_failed == 0
    assert old not in bundle.sb.users        # completed now
    assert old not in bundle.sb.profiles
    assert fresh in bundle.sb.users          # still inside the 600 s grace


def test_retry_deletions_tolerates_already_gone_and_counts_failures():
    bundle = build_bundle()
    ghost = _seed_profile_activity(bundle, "ghost", START)
    bundle.sb.users.pop(ghost, None)  # auth user vanished -> 404 = success
    _mark_deleting(bundle, ghost, age_seconds=700)

    broken = _seed_profile_activity(bundle, "broken", START)
    _mark_deleting(bundle, broken, age_seconds=700)

    gateway = bundle.ctx.gateway
    original = gateway.admin_delete_user

    async def fail_for_broken(user_id: str) -> None:
        if user_id == broken:
            raise ConnectionError("vendor unreachable")
        await original(user_id)

    gateway.admin_delete_user = fail_for_broken
    report = arun(run_retry_deletions(bundle.db, gateway, bundle.clock))
    assert report.retry_deleted == 1           # ghost: 404 accepted as done
    assert report.retry_failed == 1            # broken: retried next run
    assert broken in bundle.sb.profiles
    assert bundle.sb.profiles[broken]["status"] == "deleting"


# ---------------------------------------------------------------------------
# report shape: counters only, never PII
# ---------------------------------------------------------------------------


def test_reports_are_counters_only_and_pii_free():
    bundle = build_bundle()
    _seed_profile_activity(
        bundle, "someone-private",
        START - timedelta(seconds=LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS + 5),
    )
    report = arun(
        run_cleanup_inactive(bundle.db, bundle.ctx.gateway, bundle.clock)
    )
    dumped = json.dumps(report.as_dict(), sort_keys=True)
    assert set(report.as_dict()) == {
        "oauthStatesPurged", "idempotencyKeysPurged", "rateLimitsPurged",
        "bffSessionsPurged", "inactiveAccountsDeleted", "inactiveAccountsScanned",
        "deletionRetriesPerformed", "deletionRetriesFailed",
    }
    for needle in ("someone-private", "example.test", "postgresql://"):
        assert needle not in dumped


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def test_cli_missing_command_exits_2():
    with pytest.raises(SystemExit) as excinfo:
        cli.main([])
    assert excinfo.value.code == 2


def test_cli_config_error_exits_2(monkeypatch, capsys):
    from lib.config import ConfigError

    def boom():
        raise ConfigError("SUPABASE_URL missing")

    monkeypatch.setattr(cli, "load_config", boom)
    assert cli.main(["cleanup"]) == 2
    err = capsys.readouterr().err
    assert "maintenance: configuration error" in err


def test_cli_cleanup_success_prints_counters_json(monkeypatch, capsys):
    bundle = build_bundle()
    fake_report = CleanupReport(oauth_states=2, idempotency_keys=1)

    async def fake_run_cleanup(db, clock, *, batch_size=500):
        assert batch_size == 7
        return fake_report

    monkeypatch.setattr(cli, "load_config", lambda: bundle.config)
    monkeypatch.setattr(cli, "AsyncpgAppPrivateDb", lambda url: bundle.db)
    monkeypatch.setattr(cli, "SupabaseGateway", lambda **kw: bundle.ctx.gateway)
    monkeypatch.setattr(cli, "run_cleanup", fake_run_cleanup)

    assert cli.main(["cleanup", "--batch-size", "7"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["command"] == "cleanup"
    assert out["oauthStatesPurged"] == 2
    assert out["idempotencyKeysPurged"] == 1
    assert set(out) == {"command", *fake_report.as_dict().keys()}


def test_cli_unexpected_failure_exits_2_without_leaking(monkeypatch, capsys):
    bundle = build_bundle()

    async def crash(db, clock, *, batch_size=500):
        raise ConnectionError("connection to postgresql://user:topsecret@db:5432 failed")

    monkeypatch.setattr(cli, "load_config", lambda: bundle.config)
    monkeypatch.setattr(cli, "AsyncpgAppPrivateDb", lambda url: bundle.db)
    monkeypatch.setattr(cli, "SupabaseGateway", lambda **kw: bundle.ctx.gateway)
    monkeypatch.setattr(cli, "run_cleanup", crash)

    assert cli.main(["cleanup"]) == 2
    captured = capsys.readouterr()
    assert "failed: ConnectionError" in captured.err   # class name only
    assert "topsecret" not in captured.err
    assert "topsecret" not in captured.out


# ---------------------------------------------------------------------------
# SA-11 (T-036): DELETE /me starts the vendor removal immediately; a failure
# defers to the scheduled retry-deletions backstop (profile stays 'deleting',
# sessions already revoked). The CLI signals unfinished work with exit 1.
# ---------------------------------------------------------------------------


def test_delete_me_removes_vendor_user_and_cascades(bundle):
    csrf = bundle.login("alice")
    uid = next(iter(bundle.sb.profiles))
    assert uid in bundle.sb.users and bundle.db.sessions

    resp = bundle.client.delete("/api/v1/me", headers=bundle.headers(csrf))
    assert resp.status_code == 202, resp.text
    assert resp.json()["status"] == "deleting"
    # auth user removed NOW (not only by cron) — profiles/data cascade with it
    assert uid not in bundle.sb.users
    assert uid not in bundle.sb.profiles
    assert bundle.db.sessions == {}              # every BFF session revoked
    assert bundle.client.get("/api/v1/me").status_code == 401


def test_delete_me_defers_to_retry_deletions_on_vendor_failure(bundle, monkeypatch):
    from app.errors import ApiError

    csrf = bundle.login("alice")
    uid = next(iter(bundle.sb.profiles))
    gateway = bundle.ctx.gateway
    original = gateway.admin_delete_user

    async def failing_delete(user_id: str) -> None:
        raise ApiError("DEPENDENCY_UNAVAILABLE")

    monkeypatch.setattr(gateway, "admin_delete_user", failing_delete)
    resp = bundle.client.delete("/api/v1/me", headers=bundle.headers(csrf))
    assert resp.status_code == 202, resp.text     # accepted: eventual deletion
    assert uid in bundle.sb.users                 # still queued, not lost
    assert bundle.sb.profiles[uid]["status"] == "deleting"
    assert bundle.db.sessions == {}               # revoked regardless

    # backstop: once past the 600 s grace, the scheduled job finishes the job
    bundle.clock.advance(601)
    monkeypatch.setattr(gateway, "admin_delete_user", original)
    report = arun(run_retry_deletions(bundle.db, gateway, bundle.clock))
    assert report.retry_deleted == 1
    assert report.retry_failed == 0
    assert uid not in bundle.sb.users
    assert uid not in bundle.sb.profiles


def test_cli_retry_deletions_exits_1_when_work_left_behind(monkeypatch, capsys):
    bundle = build_bundle()
    unfinished = CleanupReport(retry_deleted=3, retry_failed=2)

    async def fake_retry(db, gateway, clock):
        return unfinished

    monkeypatch.setattr(cli, "load_config", lambda: bundle.config)
    monkeypatch.setattr(cli, "AsyncpgAppPrivateDb", lambda url: bundle.db)
    monkeypatch.setattr(cli, "SupabaseGateway", lambda **kw: bundle.ctx.gateway)
    monkeypatch.setattr(cli, "run_retry_deletions", fake_retry)

    assert cli.main(["retry-deletions"]) == 1     # scheduler sees the failure
    out = json.loads(capsys.readouterr().out)
    assert out["command"] == "retry-deletions"
    assert out["deletionRetriesFailed"] == 2


def test_cli_retry_deletions_exits_0_when_queue_drained(monkeypatch, capsys):
    bundle = build_bundle()
    drained = CleanupReport(retry_deleted=3, retry_failed=0)

    async def fake_retry(db, gateway, clock):
        return drained

    monkeypatch.setattr(cli, "load_config", lambda: bundle.config)
    monkeypatch.setattr(cli, "AsyncpgAppPrivateDb", lambda url: bundle.db)
    monkeypatch.setattr(cli, "SupabaseGateway", lambda **kw: bundle.ctx.gateway)
    monkeypatch.setattr(cli, "run_retry_deletions", fake_retry)

    assert cli.main(["retry-deletions"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["deletionRetriesFailed"] == 0
