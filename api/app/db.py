"""Direct ``app_private`` access for the least-privilege ``bff_private`` role.

Schema authority: ``supabase/migrations/20261221120100_app_private.sql`` and
``20261221120200_bff_private_role.sql`` (T-003). ``bff_private`` may only touch
its four tables plus the two narrow ``SECURITY DEFINER`` helpers
(``get_profile_status``, ``begin_account_deletion``) — it has **no** privileges
on ``public``/``auth``, so user data never flows through this module (that path
is PostgREST with the user's own JWT, see :mod:`app.supabase`, §16.10.4).

Design rules:

* Every statement is a module-level constant with ``$n`` placeholders — no
  string interpolation of values anywhere (SQL injection surface = 0).
* Driver/transport failures raise :class:`DbUnavailable`; callers translate to
  ``503 DEPENDENCY_UNAVAILABLE`` (fail closed, §4.1) and never surface SQL text.
* The concrete driver (``asyncpg``) is imported lazily so the app package — and
  the whole test suite — loads and runs without it or a database.
* :meth:`AsyncpgAppPrivateDb.transaction` binds ONE pooled connection to the
  current task so a ``SELECT ... FOR UPDATE`` row lock survives across awaits
  (SA-08, T-036); statements issued inside the context join it automatically.
* ADR-11 pooler fallback (T-056, §6.4 deviation): Supavisor rejects custom-role
  tenant logins, so the pool authenticates as ``BFF_DB_USER`` (the pooler-
  recognised ``postgres.<ref>`` account) and asyncpg's pool-level ``setup``
  callback — which runs on EVERY ``Pool.acquire()`` (asyncpg ≥ 0.12), for new
  *and* reused connections, before the connection (and therefore a
  :meth:`transaction`) is handed out — immediately issues
  ``SET ROLE <BFF_DB_ROLE>`` (default ``bff_private``). ``RESET ROLE`` is
  NEVER issued: a pooled session must not fall back to the login identity
  while it stays in the pool. If the server refuses the ``SET ROLE`` (e.g.
  ``GRANT bff_private TO postgres`` was never run), the acquire fails and
  the BFF degrades to 503 — it never executes as ``postgres``.
* An in-memory implementation of the same protocol lives in
  ``api/tests/support/fake_db.py`` (test seam; the SQL contract tests in
  ``supabase/tests`` remain the behavioural proof for the real database).
"""

from __future__ import annotations

import contextvars
import os
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional, Protocol

from lib.config import DEFAULT_BFF_DB_ROLE, PG_ROLE_RE

SCHEMA = "app_private"


class DbUnavailable(RuntimeError):
    """The BFF-private datastore is unreachable/failed. No SQL text carried."""


# --- rows ---------------------------------------------------------------------


@dataclass(frozen=True)
class BffSessionRow:
    id_hash: str
    user_id: str
    access_token_ciphertext: bytes
    access_token_key_id: str
    access_token_expires_at: datetime
    refresh_token_ciphertext: bytes
    refresh_token_key_id: str
    csrf_token_hash: str
    created_at: datetime
    last_seen_at: datetime
    idle_expires_at: datetime
    absolute_expires_at: datetime
    revoked_at: datetime | None
    revoke_reason: str | None

    def is_live(self, now: datetime) -> bool:
        return (
            self.revoked_at is None
            and now < self.idle_expires_at
            and now < self.absolute_expires_at
        )


@dataclass(frozen=True)
class OauthStateRow:
    state_hash: str
    code_verifier_ciphertext: bytes
    key_id: str
    created_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class IdempotencyRow:
    owner_id: str
    endpoint: str
    key: str
    request_hash: str
    response_status: int | None
    response_body: Any
    created_at: datetime
    expires_at: datetime


# --- statements ($n placeholders only; see module docstring) ------------------


SQL_INSERT_SESSION = f"""
insert into {SCHEMA}.bff_sessions (
  id_hash, user_id,
  access_token_ciphertext, access_token_key_id, access_token_expires_at,
  refresh_token_ciphertext, refresh_token_key_id,
  csrf_token_hash, created_at, last_seen_at,
  idle_expires_at, absolute_expires_at, revoked_at, revoke_reason
) values (
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, null, null
)
"""

