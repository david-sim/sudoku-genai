import { describe, it, expect } from 'vitest';
import { Cell, GridSize, SessionState } from '../types';
import {
  applyMove,
  createSessionState,
  derivePuzzleSnapshot,
  gridToNumbers,
  isSessionComplete,
  resetSession,
  toCompactMove,
  toGameState,
  undoMove,
} from '../state/session';
import { RETAINED_MOVES_LIMIT } from '../state/limits';
import {
  FIXED_NOW,
  TEST_CREATED_AT,
  TEST_SESSION_ID,
  completeClassicWithKnightConflict,
  emptyCells,
  puzzleCells,
  solveEmptyGrid,
  TEST_UPDATED_AT,
} from './helpers/stateFixtures';

function createSession(
  size: GridSize,
  clues: Array<[number, number, number]>,
  extra?: Partial<Parameters<typeof createSessionState>[0]>
): SessionState {
  return createSessionState({
    sessionId: TEST_SESSION_ID,
    size,
    initialGrid: puzzleCells(size, clues),
    now: FIXED_NOW,
    ...extra,
  });
}

function emptyCoordinates(session: SessionState): Array<[number, number]> {
  const coords: Array<[number, number]> = [];
  for (let row = 0; row < session.size; row++) {
    for (let col = 0; col < session.size; col++) {
      if (!session.grid[row][col].isFixed) coords.push([row, col]);
    }
  }
  return coords;
}

function fillSolution(session: SessionState, solution: number[][]): SessionState {
  let current = session;
  for (const [row, col] of emptyCoordinates(session)) {
    const result = applyMove(current, row, col, solution[row][col]);
    expect(result.applied).toBe(true);
    current = result.state;
  }
  return current;
}

