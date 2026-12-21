"""§4.1 error envelope, status mapping and SQLSTATE translation.

Every non-2xx JSON response is exactly::

    {"error": {"code": "...", "message": "<safe generic>", "requestId": "<uuid>"}}

with ``X-Request-ID`` echoing the id. No stack traces, SQL/vendor text, table or
column names, tokens, OAuth codes, emails or PII may ever enter a message
(ARCHITECTURE §4.1/§6.3 A5, TECHNICAL_SPEC §16.10.3.3).

The migration set (``supabase/migrations/20261221120300_rpc_invoker.sql``)
defines the SQLSTATE contract that :data:`SQLSTATE_MAP` translates. Any unmapped
database failure becomes ``500 INTERNAL_ERROR`` — the SQL text is never echoed.
"""

from __future__ import annotations

import re
from typing import Any

# ---------------------------------------------------------------------------
# codes -> HTTP status (§4.1; 422 codes come from §4.4/§4.5 validation rules)
# ---------------------------------------------------------------------------

ERROR_STATUS: dict[str, int] = {
    "AUTH_REQUIRED": 401,
    "REAUTH_REQUIRED": 401,
    "CSRF_FAILED": 403,
    "FORBIDDEN": 403,
    "NOT_FOUND": 404,
    "VALIDATION_FAILED": 400,
    "UNSUPPORTED_MEDIA_TYPE": 415,
    "PAYLOAD_TOO_LARGE": 413,
    "VERSION_CONFLICT": 409,
    "SESSION_LIMIT_REACHED": 409,
    "IDEMPOTENCY_CONFLICT": 409,
    "ACCOUNT_DELETING": 403,
    "RATE_LIMITED": 429,
    "UNSUPPORTED_SCHEMA_VERSION": 422,
    "UNSUPPORTED_VARIANT": 422,
    "INVALID_COMPLETION": 422,
    "DEPENDENCY_UNAVAILABLE": 503,
    "INTERNAL_ERROR": 500,
}

# Safe, generic, static operator-visible messages. Never built from input.
DEFAULT_MESSAGES: dict[str, str] = {
    "AUTH_REQUIRED": "Authentication required.",
    "REAUTH_REQUIRED": "Your session has expired. Please sign in again.",
    "CSRF_FAILED": "Request validation failed.",
    "FORBIDDEN": "Operation not allowed.",
    "NOT_FOUND": "Resource not found.",
    "VALIDATION_FAILED": "Request validation failed.",
    "UNSUPPORTED_MEDIA_TYPE": "Unsupported media type.",
    "PAYLOAD_TOO_LARGE": "Request body too large.",
    "VERSION_CONFLICT": "The record was modified elsewhere.",
    "SESSION_LIMIT_REACHED": "Session limit reached.",
    "IDEMPOTENCY_CONFLICT": "Request identifier already used.",
    "ACCOUNT_DELETING": "This account is being deleted.",
    "RATE_LIMITED": "Too many requests.",
    "UNSUPPORTED_SCHEMA_VERSION": "Unsupported schema version.",
    "UNSUPPORTED_VARIANT": "Unsupported game variant.",
    "INVALID_COMPLETION": "Completion could not be verified.",
    "DEPENDENCY_UNAVAILABLE": "Service temporarily unavailable.",
    "INTERNAL_ERROR": "Internal error.",
}

# Machine tokens only (e.g. "ARGS", "MATRIX", "CLUES", "currentVersion").
_DETAIL_RE = re.compile(r"^[A-Za-z0-9_.:\-]{1,128}$")

# SQLSTATE contract from the SECURITY INVOKER RPCs -> (code, status).
SQLSTATE_MAP: dict[str, str] = {
    "42501": "AUTH_REQUIRED",
    "45001": "SESSION_LIMIT_REACHED",
    "45002": "VERSION_CONFLICT",
    "45003": "VALIDATION_FAILED",
    "45004": "NOT_FOUND",
    "45005": "IDEMPOTENCY_CONFLICT",
    "45006": "UNSUPPORTED_SCHEMA_VERSION",
    "45007": "PAYLOAD_TOO_LARGE",
    "45008": "UNSUPPORTED_VARIANT",
}


class ApiError(Exception):
    """Raise to produce the §4.1 error envelope. ``detail`` must be a machine token."""

    def __init__(
        self,
        code: str,
        *,
        message: str | None = None,
        detail: str | None = None,
        retry_after: int | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        if code not in ERROR_STATUS:
            # Never invent an unmapped status: unknown codes are internal errors.
            code = "INTERNAL_ERROR"
        super().__init__(code)
        self.code = code
        self.status = ERROR_STATUS[code]
        self.message = message or DEFAULT_MESSAGES[code]
        self.detail = detail if (detail is not None and _DETAIL_RE.match(detail)) else None
        self.retry_after = retry_after
        self.extra = dict(extra or {})

    def to_body(self, request_id: str) -> dict[str, Any]:
        error: dict[str, Any] = {
            "code": self.code,
            "message": self.message,
            "requestId": request_id,
        }
        if self.detail:
            error["detail"] = self.detail
        for key, value in self.extra.items():
            if isinstance(key, str) and _DETAIL_RE.match(key) and isinstance(
                value, (str, int, float, bool)
            ):
                error[key] = value
        return {"error": error}


def api_error_from_sqlstate(
    sqlstate: str | None, detail: Any, *, fallback_message: str | None = None
) -> ApiError:
    """Map a PostgREST/RPC database error to the envelope (never echoes SQL text)."""
    code = SQLSTATE_MAP.get(str(sqlstate or ""))
    if code is None:
        return ApiError("INTERNAL_ERROR", message=fallback_message)
    safe_detail = detail if isinstance(detail, str) and _DETAIL_RE.match(detail) else None
    extra: dict[str, Any] = {}
    if code == "VERSION_CONFLICT":
        extra = parse_version_conflict_detail(detail)
    return ApiError(code, detail=safe_detail, extra=extra)


def parse_version_conflict_detail(detail: Any) -> dict[str, Any]:
    """Extract ONLY ``currentVersion``/``updatedAt`` from the RPC's JSON detail.

    The RPC emits ``{"currentVersion":7,"updatedAt":"...Z"}`` for 45002. Any
    other shape yields no extra fields (fail-safe: we never echo the raw value).
    """
    import json

    if not isinstance(detail, str):
        return {}
    try:
        parsed = json.loads(detail)
    except (ValueError, TypeError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    out: dict[str, Any] = {}
    version = parsed.get("currentVersion")
    if isinstance(version, int) and not isinstance(version, bool) and version >= 0:
        out["currentVersion"] = version
    updated = parsed.get("updatedAt")
    if isinstance(updated, str) and _ISO_TS_RE.match(updated):
        out["updatedAt"] = updated
    return out


_ISO_TS_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$")


def is_safe_detail(value: Any) -> bool:
    return isinstance(value, str) and bool(_DETAIL_RE.match(value))
