import { Cell, Difficulty, GridSize, Variant } from '../types';
import { isAntiKnightSupportedSize, isSupportedSize } from '../sudoku/config';
import type { GenerationProgressPhase } from '../sudokuGenerator';

// Worker protocol for puzzle generation (T-012, spec section 16.10.7).
//
// Request  (main -> worker): generate | cancel
// Response (worker -> main): progress | result | error
//
// Every message that crosses the worker boundary is validated at runtime
// before it is used. Validators are deliberately strict and return safe,
// generic messages (no stack traces or internal details).

export type GenerationErrorCode =
  | 'GENERATION_FAILED'
  | 'GENERATION_TIMEOUT'
  | 'UNSUPPORTED_SIZE'
  | 'UNSUPPORTED_VARIANT'
  | 'INVALID_VARIANT_VERSION'
  | 'INVALID_REQUEST'
  | 'WORKER_FAILURE';

export const GENERATION_ERROR_CODES: readonly GenerationErrorCode[] = [
  'GENERATION_FAILED',
  'GENERATION_TIMEOUT',
  'UNSUPPORTED_SIZE',
  'UNSUPPORTED_VARIANT',
  'INVALID_VARIANT_VERSION',
  'INVALID_REQUEST',
  'WORKER_FAILURE',
];

export type GenerationPhase = GenerationProgressPhase;

export const SUPPORTED_VARIANT_VERSION = 1;
export const MAX_REQUEST_ID_LENGTH = 128;
export const MAX_ERROR_MESSAGE_LENGTH = 512;

export interface GenerateRequestMessage {
  type: 'generate';
  requestId: string;
  size: GridSize;
  difficulty?: Difficulty;
  variant?: Variant;
  variantVersion?: number;
}

export interface CancelRequestMessage {
  type: 'cancel';
  requestId: string;
}

export type WorkerRequestMessage = GenerateRequestMessage | CancelRequestMessage;

// A generate request after validation, with defaults filled in. The worker and
// controller only ever act on this normalized shape.
export interface NormalizedGenerateRequest {
  type: 'generate';
  requestId: string;
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
}

export type ParsedWorkerRequest = NormalizedGenerateRequest | CancelRequestMessage;

export interface ProgressResponseMessage {
  type: 'progress';
  requestId: string;
  phase: GenerationPhase;
  percent?: number;
}

export interface ResultResponseMessage {
  type: 'result';
  requestId: string;
  puzzle: Cell[][];
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
}

export interface ErrorResponseMessage {
  type: 'error';
  requestId: string;
  code: GenerationErrorCode;
  message: string;
}

export type WorkerResponseMessage =
  | ProgressResponseMessage
  | ResultResponseMessage
  | ErrorResponseMessage;

export interface GenerationParams {
  size: GridSize;
  difficulty?: Difficulty;
  variant?: Variant;
  variantVersion?: number;
}

export interface NormalizedGenerationParams {
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
}

export type GenerationParamsValidation =
  | { ok: true; params: NormalizedGenerationParams }
  | { ok: false; code: GenerationErrorCode; message: string };

export type GenerateRequestValidation =
  | { ok: true; request: NormalizedGenerateRequest }
  | { ok: false; code: GenerationErrorCode; message: string; requestId: string | null };

export type WorkerRequestParseResult =
  | { ok: true; request: ParsedWorkerRequest }
  | { ok: false; requestId: string | null };

// Error codes that are worth retrying with the same request. Unsupported or
// malformed requests are deterministic and are not retryable.
export function isRetryableErrorCode(code: GenerationErrorCode): boolean {
  return (
    code === 'GENERATION_FAILED' ||
    code === 'GENERATION_TIMEOUT' ||
    code === 'WORKER_FAILURE'
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH
  );
}

export function extractRequestId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return isValidRequestId(value.requestId) ? value.requestId : null;
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === 'easy' || value === 'hard';
}

function isVariant(value: unknown): value is Variant {
  return value === 'classic' || value === 'anti_knight';
}

function isVariantVersion(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= SUPPORTED_VARIANT_VERSION
  );
}

function isPhase(value: unknown): value is GenerationPhase {
  return (
    value === 'start' ||
    value === 'filling' ||
    value === 'removing' ||
    value === 'validating'
  );
}

function isErrorCode(value: unknown): value is GenerationErrorCode {
  return (
    typeof value === 'string' &&
    (GENERATION_ERROR_CODES as readonly string[]).includes(value)
  );
}

function invalidParams(
  code: GenerationErrorCode,
  message: string
): GenerationParamsValidation {
  return { ok: false, code, message };
}

// Validates size/difficulty/variant/version and fills in defaults. Rejects
// unsupported sizes, unknown variants, unsupported variant versions and
// unsupported size/variant combinations (Anti-Knight is 9x9/12x12 only).
export function validateGenerationParams(value: unknown): GenerationParamsValidation {
  if (!isRecord(value)) {
    return invalidParams('INVALID_REQUEST', 'Generation request must be an object.');
  }

  if (!isSupportedSize(value.size)) {
    return invalidParams('UNSUPPORTED_SIZE', 'The requested grid size is not supported.');
  }
  const size = value.size;

  let difficulty: Difficulty | undefined;
  if (value.difficulty !== undefined) {
    if (!isDifficulty(value.difficulty)) {
      return invalidParams('INVALID_REQUEST', 'The requested difficulty is not supported.');
    }
    difficulty = value.difficulty;
  }

  let variant: Variant = 'classic';
  if (value.variant !== undefined) {
    if (!isVariant(value.variant)) {
      return invalidParams('UNSUPPORTED_VARIANT', 'The requested variant is not supported.');
    }
    variant = value.variant;
  }
  if (variant === 'anti_knight' && !isAntiKnightSupportedSize(size)) {
    return invalidParams(
      'UNSUPPORTED_VARIANT',
      'The requested variant is not supported for this grid size.'
    );
  }

  let variantVersion: number = SUPPORTED_VARIANT_VERSION;
  if (value.variantVersion !== undefined) {
    if (!isVariantVersion(value.variantVersion)) {
      return invalidParams(
        'INVALID_VARIANT_VERSION',
        'The requested variant version is not supported.'
      );
    }
    variantVersion = value.variantVersion;
  }
  if (variantVersion !== SUPPORTED_VARIANT_VERSION) {
    return invalidParams(
      'INVALID_VARIANT_VERSION',
      'The requested variant version is not supported.'
    );
  }

  return { ok: true, params: { size, difficulty, variant, variantVersion } };
}