SQL_SELECT_SESSION = f"""
select id_hash, user_id::text as user_id,
       access_token_ciphertext, access_token_key_id, access_token_expires_at,
       refresh_token_ciphertext, refresh_token_key_id,
       csrf_token_hash, created_at, last_seen_at,
       idle_expires_at, absolute_expires_at, revoked_at, revoke_reason
  from {SCHEMA}.bff_sessions
 where id_hash = $1
"""

SQL_SELECT_SESSION_FOR_UPDATE = f"""
select id_hash, user_id::text as user_id,
       access_token_ciphertext, access_token_key_id, access_token_expires_at,
       refresh_token_ciphertext, refresh_token_key_id,
       csrf_token_hash, created_at, last_seen_at,
       idle_expires_at, absolute_expires_at, revoked_at, revoke_reason
  from {SCHEMA}.bff_sessions
 where id_hash = $1
 for update
"""

SQL_UPDATE_SESSION_TOKENS = f"""
update {SCHEMA}.bff_sessions
   set access_token_ciphertext = $2,
       access_token_key_id     = $3,
       access_token_expires_at = $4,
       refresh_token_ciphertext = $5,
       refresh_token_key_id     = $6
 where id_hash = $1 and revoked_at is null
"""

SQL_SLIDE_SESSION = f"""
update {SCHEMA}.bff_sessions
   set last_seen_at = $2, idle_expires_at = $3
 where id_hash = $1 and revoked_at is null
"""

SQL_UPDATE_SESSION_CSRF = f"""
update {SCHEMA}.bff_sessions
   set csrf_token_hash = $2
  where id_hash = $1 and revoked_at is null
"""

SQL_REVOKE_SESSION = f"""
update {SCHEMA}.bff_sessions
   set revoked_at = $2, revoke_reason = $3
 where id_hash = $1 and revoked_at is null
"""

SQL_DELETE_SESSION = f"""
delete from {SCHEMA}.bff_sessions where id_hash = $1
"""

SQL_DELETE_SESSIONS_FOR_USER = f"""
delete from {SCHEMA}.bff_sessions where user_id = $1::uuid
"""

SQL_COUNT_SESSIONS_FOR_USER = f"""
select count(*)::int as n from {SCHEMA}.bff_sessions
 where user_id = $1::uuid and revoked_at is null
"""

SQL_INSERT_OAUTH_STATE = f"""
insert into {SCHEMA}.oauth_states (
  state_hash, code_verifier_ciphertext, key_id, created_at, expires_at, consumed_at
) values ($1, $2, $3, $4, $5, null)
"""

# Atomic single-use claim (§16.10.3.2 step 3): replay cannot win twice.
SQL_CONSUME_OAUTH_STATE = f"""
update {SCHEMA}.oauth_states
   set consumed_at = $2
 where state_hash = $1
   and consumed_at is null
   and expires_at > $2
returning state_hash, code_verifier_ciphertext, key_id, created_at, expires_at
"""

SQL_RATE_HIT = f"""
insert into {SCHEMA}.rate_limits (key_hash, window_start, count)
values ($1, $2, 1)
on conflict (key_hash, window_start)
  do update set count = {SCHEMA}.rate_limits.count + 1
returning count::int as count
"""

SQL_GET_IDEMPOTENCY = f"""
select owner_id::text as owner_id, endpoint, key, request_hash,
       response_status, response_body, created_at, expires_at
  from {SCHEMA}.idempotency_keys
 where owner_id = $1::uuid and endpoint = $2 and key = $3 and expires_at > $4
"""

SQL_INSERT_IDEMPOTENCY = f"""
insert into {SCHEMA}.idempotency_keys (
  owner_id, endpoint, key, request_hash, response_status, response_body,
  created_at, expires_at
) values ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7, $8)
on conflict (owner_id, endpoint, key) do nothing
"""

SQL_UPDATE_IDEMPOTENCY_RESPONSE = f"""
update {SCHEMA}.idempotency_keys
   set response_status = $4, response_body = $5::jsonb
 where owner_id = $1::uuid and endpoint = $2 and key = $3
"""

