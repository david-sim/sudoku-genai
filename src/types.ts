export type GridSize = 4 | 6 | 9 | 12 | 16;
export type Difficulty = 'easy' | 'hard';

export interface Cell {
  value: number;
  isFixed: boolean;
  row: number;
  col: number;
}

export interface GameState {
  grid: Cell[][];
  size: GridSize;
  difficulty?: Difficulty;
  isPremium: boolean;
  startTime: number;
  elapsedTime: number;
  isComplete: boolean;
}

export interface SudokuConfig {
  size: GridSize;
  difficulty?: Difficulty;
}
