"""`/api/v1/*` — owner-scoped game data over RLS/INVOKER RPCs.

Owner is derived ONLY from the server-side session (never body/query/header).
Completion is verified server-side (rules engine + bounded unique-solution
solver) BEFORE the RPC is called; invalid grids are never recorded (REQ-056).
"""

from __future__ import annotations

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, Response

from rules.verification import verify_completion
from .deps import authenticate, ctx_of, guard_mutation, validate_session_id
from .errors import ApiError
from .idempotency import request_fingerprint, validate_key
from .security import resolve_client_ip  # noqa: F401  (kept for header helpers)
from .supabase import _row_to_session
from .validation import (
    CompleteBody,
    PutSessionBody,
    check_payload_size,
    parse_json_body,
    session_payload,
)

router = APIRouter(prefix="/api/v1")

MAX_LIST = 120


def _body(request: Request) -> bytes:
    return getattr(request.state, "body", b"") or b""


def _iso(value) -> str:
    if value is None:
        return ""
    if hasattr(value, "isoformat"):
        text = value.isoformat()
        if text.endswith("+00:00"):
            text = text[:-6] + "Z"
        return text
    return str(value)


async def _authed(request: Request, *, write: bool = False):
    ctx = ctx_of(request)
    try:
        ac = await authenticate(request, rate_class="write" if write else "read")
    except ApiError as exc:
        if exc.status in (401, 403):
            request.state.expire_session = True
        raise
    if write:
        guard_mutation(request, ctx, ac)
    return ctx, ac


# ---------------------------------------------------------------------------
@router.get("/me")
async def get_me(request: Request) -> JSONResponse:
    ctx, ac = await _authed(request, write=False)
    profile = await ctx.plane.profile(ac.access_token)
    if profile is None:
        request.state.expire_session = True
        raise ApiError("REAUTH_REQUIRED")
    return JSONResponse(
        {
            "user": {
                "email": profile.get("email"),
                "name": profile.get("display_name"),
                "createdAt": _iso(profile.get("created_at")),
            }
        }
    )


@router.delete("/me", status_code=202)
async def delete_me(request: Request) -> JSONResponse:
    ctx, ac = await _authed(request, write=True)
    await ctx.db.begin_account_deletion(ac.user_id)  # revokes every BFF session
    response = JSONResponse(
        {
            "status": "deleting",
            "confirmation": "Account and all game data are queued for permanent deletion.",
        },
        status_code=202,
    )
    from .session import SessionService

    SessionService.clear(response)
    return response


