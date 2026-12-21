# Shared variant fixtures

Shared, implementation-agnostic fixture data for rule variants. The current
file is `anti_knight-v1.json` (Anti-Knight, REQ-091).

Both the TypeScript implementation (T-011) and the Python server rule
implementation (T-028) consume the same JSON file. The file must not contain
TypeScript- or Python-specific assumptions: grids are plain arrays of
arrays of integers, expected results are data, not code.

## Schema (anti_knight-v1.json)

```json
{
  "variant": "anti_knight",
  "variantVersion": 1,
  "rule": {
    "name": "anti_knight",
    "description": "...",
    "knightOffsets": [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]]
  },
  "enabledSizes": [9, 12],
  "sizes": [9, 12],
  "cases": [ ... ]
}
```

Top-level fields:

- `variant`: variant identifier (`anti_knight`).
- `variantVersion`: rule version (currently `1`).
- `rule`: rule description and the eight knight offsets.
- `enabledSizes` / `sizes`: grid sizes the variant applies to.
- `cases`: golden test vectors.
- `peers`: knight peer lists per supported size. `peers["9"]` and
  `peers["12"]` are arrays of `[cell, neighbour]` coordinate pairs, one
  entry per directed knight neighbour relation.

Each case:

- `id`: stable identifier.
- `size`: grid size in cells (9 or 12).
- `variant`: variant name (`anti_knight`).
- `grid`: 2D array of integers; `0` means an empty cell.
- `expect`: expected results:
  - `valid`: whether the grid satisfies the rule set (for `anti_knight`,
    row/column/box plus the knight rule).
  - `reason` (invalid grids only): `anti_knight_conflict`,
    `row_conflict`, `column_conflict` or `box_conflict`.
  - `complete` (optional): the grid has no empty cells.
  - `solutionCount` (optional): exact number of solutions (early-stop
    counting at 2 is not assumed; the verifier may count exactly).
  - `minSolutionCount` (optional): lower bound on the number of solutions.
- `solution` (optional): the solution grid of a `unique-puzzle` case; it
  must be complete and consistent with the puzzle clues.

## Case types

- `ak-<n>x<n>-complete-solution`: complete grid, exactly one solution.
- `ak-<n>x<n>-classic-valid-anti-knight-invalid`: classic-valid (row/column/
  box only) but violating the knight rule.
- `ak-<n>x<n>-classic-valid-partial`: valid under classic and anti-Knight,
  underconstrained (at least two solutions).
- `ak-<n>x<n>-unique-puzzle`: unique anti-Knight puzzle plus its solution.
- `ak-<n>x<n>-multi-solution`: underconstrained grid (at least two
  solutions).
- `<size>`-specific `row_conflict`: duplicate in a row.

The TypeScript side evaluates these vectors in
`src/__tests__/antiKnightFixture.test.ts`; the Python side (T-028) must
recompute validity and solution counts independently and compare.