SQL_RELEASE_IDEMPOTENCY = f"""
delete from {SCHEMA}.idempotency_keys
 where owner_id = $1::uuid and endpoint = $2 and key = $3
"""

SQL_PROFILE_STATUS = f"select {SCHEMA}.get_profile_status($1::uuid) as status"

SQL_BEGIN_ACCOUNT_DELETION = (
    f"select {SCHEMA}.begin_account_deletion($1::uuid) as revoked"
)

SQL_PURGE_OAUTH_STATES = f"""
delete from {SCHEMA}.oauth_states
 where state_hash in (
   select state_hash from {SCHEMA}.oauth_states
    where expires_at < $1 or consumed_at is not null
    order by expires_at
    limit $2
 )
"""

SQL_PURGE_IDEMPOTENCY = f"""
delete from {SCHEMA}.idempotency_keys
 where (owner_id, endpoint, key) in (
   select owner_id, endpoint, key from {SCHEMA}.idempotency_keys
    where expires_at < $1
    order by expires_at
    limit $2
 )
"""

SQL_PURGE_RATE_LIMITS = f"""
delete from {SCHEMA}.rate_limits
 where key_hash in (
   select key_hash from {SCHEMA}.rate_limits
    where window_start < $1
    order by window_start
    limit $2
 )
"""

SQL_PURGE_SESSIONS = f"""
delete from {SCHEMA}.bff_sessions
 where id_hash in (
   select id_hash from {SCHEMA}.bff_sessions
    where revoked_at is not null
       or absolute_expires_at < $1
       or idle_expires_at < $1
    order by absolute_expires_at
    limit $2
 )
"""

SQL_COUNT_ACTIVE_SESSION_ROWS = f"""
select count(*)::int as n from {SCHEMA}.bff_sessions
"""


# --- protocol ------------------------------------------------------------------


class AppPrivateDb(Protocol):
    """Everything the BFF needs from ``app_private`` (async, least privilege).

    ``transaction()`` is intentionally NOT part of this protocol: it is an
    optional capability of the real driver (:class:`AsyncpgAppPrivateDb`) that
    :mod:`app.session` discovers via ``getattr``; the in-memory test seam
    falls back to the unpadded single-row read.
    """

    async def insert_session(self, row: BffSessionRow) -> None: ...
    async def get_session(self, id_hash: str) -> BffSessionRow | None: ...
    async def lock_session(self, id_hash: str) -> BffSessionRow | None: ...
    async def update_session_tokens(
        self,
        id_hash: str,
        *,
        access_ciphertext: bytes,
        access_key_id: str,
        access_expires_at: datetime,
        refresh_ciphertext: bytes,
        refresh_key_id: str,
    ) -> None: ...
    async def slide_session(
        self, id_hash: str, *, last_seen_at: datetime, idle_expires_at: datetime
    ) -> None: ...
    async def rotate_csrf(self, id_hash: str, *, csrf_token_hash: str) -> None: ...
    async def revoke_session(self, id_hash: str, *, at: datetime, reason: str) -> None: ...
    async def delete_session(self, id_hash: str) -> None: ...
    async def delete_sessions_for_user(self, user_id: str) -> int: ...
    async def count_sessions_for_user(self, user_id: str) -> int: ...
    async def insert_oauth_state(self, row: OauthStateRow) -> None: ...
    async def consume_oauth_state(
        self, state_hash: str, *, now: datetime
    ) -> OauthStateRow | None: ...
    async def record_rate_hit(self, key_hash: str, *, window_start: datetime) -> int: ...
    async def get_idempotency(
        self, owner_id: str, endpoint: str, key: str, *, now: datetime
    ) -> IdempotencyRow | None: ...
    async def reserve_idempotency(
        self,
        owner_id: str,
        endpoint: str,
        key: str,
        request_hash: str,
        *,
        created_at: datetime,
        expires_at: datetime,
    ) -> bool: ...
    async def complete_idempotency(
        self, owner_id: str, endpoint: str, key: str, status: int, body: Any
    ) -> None: ...
    async def release_idempotency(
        self, owner_id: str, endpoint: str, key: str
    ) -> None: ...
    async def get_profile_status(self, user_id: str) -> str | None: ...
    async def begin_account_deletion(self, user_id: str) -> int: ...
    async def purge_expired_oauth_states(self, *, now: datetime, batch_size: int) -> int: ...
    async def purge_expired_idempotency_keys(self, *, now: datetime, batch_size: int) -> int: ...
    async def purge_stale_rate_limits(self, *, now: datetime, batch_size: int) -> int: ...
    async def purge_expired_bff_sessions(self, *, now: datetime, batch_size: int) -> int: ...
    async def count_session_rows(self) -> int: ...
    async def close(self) -> None: ...


def utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _as_bytes(value: Any) -> bytes:
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    if isinstance(value, memoryview):
        return value.tobytes()
    if isinstance(value, str) and value.startswith("\\x"):
        return bytes.fromhex(value[2:])
    raise DbUnavailable("unexpected bytea payload")


def _row_to_session(values: dict[str, Any]) -> BffSessionRow:
    return BffSessionRow(
        id_hash=values["id_hash"],
        user_id=str(values["user_id"]),
        access_token_ciphertext=_as_bytes(values["access_token_ciphertext"]),
        access_token_key_id=values["access_token_key_id"],
        access_token_expires_at=utc(values["access_token_expires_at"]),
        refresh_token_ciphertext=_as_bytes(values["refresh_token_ciphertext"]),
        refresh_token_key_id=values["refresh_token_key_id"],
        csrf_token_hash=values["csrf_token_hash"],
        created_at=utc(values["created_at"]),
        last_seen_at=utc(values["last_seen_at"]),
        idle_expires_at=utc(values["idle_expires_at"]),
        absolute_expires_at=utc(values["absolute_expires_at"]),
        revoked_at=utc(values["revoked_at"]) if values["revoked_at"] else None,
        revoke_reason=values["revoke_reason"],
    )


def _resolve_db_role(role: str | None) -> str:
    """ADR-11 (T-056): role the pool assumes on every connection, fail-closed.

    Priority: explicit constructor argument (e.g. ``Config.bff_db_role``) →
    ``BFF_DB_ROLE`` env → ``bff_private``. Call sites that predate the Config
    field (``app.main.create_app``, the maintenance CLI) pass only the DSN, so
    the env fallback keeps them on the exact value the fail-closed config
    loader validated. An invalid name raises :class:`DbUnavailable` — the
    BFF refuses to serve rather than skip the ``SET ROLE``.
    """
    candidate = (
        role or os.environ.get("BFF_DB_ROLE") or DEFAULT_BFF_DB_ROLE
    ).strip()
    if not PG_ROLE_RE.match(candidate):
        raise DbUnavailable("bff_private database role name is invalid")
    return candidate


