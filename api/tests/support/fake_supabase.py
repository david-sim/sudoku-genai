"""In-memory Supabase fake served through httpx.MockTransport.

Implements the semantics the BFF depends on (verified against the live vendor
in T-027): Auth token/user/logout/admin endpoints, JWKS, PostgREST RLS scoping
(owner = bearer sub; status != 'active' reads empty) and the SECURITY INVOKER
RPCs with their SQLSTATE contract (42501/45001-45008 → HTTP 500 + code).
"""

from __future__ import annotations

import base64
import json
import uuid
from datetime import timedelta
from typing import Optional

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.jwt_verify import decode_unverified, encode_rs256_for_tests, jwk_from_public_key
from app.supabase import pkce_challenge

SUPABASE_URL = "https://sb.test"
ISSUER = f"{SUPABASE_URL}/auth/v1"
AUDIENCE = "authenticated"
_NS = uuid.UUID("6f1e0000-0000-4000-8000-000000000000")

_KEYRING: Optional[tuple] = None


def get_keyring():
    """One 2048-bit RSA pair per test process (generation is the slow part)."""
    global _KEYRING
    if _KEYRING is None:
        private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        jwk = jwk_from_public_key(private.public_key(), kid="test-k1")
        _KEYRING = (private, jwk)
    return _KEYRING


def _iso(ts) -> str:
    if ts is None:
        return ""
    if isinstance(ts, str):  # already-rendered value (idempotent sort)
        return ts
    text = ts.strftime("%Y-%m-%dT%H:%M:%S") + ".000Z"
    return text


def _jsonify(row: dict) -> dict:
    import datetime as _dt

    return {k: _iso(v) if isinstance(v, (_dt.datetime, _dt.date)) else v for k, v in row.items()}


def _cmp(value) -> str:
    import datetime as _dt

    if isinstance(value, (_dt.datetime, _dt.date)):
        return value.isoformat()
    return str(value)


