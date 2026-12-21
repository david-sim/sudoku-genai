"""sudoku-genai BFF application package (T-005).

FastAPI "Backend For Frontend" for Option C + session model S1:
``docs/ARCHITECTURE.md`` §4 (API contracts) and §5 (auth/identity),
``docs/harness/TECHNICAL_SPEC.md`` §16.10.3 / §16.10.4 / §16.10.6.

Layout::

    main.py         app factory + middleware (headers, payload cap, logging)
    deps.py         dependency container (test seam: everything is injected)
    errors.py       §4.1 error envelope + status/SQLSTATE mapping
    security.py     S1 cookies, CSRF/Origin gate, trusted client-IP hashing
    session.py      bff_sessions lifecycle (idle/absolute, refresh, revocation)
    supabase.py     Supabase Auth/Data/Admin HTTP clients (httpx)
    jwt_verify.py   Supabase access-token verification against JWKS
    ratelimit.py    Postgres-backed fixed-window buckets (§4.6)
    idempotency.py  72-hour idempotency store (§4.6)
    validation.py   allowlist validation of session payloads (§4.4)
    routes_auth.py  /api/auth/{start,callback,session,signout}
    routes_data.py  /api/v1/*
    redaction.py    log redaction (§6.3 A5, REQ-080)
"""