class AsyncpgAppPrivateDb:
    """Production implementation over a lazily-created ``asyncpg`` pool.

    ``role`` (ADR-11, T-056) is the least-privilege role assumed via
    ``SET ROLE`` on every pooled connection; resolved once at construction:
    explicit argument → ``BFF_DB_ROLE`` env → ``bff_private``.
    """

    def __init__(
        self,
        dsn: str,
        *,
        pool_factory: Any | None = None,
        role: str | None = None,
    ) -> None:
        self._dsn = dsn
        self._pool: Any | None = None
        self._pool_factory = pool_factory
        self._lock_any = False
        self._role = _resolve_db_role(role)
        # PG_ROLE_RE guarantees a plain identifier; double quotes keep it
        # case-sensitive and inert (``"`` cannot appear in the name).
        self._set_role_sql = f'SET ROLE "{self._role}"'
        # Connection bound to the current task by ``transaction()`` (SA-08).
        # ContextVar (not an attribute) so concurrent tasks never share state.
        self._tx_conn: contextvars.ContextVar[Optional[Any]] = contextvars.ContextVar(
            "bff_private_tx_connection", default=None
        )

    async def _acquire(self):
        if self._pool is None:
            self._pool = await self._create_pool()
        try:
            return await self._pool.acquire()
        except Exception as exc:  # connection/timeout
            raise DbUnavailable("bff_private connection unavailable") from exc

    async def _setup_connection(self, connection: Any) -> None:
        """asyncpg pool ``setup``: ADR-11 least-privilege fence (T-056).

        asyncpg runs this on EVERY connection before ``Pool.acquire()``
        returns it — freshly created or reused — so the pooled session always
        executes as ``bff_private``, never as the ``postgres`` login identity.
        This also covers the SA-08 ``transaction()`` path (it acquires through
        the pool) and any asyncpg-side session reset on release. There is no
        counterpart that hands the role back: ``RESET ROLE`` must never be
        issued while the connection stays poolable.
        """
        await connection.execute(self._set_role_sql)

    def _pool_kwargs(self) -> dict[str, Any]:
        """Exact kwargs handed to ``asyncpg.create_pool`` (test seam parity)."""
        dsn = self._dsn
        sslmode = "require"
        if "?" in dsn:
            base, _, query = dsn.partition("?")
            keep = []
            for pair in query.split("&"):
                if pair.startswith("sslmode="):
                    sslmode = pair.split("=", 1)[1] or "require"
                elif pair:
                    keep.append(pair)
            dsn = base + ("?" + "&".join(keep) if keep else "")
        return {
            "dsn": dsn,
            "min_size": 1,
            "max_size": 5,
            "ssl": sslmode or "require",
            # runs on every acquire — see _setup_connection (ADR-11).
            "setup": self._setup_connection,
        }

    async def _create_pool(self):
        pool_kwargs = self._pool_kwargs()
        if self._pool_factory is not None:
            # Test seam: receives the exact kwargs production would pass to
            # asyncpg.create_pool, so the setup callback is assertable.
            return await self._pool_factory(**pool_kwargs)
        import asyncpg  # lazy: keeps the module importable without the driver

        return await asyncpg.create_pool(**pool_kwargs)

    async def _connection(self) -> tuple[Any, bool]:
        """(connection, owned) — inside ``transaction()`` the bound one joins."""
        bound = self._tx_conn.get()
        if bound is not None:
            return bound, False
        return await self._acquire(), True

    async def _release(self, connection: Any) -> None:
        try:
            if self._pool is not None:
                await self._pool.release(connection)
        except Exception:  # pragma: no cover - pool state, never user data
            pass

    async def _fetch(self, sql: str, *args: Any):
        connection, owned = await self._connection()
        try:
            return await connection.fetch(sql, *args)
        except Exception as exc:
            raise DbUnavailable("bff_private query failed") from exc
        finally:
            if owned:
                await self._release(connection)

    async def _fetchrow(self, sql: str, *args: Any):
        connection, owned = await self._connection()
        try:
            return await connection.fetchrow(sql, *args)
        except Exception as exc:
            raise DbUnavailable("bff_private query failed") from exc
        finally:
            if owned:
                await self._release(connection)

    async def _execute(self, sql: str, *args: Any) -> str:
        connection, owned = await self._connection()
        try:
            return await connection.execute(sql, *args)
        except Exception as exc:
            raise DbUnavailable("bff_private statement failed") from exc
        finally:
            if owned:
                await self._release(connection)

    # --- transaction (SA-08) ---------------------------------------------------
    @asynccontextmanager
    async def transaction(self):
        """Async context manager: BEGIN ... COMMIT on one pooled connection.

        While the context is active every statement issued from the *current
        task* runs on the bound connection, so ``lock_session`` (SELECT ... FOR
        UPDATE) holds its row lock across awaits — e.g. across the upstream
        refresh call in :mod:`app.session`. Nested use joins the outer
        transaction. On any exception the transaction is rolled back
        best-effort and the error propagates (fail closed).

        ADR-11 (T-056): when the connection is newly acquired here, the pool's
        ``setup`` callback has already run ``SET ROLE <bff_db_role>`` before
        ``Pool.acquire()`` returned it, so ``begin`` executes as the least-
        privilege role, never as the pooler login identity. Nested transactions
        join the already-fenced bound connection.
        """
        bound = self._tx_conn.get()
        if bound is not None:  # nested: join the outer transaction
            yield bound
            return
        connection = await self._acquire()
        token = self._tx_conn.set(connection)
        committed = False
        try:
            try:
                await connection.execute("begin")
            except Exception as exc:
                raise DbUnavailable("bff_private transaction failed to begin") from exc
            yield connection
            try:
                await connection.execute("commit")
            except Exception as exc:
                raise DbUnavailable("bff_private transaction failed to commit") from exc
            committed = True
        finally:
            if not committed:
                try:
                    await connection.execute("rollback")
                except Exception:  # pragma: no cover - connection already broken
                    pass
            self._tx_conn.reset(token)
            await self._release(connection)

    # --- sessions -----------------------------------------------------------
    async def insert_session(self, row: BffSessionRow) -> None:
        await self._execute(
            SQL_INSERT_SESSION,
            row.id_hash,
            row.user_id,
            row.access_token_ciphertext,
            row.access_token_key_id,
            row.access_token_expires_at,
            row.refresh_token_ciphertext,
            row.refresh_token_key_id,
            row.csrf_token_hash,
            row.created_at,
            row.last_seen_at,
            row.idle_expires_at,
            row.absolute_expires_at,
        )

    async def get_session(self, id_hash: str) -> BffSessionRow | None:
        record = await self._fetchrow(SQL_SELECT_SESSION, id_hash)
        return None if record is None else _row_to_session(dict(record))

    async def lock_session(self, id_hash: str) -> BffSessionRow | None:
        record = await self._fetchrow(SQL_SELECT_SESSION_FOR_UPDATE, id_hash)
        return None if record is None else _row_to_session(dict(record))

    async def update_session_tokens(
        self,
        id_hash: str,
        *,
        access_ciphertext: bytes,
        access_key_id: str,
        access_expires_at: datetime,
        refresh_ciphertext: bytes,
        refresh_key_id: str,
    ) -> None:
        await self._execute(
            SQL_UPDATE_SESSION_TOKENS,
            id_hash,
            access_ciphertext,
            access_key_id,
            access_expires_at,
            refresh_ciphertext,
            refresh_key_id,
        )

    async def slide_session(
        self, id_hash: str, *, last_seen_at: datetime, idle_expires_at: datetime
    ) -> None:
        await self._execute(SQL_SLIDE_SESSION, id_hash, last_seen_at, idle_expires_at)

    async def rotate_csrf(self, id_hash: str, *, csrf_token_hash: str) -> None:
        await self._execute(SQL_UPDATE_SESSION_CSRF, id_hash, csrf_token_hash)

    async def revoke_session(self, id_hash: str, *, at: datetime, reason: str) -> None:
        await self._execute(SQL_REVOKE_SESSION, id_hash, at, reason[:64])

    async def delete_session(self, id_hash: str) -> None:
        await self._execute(SQL_DELETE_SESSION, id_hash)

    async def delete_sessions_for_user(self, user_id: str) -> int:
        result = await self._execute(SQL_DELETE_SESSIONS_FOR_USER, user_id)
        return _affected(result)

    async def count_sessions_for_user(self, user_id: str) -> int:
        record = await self._fetchrow(SQL_COUNT_SESSIONS_FOR_USER, user_id)
        return 0 if record is None else int(record["n"])

    # --- oauth states -------------------------------------------------------
    async def insert_oauth_state(self, row: OauthStateRow) -> None:
        await self._execute(
            SQL_INSERT_OAUTH_STATE,
            row.state_hash,
            row.code_verifier_ciphertext,
            row.key_id,
            row.created_at,
            row.expires_at,
        )

    async def consume_oauth_state(
        self, state_hash: str, *, now: datetime
    ) -> OauthStateRow | None:
        record = await self._fetchrow(SQL_CONSUME_OAUTH_STATE, state_hash, now)
        if record is None:
            return None
        return OauthStateRow(
            state_hash=record["state_hash"],
            code_verifier_ciphertext=_as_bytes(record["code_verifier_ciphertext"]),
            key_id=record["key_id"],
            created_at=utc(record["created_at"]),
            expires_at=utc(record["expires_at"]),
        )

    # --- rate limits --------------------------------------------------------
    async def record_rate_hit(self, key_hash: str, *, window_start: datetime) -> int:
        record = await self._fetchrow(SQL_RATE_HIT, key_hash, window_start)
        if record is None:  # pragma: no cover - upsert always returns
            raise DbUnavailable("rate limit upsert returned nothing")
        return int(record["count"])

    # --- idempotency --------------------------------------------------------
    async def get_idempotency(
        self, owner_id: str, endpoint: str, key: str, *, now: datetime
    ) -> IdempotencyRow | None:
        record = await self._fetchrow(SQL_GET_IDEMPOTENCY, owner_id, endpoint, key, now)
        if record is None:
            return None
        body = record["response_body"]
        if isinstance(body, str):
            import json

            try:
                body = json.loads(body)
            except ValueError:
                body = None
        return IdempotencyRow(
            owner_id=str(record["owner_id"]),
            endpoint=record["endpoint"],
            key=record["key"],
            request_hash=record["request_hash"],
            response_status=record["response_status"],
            response_body=body,
            created_at=utc(record["created_at"]),
            expires_at=utc(record["expires_at"]),
        )

    async def reserve_idempotency(
        self,
        owner_id: str,
        endpoint: str,
        key: str,
        request_hash: str,
        *,
        created_at: datetime,
        expires_at: datetime,
    ) -> bool:
        result = await self._execute(
            SQL_INSERT_IDEMPOTENCY,
            owner_id,
            endpoint,
            key,
            request_hash,
            None,
            None,
            created_at,
            expires_at,
        )
        return _affected(result) == 1

    async def complete_idempotency(
        self, owner_id: str, endpoint: str, key: str, status: int, body: Any
    ) -> None:
        import json

        await self._execute(
            SQL_UPDATE_IDEMPOTENCY_RESPONSE,
            owner_id,
            endpoint,
            key,
            status,
            json.dumps(body, separators=(",", ":"), default=str),
        )

    # --- profile gate / deletion --------------------------------------------
    async def release_idempotency(self, owner_id: str, endpoint: str, key: str) -> None:
        await self._execute(SQL_RELEASE_IDEMPOTENCY, owner_id, endpoint, key)

    async def get_profile_status(self, user_id: str) -> str | None:
        record = await self._fetchrow(SQL_PROFILE_STATUS, user_id)
        return None if record is None else record["status"]

    async def begin_account_deletion(self, user_id: str) -> int:
        record = await self._fetchrow(SQL_BEGIN_ACCOUNT_DELETION, user_id)
        return 0 if record is None else int(record["revoked"])

    # --- maintenance purges --------------------------------------------------
    async def purge_expired_oauth_states(self, *, now: datetime, batch_size: int) -> int:
        return _affected(await self._execute(SQL_PURGE_OAUTH_STATES, now, batch_size))

    async def purge_expired_idempotency_keys(self, *, now: datetime, batch_size: int) -> int:
        return _affected(await self._execute(SQL_PURGE_IDEMPOTENCY, now, batch_size))

    async def purge_stale_rate_limits(self, *, now: datetime, batch_size: int) -> int:
        return _affected(await self._execute(SQL_PURGE_RATE_LIMITS, now, batch_size))

    async def purge_expired_bff_sessions(self, *, now: datetime, batch_size: int) -> int:
        return _affected(await self._execute(SQL_PURGE_SESSIONS, now, batch_size))

    async def count_session_rows(self) -> int:
        record = await self._fetchrow(SQL_COUNT_ACTIVE_SESSION_ROWS)
        return 0 if record is None else int(record["n"])

    async def close(self) -> None:
        if self._pool is not None:
            try:
                await self._pool.close()
            finally:
                self._pool = None


def _affected(command_tag: Any) -> int:
    """asyncpg ``execute`` returns a tag like ``DELETE 3``; parse the count."""
    if isinstance(command_tag, int):
        return command_tag
    text = str(command_tag or "")
    parts = text.split()
    if parts and parts[-1].isdigit():
        return int(parts[-1])
    return 0