@router.get("/sessions")
async def list_sessions(
    request: Request,
    status: str = Query(default="active"),
    limit: str = Query(default="50"),
    cursor: str = Query(default=""),
) -> JSONResponse:
    ctx, ac = await _authed(request, write=False)
    if status not in ("active", "completed"):
        raise ApiError("VALIDATION_FAILED", detail="STATUS")
    try:
        page_size = int(limit)
    except ValueError:
        raise ApiError("VALIDATION_FAILED", detail="LIMIT") from None
    if not 1 <= page_size <= MAX_LIST:
        raise ApiError("VALIDATION_FAILED", detail="LIMIT")
    offset = 0
    if cursor:
        import base64

        try:
            offset = int(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
        except (ValueError, TypeError):
            raise ApiError("VALIDATION_FAILED", detail="CURSOR") from None
        if offset < 0:
            raise ApiError("VALIDATION_FAILED", detail="CURSOR")

    if status == "active":
        rows = await ctx.plane.list_active(ac.access_token, offset + page_size + 1)
        items = [
            {
                "sessionId": str(r["session_id"]),
                "size": r["size"],
                "difficulty": r.get("difficulty"),
                "status": "active",
                "elapsedMs": r.get("elapsed_ms", 0),
                "updatedAt": _iso(r.get("updated_at")),
                "isComplete": False,
            }
            for r in rows
        ]
    else:
        rows = await ctx.plane.list_completed(ac.access_token, offset + page_size + 1)
        items = [
            {
                "sessionId": str(r["session_id"]),
                "size": r["size"],
                "difficulty": r.get("difficulty"),
                "status": "completed",
                "elapsedMs": r.get("elapsed_ms", 0),
                "updatedAt": _iso(r.get("completed_at")),
                "isComplete": True,
            }
            for r in rows
        ]

    page = items[offset : offset + page_size]
    body: dict = {"items": page}
    if len(items) > offset + page_size:
        import base64

        body["nextCursor"] = base64.urlsafe_b64encode(
            str(offset + page_size).encode("ascii")
        ).decode("ascii").rstrip("=")
    return JSONResponse(body)


@router.get("/sessions/{session_id}")
async def get_session(request: Request, session_id: str) -> JSONResponse:
    ctx, ac = await _authed(request, write=False)
    sid = validate_session_id(session_id)
    row = await ctx.plane.get_active(ac.access_token, sid)
    if row is not None:
        return JSONResponse(
            {
                "session": _row_to_session(row),
                "version": row["version"],
                "updatedAt": _iso(row.get("updated_at")),
                "schemaVersion": row.get("schema_version"),
            }
        )
    done = await ctx.plane.get_completed(ac.access_token, sid)
    if done is None:
        raise ApiError("NOT_FOUND")  # missing or non-owned (non-disclosing)
    return JSONResponse(
        {
            "session": {
                "sessionId": str(done["session_id"]),
                "gameId": str(done["game_id"]),
                "size": done["size"],
                "difficulty": done.get("difficulty"),
                "variant": done.get("variant", "classic"),
                "variantVersion": done.get("variant_version", 1),
                "elapsedMs": done.get("elapsed_ms", 0),
                "mistakes": done.get("mistakes", 0),
                "hintsUsed": done.get("hints_used", 0),
                "status": "completed",
                "completedAt": _iso(done.get("completed_at")),
            },
            "version": None,
            "updatedAt": _iso(done.get("completed_at")),
            "schemaVersion": None,
        }
    )


@router.put("/sessions/{session_id}")
async def put_session(request: Request, session_id: str) -> JSONResponse:
    ctx, ac = await _authed(request, write=True)
    sid = validate_session_id(session_id)
    idem = validate_key(request.headers.get("idempotency-key"))

    body = parse_json_body(_body(request), PutSessionBody)
    if body.session.sessionId != sid:
        raise ApiError("VALIDATION_FAILED", detail="SESSION_ID")
    payload = session_payload(body.session)
    check_payload_size(payload)

    fingerprint = request_fingerprint(
        {"sid": sid, "v": body.expectedVersion, "p": payload}
    )
    endpoint = f"PUT /api/v1/sessions/{sid}"
    replay = await ctx.idempotency.acquire(ac.user_id, endpoint, idem, fingerprint)
    if replay is not None:
        return JSONResponse(replay.body, status_code=replay.status)

    try:
        result = await ctx.plane.put_session(
            ac.access_token, sid, body.expectedVersion, payload, idem
        )
    except ApiError:
        await ctx.idempotency.release(ac.user_id, endpoint, idem)
        raise
    status = 201 if body.expectedVersion == 0 else 200
    out = {
        "sessionId": str(result.get("sessionId", sid)),
        "version": result.get("version"),
        "updatedAt": result.get("updatedAt"),
    }
    await ctx.idempotency.complete(ac.user_id, endpoint, idem, status, out)
    return JSONResponse(out, status_code=status)


@router.post("/sessions/{session_id}/complete")
async def complete_session(request: Request, session_id: str) -> JSONResponse:
    ctx, ac = await _authed(request, write=True)
    sid = validate_session_id(session_id)
    idem = validate_key(request.headers.get("idempotency-key"))
    body = parse_json_body(_body(request), CompleteBody)

    endpoint = f"POST /api/v1/sessions/{sid}/complete"
    fingerprint = request_fingerprint({"sid": sid, "b": body.model_dump()})
    replay = await ctx.idempotency.acquire(ac.user_id, endpoint, idem, fingerprint)
    if replay is not None:
        return JSONResponse(replay.body, status_code=replay.status)

    row = await ctx.plane.get_active(ac.access_token, sid)
    if row is not None:
        # never trust the client claim: verify the STORED grid against the
        # stored puzzle, including bounded unique-solution proof (§4.5)
        outcome = verify_completion(
            row.get("puzzle"),
            row.get("grid"),
            int(row.get("size", 9)),
            variant=str(row.get("variant", "classic")),
            variant_version=int(row.get("variant_version", 1)),
        )
        if not outcome.accepted:
            await ctx.idempotency.release(ac.user_id, endpoint, idem)
            if outcome.http_status == 503:
                raise ApiError("DEPENDENCY_UNAVAILABLE")
            detail = (outcome.code or "grid").upper()
            raise ApiError(outcome.error_code, detail=detail)
    elif await ctx.plane.get_completed(ac.access_token, sid) is None:
        await ctx.idempotency.release(ac.user_id, endpoint, idem)
        raise ApiError("NOT_FOUND")

    try:
        result = await ctx.plane.complete_session(
            ac.access_token,
            sid,
            body.expectedVersion,
            body.elapsedMs if body.elapsedMs is not None else int(row.get("elapsed_ms", 0) if row else 0),
            body.mistakes if body.mistakes is not None else int(row.get("mistakes", 0) if row else 0),
            body.hintsUsed if body.hintsUsed is not None else int(row.get("hints_used", 0) if row else 0),
            idem,
        )
    except ApiError:
        await ctx.idempotency.release(ac.user_id, endpoint, idem)
        raise
    out = {
        "gameId": str(result.get("gameId")),
        "completedAt": result.get("completedAt"),
        "progress": result.get("progress"),
    }
    await ctx.idempotency.complete(ac.user_id, endpoint, idem, 200, out)
    return JSONResponse(out, status_code=200)


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(request: Request, session_id: str) -> Response:
    ctx, ac = await _authed(request, write=True)
    sid = validate_session_id(session_id)
    kind = "active"
    if await ctx.plane.get_active(ac.access_token, sid) is None:
        if await ctx.plane.get_completed(ac.access_token, sid) is None:
            raise ApiError("NOT_FOUND")
        kind = "completed"
    await ctx.plane.delete_session(ac.access_token, sid, kind)
    return Response(status_code=204)


@router.get("/progress")
async def get_progress(request: Request) -> JSONResponse:
    ctx, ac = await _authed(request, write=False)
    row = await ctx.plane.progress(ac.access_token)
    if row is None:
        return JSONResponse(
            {
                "gamesStarted": 0,
                "gamesCompleted": 0,
                "completionPercent": 0,
                "bestBySizeDifficulty": {},
                "averageBySizeDifficulty": {},
                "currentStreak": 0,
                "mistakes": 0,
                "hintsUsed": 0,
                "updatedAt": None,
            }
        )
    started = int(row.get("games_started") or 0)
    completed = int(row.get("games_completed") or 0)
    percent = min(100, round(completed * 100 / started)) if started else 0
    return JSONResponse(
        {
            "gamesStarted": started,
            "gamesCompleted": completed,
            "completionPercent": percent,
            "bestBySizeDifficulty": row.get("best_by_size_difficulty") or {},
            "averageBySizeDifficulty": row.get("average_by_size_difficulty") or {},
            "currentStreak": int(row.get("current_streak") or 0),
            "mistakes": int(row.get("mistakes") or 0),
            "hintsUsed": int(row.get("hints_used") or 0),
            "updatedAt": _iso(row.get("updated_at")),
        }
    )
