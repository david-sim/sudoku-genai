"""Shared Anti-Knight golden-vector loader (TS/Python fixture parity, REQ-091(8)).

Single source of truth is ``shared/variants/anti_knight-v1.json`` (consumed by
``src/__tests__/antiKnightFixture.test.ts`). That directory is **not part of the
T-005 worktree revision** (it is untracked on ``main`` at the time of writing),
so this module falls back to a byte-identical vendored copy under
``api/tests/fixtures/`` and both files are compared whenever the canonical one
is present (``api/tests/test_rules_parity.py``), which turns the vendored copy
into a drift detector instead of a second source of truth.

Resolution order:

1. ``SUDOKU_SHARED_VARIANTS_DIR`` environment override (CI / integration),
2. ``<repo>/shared/variants/anti_knight-v1.json`` (canonical),
3. ``<repo>/api/tests/fixtures/anti_knight-v1.json`` (vendored copy).
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path

RULES_DIR = Path(__file__).resolve().parent
API_DIR = RULES_DIR.parent
REPO_ROOT = API_DIR.parent

FIXTURE_NAME = "anti_knight-v1.json"
CANONICAL_PATH = REPO_ROOT / "shared" / "variants" / FIXTURE_NAME
VENDORED_PATH = API_DIR / "tests" / "fixtures" / FIXTURE_NAME


class FixtureError(RuntimeError):
    """The shared fixture is missing or structurally unusable."""


@dataclass(frozen=True)
class SharedFixture:
    path: Path
    sha256: str
    data: dict

    @property
    def variant(self) -> str:
        return self.data["variant"]

    @property
    def variant_version(self) -> int:
        return self.data["variantVersion"]

    @property
    def enabled_sizes(self) -> list[int]:
        return list(self.data["enabledSizes"])

    @property
    def knight_offsets(self) -> list[list[int]]:
        return [list(pair) for pair in self.data["rule"]["knightOffsets"]]

    @property
    def cases(self) -> list[dict]:
        return list(self.data["cases"])

    def peers(self, size: int) -> list[list[list[int]]]:
        key = str(size)
        if key not in self.data["peers"]:
            raise FixtureError(f"fixture has no peer list for size {size}")
        return [list(pair) for pair in self.data["peers"][key]]


def candidate_paths() -> list[Path]:
    override = (os.environ.get("SUDOKU_SHARED_VARIANTS_DIR") or "").strip()
    paths: list[Path] = []
    if override:
        paths.append(Path(override) / FIXTURE_NAME)
    paths.append(CANONICAL_PATH)
    paths.append(VENDORED_PATH)
    return paths


def load_shared_fixture(*, prefer: Path | None = None) -> SharedFixture:
    """Load and structurally validate the fixture. Never mutates the file."""
    search = [prefer] if prefer is not None else candidate_paths()
    chosen: Path | None = None
    for path in search:
        if path is not None and path.is_file():
            chosen = path
            break
    if chosen is None:
        raise FixtureError(
            "shared anti-knight fixture not found (checked shared/variants and "
            "api/tests/fixtures)"
        )
    raw = chosen.read_bytes()
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise FixtureError("shared anti-knight fixture is not valid JSON") from exc
    _validate_shape(data)
    return SharedFixture(
        path=chosen, sha256=hashlib.sha256(raw).hexdigest(), data=data
    )


def _validate_shape(data: object) -> None:
    if not isinstance(data, dict):
        raise FixtureError("fixture root must be an object")
    for field in ("variant", "variantVersion", "rule", "enabledSizes", "sizes", "cases", "peers"):
        if field not in data:
            raise FixtureError(f"fixture missing required field {field!r}")
    if data["variant"] != "anti_knight" or data["variantVersion"] != 1:
        raise FixtureError("fixture variant/variantVersion mismatch")
    if not isinstance(data["rule"], dict) or "knightOffsets" not in data["rule"]:
        raise FixtureError("fixture rule.knightOffsets missing")
    if len(data["rule"]["knightOffsets"]) != 8:
        raise FixtureError("fixture must declare exactly 8 knight offsets")
    if not isinstance(data["cases"], list) or not data["cases"]:
        raise FixtureError("fixture cases must be a non-empty list")
    for case in data["cases"]:
        for field in ("id", "size", "variant", "grid", "expect"):
            if not isinstance(case, dict) or field not in case:
                raise FixtureError("fixture case is malformed")
    if not isinstance(data["peers"], dict) or not data["peers"]:
        raise FixtureError("fixture peers must be a non-empty object")
