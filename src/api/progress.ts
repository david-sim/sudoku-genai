// `GET /api/v1/progress` client (docs/ARCHITECTURE.md §4.3; REQ-054).
//
// Aggregate owner-scoped metrics. Parsing is defensive and allowlist-based:
// unexpected field shapes are normalised (never rendered raw), so malformed
// server data cannot corrupt UI state. No messages/tokens/PII are echoed.

import { apiRequest } from './client';
import { ApiError } from './errors';
import { isNonNegativeInteger, isRecord } from '../state/validation';

export interface ProgressSummary {
  gamesStarted: number;
  gamesCompleted: number;
  /** 0..100 integer, derived by the server (capped at 100). */
  completionPercent: number;
  bestBySizeDifficulty: Record<string, unknown>;
  averageBySizeDifficulty: Record<string, unknown>;
  /** Per-variant breakdown (REQ-054); empty object when the server omits it. */
  byVariant: Record<string, unknown>;
  currentStreak: number;
  mistakes: number;
  hintsUsed: number;
  updatedAt: string | null;
}

function boundedCount(value: unknown): number {
  return isNonNegativeInteger(value) ? value : 0;
}

function boundedPercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(100, Math.max(0, Math.floor(value)));
}

function recordField(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function timestampField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 &&
    Number.isFinite(Date.parse(value))
    ? value
    : null;
}

/** `GET /api/v1/progress` — parses the aggregate payload defensively. */
export async function getProgress(): Promise<ProgressSummary> {
  const data = await apiRequest<unknown>('/api/v1/progress');
  if (!isRecord(data)) {
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
  return {
    gamesStarted: boundedCount(data.gamesStarted),
    gamesCompleted: boundedCount(data.gamesCompleted),
    completionPercent: boundedPercent(data.completionPercent),
    bestBySizeDifficulty: recordField(data.bestBySizeDifficulty),
    averageBySizeDifficulty: recordField(data.averageBySizeDifficulty),
    byVariant: recordField(data.byVariant),
    currentStreak: boundedCount(data.currentStreak),
    mistakes: boundedCount(data.mistakes),
    hintsUsed: boundedCount(data.hintsUsed),
    updatedAt: timestampField(data.updatedAt),
  };
}
