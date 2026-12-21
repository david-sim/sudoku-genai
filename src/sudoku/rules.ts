// Anti-Knight rule helpers (REQ-091, spec section 16.10.7).
// A knight's move is (|dr|, |dc|) in {(1, 2), (2, 1)} for all eight signed
// offsets. Cell coordinates are 0-based internally.

export const KNIGHT_DELTAS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];

// In-bounds knight neighbours of (row, col) for a grid of the given size.
export function knightNeighbors(
  row: number,
  col: number,
  size: number
): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (const delta of KNIGHT_DELTAS) {
    const nextRow = row + delta[0];
    const nextCol = col + delta[1];
    if (nextRow >= 0 && nextRow < size && nextCol >= 0 && nextCol < size) {
      result.push([nextRow, nextCol]);
    }
  }
  return result;
}

// Scans a grid for any pair of knight-move-apart cells holding the same
// non-zero symbol.
export function findKnightConflict(
  grid: number[][],
  size: number
): Array<[number, number]> | null {
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (grid[row][col] === 0) continue;
      for (const [nextRow, nextCol] of knightNeighbors(row, col, size)) {
        if (grid[nextRow][nextCol] === grid[row][col]) {
          return [[row, col], [nextRow, nextCol]];
        }
      }
    }
  }
  return null;
}