export function validateGenerateRequestMessage(
  value: unknown
): GenerateRequestValidation {
  const requestId = extractRequestId(value);
  if (!isRecord(value) || value.type !== 'generate') {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'The worker request was invalid.',
      requestId,
    };
  }
  if (requestId === null) {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      message: 'The worker request was invalid.',
      requestId: null,
    };
  }
  const params = validateGenerationParams(value);
  if (!params.ok) {
    return { ok: false, code: params.code, message: params.message, requestId };
  }
  const normalized: NormalizedGenerateRequest = {
    type: 'generate',
    requestId,
    size: params.params.size,
    variant: params.params.variant,
    variantVersion: params.params.variantVersion,
    ...(params.params.difficulty !== undefined
      ? { difficulty: params.params.difficulty }
      : {}),
  };
  return { ok: true, request: normalized };
}

export function validateCancelRequestMessage(
  value: unknown
): value is CancelRequestMessage {
  return isRecord(value) && value.type === 'cancel' && isValidRequestId(value.requestId);
}

export function parseWorkerRequestMessage(value: unknown): WorkerRequestParseResult {
  const requestId = extractRequestId(value);
  if (validateCancelRequestMessage(value)) {
    return { ok: true, request: value };
  }
  const generated = validateGenerateRequestMessage(value);
  if (generated.ok) {
    return { ok: true, request: generated.request };
  }
  return { ok: false, requestId };
}

export function isGenerateRequestMessage(value: unknown): value is GenerateRequestMessage {
  return validateGenerateRequestMessage(value).ok;
}

export function isWorkerRequestMessage(value: unknown): value is WorkerRequestMessage {
  return parseWorkerRequestMessage(value).ok;
}

export function isProgressResponseMessage(
  value: unknown
): value is ProgressResponseMessage {
  if (!isRecord(value)) return false;
  if (value.type !== 'progress' || !isValidRequestId(value.requestId)) return false;
  if (!isPhase(value.phase)) return false;
  if (value.percent === undefined) return true;
  return (
    typeof value.percent === 'number' &&
    Number.isFinite(value.percent) &&
    value.percent >= 0 &&
    value.percent <= 100
  );
}

// Validates the full Cell[][] matrix for a size: exact dimensions, integer
// values 0..size, matching row/col coordinates and isFixed consistent with the
// value (0 => editable, non-zero => fixed clue).
export function isCellMatrix(value: unknown, size: GridSize): value is Cell[][] {
  if (!Array.isArray(value) || value.length !== size) return false;
  for (let row = 0; row < size; row++) {
    const line: unknown = value[row];
    if (!Array.isArray(line) || line.length !== size) return false;
    for (let col = 0; col < size; col++) {
      const cell: unknown = line[col];
      if (!isRecord(cell)) return false;
      if (typeof cell.value !== 'number' || !Number.isInteger(cell.value)) return false;
      if (cell.value < 0 || cell.value > size) return false;
      if (typeof cell.isFixed !== 'boolean') return false;
      if (cell.isFixed !== (cell.value !== 0)) return false;
      if (cell.row !== row || cell.col !== col) return false;
    }
  }
  return true;
}

export function isResultResponseMessage(
  value: unknown
): value is ResultResponseMessage {
  if (!isRecord(value)) return false;
  if (value.type !== 'result' || !isValidRequestId(value.requestId)) return false;
  if (!isSupportedSize(value.size)) return false;
  if (value.difficulty !== undefined && !isDifficulty(value.difficulty)) return false;
  if (!isVariant(value.variant)) return false;
  if (!isVariantVersion(value.variantVersion)) return false;
  if (value.variant === 'anti_knight' && !isAntiKnightSupportedSize(value.size)) {
    return false;
  }
  return isCellMatrix(value.puzzle, value.size);
}

export function isErrorResponseMessage(value: unknown): value is ErrorResponseMessage {
  if (!isRecord(value)) return false;
  if (value.type !== 'error' || !isValidRequestId(value.requestId)) return false;
  if (!isErrorCode(value.code)) return false;
  return (
    typeof value.message === 'string' &&
    value.message.length > 0 &&
    value.message.length <= MAX_ERROR_MESSAGE_LENGTH
  );
}

export function isWorkerResponseMessage(
  value: unknown
): value is WorkerResponseMessage {
  return (
    isProgressResponseMessage(value) ||
    isResultResponseMessage(value) ||
    isErrorResponseMessage(value)
  );
}

// Safe parse used by the hook: returns null for anything malformed so a
// corrupted/untrusted worker message can never reach state.
export function parseWorkerResponseMessage(
  value: unknown
): WorkerResponseMessage | null {
  return isWorkerResponseMessage(value) ? value : null;
}
