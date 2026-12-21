"""Maintenance job implementations (deterministic, bounded, non-PII output)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any, Optional

from lib.config import LIMITS, Config
from app.db import AppPrivateDb
from app.session import SystemClock
from app.supabase import SupabaseGateway

DEFAULT_BATCH_SIZE = 500


@dataclass
class BoundedBatches:
    """Loops until a purge reports < batch_size (queue drained) or the cap."""

    batch_size: int = DEFAULT_BATCH_SIZE
    max_batches: int = 200

    def drain(self, step) -> int:
        total = 0
        for _ in range(self.max_batches):
            affected = step(self.batch_size)
            total += affected
            if affected < self.batch_size:
                break
        return total


@dataclass
class CleanupReport:
    oauth_states: int = 0
    idempotency_keys: int = 0
    rate_limits: int = 0
    bff_sessions: int = 0
    inactive_deleted: int = 0
    inactive_scanned: int = 0
    retry_deleted: int = 0
    retry_failed: int = 0
    counters: dict[str, int] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "oauthStatesPurged": self.oauth_states,
            "idempotencyKeysPurged": self.idempotency_keys,
            "rateLimitsPurged": self.rate_limits,
            "bffSessionsPurged": self.bff_sessions,
            "inactiveAccountsDeleted": self.inactive_deleted,
            "inactiveAccountsScanned": self.inactive_scanned,
            "deletionRetriesPerformed": self.retry_deleted,
            "deletionRetriesFailed": self.retry_failed,
        }


async def run_cleanup(
    db: AppPrivateDb, clock: SystemClock, *, batch_size: int = DEFAULT_BATCH_SIZE
) -> CleanupReport:
    """Purge expired housekeeping rows (30-day SLA is trivially met by runs)."""
    now = clock.now()
    bounds = BoundedBatches(batch_size=batch_size)
    report = CleanupReport()
    report.oauth_states = await _drain(
        bounds, lambda size: db.purge_expired_oauth_states(now=now, batch_size=size)
    )
    report.idempotency_keys = await _drain(
        bounds, lambda size: db.purge_expired_idempotency_keys(now=now, batch_size=size)
    )
    report.rate_limits = await _drain(
        bounds, lambda size: db.purge_stale_rate_limits(now=now, batch_size=size)
    )
    report.bff_sessions = await _drain(
        bounds, lambda size: db.purge_expired_bff_sessions(now=now, batch_size=size)
    )
    return report


async def run_cleanup_inactive(
    db: AppPrivateDb,
    gateway: SupabaseGateway,
    clock: SystemClock,
    *,
    config: Optional[Config] = None,
    max_accounts: int = 200,
) -> CleanupReport:
    """24-month inactivity deletion (REQ-081).

    Cutoff = now - (705 days) = 23 months + 15 days: cleanup STARTS 15 days
    before the 24-month guarantee, giving an operational buffer.
    """
    now = clock.now()
    cutoff = now - timedelta(seconds=LIMITS.ACCOUNT_INACTIVITY_PURGE_SECONDS)
    report = CleanupReport()
    rows = await gateway.admin_select(
        "profiles",
        columns="id,status,last_active_at",
        filters={"status": "eq.active", "last_active_at": f"lt.{cutoff.isoformat()}"},
        limit=max_accounts,
    )
    for row in rows:
        user_id = str(row["id"])
        report.inactive_scanned += 1
        try:
            await db.begin_account_deletion(user_id)  # revoke + mark 'deleting'
            await gateway.admin_delete_user(user_id)   # cascades all game data
            report.inactive_deleted += 1
        except Exception:
            report.retry_failed += 1
    return report


async def run_retry_deletions(
    db: AppPrivateDb,
    gateway: SupabaseGateway,
    clock: SystemClock,
    *,
    max_accounts: int = 200,
    grace_seconds: int = 600,
) -> CleanupReport:
    """Retry 'deleting' profiles whose auth-user removal did not complete."""
    now = clock.now()
    cutoff = now - timedelta(seconds=grace_seconds)
    report = CleanupReport()
    rows = await gateway.admin_select(
        "profiles",
        columns="id,status,updated_at",
        filters={"status": "eq.deleting", "updated_at": f"lt.{cutoff.isoformat()}"},
        limit=max_accounts,
    )
    for row in rows:
        user_id = str(row["id"])
        try:
            await db.begin_account_deletion(user_id)  # idempotent re-revoke
            await gateway.admin_delete_user(user_id)
            report.retry_deleted += 1
        except Exception:
            report.retry_failed += 1
    return report


async def _drain(bounds: BoundedBatches, step) -> int:
    total = 0
    for _ in range(bounds.max_batches):
        affected = await step(bounds.batch_size)
        total += affected
        if affected < bounds.batch_size:
            break
    return total
