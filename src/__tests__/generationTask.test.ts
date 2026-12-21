import { describe, it, expect, vi } from 'vitest';
import { Cell, Difficulty, GridSize, Variant } from '../types';
import {
  GenerationFailedError,
  UnsupportedSizeError,
  UnsupportedVariantError,
} from '../sudoku/errors';
import { GenerationProgress, GeneratorOptions } from '../sudokuGenerator';
import { mapGenerationError, runGenerationTask } from '../workers/generationTask';
import type { GeneratePuzzle } from '../workers/generationTask';

function emptyCells(size: GridSize): Cell[][] {
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => ({
      value: 0,
      isFixed: false,
      row,
      col,
    }))
  );
}

function stubGenerate(
  puzzle: Cell[][],
  onCall?: (options: GeneratorOptions | undefined) => void
) {
  return (
    _size: GridSize,
    _difficulty?: Difficulty,
    options?: GeneratorOptions
  ): Cell[][] => {
    onCall?.(options);
    return puzzle;
  };
}

describe('runGenerationTask', () => {
  it('runs the synchronous generator and returns result metadata', () => {
    const cells = emptyCells(4);
    const generate = stubGenerate(cells);
    const outcome = runGenerationTask(
      {
        type: 'generate',
        requestId: 'req-1',
        size: 4,
        difficulty: 'easy',
        variant: 'classic',
        variantVersion: 1,
      },
      { generate }
    );
    expect(outcome).toEqual({
      type: 'result',
      requestId: 'req-1',
      puzzle: cells,
      size: 4,
      difficulty: 'easy',
      variant: 'classic',
      variantVersion: 1,
    });
  });

  it('forwards normalized variant metadata and progress events', () => {
    const cells = emptyCells(9);
    const progress: GenerationProgress[] = [];
    let receivedVariant: Variant | undefined;
    let receivedVersion: number | undefined;
    const generate = stubGenerate(cells, (options) => {
      receivedVariant = options?.variant;
      receivedVersion = options?.variantVersion;
      options?.onProgress?.({ phase: 'start', percent: 0 });
      options?.onProgress?.({ phase: 'filling', percent: 10 });
      options?.onProgress?.({ phase: 'removing', percent: 40 });
      options?.onProgress?.({ phase: 'validating', percent: 90 });
    });

    const outcome = runGenerationTask(
      {
        type: 'generate',
        requestId: 'req-2',
        size: 9,
        difficulty: 'hard',
        variant: 'anti_knight',
      },
      { generate, onProgress: (p) => progress.push(p) }
    );

    expect(receivedVariant).toBe('anti_knight');
    expect(receivedVersion).toBe(1);
    expect(progress.map((p) => p.phase)).toEqual([
      'start',
      'filling',
      'removing',
      'validating',
    ]);
    expect(outcome.type).toBe('result');
    if (outcome.type === 'result') {
      expect(outcome.variant).toBe('anti_knight');
      expect(outcome.variantVersion).toBe(1);
      expect(outcome.difficulty).toBe('hard');
    }
  });

  it('uses the real synchronous engine for a small classic puzzle', () => {
    const outcome = runGenerationTask({
      type: 'generate',
      requestId: 'req-real',
      size: 4,
      difficulty: 'easy',
    });
    expect(outcome.type).toBe('result');
    if (outcome.type === 'result') {
      expect(outcome.puzzle).toHaveLength(4);
      expect(outcome.size).toBe(4);
      expect(outcome.variant).toBe('classic');
      expect(outcome.variantVersion).toBe(1);
    }
  });

  it('returns structured errors for invalid and unsupported requests', () => {
    const invalid = runGenerationTask({ type: 'generate', size: 4 });
    expect(invalid.type).toBe('error');
    if (invalid.type === 'error') expect(invalid.code).toBe('INVALID_REQUEST');

    const unsupportedSize = runGenerationTask({
      type: 'generate',
      requestId: 'req-3',
      size: 16,
    });
    expect(unsupportedSize.type).toBe('error');
    if (unsupportedSize.type === 'error') {
      expect(unsupportedSize.code).toBe('UNSUPPORTED_SIZE');
      expect(unsupportedSize.requestId).toBe('req-3');
    }

    const unsupportedVariant = runGenerationTask({
      type: 'generate',
      requestId: 'req-4',
      size: 4,
      variant: 'anti_knight',
    });
    expect(unsupportedVariant.type).toBe('error');
    if (unsupportedVariant.type === 'error') {
      expect(unsupportedVariant.code).toBe('UNSUPPORTED_VARIANT');
    }
  });

  it('maps generation failures to safe structured codes without leaking details', () => {
    const timeoutCall = runGenerationTask(
      { type: 'generate', requestId: 'r1', size: 4 },
      {
        generate: () => {
          throw new GenerationFailedError('Generation budget exceeded at secret-path');
        },
      }
    );
    expect(timeoutCall.type).toBe('error');
    if (timeoutCall.type === 'error') {
      expect(timeoutCall.code).toBe('GENERATION_TIMEOUT');
      expect(timeoutCall.message).not.toContain('secret-path');
      expect(timeoutCall.message).not.toContain('budget exceeded');
    }

    const failedCall = runGenerationTask(
      { type: 'generate', requestId: 'r2', size: 4 },
      {
        generate: () => {
          throw new GenerationFailedError('Generated puzzle does not have a unique solution');
        },
      }
    );
    expect(failedCall.type).toBe('error');
    if (failedCall.type === 'error') expect(failedCall.code).toBe('GENERATION_FAILED');

    const unexpectedCall = runGenerationTask(
      { type: 'generate', requestId: 'r3', size: 4 },
      {
        generate: () => {
          throw new Error('internal stack / secret token');
        },
      }
    );
    expect(unexpectedCall.type).toBe('error');
    if (unexpectedCall.type === 'error') {
      expect(unexpectedCall.code).toBe('GENERATION_FAILED');
      expect(unexpectedCall.message).not.toContain('secret');
      expect(unexpectedCall.message).not.toContain('internal');
    }
  });

  it('maps generator error classes directly', () => {
    expect(mapGenerationError(new UnsupportedSizeError('x')).code).toBe(
      'UNSUPPORTED_SIZE'
    );
    expect(mapGenerationError(new UnsupportedVariantError('x')).code).toBe(
      'UNSUPPORTED_VARIANT'
    );
    expect(mapGenerationError(new GenerationFailedError('budget reached')).code).toBe(
      'GENERATION_TIMEOUT'
    );
    expect(mapGenerationError('not-an-error').code).toBe('GENERATION_FAILED');
  });

  it('never reports a thrown error as a successful result', () => {
    const spy = vi.fn(() => {
      throw new GenerationFailedError('Generated puzzle does not have a unique solution');
    });
    const outcome = runGenerationTask(
      { type: 'generate', requestId: 'r4', size: 12, difficulty: 'hard', variant: 'anti_knight' },
      { generate: spy as unknown as GeneratePuzzle }
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(outcome.type).toBe('error');
    if (outcome.type === 'error') {
      expect(outcome.code).toBe('GENERATION_FAILED');
    }
  });
});
