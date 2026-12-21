import { useEffect, useState, useSyncExternalStore } from 'react';
import { PuzzleGenerationController } from './puzzleGenerationController';
import type {
  PuzzleGenerationRequest,
  PuzzleGenerationState,
  WorkerLike,
} from './puzzleGenerationController';

// React integration for worker-based puzzle generation (T-012). The hook is a
// thin subscription over PuzzleGenerationController; UI integration is T-026
// and must not depend on a real Worker in tests (inject `workerFactory`).

let requestCounter = 0;

function createDefaultRequestId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  requestCounter += 1;
  return `gen-${Date.now().toString(36)}-${requestCounter.toString(36)}`;
}

// Vite statically detects this `new Worker(new URL(...))` form and emits a
// module worker chunk. The wrapper adapts the DOM Worker to the narrow
// WorkerLike interface used by the controller/tests.
function createDefaultWorker(): WorkerLike {
  const worker = new Worker(
    new URL('../workers/puzzle.worker.ts', import.meta.url),
    { type: 'module' }
  );
  return {
    postMessage: (message: unknown) => worker.postMessage(message),
    terminate: () => worker.terminate(),
    addEventListener: (type, listener) =>
      worker.addEventListener(type, listener as EventListener),
    removeEventListener: (type, listener) =>
      worker.removeEventListener(type, listener as EventListener),
  };
}

export interface UsePuzzleGenerationOptions {
  /** Injectable Worker factory for tests/environments without Web Workers. */
  workerFactory?: () => WorkerLike;
  /** Injectable request-id factory for deterministic tests. */
  createRequestId?: () => string;
}

export interface UsePuzzleGenerationResult extends PuzzleGenerationState {
  generate: (request: PuzzleGenerationRequest) => void;
  cancel: () => void;
  retry: () => void;
}

export function usePuzzleGeneration(
  options?: UsePuzzleGenerationOptions
): UsePuzzleGenerationResult {
  const [controller] = useState(
    () =>
      new PuzzleGenerationController({
        createWorker: options?.workerFactory ?? createDefaultWorker,
        createRequestId: options?.createRequestId ?? createDefaultRequestId,
      })
  );

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState
  );

  useEffect(() => {
    return () => {
      // React 18 StrictMode runs mount -> cleanup -> remount on the same
      // controller instance in development. Cleanup must terminate any active
      // worker but must NOT call dispose(), which permanently disables the
      // controller and would make every later generate/retry/cancel a no-op
      // after StrictMode's simulated remount.
      controller.stop();
    };
  }, [controller]);

  return {
    ...state,
    generate: controller.generate,
    cancel: controller.cancel,
    retry: controller.retry,
  };
}
