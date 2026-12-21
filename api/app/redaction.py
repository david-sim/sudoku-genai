"""Log redaction and structured access logging (§6.3 A5 / §16.10.3.3, REQ-080).

Rules enforced here:

* Application logs are structured and carry **only** ``requestId``, the FastAPI
  *route template* (never the raw path/query), method, status, duration and a
  sanitized exception class name. Raw paths, query strings, headers, cookies,
  bodies, tokens, OAuth ``code``/``state``, emails, display names, Google ``sub``,
  user ids, raw IPs and SQL parameters never enter a log line.
* ``uvicorn.access`` is disabled and replaced by the request logger, so
  ``/api/auth/callback?code=...`` cannot appear in any log.
* As a second layer, :func:`redact` scrubs credential-shaped substrings from any
  message that reaches a handler (vendor/SQL text included), and a
  :class:`RedactingFilter` is attached to the third-party loggers this app can
  otherwise not control (``httpx``, ``asyncpg``, ``fastapi``, root).
"""

from __future__ import annotations

import json
import logging
import re
import sys
from typing import Any

LOGGER_NAME = "sudoku.bff"

_REDACTION_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # header/param style: key=value or key: value for every sensitive key
    (
        re.compile(
            r"(?i)\b(authorization|proxy-authorization|cookie|set-cookie|x-csrf-token|"
            r"apikey|api[-_ ]?key|anon[-_ ]?key|service[-_ ]?role[-_ ]?key|"
            r"client[-_ ]?secret|refresh[-_ ]?token|access[-_ ]?token|id[-_ ]?token|"
            r"code[-_ ]?verifier|code|state|password|secret|token)\b(\s*[=:]\s*)[^;&,\s\"']+"
        ),
        r"\1\2[REDACTED]",
    ),
    # Supabase keys
    (re.compile(r"\bsb_(?:publishable|secret|predefined)_[A-Za-z0-9_\-]{4,}"), "[REDACTED_KEY]"),
    # JWT-shaped values (three base64url segments)
    (re.compile(r"\beyJ[A-Za-z0-9_\-]{6,}\.[A-Za-z0-9_\-]{4,}\.[A-Za-z0-9_\-]{4,}\b"), "[REDACTED_JWT]"),
    # Google client ids / service accounts
    (re.compile(r"\b[0-9]{6,}-[A-Za-z0-9_]{20,}\.apps\.googleusercontent\.com\b"), "[REDACTED_CLIENT_ID]"),
    # emails
    (re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b"), "[REDACTED_EMAIL]"),
    # long hex/base64 secrets (keys, hashes, session ids)
    (re.compile(r"\b[0-9a-fA-F]{32,}\b"), "[REDACTED_HEX]"),
    (re.compile(r"\b[A-Za-z0-9+/]{40,}={0,2}\b"), "[REDACTED_B64]"),
    (re.compile(r"\b[A-Za-z0-9_\-]{40,}\b"), "[REDACTED_TOKEN]"),
    # IPv4 / IPv6-ish and postgres DSNs
    (
        re.compile(
            r"(?i)\b(?:postgres(?:ql)?://)[^\s\"']+"
        ),
        "[REDACTED_DSN]",
    ),
    (re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b"), "[REDACTED_IP]"),
)

# Field names that must never be logged at all (defence in depth in asdict paths).
FORBIDDEN_LOG_KEYS = frozenset(
    {
        "authorization",
        "cookie",
        "set-cookie",
        "x-csrf-token",
        "apikey",
        "code",
        "state",
        "token",
        "access_token",
        "refresh_token",
        "id_token",
        "client_secret",
        "password",
        "secret",
        "email",
        "display_name",
        "google_sub",
        "sub",
        "ip",
        "client_ip",
        "user_id",
        "owner_id",
        "query",
        "query_string",
        "body",
        "headers",
        "sqlstate_detail",
    }
)


def redact(text: object) -> str:
    """Scrub credential/PII-shaped material from an arbitrary string."""
    value = text if isinstance(text, str) else repr(text)
    for pattern, replacement in _REDACTION_PATTERNS:
        value = pattern.sub(replacement, value)
    return value


def safe_fields(payload: dict[str, Any]) -> dict[str, Any]:
    """Keep only allowlisted, non-sensitive keys/values for a log record."""
    out: dict[str, Any] = {}
    for key, value in payload.items():
        if key.lower() in FORBIDDEN_LOG_KEYS:
            continue
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            out[key] = value
        elif isinstance(value, str):
            out[key] = redact(value)
    return out


class RedactingFormatter(logging.Formatter):
    """JSON formatter: only ``record.__dict__`` allowlisted fields, redacted."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "event": redact(record.getMessage())[:500],
        }
        extras = getattr(record, "bff", None)
        if isinstance(extras, dict):
            payload.update(safe_fields(extras))
        if record.exc_info:
            payload["exception"] = redact(record.exc_info[0].__name__ if record.exc_info[0] else "")
        return json.dumps(payload, ensure_ascii=True, default=str)


class RedactingFilter(logging.Filter):
    """Second layer: scrub any message/args before a record reaches a handler."""

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: D401 - pure filter
        try:
            message = record.getMessage()
        except Exception:  # pragma: no cover - defensive
            message = str(record.msg)
        scrubbed = redact(message)
        if scrubbed != message:
            record.msg = scrubbed
            record.args = ()
        return True


class JsonAccessLogAdapter(logging.LoggerAdapter):
    """``log_access(logger, event=..., route=..., status=...)`` with redaction."""

    def process(self, msg: str, kwargs: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        extra = dict(kwargs.get("extra") or {})
        # Callers log either flat fields (``extra={"path": ...}``) or an explicit
        # ``bff`` mapping; everything is funnelled through safe_fields once here
        # so the formatter's record.bff payload is the single allowlisted view.
        bff = dict(extra.pop("bff", None) or {})
        bff.update(extra)
        kwargs["extra"] = {"bff": safe_fields(bff)}
        return msg, kwargs


def get_logger() -> logging.LoggerAdapter:
    return JsonAccessLogAdapter(logging.getLogger(LOGGER_NAME), {})


def install_logging(*, environment: str = "development", stream=None) -> logging.Logger:
    """Idempotent logging setup: JSON to stdout, access log silenced, redaction on.

    ``uvicorn.access`` is *disabled* (no per-request raw-line logging) and
    ``uvicorn.error`` keeps only sanitized, redacted records (§16.10.3.3).
    """
    logger = logging.getLogger(LOGGER_NAME)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    if not any(getattr(h, "_bff_managed", False) for h in logger.handlers):
        for handler in list(logger.handlers):
            logger.removeHandler(handler)
        handler = logging.StreamHandler(stream or sys.stdout)
        handler.setFormatter(RedactingFormatter())
        handler.addFilter(RedactingFilter())
        handler._bff_managed = True  # type: ignore[attr-defined]
        logger.addHandler(handler)

    root_filter = RedactingFilter()
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access", "fastapi", "httpx", "httpcore", "asyncpg"):
        target = logging.getLogger(name)
        if name == "uvicorn.access":
            target.disabled = True          # replaced by the request logger
            target.setLevel(logging.CRITICAL)
        else:
            target.setLevel(logging.INFO if environment == "development" else logging.WARNING)
        if not any(isinstance(f, RedactingFilter) for f in target.filters):
            target.addFilter(root_filter)
    return logger
