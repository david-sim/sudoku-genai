"""Strict request validation (§4.4 allowlists). Pydantic v2, extra=forbid.

Unknown client-supplied owner/status/version/counters/timestamps are rejected;
`sessionId` must be UUIDv4 (client-generated for idempotent create); sizes,
difficulties, variants, schema versions and timer states are allowlisted;
grids are N x N integer matrices 0..N with fixed clues preserved in the grid;
moves are bounded [row, col, previous, next] 4-tuples (≤ 5,000).
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .errors import ApiError

ALLOWED_SIZES = (4, 6, 9, 12)
ALLOWED_VARIANTS = ("classic", "anti_knight")
ANTI_KNIGHT_SIZES = (9, 12)
ALLOWED_SCHEMA_VERSIONS = (1, 2)
DIFFICULTIES = ("easy", "hard")
TIMER_STATUSES = ("running", "paused", "complete")


def _reject(detail: str, code: str = "VALIDATION_FAILED") -> None:
    raise ApiError(code, detail=detail)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SessionPayload(StrictModel):
    sessionId: str
    schemaVersion: int
    size: int
    difficulty: Optional[Literal["easy", "hard"]] = None
    variant: Literal["classic", "anti_knight"] = "classic"
    variantVersion: int = 1
    puzzle: list[list[int]]
    grid: list[list[int]]
    elapsedMs: int = Field(ge=0)
    timerStatus: Literal["running", "paused", "complete"] = "running"
    moves: list[list[int]] = Field(default_factory=list, max_length=5_000)
    mistakes: int = Field(default=0, ge=0)
    hintsUsed: int = Field(default=0, ge=0)
    isComplete: Optional[bool] = None  # accepted shape must never claim completion

    @field_validator("sessionId")
    @classmethod
    def _uuid_v4(cls, value: str) -> str:
        import uuid as _uuid

        try:
            parsed = _uuid.UUID(value)
        except (ValueError, AttributeError, TypeError):
            _reject("SESSION_ID")
        if parsed.version != 4:
            _reject("SESSION_ID")
        return str(parsed)

    @field_validator("schemaVersion")
    @classmethod
    def _schema(cls, value: int) -> int:
        if value not in ALLOWED_SCHEMA_VERSIONS:
            _reject("ARGS", "UNSUPPORTED_SCHEMA_VERSION")
        return value

    @field_validator("size")
    @classmethod
    def _size(cls, value: int) -> int:
        if value not in ALLOWED_SIZES:
            _reject("SIZE")
        return value

    @field_validator("variantVersion")
    @classmethod
    def _variant_version(cls, value: int) -> int:
        if value != 1:
            _reject("ARGS", "UNSUPPORTED_VARIANT")
        return value

    @field_validator("isComplete")
    @classmethod
    def _not_complete(cls, value: Optional[bool]) -> Optional[bool]:
        if value is True:
            # active saves may never claim completion (§4.4; REQ-056)
            _reject("IS_COMPLETE")
        return value

    @field_validator("puzzle", "grid")
    @classmethod
    def _no_bool_cells(cls, value: list[list[int]]) -> list[list[int]]:
        for row in value:
            for cell in row:
                if isinstance(cell, bool):
                    _reject("MATRIX")
        return value

    @model_validator(mode="after")
    def _cross_checks(self) -> "SessionPayload":
        if self.variant == "anti_knight" and self.size not in ANTI_KNIGHT_SIZES:
            _reject("VARIANT", "UNSUPPORTED_VARIANT")
        n = self.size
        for name, matrix in (("PUZZLE", self.puzzle), ("GRID", self.grid)):
            if len(matrix) != n or any(
                len(row) != n or any(not isinstance(c, int) or not 0 <= c <= n for c in row)
                for row in matrix
            ):
                _reject(name)
        # fixed clues immutable and preserved inside grid (§4.4 / REQ-050)
        for r in range(n):
            for c in range(n):
                clue = self.puzzle[r][c]
                if clue and self.grid[r][c] != clue:
                    _reject("CLUES")
        for move in self.moves:
            if len(move) != 4 or any(
                isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in move
            ):
                _reject("MOVES")
            row, col = move[0], move[1]
            if row >= n or col >= n:
                _reject("MOVES")
        return self


class PutSessionBody(StrictModel):
    session: SessionPayload
    expectedVersion: int = Field(ge=0)

    @model_validator(mode="after")
    def _create_shape(self) -> "PutSessionBody":
        return self


class CompleteBody(StrictModel):
    expectedVersion: int = Field(ge=0)
    elapsedMs: Optional[int] = Field(default=None, ge=0)
    mistakes: Optional[int] = Field(default=None, ge=0)
    hintsUsed: Optional[int] = Field(default=None, ge=0)


def parse_json_body(raw: bytes, model: type[StrictModel]) -> Any:
    import json as _json

    try:
        data = _json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        _reject("BODY")
    if not isinstance(data, dict):
        _reject("BODY")
    try:
        return model.model_validate(data)
    except ApiError:
        raise
    except Exception:
        _reject("BODY")


def session_payload(model: SessionPayload) -> dict:
    """Canonical RPC payload (camelCase, no client-controlled server fields)."""
    return {
        "sessionId": model.sessionId,
        "schemaVersion": model.schemaVersion,
        "size": model.size,
        "difficulty": model.difficulty,
        "variant": model.variant,
        "variantVersion": model.variantVersion,
        "puzzle": model.puzzle,
        "grid": model.grid,
        "elapsedMs": model.elapsedMs,
        "timerStatus": model.timerStatus,
        "moves": model.moves,
        "mistakes": model.mistakes,
        "hintsUsed": model.hintsUsed,
    }


def check_payload_size(payload: dict) -> None:
    """BFF-side 65,536 B guard on the RPC payload (mirrors DB check 45007)."""
    import json as _json

    if len(_json.dumps(payload, separators=(",", ":")).encode("utf-8")) > 65_536:
        raise ApiError("PAYLOAD_TOO_LARGE")
