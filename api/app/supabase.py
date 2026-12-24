"""Supabase connectivity: Auth (PKCE) gateway, PostgREST data plane, JWKS.

Three outbound paths (ARCHITECTURE §4.2, Option C):

1. **PostgREST with the user's access JWT** — every `/api/v1` data call. Owner
   is `auth.uid()` via RLS/SECURITY INVOKER RPCs; the BFF never sends a user id
   for data-plane scoping.
2. **Auth endpoints** (`/auth/v1/token|user|logout`) for code exchange, refresh
   and sign-out, using the publishable/anon key header only.
3. **Admin API (service-role key)** for user deletion and profile-row creation;
   narrow use only, key never leaves the process or appears in logs.

All vendor specifics are centralized here so T-027 live-vendor verification can
audit exactly one place. No wildcard CORS anywhere (same-origin design).
"""

from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass
from typing import Any, Mapping, Optional
from urllib.parse import urlencode

import httpx

from .errors import ApiError, api_error_from_sqlstate
from .session import OAuthExchangeFailed, RefreshRejected, Tokens


# ---------------------------------------------------------------------------
# PKCE + authorize URL (§5.2 / §16.10.3.1)
# ---------------------------------------------------------------------------
def pkce_challenge(code_verifier: str) -> str:
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def build_authorize_url(
    *,
    supabase_url: str,
    app_origin: str,
    state: str,
    code_challenge: str,
) -> str:
    """Supabase Auth authorize URL for the single enabled provider (Google).

    NOTE (T-027, corrected by T-062): verified against live GoTrue source and
    behaviour, ``state`` is a reserved OAuth param that GoTrue controls:
    ExternalProviderRedirect strips ours, issues its own flow-state UUID to the
    provider, and the PKCE callback redirects back to ``redirect_to`` with only
    ``?code=...`` appended — our ``state`` never comes back as a top-level
    param. So the CSRF state is embedded in ``redirect_to`` instead: GoTrue
    round-trips that URL verbatim (appending ``code`` after our existing
    query), which is what actually returns ``state`` to the callback. The
    security model is unchanged: the callback still binds the returned state to
    the ``__Host-oauth-state`` cookie and to the PKCE verifier. The
    publishable key is deliberately NOT placed in a browser-navigated URL.
    """
    # ``state`` is an opaque URL-safe value (see new_opaque_value), safe to
    # inline here; urlencode escapes the whole redirect_to.
    redirect_to = f"{app_origin.rstrip('/')}/api/auth/callback?state={state}"
    query = urlencode(
        {
            "provider": "google",
            "redirect_to": redirect_to,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
    )
    return f"{supabase_url.rstrip('/')}/auth/v1/authorize?{query}"


# ---------------------------------------------------------------------------
# Gateway
# ---------------------------------------------------------------------------
class SupabaseGateway:
    def __init__(
        self,
        *,
        url: str,
        anon_key: str,
        service_key: str,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        timeout: float = 10.0,
    ) -> None:
        self._url = url.rstrip("/")
        self._anon = anon_key
        self._service = service_key
        self._client = httpx.AsyncClient(
            base_url=self._url,
            transport=transport,
            timeout=timeout,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    # -- Auth ---------------------------------------------------------------
    async def exchange_code(self, code: str, code_verifier: str) -> Tokens:
        resp = await self._post_or_fail(
            "/auth/v1/token",
            params={"grant_type": "pkce"},
            json={"auth_code": code, "code_verifier": code_verifier},
            headers=self._anon_headers(),
            failure=OAuthExchangeFailed("code_exchange"),
        )
        return self._tokens(resp)

    async def refresh(self, refresh_token: str) -> Tokens:
        resp = await self._post_or_fail(
            "/auth/v1/token",
            params={"grant_type": "refresh_token"},
            json={"refresh_token": refresh_token},
            headers=self._anon_headers(),
            failure=None,
        )
        if resp.status_code in (400, 401):
            raise RefreshRejected()
        return self._tokens(resp)

    async def fetch_user(self, access_token: str) -> dict:
        try:
            resp = await self._client.get(
                "/auth/v1/user", headers=self._user_headers(access_token)
            )
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400:
            raise OAuthExchangeFailed("user_lookup")
        return self._json(resp) or {}

    async def logout(self, access_token: str) -> bool:
        try:
            resp = await self._client.post(
                "/auth/v1/logout", headers=self._user_headers(access_token)
            )
        except httpx.HTTPError:
            return False
        return resp.status_code < 400

    async def admin_delete_user(self, user_id: str) -> None:
        try:
            resp = await self._client.delete(
                f"/auth/v1/admin/users/{user_id}", headers=self._service_headers()
            )
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400 and resp.status_code != 404:
            raise ApiError("DEPENDENCY_UNAVAILABLE")

    async def admin_select(
        self, table: str, *, columns: str, filters: dict, limit: int
    ) -> list[dict]:
        """Service-role read for maintenance only (never for user data paths)."""
        params: dict[str, str] = {"select": columns, **filters}
        try:
            resp = await self._client.get(
                f"/rest/v1/{table}",
                params=params,
                headers={**self._service_headers(), "Range": f"0-{limit - 1}"},
            )
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400:
            raise self._rest_error(resp)
        body = self._json(resp)
        return body if isinstance(body, list) else []

    async def fetch_jwks(self) -> list[dict]:
        try:
            resp = await self._client.get("/auth/v1/.well-known/jwks.json")
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400:
            raise ApiError("DEPENDENCY_UNAVAILABLE")
        body = self._json(resp) or {}
        keys = body.get("keys")
        return keys if isinstance(keys, list) else []

    # -- PostgREST data plane (user JWT / RLS) -------------------------------
    async def rpc(self, name: str, params: Mapping[str, Any], bearer: str) -> Any:
        try:
            resp = await self._client.post(
                f"/rest/v1/rpc/{name}",
                json=dict(params),
                headers=self._user_headers(bearer),
            )
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400:
            raise self._rest_error(resp)
        return self._json(resp)

    async def select(
        self,
        table: str,
        *,
        columns: str,
        filters: Mapping[str, str],
        bearer: str,
        order: Optional[str] = None,
        limit: Optional[int] = None,
    ) -> list[dict]:
        params: dict[str, str] = {"select": columns, **filters}
        if order:
            params["order"] = order
        headers = self._user_headers(bearer)
        if limit is not None:
            headers = {**headers, "Range": f"0-{limit - 1}"}
        try:
            resp = await self._client.get(f"/rest/v1/{table}", params=params, headers=headers)
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400:
            raise self._rest_error(resp)
        body = self._json(resp)
        return body if isinstance(body, list) else []

    async def upsert_profile(self, user_id: str, google_sub: str, email: Optional[str]) -> None:
        """Ensure the identity profile row exists (service-role; narrow use).

        ``google_sub`` comes ONLY from the server-verified identity, never from
        client input or unverified metadata (REQ-045/080).
        """
        payload = {"id": user_id, "google_sub": google_sub, "email": email}
        try:
            resp = await self._client.post(
                "/rest/v1/profiles",
                json=payload,
                params={"on_conflict": "id"},
                headers={
                    **self._service_headers(),
                    "Prefer": "resolution=merged,return=minimal",
                },
            )
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc
        if resp.status_code >= 400 and resp.status_code != 409:
            raise ApiError("DEPENDENCY_UNAVAILABLE")

    # -- helpers ---------------------------------------------------------------
    async def _post_or_fail(self, path, *, params, json, headers, failure):
        try:
            return await self._client.post(path, params=params, json=json, headers=headers)
        except httpx.HTTPError as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc

    def _tokens(self, resp: httpx.Response) -> Tokens:
        if resp.status_code >= 400:
            if resp.status_code in (400, 401):
                raise OAuthExchangeFailed("token_rejected")
            raise ApiError("DEPENDENCY_UNAVAILABLE")
        body = self._json(resp) or {}
        try:
            return Tokens(
                access_token=str(body["access_token"]),
                refresh_token=str(body["refresh_token"]),
                expires_in=int(body["expires_in"]),
                id_token=body.get("id_token"),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise ApiError("DEPENDENCY_UNAVAILABLE") from exc

    def _rest_error(self, resp: httpx.Response) -> ApiError:
        """Map a PostgREST failure onto the envelope (never echoes SQL/vendor text).

        PostgREST renders class-45 business SQLSTATEs as HTTP 500 whose body
        carries the SQLSTATE in ``code``, so mapping is by code string.
        """
        if resp.status_code in (401, 403):
            # the bearer JWT was rejected upstream (expired/revoked): the
            # browser session must re-authenticate, not see a 500.
            return ApiError("REAUTH_REQUIRED")
        body = self._json(resp) or {}
        code = body.get("code") if isinstance(body, dict) else None
        detail = body.get("details") or body.get("hint") if isinstance(body, dict) else None
        if isinstance(code, str) and code:
            return api_error_from_sqlstate(code, detail)
        if resp.status_code >= 500:
            return ApiError("DEPENDENCY_UNAVAILABLE")
        return ApiError("INTERNAL_ERROR")

    @staticmethod
    def _json(resp: httpx.Response) -> Any:
        try:
            return resp.json()
        except ValueError:
            return None

    def _anon_headers(self) -> dict:
        return {"apikey": self._anon, "Content-Type": "application/json"}

    def _user_headers(self, bearer: str) -> dict:
        return {"apikey": self._anon, "Authorization": f"Bearer {bearer}",
                "Content-Type": "application/json"}

    def _service_headers(self) -> dict:
        return {"apikey": self._anon, "Authorization": f"Bearer {self._service}",
                "Content-Type": "application/json"}


# ---------------------------------------------------------------------------
# Typed data plane over PostgREST (user JWT; owner comes from auth.uid())
# ---------------------------------------------------------------------------
SESSION_COLUMNS = (
    "session_id,schema_version,size,difficulty,variant,variant_version,"
    "puzzle,grid,elapsed_ms,timer_status,moves,mistakes,hints_used,"
    "version,created_at,updated_at"
)
SUMMARY_COLUMNS = "session_id,size,difficulty,variant,elapsed_ms,updated_at"
COMPLETED_COLUMNS = (
    "session_id,game_id,size,difficulty,variant,variant_version,"
    "elapsed_ms,mistakes,hints_used,completed_at"
)
PROFILE_COLUMNS = "id,email,display_name,created_at"
PROGRESS_COLUMNS = (
    "games_started,games_completed,best_by_size_difficulty,"
    "average_by_size_difficulty,current_streak,mistakes,hints_used,"
    "by_variant,updated_at"
)


def _row_to_session(row: dict) -> dict:
    """DB row -> client camelCase session (never exposes owner_id)."""
    return {
        "sessionId": str(row["session_id"]),
        "schemaVersion": row.get("schema_version"),
        "size": row["size"],
        "difficulty": row.get("difficulty"),
        "variant": row.get("variant", "classic"),
        "variantVersion": row.get("variant_version", 1),
        "puzzle": row.get("puzzle"),
        "grid": row.get("grid"),
        "elapsedMs": row.get("elapsed_ms", 0),
        "timerStatus": row.get("timer_status"),
        "moves": row.get("moves", []),
        "mistakes": row.get("mistakes", 0),
        "hintsUsed": row.get("hints_used", 0),
    }


class DataPlane:
    """All /api/v1 game-data operations. Owner scoping is RLS via the JWT."""

    def __init__(self, gateway: SupabaseGateway) -> None:
        self._g = gateway

    async def list_active(self, bearer: str, limit: int) -> list[dict]:
        return await self._g.select(
            "saved_sessions", columns=SUMMARY_COLUMNS, filters={}, bearer=bearer,
            order="updated_at.desc,session_id.desc", limit=limit,
        )

    async def list_completed(self, bearer: str, limit: int) -> list[dict]:
        return await self._g.select(
            "completed_games", columns=COMPLETED_COLUMNS, filters={}, bearer=bearer,
            order="completed_at.desc,session_id.desc", limit=limit,
        )

    async def get_active(self, bearer: str, session_id: str) -> Optional[dict]:
        rows = await self._g.select(
            "saved_sessions", columns=SESSION_COLUMNS,
            filters={"session_id": f"eq.{session_id}"}, bearer=bearer, limit=1,
        )
        return rows[0] if rows else None

    async def get_completed(self, bearer: str, session_id: str) -> Optional[dict]:
        rows = await self._g.select(
            "completed_games", columns=COMPLETED_COLUMNS,
            filters={"session_id": f"eq.{session_id}"}, bearer=bearer, limit=1,
        )
        return rows[0] if rows else None

    async def put_session(self, bearer: str, session_id: str, expected_version: int,
                          payload: dict, idempotency_key: str) -> Any:
        return await self._g.rpc(
            "app_create_or_update_session",
            {
                "p_session_id": session_id,
                "p_expected_version": expected_version,
                "p_payload": payload,
                "p_idempotency_key": idempotency_key,
            },
            bearer,
        )

    async def complete_session(self, bearer: str, session_id: str, expected_version: int,
                               elapsed_ms: int, mistakes: int, hints_used: int,
                               idempotency_key: str) -> Any:
        return await self._g.rpc(
            "app_complete_session",
            {
                "p_session_id": session_id,
                "p_expected_version": expected_version,
                "p_elapsed_ms": elapsed_ms,
                "p_mistakes": mistakes,
                "p_hints_used": hints_used,
                "p_idempotency_key": idempotency_key,
            },
            bearer,
        )

    async def delete_session(self, bearer: str, session_id: str, kind: str) -> Any:
        return await self._g.rpc(
            "app_delete_session",
            {"p_session_id": session_id, "p_kind": kind},
            bearer,
        )

    async def touch_activity(self, bearer: str) -> None:
        try:
            await self._g.rpc("app_touch_activity", {}, bearer)
        except ApiError:
            pass  # retention anchor best-effort; never fails the bootstrap

    async def progress(self, bearer: str) -> Optional[dict]:
        rows = await self._g.select(
            "progress", columns=PROGRESS_COLUMNS, filters={}, bearer=bearer, limit=1
        )
        return rows[0] if rows else None

    async def profile(self, bearer: str) -> Optional[dict]:
        rows = await self._g.select(
            "profiles", columns=PROFILE_COLUMNS, filters={}, bearer=bearer, limit=1
        )
        return rows[0] if rows else None