class FakeSupabase:
    def __init__(self, clock) -> None:
        self.clock = clock
        self.users: dict[str, dict] = {}
        self.profiles: dict[str, dict] = {}
        self.saved: dict[tuple[str, str], dict] = {}
        self.completed: dict[tuple[str, str], dict] = {}
        self.progress: dict[str, dict] = {}
        self.codes: dict[str, dict] = {}
        self.refreshes: dict[str, dict] = {}
        self.accesses: dict[str, dict] = {}
        self.fail_token = False          # -> 503 on /auth/v1/token
        self.rpc_calls: list[str] = []
        self.requests: list[str] = []
        private, jwk = get_keyring()
        self._private = private
        self.jwk = jwk
        self.transport = httpx.MockTransport(self._handle_sync)

    # ------------------------------------------------------------------
    # test-side helpers
    # ------------------------------------------------------------------
    def create_user(self, name: str, *, email: Optional[str] = None) -> str:
        uid = str(uuid.uuid5(_NS, name))
        self.users[uid] = {
            "id": uid,
            "email": email or f"{name}@example.test",
            "app_metadata": {"provider": "google"},
            "identities": [
                {
                    "identity_id": f"google-sub-{name}",
                    "provider": "google",
                    "id": str(uuid.uuid5(_NS, "id-" + name)),
                }
            ],
        }
        return uid

    def set_status(self, uid: str, status: str) -> None:
        if uid in self.profiles:
            self.profiles[uid]["status"] = status

    def seed_code(self, uid: str, challenge: str) -> str:
        code = "authcode-" + uuid.uuid4().hex
        self.codes[code] = {"user_id": uid, "challenge": challenge, "consumed": False}
        return code

    def revoke_refresh(self, uid: str) -> None:
        for entry in self.refreshes.values():
            if entry["user_id"] == uid:
                entry["revoked"] = True

    # ------------------------------------------------------------------
    def _handle_sync(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(f"{request.method} {request.url.path}")
        path = request.url.path
        if path == "/auth/v1/.well-known/jwks.json":
            return self._json({"keys": [self.jwk]})
        if path == "/auth/v1/token":
            return self._token(request)
        if path == "/auth/v1/user":
            return self._user(request)
        if path == "/auth/v1/logout":
            return self._logout(request)
        if path.startswith("/auth/v1/admin/users/"):
            return self._admin_delete(path.rsplit("/", 1)[-1], request)
        if path == "/rest/v1/profiles" and request.method == "POST":
            return self._upsert_profile(request)
        if path.startswith("/rest/v1/rpc/"):
            return self._rpc(path.rsplit("/", 1)[-1], request)
        if path.startswith("/rest/v1/"):
            return self._select(path[len("/rest/v1/"):], request)
        return self._json({"code": "PGRST505"}, status=500)

    # -- Auth -------------------------------------------------------------
    def _token(self, request: httpx.Request) -> httpx.Response:
        if self.fail_token:
            return self._json({"message": "vendor down"}, status=503)
        grant = request.url.params.get("grant_type")
        body = json.loads(request.content or b"{}")
        if grant == "pkce":
            entry = self.codes.get(body.get("auth_code", ""))
            if entry is None or entry["consumed"]:
                return self._json({"error": "invalid_grant", "message": "invalid code"}, status=400)
            entry["consumed"] = True
            if pkce_challenge(body.get("code_verifier", "")) != entry["challenge"]:
                return self._json({"error": "invalid_grant", "message": "verifier mismatch"}, status=400)
            return self._issue(entry["user_id"])
        if grant == "refresh_token":
            rt = body.get("refresh_token", "")
            entry = self.refreshes.get(rt)
            if entry is None or entry["used"] or entry.get("revoked"):
                return self._json({"error": "invalid_grant", "message": "refresh rejected"}, status=400)
            entry["used"] = True  # single use: reuse = rotating-credential breach
            return self._issue(entry["user_id"])
        return self._json({"error": "unsupported_grant_type"}, status=400)

    def _issue(self, uid: str) -> httpx.Response:
        now = self.clock.now()
        exp = now + timedelta(seconds=3600)
        jti = uuid.uuid4().hex
        token = encode_rs256_for_tests(
            {
                "sub": uid,
                "role": "authenticated",
                "aud": AUDIENCE,
                "iss": ISSUER,
                "iat": int(now.timestamp()),
                "exp": int(exp.timestamp()),
                "email": self.users[uid]["email"],
                "jti": jti,
            },
            private_key=self._private,
            kid=self.jwk["kid"],
        )
        refresh = "rt-" + uuid.uuid4().hex
        self.accesses[token] = {"user_id": uid, "revoked": False, "jti": jti}
        self.refreshes[refresh] = {"user_id": uid, "used": False, "revoked": False}
        return self._json(
            {
                "access_token": token,
                "refresh_token": refresh,
                "expires_in": 3600,
                "token_type": "bearer",
                "user": self.users[uid],
            }
        )

    def _user(self, request: httpx.Request) -> httpx.Response:
        uid = self._bearer_uid(request)
        if uid is None or uid not in self.users:
            return self._json({"message": "invalid token"}, status=401)
        # GoTrue answers for any live auth user; profile lifecycle is enforced
        # by the BFF (ACCOUNT_DELETING) and by RLS on the data plane.
        return self._json(self.users[uid])

    def _logout(self, request: httpx.Request) -> httpx.Response:
        uid = self._bearer_uid(request)
        if uid is None:
            return self._json({"message": "invalid token"}, status=401)
        token = self._bearer_token(request)
        if token in self.accesses:
            self.accesses[token]["revoked"] = True
        self.revoke_refresh(uid)
        return httpx.Response(204)

    def _admin_delete(self, uid: str, request: httpx.Request) -> httpx.Response:
        if not self._is_service(request):
            return self._json({"message": "unauthorized"}, status=401)
        if uid not in self.users:
            return self._json({"message": "not found"}, status=404)
        del self.users[uid]
        self.profiles.pop(uid, None)  # auth.users cascade
        for key in [k for k in self.saved if k[0] == uid]:
            del self.saved[key]
        for key in [k for k in self.completed if k[0] == uid]:
            del self.completed[key]
        self.progress.pop(uid, None)
        return httpx.Response(204)

    def _upsert_profile(self, request: httpx.Request) -> httpx.Response:
        if not self._is_service(request):
            return self._json({"code": "42501", "message": "RLS denied"}, status=403)
        body = json.loads(request.content or b"{}")
        uid = str(body.get("id", ""))
        if uid not in self.users:
            return self._json({"code": "PGRST204", "message": "user missing"}, status=400)
        gsub = str(body.get("google_sub", ""))
        clash = [
            p for p in self.profiles.values() if p["google_sub"] == gsub and p["id"] != uid
        ]
        if clash:
            return self._json({"code": "23505", "message": "duplicate google_sub"}, status=409)
        existing = self.profiles.get(uid)
        if existing is None:
            now = self.clock.now()
            self.profiles[uid] = {
                "id": uid,
                "google_sub": gsub,
                "email": body.get("email"),
                "display_name": None,
                "status": "active",
                "created_at": now,
                "updated_at": now,
                "last_active_at": now,
            }
            return httpx.Response(201)
        existing["email"] = body.get("email") or existing["email"]
        return httpx.Response(204)

    # -- PostgREST select (RLS) ----------------------------------------------
    def _select(self, table: str, request: httpx.Request) -> httpx.Response:
        service = self._is_service(request)
        if table == "profiles" and service:
            rows = list(self.profiles.values())
        else:
            uid = self._bearer_uid(request)
            if uid is None:
                return self._json({"code": "PGRST301", "message": "JWT required"}, status=401)
            if self.profiles.get(uid, {}).get("status") != "active":
                return self._json([])  # §16.10.4(e): 'deleting' reads nothing
            rows = self._rows_for(table, uid)
        rows = self._apply_filters(rows, request)
        order = request.url.params.get("order")
        if order:
            rows = self._apply_order(rows, order)
        rng = request.headers.get("range")
        if rng:
            try:
                lo_s, hi_s = rng.replace("bytes=", "").split("-")
                rows = rows[int(lo_s) : int(hi_s) + 1]
            except ValueError:
                pass
        cols = request.url.params.get("select", "*")
        if cols != "*":
            wanted = {c.split(":")[-1] for c in cols.split(",")}
            rows = [{k: v for k, v in r.items() if k in wanted} for r in rows]
        return self._json([_jsonify(r) for r in rows])

    def _rows_for(self, table: str, uid: str) -> list[dict]:
        if table == "profiles":
            return [self.profiles[uid]] if uid in self.profiles else []
        if table == "saved_sessions":
            return [dict(r, owner_id=uid) for (o, _), r in self.saved.items() if o == uid]
        if table == "completed_games":
            return [dict(r, owner_id=uid) for (o, _), r in self.completed.items() if o == uid]
        if table == "progress":
            return [dict(self.progress[uid], owner_id=uid)] if uid in self.progress else []
        return []

    @staticmethod
    def _apply_filters(rows: list[dict], request: httpx.Request) -> list[dict]:
        out = []
        for row in rows:
            ok = True
            for key, value in request.url.params.items():
                if key in ("select", "order") or not value:
                    continue
                if not isinstance(value, str) or "." not in value:
                    continue
                op, _, target = value.partition(".")
                field = row.get(key)
                if op == "eq":
                    ok = ok and _cmp(field) == target
                elif op == "lt":
                    ok = ok and field is not None and _cmp(field) < target
                elif op == "gt":
                    ok = ok and field is not None and _cmp(field) > target
                else:
                    ok = False
            if ok:
                out.append(row)
        return out

    @staticmethod
    def _apply_order(rows: list[dict], order: str) -> list[dict]:
        specs = [s.split(".") for s in order.split(",")]
        for col, direction in reversed(specs):
            rows.sort(
                key=lambda r: (_iso(r.get(col)) if r.get(col) is not None else "", str(r.get("session_id", ""))),
                reverse=direction == "desc",
            )
        return rows

    # -- RPCs --------------------------------------------------------------
    def _rpc(self, name: str, request: httpx.Request) -> httpx.Response:
        self.rpc_calls.append(name)
        uid = self._bearer_uid(request)
        if uid is None:
            return self._db_error("42501", "auth.uid() is null")
        if self.profiles.get(uid, {}).get("status") != "active":
            return self._db_error("42501", "RLS denied")
        body = json.loads(request.content or b"{}")
        if name == "app_create_or_update_session":
            return self._rpc_put(uid, body)
        if name == "app_complete_session":
            return self._rpc_complete(uid, body)
        if name == "app_delete_session":
            return self._rpc_delete(uid, body)
        if name == "app_touch_activity":
            profile = self.profiles.get(uid)
            if profile is None:
                return self._json(True)
            profile["last_active_at"] = self.clock.now()
            return self._json(True)
        if name == "app_update_display_name":
            profile = self.profiles.get(uid)
            if profile is None:
                return self._db_error("45004", "no profile")
            profile["display_name"] = body.get("p_display_name")
            return self._json({"displayName": profile["display_name"]})
        return self._json({"code": "PGRST202", "message": "unknown function"}, status=404)

    def _rpc_put(self, uid: str, body: dict) -> httpx.Response:
        sid = str(body.get("p_session_id", ""))
        expected = body.get("p_expected_version")
        payload = body.get("p_payload") or {}
        if len(json.dumps(payload, separators=(",", ":"))) > 65536:
            return self._db_error("45007", "payload too large")
        schema = payload.get("schemaVersion")
        if schema not in (1, 2):
            return self._db_error("45006", "unsupported schema", "ARGS")
        variant = payload.get("variant", "classic")
        if variant not in ("classic", "anti_knight"):
            return self._db_error("45008", "unsupported variant", "VARIANT")
        if variant == "anti_knight" and payload.get("size") not in (9, 12):
            return self._db_error("45008", "variant/size combo", "VARIANT")
        if str(payload.get("sessionId", sid)) != sid:
            return self._db_error("45003", "session mismatch", "SESSION_ID")
        now = self.clock.now()
        key = (uid, sid)
        existing = self.saved.get(key)
        if existing is None:
            if expected != 0:
                return self._db_error("45004", "not found", "MISSING")
            if len([k for k in self.saved if k[0] == uid]) >= 20:
                return self._db_error("45001", "active session cap", "CAP")
            self.saved[key] = {
                "session_id": sid,
                "owner_id": uid,
                "schema_version": schema,
                "version": 1,
                "updated_at": now,
                "created_at": now,
                **{
                    k: payload.get(k)
                    for k in (
                        "size", "difficulty", "variant", "variantVersion",
                        "puzzle", "grid", "elapsedMs", "timerStatus", "moves",
                        "mistakes", "hintsUsed",
                    )
                },
                "elapsed_ms": payload.get("elapsedMs", 0),
                "timer_status": payload.get("timerStatus", "running"),
                "hints_used": payload.get("hintsUsed", 0),
            }
            self._bump_started(uid)
            return self._json(
                {
                    "sessionId": sid,
                    "version": 1,
                    "updatedAt": _iso(now),
                    "schemaVersion": schema,
                    "idempotencyAccepted": body.get("p_idempotency_key") is not None,
                }
            )
        if existing["version"] != expected:
            return self._db_error(
                "45002",
                "version conflict",
                json.dumps({"currentVersion": existing["version"], "updatedAt": _iso(existing["updated_at"])}),
            )
        existing.update(
            {
                "version": existing["version"] + 1,
                "updated_at": now,
                **{
                    k: payload.get(k)
                    for k in (
                        "size", "difficulty", "variant", "variantVersion",
                        "puzzle", "grid", "elapsedMs", "timerStatus", "moves",
                        "mistakes", "hintsUsed",
                    )
                },
                "elapsed_ms": payload.get("elapsedMs", 0),
                "timer_status": payload.get("timerStatus", "running"),
                "hints_used": payload.get("hintsUsed", 0),
            }
        )
        return self._json(
            {
                "sessionId": sid,
                "version": existing["version"],
                "updatedAt": _iso(now),
                "schemaVersion": schema,
                "idempotencyAccepted": body.get("p_idempotency_key") is not None,
            }
        )

    def _bump_started(self, uid: str) -> None:
        prog = self.progress.setdefault(
            uid,
            {
                "owner_id": uid,
                "games_started": 0,
                "games_completed": 0,
                "best_by_size_difficulty": {},
                "average_by_size_difficulty": {},
                "current_streak": 0,
                "mistakes": 0,
                "hints_used": 0,
                "by_variant": {},
                "updated_at": self.clock.now(),
            },
        )
        prog["games_started"] += 1

    def _rpc_complete(self, uid: str, body: dict) -> httpx.Response:
        sid = str(body.get("p_session_id", ""))
        expected = body.get("p_expected_version")
        key = (uid, sid)
        now = self.clock.now()
        row = self.saved.get(key)
        if row is None:
            done = self.completed.get(key)
            if done is not None:
                return self._json(
                    {"gameId": done["game_id"], "completedAt": _iso(done["completed_at"]),
                     "alreadyCompleted": True}
                )
            return self._db_error("45004", "not found", "MISSING")
        if row["version"] != expected:
            return self._db_error(
                "45002",
                "version conflict",
                json.dumps({"currentVersion": row["version"], "updatedAt": _iso(row["updated_at"])}),
            )
        del self.saved[key]
        game_id = str(uuid.uuid5(_NS, f"game:{uid}:{sid}"))
        elapsed = int(body.get("p_elapsed_ms") or row.get("elapsed_ms") or 0)
        mistakes = int(body.get("p_mistakes") or row.get("mistakes") or 0)
        hints = int(body.get("p_hints_used") or row.get("hints_used") or 0)
        variant = row.get("variant", "classic")
        difficulty = row.get("difficulty") or "any"
        size = row.get("size", 9)
        self.completed[key] = {
            "owner_id": uid,
            "game_id": game_id,
            "session_id": sid,
            "size": size,
            "difficulty": row.get("difficulty"),
            "variant": variant,
            "variant_version": row.get("variantVersion", 1),
            "elapsed_ms": elapsed,
            "mistakes": mistakes,
            "hints_used": hints,
            "completed_at": now,
        }
        # 100-cap FIFO prune (oldest completed first)
        mine = sorted(
            ((k, r) for k, r in self.completed.items() if k[0] == uid),
            key=lambda kv: kv[1]["completed_at"],
        )
        for k, _ in mine[: max(0, len(mine) - 100)]:
            del self.completed[k]
        prog = self._recompute_progress(uid, now)
        return self._json(
            {
                "gameId": game_id,
                "completedAt": _iso(now),
                "alreadyCompleted": False,
                "progress": {
                    "gamesStarted": prog["games_started"],
                    "gamesCompleted": prog["games_completed"],
                    "currentStreak": prog["current_streak"],
                    "mistakes": prog["mistakes"],
                    "hintsUsed": prog["hints_used"],
                    "byVariant": prog["by_variant"],
                    "updatedAt": _iso(prog["updated_at"]),
                },
            }
        )

    def _recompute_progress(self, uid: str, now) -> dict:
        prog = self.progress.setdefault(uid, {
            "owner_id": uid, "games_started": 0, "games_completed": 0,
            "best_by_size_difficulty": {}, "average_by_size_difficulty": {},
            "current_streak": 0, "mistakes": 0, "hints_used": 0,
            "by_variant": {}, "updated_at": now,
        })
        rows = [r for (o, _), r in self.completed.items() if o == uid]
        prog["games_completed"] = len(rows)
        best: dict[str, dict] = {}
        avg: dict[str, dict] = {}
        by_variant: dict[str, dict] = {}
        for r in rows:
            bucket = f"{r['size']}:{r.get('difficulty') or 'any'}"
            elapsed = int(r.get("elapsed_ms") or 0)
            if bucket not in best or elapsed < best[bucket]["elapsedMs"]:
                best[bucket] = {"elapsedMs": elapsed, "games": 1}
            else:
                best[bucket]["games"] += 1
            totals = avg.setdefault(bucket, {"_sum": 0, "_n": 0})
            totals["_sum"] += elapsed
            totals["_n"] += 1
            v = r.get("variant", "classic")
            slot = by_variant.setdefault(v, {"games": 0, "bestMs": None, "avgMs": None, "_sum": 0})
            slot["games"] += 1
            slot["_sum"] += elapsed
            slot["bestMs"] = elapsed if slot["bestMs"] is None else min(slot["bestMs"], elapsed)
        for bucket, totals in avg.items():
            avg[bucket] = {"elapsedMs": round(totals["_sum"] / max(1, totals["_n"])), "games": totals["_n"]}
        for slot in by_variant.values():
            slot["avgMs"] = round(slot.pop("_sum") / max(1, slot["games"]))
        prog["best_by_size_difficulty"] = best
        prog["average_by_size_difficulty"] = avg
        prog["by_variant"] = by_variant
        prog["mistakes"] = sum(int(r.get("mistakes") or 0) for r in rows)
        prog["hints_used"] = sum(int(r.get("hints_used") or 0) for r in rows)
        prog["current_streak"] = len(rows) and prog.get("current_streak", 0) + 1 or 0
        prog["updated_at"] = now
        return prog

    def _rpc_delete(self, uid: str, body: dict) -> httpx.Response:
        sid = str(body.get("p_session_id", ""))
        kind = body.get("p_kind") or "active"
        key = (uid, sid)
        store = self.saved if kind == "active" else self.completed
        if key not in store:
            return self._db_error("45004", "not found", "MISSING")
        del store[key]
        if kind == "active" and uid in self.progress:
            self.progress[uid]["games_started"] = max(
                0, self.progress[uid]["games_started"] - 1
            )
            self.progress[uid]["updated_at"] = self.clock.now()
        return self._json({"deleted": True, "kind": kind})

    # -- plumbing ------------------------------------------------------------
    def _bearer_token(self, request: httpx.Request) -> str:
        header = request.headers.get("authorization", "")
        return header[7:] if header.lower().startswith("bearer ") else ""

    def _is_service(self, request: httpx.Request) -> bool:
        return self._bearer_token(request) == "service-key"

    def _bearer_uid(self, request: httpx.Request) -> Optional[str]:
        token = self._bearer_token(request)
        entry = self.accesses.get(token)
        if entry is None or entry["revoked"]:
            return None
        try:
            _, claims = decode_unverified(token)
        except Exception:
            return None
        if int(claims.get("exp", 0)) <= int(self.clock.now().timestamp()):
            return None
        return str(claims.get("sub"))

    def _db_error(self, code: str, message: str, details: str = "constraint") -> httpx.Response:
        return self._json({"code": code, "message": message, "details": details}, status=500)

    @staticmethod
    def _json(payload, status: int = 200) -> httpx.Response:
        return httpx.Response(
            status,
            json=payload,
            headers={"content-type": "application/json"},
        )
