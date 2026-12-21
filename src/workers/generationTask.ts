import { Cell, Difficulty, GridSize, Variant } from '../types';
import {
  GenerationFailedError,
  InvalidVariantVersionError,
  UnsupportedSizeError,
  UnsupportedVariantError,
} from '../sudoku/errors';
import { generateSudoku, GenerationProgress } from '../sudokuGenerator';
import { GenerationErrorCode, validateGenerateRequestMessage } from './protocol';

// Pure, worker-independent generation task. Factoring the request handling out
// of the worker entry keeps it testable without a real Web Worker: the entry
// only wires `postMessage` to this function.
//
// A failed attempt always returns a structured error. It never returns a
// non-unique, rule-invalid or out-of-band puzzle as success (the synchronous
// generator already enforces uniqueness, rules and the 12x12 band).

export type GeneratePuzzle = typeof generateSudoku;

export interface RunGenerationTaskOptions {
  /** Progress callback forwarded from the generator's bounded callback. */
  onProgress?: (progress: GenerationProgress) => void;
  /** Injectable generator used by tests; defaults to the synchronous engine. */
  generate?: GeneratePuzzle;
}

export interface GenerationTaskSuccess {
  type: 'result';
  requestId: string;
  puzzle: Cell[][];
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
}

export interface GenerationTaskFailure {
  type: 'error';
  requestId: string;
  code: GenerationErrorCode;
  message: string;
}

export type GenerationTaskOutcome = GenerationTaskSuccess | GenerationTaskFailure;

function errorCodeOf(error: unknown): unknown {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return (error as { code?: unknown }).code;
  }
  return undefined;
}

// Maps thrown generator/validation errors to structured codes with safe,
// generic messages. Internal error text, stack traces and secrets never cross
// the worker boundary.
export function mapGenerationError(error: unknown): {
  code: GenerationErrorCode;
  message: string;
} {
  if (error instanceof UnsupportedSizeError) {
    return {
      code: 'UNSUPPORTED_SIZE',
      message: 'The requested grid size is not supported.',
    };
  }
  if (error instanceof UnsupportedVariantError) {
    return {
      code: 'UNSUPPORTED_VARIANT',
      message: 'The requested variant is not supported for this grid size.',
    };
  }
  if (error instanceof InvalidVariantVersionError) {
    return {
      code: 'INVALID_VARIANT_VERSION',
      message: 'The requested variant version is not supported.',
    };
  }
  if (error instanceof GenerationFailedError || errorCodeOf(error) === 'GENERATION_FAILED') {
    const raw = error instanceof Error ? error.message : '';
    if (/budget|timeout|deadline/i.test(raw)) {
      return {
        code: 'GENERATION_TIMEOUT',
        message: 'Puzzle generation exceeded the time budget. Please try again.',
      };
    }
    return {
      code: 'GENERATION_FAILED',
      message: 'Puzzle generation failed. Please try again.',
    };
  }
  return {
    code: 'GENERATION_FAILED',
    message: 'Puzzle generation failed. Please try again.',
  };
}

export function runGenerationTask(
  request: unknown,
  options?: RunGenerationTaskOptions
): GenerationTaskOutcome {
  const validated = validateGenerateRequestMessage(request);
  if (!validated.ok) {
    return {
      type: 'error',
      requestId: validated.requestId ?? 'unknown',
      code: validated.code,
      message: validated.message,
    };
  }

  const normalized = validated.request;
  const generate = options?.generate ?? generateSudoku;

  try {
    const puzzle = generate(normalized.size, normalized.difficulty, {
      variant: normalized.variant,
      variantVersion: normalized.variantVersion,
      onProgress: options?.onProgress,
    });
    return {
      type: 'result',
      requestId: normalized.requestId,
      puzzle,
      size: normalized.size,
      variant: normalized.variant,
      variantVersion: normalized.variantVersion,
      ...(normalized.difficulty !== undefined
        ? { difficulty: normalized.difficulty }
        : {}),
    };
  } catch (error) {
    const mapped = mapGenerationError(error);
    return {
      type: 'error',
      requestId: normalized.requestId,
      code: mapped.code,
      message: mapped.message,
    };
  }
}
