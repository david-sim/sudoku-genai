import { Cell, Difficulty, GridSize, Variant } from '../types';
import {
  isRetryableErrorCode,
  parseWorkerResponseMessage,
  validateGenerationParams,
} from '../workers/protocol';
import type {
  GenerateRequestMessage,
  GenerationErrorCode,
  GenerationPhase,
  NormalizedGenerationParams,
} from '../workers/protocol';

// Framework-agnostic generation controller used by the React hook. Keeping the
// lifecycle logic here makes it fully testable with a fake Worker (jsdom has no
// native Web Worker) and keeps the hook a thin subscription wrapper.

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void;
}

export type PuzzleGenerationStatus =
  | 'idle'
  | 'generating'
  | 'success'
  | 'error'
  | 'cancelled';

export interface PuzzleGenerationRequest {
  size: GridSize;
  difficulty?: Difficulty;
  variant?: Variant;
  variantVersion?: number;
}

export interface PuzzleGenerationMetadata {
  size: GridSize;
  difficulty?: Difficulty;
  variant: Variant;
  variantVersion: number;
}

export interface PuzzleGenerationProgress {
  phase: GenerationPhase;
  percent?: number;
}

export interface PuzzleGenerationError {
  code: GenerationErrorCode;
  message: string;
  retryable: boolean;
}

export interface PuzzleGenerationState {
  status: PuzzleGenerationStatus;
  request: PuzzleGenerationRequest | null;
  puzzle: Cell[][] | null;
  metadata: PuzzleGenerationMetadata | null;
  progress: PuzzleGenerationProgress | null;
  error: PuzzleGenerationError | null;
  requestId: string | null;
  attempt: number;
}

export interface PuzzleGenerationControllerOptions {
  createWorker: () => WorkerLike;
  createRequestId: () => string;
}

export function createInitialPuzzleGenerationState(): PuzzleGenerationState {
  return {
    status: 'idle',
    request: null,
    puzzle: null,
    metadata: null,
    progress: null,
    error: null,
    requestId: null,
    attempt: 0,
  };
}

export class PuzzleGenerationController {
  private state: PuzzleGenerationState = createInitialPuzzleGenerationState();
  private readonly listeners = new Set<() => void>();
  private readonly createWorker: () => WorkerLike;
  private readonly createRequestId: () => string;
  private worker: WorkerLike | null = null;
  private activeRequestId: string | null = null;
  private lastRequest: NormalizedGenerationParams | null = null;
  private disposed = false;

  constructor(options: PuzzleGenerationControllerOptions) {
    this.createWorker = options.createWorker;
    this.createRequestId = options.createRequestId;
  }

  getState = (): PuzzleGenerationState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  generate = (request: PuzzleGenerationRequest): void => {
    if (this.disposed) return;

    const validation = validateGenerationParams(request);
    if (!validation.ok) {
      this.lastRequest = null;
      this.activeRequestId = null;
      this.teardownWorker();
      this.setState({
        status: 'error',
        request,
        puzzle: null,
        metadata: null,
        progress: null,
        requestId: null,
        error: {
          code: validation.code,
          message: validation.message,
          retryable: isRetryableErrorCode(validation.code),
        },
      });
      return;
    }

    this.lastRequest = validation.params;
    this.start(validation.params);
  };

  retry = (): void => {
    if (this.disposed || this.lastRequest === null) return;
    this.start(this.lastRequest);
  };

  cancel = (): void => {
    if (this.disposed) return;

    const wasActive =
      this.activeRequestId !== null || this.state.status === 'generating';
    this.activeRequestId = null;
    const terminated = this.teardownWorker();

    if (!wasActive) return;

    if (!terminated) {
      this.setState({
        status: 'error',
        progress: null,
        error: {
          code: 'WORKER_FAILURE',
          message: 'Could not stop the puzzle generator. Please try again.',
          retryable: true,
        },
      });
      return;
    }

    // Cancellation is not an error. Keep the request so retry() can regenerate.
    this.setState({
      status: 'cancelled',
      puzzle: null,
      metadata: null,
      progress: null,
      error: null,
      requestId: null,
    });
  };

