"""Single-service SPA serving helpers (T-052 design / T-053 — REQ-086, REQ-040).

Implements the approved single-service fallback (TECHNICAL_SPEC §16.10.2.2):
one FastAPI app serves both ``/api/*`` and the built Vite SPA (``dist/``) from
a single origin, replacing the Render static-site ``/api/*`` rewrite that
failed the SA-13 Host/Origin verification. Routing split:

* ``/api/*`` stays owned by the auth/data routers (registered before the
  mount, so they always match first).
* ``/assets/*`` and any other existing file under ``dist/`` is served by the
  ``StaticFiles`` mount (real files win).
* Everything else (client-side routes such as ``/play/<id>``) misses the
  mount; ``app.main``'s 404 handler answers non-API, non-asset GET/HEAD misses
  with ``index.html``. API/asset misses and every non-GET stay JSON errors.

Path-traversal is contained twice over: Starlette ``StaticFiles`` normalizes
``..`` segments and re-checks the resolved path against the served directory
(``os.path.commonpath``), and the namespace predicates below keep ``/api`` and
``/assets`` misses out of the SPA fallback. Cache classes live in
``app.security`` (``SPA_DOC_CACHE_CONTROL`` / ``SPA_ASSET_CACHE_CONTROL``).
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional, Union

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

# api/app/static.py -> parents[2] is the repository root; `npm run build`
# writes dist/ there (the Render build runs from the repo root — T-052).
_REPO_ROOT = Path(__file__).resolve().parents[2]


def resolve_dist_dir(static_dir: Union[str, Path, None] = None) -> Optional[Path]:
    """Locate the SPA build directory; ``None`` disables SPA serving.

    Precedence: explicit ``static_dir`` argument > ``STATIC_DIR`` /
    ``DIST_DIR`` environment > repo-root ``dist/``. A candidate is accepted
    only when it contains ``index.html`` — a missing or partial build (e.g.
    API-only dev checkout) must not half-serve, so startup stays green and
    every non-API path simply 404s as JSON, exactly as before this feature.
    """
    if static_dir is not None and str(static_dir):
        candidate = Path(static_dir)
    else:
        env = (os.environ.get("STATIC_DIR") or os.environ.get("DIST_DIR") or "").strip()
        candidate = Path(env) if env else _REPO_ROOT / "dist"
    try:
        if candidate.is_dir() and (candidate / "index.html").is_file():
            return candidate
    except OSError:  # unreadable/malformed path: fail closed, API-only
        return None
    return None


def is_api_path(path: str) -> bool:
    """The API namespace: exact ``/api`` or anything under ``/api/``."""
    return path == "/api" or path.startswith("/api/")


def is_asset_path(path: str) -> bool:
    """Content-hashed SPA asset namespace (immutable cache class)."""
    return path.startswith("/assets/")


def mount_spa(app: FastAPI, dist_dir: Path) -> None:
    """Mount ``dist/`` at ``/`` and record the SPA shell for the 404 handler.

    Call this **after** ``include_router`` for the auth/data routers: routes
    registered earlier win, so ``/api/*`` never reaches the mount. The mount
    serves real files only (``html=False``); the shell fallback for unknown
    client-side routes is the app-level 404 handler in ``app.main``.
    """
    app.mount("/", StaticFiles(directory=str(dist_dir)), name="spa")
    app.state.spa_index = dist_dir / "index.html"
