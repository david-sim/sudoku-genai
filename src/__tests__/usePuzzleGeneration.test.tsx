import { describe, it, expect } from 'vitest';
import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { Cell, GridSize } from '../types';
import {
  PuzzleGenerationController,
  WorkerLike,
} from '../hooks/puzzleGenerationController';
import { usePuzzleGeneration } from '../hooks/usePuzzleGeneration';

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

class FakeWorker implements WorkerLike {
  posted: unknown[] = [];
  terminated = false;
  failOnPost = false;
  failOnTerminate = false;
  private listeners = new Set<(event: MessageEvent<unknown>) => void>();

  postMessage(message: unknown): void {
    if (this.failOnPost) throw new Error('postMessage failed');
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
    if (this.failOnTerminate) throw new Error('terminate failed');
  }

  addEventListener(
    _type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: 'message',
    listener: (event: MessageEvent<unknown>) => void
  ): void {
    this.listeners.delete(listener);
  }

  emit(message: unknown): void {
    const event = { data: message } as MessageEvent<unknown>;
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

interface Harness {
  controller: PuzzleGenerationController;
  workers: FakeWorker[];
  factoryCalls: number;
}

function createHarness(initialFactoryFailure = false): Harness {
  const workers: FakeWorker[] = [];
  let factoryCalls = 0;
  let id = 0;
  const controller = new PuzzleGenerationController({
    createWorker: () => {
      factoryCalls += 1;
      if (initialFactoryFailure && factoryCalls === 1) {
        throw new Error('worker construction failed');
      }
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    createRequestId: () => {
      id += 1;
      return `req-${id}`;
    },
  });
  return { controller, workers, get factoryCalls() { return factoryCalls; } };
}

function resultMessage(
  requestId: string,
  size: GridSize = 4,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    type: 'result',
    requestId,
    puzzle: emptyCells(size),
    size,
    variant: 'classic',
    variantVersion: 1,
    ...overrides,
  };
}

describe('PuzzleGenerationController', () => {
  it('generates successfully with progress and metadata', () => {
    const { controller, workers } = createHarness();
    expect(controller.getState().status).toBe('idle');

    controller.generate({ size: 4, difficulty: 'easy' });
    expect(controller.getState().status).toBe('generating');
    expect(controller.getState().requestId).toBe('req-1');
    expect(workers).toHaveLength(1);
    expect(workers[0].posted[0]).toEqual({
      type: 'generate',
      requestId: 'req-1',
      size: 4,
      difficulty: 'easy',
      variant: 'classic',
      variantVersion: 1,
    });

    workers[0].emit({
      type: 'progress',
      requestId: 'req-1',
      phase: 'removing',
      percent: 40,
    });
    expect(controller.getState().progress).toEqual({ phase: 'removing', percent: 40 });

    workers[0].emit(resultMessage('req-1', 4, { difficulty: 'easy' }));
    const state = controller.getState();
    expect(state.status).toBe('success');
    expect(state.error).toBeNull();
    expect(state.progress).toBeNull();
    expect(state.puzzle).toHaveLength(4);
    expect(state.metadata).toEqual({
      size: 4,
      difficulty: 'easy',
      variant: 'classic',
      variantVersion: 1,
    });
    expect(workers[0].terminated).toBe(false);
  });

  it('treats a generation error as retryable and retries with a fresh requestId', () => {
    const { controller, workers } = createHarness();
    controller.generate({ size: 4, variant: 'classic' });
    const firstWorker = workers[0];

    firstWorker.emit({
      type: 'error',
      requestId: 'req-1',
      code: 'GENERATION_FAILED',
      message: 'Puzzle generation failed. Please try again.',
    });
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toEqual({
      code: 'GENERATION_FAILED',
      message: 'Puzzle generation failed. Please try again.',
      retryable: true,
    });
    expect(controller.getState().puzzle).toBeNull();
    expect(firstWorker.terminated).toBe(true);

    controller.retry();
    expect(controller.getState().status).toBe('generating');
    expect(controller.getState().requestId).toBe('req-2');
    expect(controller.getState().attempt).toBe(2);
    expect(workers).toHaveLength(2);
    expect(workers[1].posted[0]).toMatchObject({
      type: 'generate',
      requestId: 'req-2',
      size: 4,
    });

    // A late error/result from the old worker must not affect the new request.
    firstWorker.emit({
      type: 'error',
      requestId: 'req-1',
      code: 'GENERATION_TIMEOUT',
      message: 'old',
    });
    expect(controller.getState().status).toBe('generating');

    workers[1].emit(resultMessage('req-2'));
    expect(controller.getState().status).toBe('success');
    expect(controller.getState().requestId).toBe('req-2');
  });

  it('cancels by terminating the worker and ignores late responses', () => {
    const { controller, workers } = createHarness();
    controller.generate({ size: 4 });
    const firstWorker = workers[0];

    controller.cancel();
    const cancelled = controller.getState();
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.error).toBeNull();
    expect(cancelled.puzzle).toBeNull();
    expect(firstWorker.terminated).toBe(true);
    expect(firstWorker.listenerCount).toBe(0);

    // Late response from the cancelled worker is ignored.
    firstWorker.emit(resultMessage('req-1'));
    expect(controller.getState().status).toBe('cancelled');
    expect(controller.getState().puzzle).toBeNull();

    // Retry after cancel regenerates with a fresh worker/request.
    controller.retry();
    expect(controller.getState().status).toBe('generating');
    expect(controller.getState().requestId).toBe('req-2');
    expect(workers).toHaveLength(2);
    firstWorker.emit(resultMessage('req-1'));
    expect(controller.getState().status).toBe('generating');

    workers[1].emit(resultMessage('req-2'));
    expect(controller.getState().status).toBe('success');
  });

  it('supersedes an in-flight request and ignores stale responses', () => {
    const { controller, workers } = createHarness();
    controller.generate({ size: 4 });
    controller.generate({ size: 6 });
    const [firstWorker, secondWorker] = workers;

    expect(firstWorker.terminated).toBe(true);
    expect(controller.getState().requestId).toBe('req-2');
    expect(secondWorker.posted[0]).toMatchObject({ requestId: 'req-2', size: 6 });

    // Stale result for req-1 (even if delivered) must not overwrite req-2.
    firstWorker.emit(resultMessage('req-1'));
    expect(controller.getState().status).toBe('generating');
    expect(controller.getState().requestId).toBe('req-2');

    secondWorker.emit(resultMessage('req-2', 6));
    expect(controller.getState().status).toBe('success');
    expect(controller.getState().metadata?.size).toBe(6);
  });

  it('recovers from worker construction failures on retry', () => {
    const { controller, workers } = createHarness(true);

    controller.generate({ size: 4 });
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toMatchObject({
      code: 'WORKER_FAILURE',
      retryable: true,
    });
    expect(workers).toHaveLength(0);

    controller.retry();
    expect(controller.getState().status).toBe('generating');
    expect(workers).toHaveLength(1);
    workers[0].emit(resultMessage('req-2'));
    expect(controller.getState().status).toBe('success');
  });

  it('reports postMessage failures as recoverable errors', () => {
    const failing = new FakeWorker();
    failing.failOnPost = true;
    const controller = new PuzzleGenerationController({
      createWorker: () => failing,
      createRequestId: () => 'req-fail',
    });

    controller.generate({ size: 4 });
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toMatchObject({
      code: 'WORKER_FAILURE',
      retryable: true,
    });
    expect(controller.getState().puzzle).toBeNull();
    expect(failing.terminated).toBe(true);
  });

  it('rejects unsupported requests before creating a worker', () => {
    const { controller, workers } = createHarness();

    controller.generate({ size: 16 as GridSize });
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toMatchObject({
      code: 'UNSUPPORTED_SIZE',
      retryable: false,
    });
    expect(workers).toHaveLength(0);

    controller.generate({ size: 4, variant: 'anti_knight' });
    expect(controller.getState().error?.code).toBe('UNSUPPORTED_VARIANT');
    expect(workers).toHaveLength(0);

    controller.generate({ size: 9, variantVersion: 2 });
    expect(controller.getState().error?.code).toBe('INVALID_VARIANT_VERSION');
    expect(workers).toHaveLength(0);

    // Unsupported requests are not retryable and retry() is a no-op.
    controller.retry();
    expect(controller.getState().status).toBe('error');
    expect(workers).toHaveLength(0);
  });

  it('ignores malformed messages and rejects mismatched result metadata', () => {
    const { controller, workers } = createHarness();
    controller.generate({ size: 9 });

    workers[0].emit({ type: 'result', requestId: 'req-1', puzzle: 'nope' });
    expect(controller.getState().status).toBe('generating');
    workers[0].emit('garbage');
    expect(controller.getState().status).toBe('generating');

    // Valid result message, but for a different variant than requested.
    workers[0].emit(
      resultMessage('req-1', 9, { variant: 'anti_knight', variantVersion: 1 })
    );
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toMatchObject({
      code: 'WORKER_FAILURE',
      retryable: true,
    });
    expect(controller.getState().puzzle).toBeNull();
  });

  it('reports termination failures during cancel as recoverable errors', () => {
    const { controller, workers } = createHarness();
    controller.generate({ size: 4 });
    workers[0].failOnTerminate = true;

    controller.cancel();
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toMatchObject({
      code: 'WORKER_FAILURE',
      retryable: true,
    });
    expect(controller.getState().puzzle).toBeNull();
  });

  it('stop tears down active work without permanently disabling the controller', () => {
    const { controller, workers } = createHarness();
    controller.generate({ size: 4 });
    const firstWorker = workers[0];

    controller.stop();
    expect(firstWorker.terminated).toBe(true);
    expect(firstWorker.listenerCount).toBe(0);
    expect(controller.getState().status).toBe('idle');
    expect(controller.getState().requestId).toBeNull();

    // The controller stays reusable after stop (StrictMode remount contract).
    controller.generate({ size: 6 });
    expect(controller.getState().status).toBe('generating');
    expect(controller.getState().requestId).toBe('req-2');
    expect(workers).toHaveLength(2);
    workers[1].emit(resultMessage('req-2', 6));
    expect(controller.getState().status).toBe('success');

    // stop also terminates a worker still alive after a completed result.
    controller.stop();
    expect(workers[1].terminated).toBe(true);
    expect(workers[1].listenerCount).toBe(0);
    expect(controller.getState().status).toBe('success');
  });

  it('notifies subscribers and stops after dispose', () => {
    const { controller } = createHarness();
    let notifications = 0;
    const unsubscribe = controller.subscribe(() => {
      notifications += 1;
    });
    controller.generate({ size: 4 });
    expect(notifications).toBe(1);
    controller.cancel();
    expect(notifications).toBe(2);
    unsubscribe();
    controller.dispose();
    controller.generate({ size: 4 });
    expect(notifications).toBe(2);
    expect(controller.getState().status).toBe('cancelled');
  });
});

describe('usePuzzleGeneration hook', () => {
  it('exposes state/actions and terminates the worker on unmount', () => {
    const fake = new FakeWorker();
    const { result, unmount } = renderHook(() =>
      usePuzzleGeneration({
        workerFactory: () => fake,
        createRequestId: () => 'hook-1',
      })
    );

    expect(result.current.status).toBe('idle');

    act(() => {
      result.current.generate({ size: 4, difficulty: 'easy' });
    });
    expect(result.current.status).toBe('generating');
    expect(result.current.progress).toEqual({ phase: 'start', percent: 0 });
    expect(fake.posted).toHaveLength(1);

    act(() => {
      fake.emit({
        type: 'progress',
        requestId: 'hook-1',
        phase: 'removing',
        percent: 40,
      });
    });
    expect(result.current.progress).toEqual({ phase: 'removing', percent: 40 });

    act(() => {
      fake.emit(resultMessage('hook-1', 4, { difficulty: 'easy' }));
    });
    expect(result.current.status).toBe('success');
    expect(result.current.puzzle).not.toBeNull();
    expect(result.current.metadata).toEqual({
      size: 4,
      difficulty: 'easy',
      variant: 'classic',
      variantVersion: 1,
    });

    unmount();
    expect(fake.terminated).toBe(true);
    expect(fake.listenerCount).toBe(0);
  });

  it('handles error and retry through the hook with a recreated worker', () => {
    const workers: FakeWorker[] = [];
    let id = 0;
    const { result } = renderHook(() =>
      usePuzzleGeneration({
        workerFactory: () => {
          const worker = new FakeWorker();
          workers.push(worker);
          return worker;
        },
        createRequestId: () => {
          id += 1;
          return `h-${id}`;
        },
      })
    );

    act(() => {
      result.current.generate({ size: 4 });
    });
    act(() => {
      workers[0].emit({
        type: 'error',
        requestId: 'h-1',
        code: 'GENERATION_TIMEOUT',
        message: 'Puzzle generation exceeded the time budget. Please try again.',
      });
    });
    expect(result.current.status).toBe('error');
    expect(result.current.error?.retryable).toBe(true);
    expect(workers[0].terminated).toBe(true);

    act(() => {
      result.current.retry();
    });
    expect(result.current.status).toBe('generating');
    expect(workers).toHaveLength(2);
    expect(workers[1].posted[0]).toMatchObject({ requestId: 'h-2' });

    act(() => {
      workers[1].emit(resultMessage('h-2'));
    });
    expect(result.current.status).toBe('success');
  });

  it('keeps generating and unmount termination working inside React.StrictMode', () => {
    const fake = new FakeWorker();
    const { result, unmount } = renderHook(
      () =>
        usePuzzleGeneration({
          workerFactory: () => fake,
          createRequestId: () => 'strict-1',
        }),
      { wrapper: StrictMode }
    );

    // StrictMode's simulated unmount/remount must not permanently dispose the
    // controller (regression for the dev-mode no-op generate defect).
    expect(result.current.status).toBe('idle');

    act(() => {
      result.current.generate({ size: 4 });
    });
    expect(result.current.status).toBe('generating');
    expect(fake.posted).toHaveLength(1);
    expect(fake.posted[0]).toEqual({
      type: 'generate',
      requestId: 'strict-1',
      size: 4,
      variant: 'classic',
      variantVersion: 1,
    });

    act(() => {
      fake.emit(resultMessage('strict-1', 4));
    });
    expect(result.current.status).toBe('success');
    expect(result.current.puzzle).not.toBeNull();

    unmount();
    expect(fake.terminated).toBe(true);
    expect(fake.listenerCount).toBe(0);
  });
});
