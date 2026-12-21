import { extractRequestId, parseWorkerRequestMessage } from './protocol';
import type {
  ErrorResponseMessage,
  GenerationErrorCode,
  ProgressResponseMessage,
  ResultResponseMessage,
  WorkerResponseMessage,
} from './protocol';
import { runGenerationTask } from './generationTask';

// Vite module worker entry (spec section 16.10.7 / REQ-085):
//   new Worker(new URL('../workers/puzzle.worker.ts', import.meta.url),
//              { type: 'module' })
//
// The worker is single-threaded: a `cancel` message cannot interrupt a
// synchronous generation run, so the client cancels by terminating and
// recreating the worker. The `cancel` branch exists to keep the protocol
// complete and to discard an idle cancel safely.

interface WorkerScope {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void;
  postMessage(message: unknown): void;
}

const scope = self as unknown as WorkerScope;

function post(message: WorkerResponseMessage): void {
  scope.postMessage(message);
}

function postError(
  requestId: string,
  code: GenerationErrorCode,
  message: string
): void {
  const response: ErrorResponseMessage = { type: 'error', requestId, code, message };
  post(response);
}

scope.addEventListener('message', (event: MessageEvent<unknown>) => {
  const fallbackRequestId = extractRequestId(event.data) ?? 'unknown';
  try {
    const parsed = parseWorkerRequestMessage(event.data);
    if (!parsed.ok) {
      postError(
        parsed.requestId ?? fallbackRequestId,
        'INVALID_REQUEST',
        'The worker request was invalid.'
      );
      return;
    }

    const request = parsed.request;
    if (request.type === 'cancel') {
      return;
    }

    const outcome = runGenerationTask(request, {
      onProgress: (progress) => {
        const message: ProgressResponseMessage = {
          type: 'progress',
          requestId: request.requestId,
          phase: progress.phase,
          ...(progress.percent !== undefined ? { percent: progress.percent } : {}),
        };
        post(message);
      },
    });

    if (outcome.type === 'result') {
      const message: ResultResponseMessage = {
        type: 'result',
        requestId: outcome.requestId,
        puzzle: outcome.puzzle,
        size: outcome.size,
        variant: outcome.variant,
        variantVersion: outcome.variantVersion,
        ...(outcome.difficulty !== undefined
          ? { difficulty: outcome.difficulty }
          : {}),
      };
      post(message);
    } else {
      postError(outcome.requestId, outcome.code, outcome.message);
    }
  } catch {
    // Never leak stack traces or internal details to the main thread.
    postError(
      fallbackRequestId,
      'WORKER_FAILURE',
      'The puzzle generator stopped unexpectedly. Please try again.'
    );
  }
});
