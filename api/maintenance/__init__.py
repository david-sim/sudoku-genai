"""Retention/maintenance CLI (REQ-081/082/083; ARCHITECTURE §6.5).

Subcommands
-----------
cleanup            purge expired oauth_states / idempotency_keys / stale
                   rate_limits / expired bff_sessions (bounded batches)
cleanup-inactive   delete accounts inactive for >= 23 months 15 days
                   (guaranteed <= 24 months): revoke sessions, delete auth user
retry-deletions    retry auth-user deletions for 'deleting' profiles
                   (primary deletion immediate; purge SLA <= 30 days)

All output is counters only — no user ids, emails or PII.
"""

from .runner import BoundedBatches, run_cleanup, run_cleanup_inactive, run_retry_deletions

__all__ = [
    "BoundedBatches",
    "run_cleanup",
    "run_cleanup_inactive",
    "run_retry_deletions",
]