describe('session state model', () => {
  it('creates a session with a canonical puzzle snapshot independent of the grid', () => {
    const session = createSession(4, [[0, 0, 1], [1, 3, 4]]);
    expect(session.puzzle).toEqual([
      [1, 0, 0, 0],
      [0, 0, 0, 4],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect(session.grid[0][0]).toMatchObject({ value: 1, isFixed: true, row: 0, col: 0 });
    expect(session.grid[0][1]).toMatchObject({ value: 0, isFixed: false });
    expect(session.variant).toBe('classic');
    expect(session.variantVersion).toBe(1);
    expect(session.moves).toEqual([]);
    expect(session.isComplete).toBe(false);

    const moved = applyMove(session, 0, 1, 2);
    expect(moved.applied).toBe(true);
    expect(moved.state.grid[0][1].value).toBe(2);
    // Puzzle snapshot never changes when the mutable grid changes.
    expect(moved.state.puzzle).toEqual(session.puzzle);
  });

  it('derivePuzzleSnapshot keeps only fixed clue values', () => {
    const cells = emptyCells(4);
    cells[0][1] = { value: 3, isFixed: true, row: 0, col: 1 };
    cells[2][2] = { value: 4, isFixed: false, row: 2, col: 2 };
    const snapshot = derivePuzzleSnapshot(cells);
    expect(snapshot[0][1]).toBe(3);
    expect(snapshot[2][2]).toBe(0);
  });

  it('rejects unsupported variant/size combinations at creation', () => {
    const base = {
      sessionId: TEST_SESSION_ID,
      initialGrid: emptyCells(4),
      now: FIXED_NOW,
    };
    expect(() =>
      createSessionState({ ...base, size: 4, variant: 'anti_knight' })
    ).toThrowError(/Anti-Knight/);
    expect(() =>
      createSessionState({ ...base, size: 4, variantVersion: 2 })
    ).toThrowError(/variant version/);
    expect(() =>
      createSessionState({ ...base, size: 4, difficulty: 'easy' })
    ).toThrowError(/Difficulty/);
  });

  it('applyMove rejects out-of-bounds coordinates and invalid values', () => {
    const session = createSession(4, [[0, 0, 1]]);
    expect(applyMove(session, -1, 0, 2)).toMatchObject({ applied: false, reason: 'OUT_OF_BOUNDS' });
    expect(applyMove(session, 4, 0, 2)).toMatchObject({ applied: false, reason: 'OUT_OF_BOUNDS' });
    expect(applyMove(session, 0, 1, 5)).toMatchObject({ applied: false, reason: 'INVALID_VALUE' });
    expect(applyMove(session, 0, 1, -1)).toMatchObject({ applied: false, reason: 'INVALID_VALUE' });
    expect(applyMove(session, 0, 1, 1.5)).toMatchObject({ applied: false, reason: 'INVALID_VALUE' });
    expect(applyMove(session, 0, 1, 0)).toMatchObject({ applied: false, reason: 'UNCHANGED' });
  });

  it('fixed clues are immutable', () => {
    const session = createSession(4, [[0, 0, 1]]);
    const result = applyMove(session, 0, 0, 2);
    expect(result.applied).toBe(false);
    expect(result.reason).toBe('FIXED_CELL');
    expect(result.state).toBe(session);
    expect(result.state.grid[0][0].value).toBe(1);
  });

  it('apply, undo and reset preserve invariants', () => {
    const session = createSession(4, [[0, 0, 1]], { elapsedMs: 4500 });
    const first = applyMove(session, 1, 1, 2);
    expect(first.applied).toBe(true);
    expect(first.state.moves).toEqual([[1, 1, 0, 2]]);
    expect(gridToNumbers(first.state.grid)[1][1]).toBe(2);

    const second = applyMove(first.state, 1, 1, 3);
    expect(second.state.moves).toEqual([
      [1, 1, 0, 2],
      [1, 1, 2, 3],
    ]);

    const undone = undoMove(second.state);
    expect(undone.moves).toEqual([[1, 1, 0, 2]]);
    expect(undone.grid[1][1].value).toBe(2);

    const undoneAgain = undoMove(undone);
    expect(undoneAgain.moves).toEqual([]);
    expect(undoneAgain.grid[1][1].value).toBe(0);
    // Undo on empty history is a no-op.
    expect(undoMove(undoneAgain)).toBe(undoneAgain);

    const reset = resetSession(second.state, { timerStatus: 'paused' });
    expect(reset.grid[0][0]).toMatchObject({ value: 1, isFixed: true });
    expect(reset.grid[1][1].value).toBe(0);
    expect(reset.puzzle).toEqual(session.puzzle);
    expect(reset.elapsedMs).toBe(0);
    expect(reset.timerStatus).toBe('paused');
    expect(reset.moves).toEqual([]);
    expect(reset.movesTruncated).toBe(false);
    expect(reset.droppedMoveCount).toBe(0);
    expect(reset.isComplete).toBe(false);
    // Reset does not mutate the input state.
    expect(second.state.grid[1][1].value).toBe(3);
  });

  it('bounds retained move history and reports truncation', () => {
    let state = createSession(4, []);
    for (let i = 0; i < RETAINED_MOVES_LIMIT + 5; i++) {
      const result = applyMove(state, 0, 1, i % 2 === 0 ? 1 : 2);
      expect(result.applied).toBe(true);
      state = result.state;
    }
    expect(state.moves).toHaveLength(RETAINED_MOVES_LIMIT);
    expect(state.movesTruncated).toBe(true);
    expect(state.droppedMoveCount).toBe(5);
    // The retained window is the most recent moves; undo restores the last one.
    const lastMove = state.moves[state.moves.length - 1];
    const expectedPrevious = lastMove[2];
    const undone = undoMove(state);
    expect(undone.grid[0][1].value).toBe(expectedPrevious);
    // Truncation markers persist across undo and clear on reset.
    expect(undone.movesTruncated).toBe(true);
    expect(undone.droppedMoveCount).toBe(5);
    const reset = resetSession(state);
    expect(reset.movesTruncated).toBe(false);
    expect(reset.droppedMoveCount).toBe(0);
  });

  it('detects completion for classic 4/6/9/12', () => {
    for (const size of [4, 6, 9, 12] as GridSize[]) {
      const solution = solveEmptyGrid(size);
      const session = createSession(size, [[0, 0, solution[0][0]]]);
      const empties = emptyCoordinates(session);
      let current = session;
      for (let i = 0; i < empties.length; i++) {
        const [row, col] = empties[i];
        current = applyMove(current, row, col, solution[row][col]).state;
        if (i === empties.length - 2) {
          // One cell still empty: not complete.
          expect(isSessionComplete(current)).toBe(false);
          expect(current.isComplete).toBe(false);
        }
      }
      expect(current.isComplete).toBe(true);
      expect(isSessionComplete(current)).toBe(true);
    }
  });

  it('detects completion for Anti-Knight 9/12 without accepting classic-only solutions', () => {
    for (const size of [9, 12] as GridSize[]) {
      const solution = solveEmptyGrid(size, 'anti_knight');
      const session = createSession(size, [[0, 0, solution[0][0]]], {
        variant: 'anti_knight',
        variantVersion: 1,
        difficulty: 'easy',
      });
      const completed = fillSolution(session, solution);
      expect(completed.isComplete).toBe(true);

      // A complete classic-valid grid with a knight conflict must not count.
      const conflicting = completeClassicWithKnightConflict(size);
      const invalidSession = createSession(
        size,
        [[0, 0, conflicting[0][0]]],
        { variant: 'anti_knight', variantVersion: 1, difficulty: 'easy' }
      );
      const filled = fillSolution(invalidSession, conflicting);
      expect(isSessionComplete(filled)).toBe(false);
      expect(filled.isComplete).toBe(false);
    }
  });

  it('does not report completion for an incomplete grid', () => {
    const session = createSession(9, [[0, 0, 1]]);
    expect(isSessionComplete(session)).toBe(false);
  });

  it('adapts to the existing GameState shape without breaking component fields', () => {
    let session = createSession(4, [[0, 0, 1]], { elapsedMs: 3200, timerStatus: 'paused' });
    session = applyMove(session, 1, 1, 2).state;
    const gameState = toGameState(session);
    expect(gameState.size).toBe(4);
    expect(gameState.elapsedTime).toBe(3);
    expect(gameState.isComplete).toBe(false);
    expect(gameState.variant).toBe('classic');
    expect(gameState.variantVersion).toBe(1);
    expect(gameState.grid[1][1]).toMatchObject({ value: 2, isFixed: false });
    expect(gameState.moveHistory).toEqual([
      { row: 1, col: 1, previousValue: 0, newValue: 2 },
    ]);
    expect(toCompactMove(gameState.moveHistory[0])).toEqual([1, 1, 0, 2]);
    // The adapter returns a fresh grid copy.
    gameState.grid[0][0].value = 4;
    expect(session.grid[0][0].value).toBe(1);
  });

  it('uses deterministic timestamps when a clock is injected', () => {
    const session = createSessionState({
      sessionId: TEST_SESSION_ID,
      size: 4,
      initialGrid: puzzleCells(4, [[0, 0, 1]]),
      now: () => new Date(TEST_UPDATED_AT),
      createdAt: TEST_CREATED_AT,
    });
    expect(session.createdAt).toBe(TEST_CREATED_AT);
    expect(session.updatedAt).toBe(TEST_UPDATED_AT);
    const cell: Cell = session.grid[0][0];
    expect(cell.isFixed).toBe(true);
  });
});
