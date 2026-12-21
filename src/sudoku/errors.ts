export class SudokuError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SudokuError';
  }
}

export class InvalidGridError extends SudokuError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidGridError';
  }
}

export class UnsupportedSizeError extends SudokuError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedSizeError';
  }
}

export class UnsupportedVariantError extends SudokuError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedVariantError';
  }
}

export class InvalidVariantVersionError extends SudokuError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidVariantVersionError';
  }
}

export class GenerationFailedError extends SudokuError {
  readonly code = 'GENERATION_FAILED';

  constructor(message: string) {
    super(message);
    this.name = 'GenerationFailedError';
  }
}
