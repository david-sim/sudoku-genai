"""`python -m maintenance <command>` entrypoint (Render scheduled job / manual).

Exit codes: 0 success (report printed), 2 configuration/dependency failure —
the printed line is always counters only, never PII or connection details.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from typing import Optional

from lib.config import ConfigError, load_config
from app.db import AsyncpgAppPrivateDb
from app.session import SystemClock
from app.supabase import SupabaseGateway
from .runner import run_cleanup, run_cleanup_inactive, run_retry_deletions


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="maintenance", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    cleanup = sub.add_parser("cleanup", help="purge expired housekeeping rows")
    cleanup.add_argument("--batch-size", type=int, default=500)
    sub.add_parser("cleanup-inactive", help="delete 24-month inactive accounts")
    sub.add_parser("retry-deletions", help="retry pending account deletions")
    return parser


def main(argv: Optional[list] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return asyncio.run(_run(args))
    except ConfigError as exc:
        print(f"maintenance: configuration error: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # noqa: BLE001 - top-level CLI boundary
        print(f"maintenance: failed: {type(exc).__name__}", file=sys.stderr)
        return 2


async def _run(args) -> int:
    from app.redaction import install_logging

    install_logging()
    config = load_config()
    db = AsyncpgAppPrivateDb(config.bff_database_url)
    gateway = SupabaseGateway(
        url=config.supabase_url,
        anon_key=config.supabase_anon_key,
        service_key=config.supabase_service_role_key,
    )
    clock = SystemClock()
    try:
        if args.command == "cleanup":
            report = await run_cleanup(db, clock, batch_size=args.batch_size)
        elif args.command == "cleanup-inactive":
            report = await run_cleanup_inactive(db, gateway, clock)
        elif args.command == "retry-deletions":
            report = await run_retry_deletions(db, gateway, clock)
        else:  # pragma: no cover - argparse enforces the three commands
            raise SystemExit(2)
    finally:
        await gateway.aclose()
        await db.close()
    print(json.dumps({"command": args.command, **report.as_dict()}, sort_keys=True))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
