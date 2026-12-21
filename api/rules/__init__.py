"""Server-side Sudoku rule engine for the sudoku-genai BFF (T-005).

Authoritative design: ``docs/ARCHITECTURE.md`` §4.5 (completion verification)
and ``docs/harness/TECHNICAL_SPEC.md`` §16.10.7 (Anti-Knight, REQ-091(5)).

The client computes rule validity for UX only; **this package is the only
thing the server trusts**. Behaviour is kept in lock-step with the read-only
TypeScript reference (``src/sudoku/rules.ts`` + ``src/sudoku/solverCore.ts``)
and both implementations consume the same shared golden vectors in
``shared/variants/anti_knight-v1.json`` (see :mod:`rules.fixture` and
``api/tests/test_rules_parity.py``).

Modules
-------
``geometry``      grid geometry, box indexing, knight peer generation
``grid``          rule validation (row/column/box + Anti-Knight), conflict reasons
``solver``        bitmask/MRV solution counter with a fail-closed time budget
``verification``  §4.5 completion verification entry point
``fixture``       shared golden-vector loader (canonical file, vendored fallback)
"""

from rules.verification import (
    COMPLETION_VERIFY_BUDGET_MS,
    VerificationOutcome,
    verify_completion,
)

__all__ = [
    "COMPLETION_VERIFY_BUDGET_MS",
    "VerificationOutcome",
    "verify_completion",
]
