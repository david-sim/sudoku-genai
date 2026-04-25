export type GridSize = 4 | 6 | 9;
export type Difficulty = 'easy' | 'hard';

export interface Cell {
  value: number;
  isFixed: boolean;
  row: number;
  col: number;
}

export interface Move {
  row: number;
  col: number;
  previousValue: number;
  newValue: number;
}

export interface GameState {
  grid: Cell[][];
  size: GridSize;
  difficulty?: Difficulty;
  startTime: number;
  elapsedTime: number;
  isComplete: boolean;
  moveHistory: Move[];
}

export interface SudokuConfig {
  size: GridSize;
  difficulty?: Difficulty;
}