  // Non-permanent teardown used by the React hook's unmount cleanup. React 18
  // StrictMode simulates an unmount (mount -> cleanup -> remount) in
  // development while reusing the same controller instance; cleanup must stop
  // active work and terminate the worker, but must leave the controller usable
  // after the simulated remount. `dispose()` remains the permanent teardown.
  stop = (): void => {
    if (this.disposed) return;

    const wasActive =
      this.activeRequestId !== null || this.state.status === 'generating';
    this.activeRequestId = null;
    this.teardownWorker();

    if (!wasActive) return;

    // An interrupted non-cancelled generation returns to a clean idle state
    // (not an error and not a user cancellation). `lastRequest` and `attempt`
    // are preserved so the controller stays reusable.
    this.setState({
      status: 'idle',
      request: null,
      puzzle: null,
      metadata: null,
      progress: null,
      error: null,
      requestId: null,
    });
  };

  dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.activeRequestId = null;
    this.teardownWorker();
    this.listeners.clear();
  };

  private start(params: NormalizedGenerationParams): void {
    // A new request supersedes any in-flight generation.
    this.teardownWorker();

    const requestId = this.createRequestId();
    this.activeRequestId = requestId;
    this.setState({
      status: 'generating',
      request: { ...params },
      puzzle: null,
      metadata: null,
      progress: { phase: 'start', percent: 0 },
      error: null,
      requestId,
      attempt: this.state.attempt + 1,
    });

    let worker: WorkerLike;
    try {
      worker = this.createWorker();
    } catch {
      this.fail(requestId, {
        code: 'WORKER_FAILURE',
        message: 'Could not start the puzzle generator. Please try again.',
        retryable: true,
      });
      return;
    }
    this.worker = worker;

    try {
      worker.addEventListener('message', this.handleMessage);
    } catch {
      this.fail(requestId, {
        code: 'WORKER_FAILURE',
        message: 'Could not start the puzzle generator. Please try again.',
        retryable: true,
      });
      return;
    }

    const message: GenerateRequestMessage = {
      type: 'generate',
      requestId,
      size: params.size,
      variant: params.variant,
      variantVersion: params.variantVersion,
      ...(params.difficulty !== undefined ? { difficulty: params.difficulty } : {}),
    };

    try {
      worker.postMessage(message);
    } catch {
      this.fail(requestId, {
        code: 'WORKER_FAILURE',
        message: 'Could not start the puzzle generator. Please try again.',
        retryable: true,
      });
    }
  }

  private handleMessage = (event: MessageEvent<unknown>): void => {
    if (this.disposed) return;

    const message = parseWorkerResponseMessage(event.data);
    if (message === null) return;
    // Ignore late/superseded responses from an older request.
    if (message.requestId !== this.activeRequestId) return;

    if (message.type === 'progress') {
      if (this.state.status !== 'generating') return;
      this.setState({
        progress:
          message.percent === undefined
            ? { phase: message.phase }
            : { phase: message.phase, percent: message.percent },
      });
      return;
    }

    if (message.type === 'result') {
      const request = this.lastRequest;
      const matches =
        request !== null &&
        message.size === request.size &&
        message.variant === request.variant &&
        message.variantVersion === request.variantVersion;
      if (!matches) {
        this.fail(message.requestId, {
          code: 'WORKER_FAILURE',
          message: 'The puzzle generator returned an unexpected result. Please try again.',
          retryable: true,
        });
        return;
      }

      this.activeRequestId = null;
      this.setState({
        status: 'success',
        puzzle: message.puzzle,
        metadata: {
          size: message.size,
          variant: message.variant,
          variantVersion: message.variantVersion,
          ...(message.difficulty !== undefined
            ? { difficulty: message.difficulty }
            : {}),
        },
        progress: null,
        error: null,
      });
      return;
    }

    // Structured error: recoverable when retryable, never a partial puzzle.
    this.activeRequestId = null;
    this.teardownWorker();
    this.setState({
      status: 'error',
      puzzle: null,
      metadata: null,
      progress: null,
      error: {
        code: message.code,
        message: message.message,
        retryable: isRetryableErrorCode(message.code),
      },
    });
  };

  private fail(requestId: string, error: PuzzleGenerationError): void {
    if (this.activeRequestId !== requestId) return;
    this.activeRequestId = null;
    this.teardownWorker();
    this.setState({
      status: 'error',
      puzzle: null,
      metadata: null,
      progress: null,
      error,
    });
  }

  private teardownWorker(): boolean {
    const worker = this.worker;
    this.worker = null;
    if (worker === null) return true;

    try {
      worker.removeEventListener('message', this.handleMessage);
    } catch {
      // Listener removal is best-effort; terminate() below is authoritative.
    }

    try {
      worker.terminate();
      return true;
    } catch {
      return false;
    }
  }

  private setState(partial: Partial<PuzzleGenerationState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}
