import { describe, it, expect } from 'vitest';
import { Cell, GridSize } from '../types';
import {
  extractRequestId,
  isCellMatrix,
  isErrorResponseMessage,
  isProgressResponseMessage,
  isResultResponseMessage,
  isRetryableErrorCode,
  isWorkerRequestMessage,
  isWorkerResponseMessage,
  parseWorkerRequestMessage,
  parseWorkerResponseMessage,
  validateGenerateRequestMessage,
  validateGenerationParams,
} from '../workers/protocol';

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

describe('worker protocol: generation params validation', () => {
  it('fills classic/version-1 defaults', () => {
    const result = validateGenerationParams({ size: 9 });
    expect(result).toEqual({
      ok: true,
      params: { size: 9, difficulty: undefined, variant: 'classic', variantVersion: 1 },
    });
  });

  it('accepts supported sizes, difficulties and Anti-Knight for 9/12', () => {
    for (const size of [4, 6, 9, 12]) {
      expect(validateGenerationParams({ size }).ok).toBe(true);
    }
    for (const difficulty of ['easy', 'hard']) {
      expect(validateGenerationParams({ size: 9, difficulty }).ok).toBe(true);
    }
    for (const size of [9, 12]) {
      const result = validateGenerationParams({
        size,
        difficulty: 'hard',
        variant: 'anti_knight',
        variantVersion: 1,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.params.variant).toBe('anti_knight');
        expect(result.params.variantVersion).toBe(1);
      }
    }
  });

  it('rejects unsupported sizes', () => {
    for (const size of [5, 16, 0, -1, 9.5, '9', null, undefined]) {
      const result = validateGenerationParams({ size });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('UNSUPPORTED_SIZE');
    }
  });

  it('rejects unknown variants and Anti-Knight on 4/6', () => {
    const unknown = validateGenerationParams({ size: 9, variant: 'diagonal' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.code).toBe('UNSUPPORTED_VARIANT');

    for (const size of [4, 6]) {
      const result = validateGenerationParams({ size, variant: 'anti_knight' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('UNSUPPORTED_VARIANT');
    }
  });

  it('rejects unsupported variant versions', () => {
    for (const variantVersion of [0, 2, -1, 1.5, '1']) {
      const result = validateGenerationParams({ size: 9, variantVersion });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_VARIANT_VERSION');
    }
  });

  it('rejects invalid difficulties and non-objects', () => {
    const badDifficulty = validateGenerationParams({ size: 9, difficulty: 'medium' });
    expect(badDifficulty.ok).toBe(false);
    if (!badDifficulty.ok) expect(badDifficulty.code).toBe('INVALID_REQUEST');

    for (const value of [null, undefined, 'x', 42, []]) {
      const result = validateGenerationParams(value);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_REQUEST');
    }
  });
});

describe('worker protocol: request messages', () => {
  it('normalizes a valid generate request', () => {
    const result = validateGenerateRequestMessage({
      type: 'generate',
      requestId: 'req-1',
      size: 12,
      difficulty: 'hard',
      variant: 'anti_knight',
      variantVersion: 1,
    });
    expect(result).toEqual({
      ok: true,
      request: {
        type: 'generate',
        requestId: 'req-1',
        size: 12,
        difficulty: 'hard',
        variant: 'anti_knight',
        variantVersion: 1,
      },
    });
  });

  it('rejects missing/oversized request ids and wrong types', () => {
    expect(
      validateGenerateRequestMessage({ type: 'generate', size: 4 }).ok
    ).toBe(false);
    expect(
      validateGenerateRequestMessage({
        type: 'generate',
        requestId: 'x'.repeat(500),
        size: 4,
      }).ok
    ).toBe(false);
    expect(
      validateGenerateRequestMessage({
        type: 'not-generate',
        requestId: 'req-1',
        size: 4,
      }).ok
    ).toBe(false);
  });

  it('propagates validation codes and requestId', () => {
    const result = validateGenerateRequestMessage({
      type: 'generate',
      requestId: 'req-2',
      size: 16,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('UNSUPPORTED_SIZE');
      expect(result.requestId).toBe('req-2');
    }
  });

  it('parses cancel and generate requests, rejects malformed values', () => {
    const cancel = parseWorkerRequestMessage({ type: 'cancel', requestId: 'req-3' });
    expect(cancel.ok).toBe(true);
    if (cancel.ok) expect(cancel.request.type).toBe('cancel');

    const generate = parseWorkerRequestMessage({
      type: 'generate',
      requestId: 'req-4',
      size: 6,
    });
    expect(generate.ok).toBe(true);
    if (generate.ok && generate.request.type === 'generate') {
      expect(generate.request.variant).toBe('classic');
    }

    expect(parseWorkerRequestMessage({ type: 'cancel' }).ok).toBe(false);
    expect(parseWorkerRequestMessage({ type: 'progress' }).ok).toBe(false);
    expect(parseWorkerRequestMessage(null).ok).toBe(false);
    expect(isWorkerRequestMessage({ type: 'cancel', requestId: 'req-3' })).toBe(true);
  });

  it('extracts request ids safely', () => {
    expect(extractRequestId({ requestId: 'req-1' })).toBe('req-1');
    expect(extractRequestId({ requestId: '' })).toBeNull();
    expect(extractRequestId({ requestId: 7 })).toBeNull();
    expect(extractRequestId(null)).toBeNull();
  });
});

describe('worker protocol: response messages', () => {
  it('validates progress messages and percent bounds', () => {
    expect(
      isProgressResponseMessage({ type: 'progress', requestId: 'r', phase: 'start' })
    ).toBe(true);
    expect(
      isProgressResponseMessage({
        type: 'progress',
        requestId: 'r',
        phase: 'removing',
        percent: 40,
      })
    ).toBe(true);
    expect(
      isProgressResponseMessage({
        type: 'progress',
        requestId: 'r',
        phase: 'filling',
        percent: 101,
      })
    ).toBe(false);
    expect(
      isProgressResponseMessage({ type: 'progress', requestId: 'r', phase: 'unknown' })
    ).toBe(false);
  });

  it('validates result metadata and the Cell matrix', () => {
    const valid = {
      type: 'result',
      requestId: 'r',
      puzzle: emptyCells(4),
      size: 4,
      variant: 'classic',
      variantVersion: 1,
    };
    expect(isResultResponseMessage(valid)).toBe(true);
    expect(
      isResultResponseMessage({ ...valid, difficulty: 'easy', variant: 'anti_knight' })
    ).toBe(false); // Anti-Knight is not allowed for 4x4
    expect(isResultResponseMessage({ ...valid, size: 9 })).toBe(false); // shape mismatch
    expect(isResultResponseMessage({ ...valid, variantVersion: 0 })).toBe(false);
    expect(isResultResponseMessage({ ...valid, variant: 'diagonal' })).toBe(false);
  });

  it('rejects malformed cell matrices', () => {
    expect(isCellMatrix(emptyCells(4), 4)).toBe(true);
    expect(isCellMatrix([], 4)).toBe(false);

    const wrongValue = emptyCells(4);
    wrongValue[1][2].value = 9;
    expect(isCellMatrix(wrongValue, 4)).toBe(false);

    const inconsistentFixed = emptyCells(4);
    inconsistentFixed[0][0].isFixed = true; // value is 0
    expect(isCellMatrix(inconsistentFixed, 4)).toBe(false);

    const wrongCoords = emptyCells(4);
    wrongCoords[0][0].row = 1;
    expect(isCellMatrix(wrongCoords, 4)).toBe(false);

    const nonInteger = emptyCells(4);
    nonInteger[0][0].value = 1.5;
    expect(isCellMatrix(nonInteger, 4)).toBe(false);
  });

  it('validates error messages and codes', () => {
    expect(
      isErrorResponseMessage({
        type: 'error',
        requestId: 'r',
        code: 'GENERATION_FAILED',
        message: 'Puzzle generation failed.',
      })
    ).toBe(true);
    expect(
      isErrorResponseMessage({
        type: 'error',
        requestId: 'r',
        code: 'SOMETHING_UNKNOWN',
        message: 'x',
      })
    ).toBe(false);
    expect(
      isErrorResponseMessage({
        type: 'error',
        requestId: 'r',
        code: 'GENERATION_FAILED',
        message: '',
      })
    ).toBe(false);
    expect(
      isErrorResponseMessage({
        type: 'error',
        requestId: 'r',
        code: 'GENERATION_FAILED',
        message: 'x'.repeat(1000),
      })
    ).toBe(false);
  });

  it('parses only well-formed response messages', () => {
    expect(isWorkerResponseMessage({ type: 'unknown' })).toBe(false);
    expect(parseWorkerResponseMessage({ type: 'unknown' })).toBeNull();
    expect(parseWorkerResponseMessage(null)).toBeNull();
    expect(
      parseWorkerResponseMessage({
        type: 'result',
        requestId: 'r',
        puzzle: emptyCells(4),
        size: 4,
        variant: 'classic',
        variantVersion: 1,
      })?.type
    ).toBe('result');
  });

  it('classifies retryable error codes', () => {
    expect(isRetryableErrorCode('GENERATION_FAILED')).toBe(true);
    expect(isRetryableErrorCode('GENERATION_TIMEOUT')).toBe(true);
    expect(isRetryableErrorCode('WORKER_FAILURE')).toBe(true);
    expect(isRetryableErrorCode('UNSUPPORTED_SIZE')).toBe(false);
    expect(isRetryableErrorCode('UNSUPPORTED_VARIANT')).toBe(false);
    expect(isRetryableErrorCode('INVALID_VARIANT_VERSION')).toBe(false);
    expect(isRetryableErrorCode('INVALID_REQUEST')).toBe(false);
  });
});
