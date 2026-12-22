// Signed-in progress view (T-015; docs/ARCHITECTURE.md §4.3; REQ-054 metrics,
// REQ-086 accessibility, REQ-090 bounded refresh, REQ-091 variant breakdown).
//
// Contract:
// - Reads `GET /api/v1/progress` through the existing `src/api/progress.ts`
//   client ONLY while the single T-009 bootstrap has established a session
//   (in-memory CSRF token via authBridge). Guests render nothing and trigger
//   zero network traffic, and this view never runs its own
//   `/api/auth/session` call (no duplicate bootstrap).
// - Refetches only on the signed-in transition and when `refreshToken`
//   changes (the App bumps it exactly on the in-progress → complete
//   transition) — never on moves or timer ticks (REQ-090 rate safety).
// - Every rendered number comes from the returned payload; malformed or
//   unknown fields are skipped, nothing is invented, and raw server error
//   text is never rendered. No tokens or PII reach the DOM or the console.

import { useCallback, useEffect, useRef, useState } from 'react';
import { getProgress } from '../api/progress';
import type { ProgressSummary } from '../api/progress';
import { isApiError, messageForCode, NETWORK_ERROR, REAUTH_REQUIRED } from '../api/errors';
import { registerProtectedCacheCleaner } from '../api/client';
import { isSignedInNow, useAuthPresence } from '../persistence/authBridge';
import { isNonNegativeInteger, isRecord } from '../state/validation';
import './ProgressView.css';

export interface ProgressViewProps {
  /** Host-provided refresh signal (completion transitions). Each change
   * triggers exactly one refetch while signed in; guests fetch nothing. */
  refreshToken?: number;
}

type ProgressPhase = 'hidden' | 'loading' | 'ready' | 'empty' | 'error';
type ProgressErrorKind = 'generic' | 'offline' | 'reauth';

interface TimeRow {
  key: string;
  size: number;
  sizeLabel: string;
  difficulty: 'easy' | 'hard' | null;
  best: number | null;
  average: number | null;
}

// Key shape for bestBySizeDifficulty / averageBySizeDifficulty maps:
// "<size>" or "<size>-easy" / "<size>-hard" (values are elapsed ms).
const TIME_KEY = /^([1-9]\d{0,2})(?:-(easy|hard))?$/;
const DIFFICULTY_RANK: Record<string, number> = { none: -1, easy: 0, hard: 1 };

const VARIANT_KEYS = ['classic', 'anti_knight'] as const;
type VariantKey = (typeof VARIANT_KEYS)[number];
const VARIANT_LABELS: Record<VariantKey, string> = {
  classic: 'Classic',
  anti_knight: 'Anti-Knight',
};

function countOf(value: unknown): number | null {
  return isNonNegativeInteger(value) ? value : null;
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * Allowlist-mapped rows from a best/average pair. Keys that do not match the
 * documented shape, or whose values are not non-negative integer ms, are
 * skipped — malformed server data can never corrupt or fabricate the UI.
 */
function parseTimeRows(
  best: Record<string, unknown>,
  average: Record<string, unknown>
): TimeRow[] {
  const keys = new Set<string>([...Object.keys(best), ...Object.keys(average)]);
  const rows: TimeRow[] = [];
  for (const key of Array.from(keys)) {
    const match = TIME_KEY.exec(key);
    if (match === null) continue;
    const bestMs = countOf(best[key]);
    const averageMs = countOf(average[key]);
    if (bestMs === null && averageMs === null) continue;
    const suffix = match[2];
    rows.push({
      key,
      size: Number(match[1]),
      sizeLabel: `${match[1]}×${match[1]}`,
      difficulty: suffix === 'easy' || suffix === 'hard' ? suffix : null,
      best: bestMs,
      average: averageMs,
    });
  }
  rows.sort(
    (a, b) =>
      a.size - b.size ||
      DIFFICULTY_RANK[a.difficulty ?? 'none'] - DIFFICULTY_RANK[b.difficulty ?? 'none']
  );
  return rows;
}

interface VariantEntry {
  key: VariantKey;
  label: string;
  started: number | null;
  completed: number | null;
  rows: TimeRow[];
}

/** Per-variant breakdown (REQ-054/091) from the two approved variants. */
function parseVariants(byVariant: Record<string, unknown>): VariantEntry[] {
  const entries: VariantEntry[] = [];
  for (const key of VARIANT_KEYS) {
    const raw = byVariant[key];
    if (!isRecord(raw)) continue;
    // Spec field names are `gamesStarted`/`gamesCompleted`; the current BFF
    // reply may use the short `started`/`completed` aliases. Both are fixed
    // allowlist labels; anything else in the entry is ignored.
    const started = countOf(raw.gamesStarted);
    const completed = countOf(raw.gamesCompleted);
    entries.push({
      key,
      label: VARIANT_LABELS[key],
      started: started !== null ? started : countOf(raw.started),
      completed: completed !== null ? completed : countOf(raw.completed),
      rows: parseTimeRows(
        recordOf(raw.bestBySizeDifficulty),
        recordOf(raw.averageBySizeDifficulty)
      ),
    });
  }
  return entries;
}

/** Compact visual duration, e.g. "2:00" or "1:02:03" (always ≥3 visible min). */
function durationText(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Screen-reader-friendly spoken duration (no ambiguous "12:00" reading). */
function durationSpeech(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);
  }
  return parts.join(' ');
}

function formatUpdatedAt(iso: string): string | null {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

function pluralize(value: number, singular: string, plural: string): string {
  return `${value} ${value === 1 ? singular : plural}`;
}

function TimeCell({ ms }: { ms: number | null }) {
  if (ms === null) return <span className="progress-muted">Not recorded</span>;
  return (
    <>
      <span aria-hidden="true">{durationText(ms)}</span>
      <span className="progress-sr-only">{durationSpeech(ms)}</span>
    </>
  );
}

function TimeTable({ caption, rows }: { caption: string; rows: TimeRow[] }) {
  return (
    <table className="progress-table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Grid</th>
          <th scope="col">Difficulty</th>
          <th scope="col">Best time</th>
          <th scope="col">Average time</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">{row.sizeLabel}</th>
            <td>{row.difficulty === null ? 'No difficulty' : row.difficulty === 'easy' ? 'Easy' : 'Hard'}</td>
            <td>
              <TimeCell ms={row.best} />
            </td>
            <td>
              <TimeCell ms={row.average} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function VariantBreakdown({ variant }: { variant: VariantEntry }) {
  const hasCounts = variant.started !== null || variant.completed !== null;
  const hasData = hasCounts || variant.rows.length > 0;
  return (
    <div className="progress-variant">
      <h4 className="progress-variant-title">{variant.label}</h4>
      {hasData ? (
        <>
          {hasCounts ? (
            <ul className="progress-variant-counts">
              {variant.started !== null ? (
                <li>{pluralize(variant.started, 'game', 'games')} started</li>
              ) : null}
              {variant.completed !== null ? (
                <li>{pluralize(variant.completed, 'game', 'games')} completed</li>
              ) : null}
            </ul>
          ) : null}
          {variant.rows.length > 0 ? (
            <TimeTable caption={`${variant.label}: best and average times`} rows={variant.rows} />
          ) : null}
        </>
      ) : (
        <p className="progress-muted">No {variant.label} data recorded yet.</p>
      )}
    </div>
  );
}

function ProgressStats({ summary }: { summary: ProgressSummary }) {
  const overallRows = parseTimeRows(
    summary.bestBySizeDifficulty,
    summary.averageBySizeDifficulty
  );
  const variants = parseVariants(summary.byVariant);
  const updated =
    summary.updatedAt !== null
      ? { iso: summary.updatedAt, text: formatUpdatedAt(summary.updatedAt) }
      : null;

  return (
    <div className="progress-body">
      {/* Fixed approved metric set (REQ-054). Every value is the server's
          number, rendered as text — never colour-only, never invented. */}
      <dl className="progress-metrics">
        <div className="progress-metric">
          <dt>Games started</dt>
          <dd>{summary.gamesStarted}</dd>
        </div>
        <div className="progress-metric">
          <dt>Games completed</dt>
          <dd>{summary.gamesCompleted}</dd>
        </div>
        <div className="progress-metric">
          <dt>Completion</dt>
          <dd>{summary.completionPercent}%</dd>
        </div>
        <div className="progress-metric">
          <dt>Current streak</dt>
          <dd>{pluralize(summary.currentStreak, 'day', 'days')}</dd>
        </div>
        <div className="progress-metric">
          <dt>Mistakes</dt>
          <dd>{summary.mistakes}</dd>
        </div>
        <div className="progress-metric">
          <dt>Hints used</dt>
          <dd>{summary.hintsUsed}</dd>
        </div>
      </dl>
      <p className="progress-note">
        The streak counts consecutive UTC days with at least one finished game;
        the server owns that calculation. Hints stay at zero until the hints
        feature is approved.
      </p>
      {updated !== null && updated.text !== null ? (
        <p className="progress-updated">
          Last updated <time dateTime={updated.iso}>{updated.text}</time> UTC
        </p>
      ) : null}

      <h3 className="progress-section-title">Times by size and difficulty</h3>
      {overallRows.length > 0 ? (
        <TimeTable
          caption="Best and average times across all variants"
          rows={overallRows}
        />
      ) : (
        <p className="progress-muted">No times recorded yet.</p>
      )}

      <h3 className="progress-section-title">Breakdown by variant</h3>
      {variants.length > 0 ? (
        variants.map((variant) => (
          <VariantBreakdown key={variant.key} variant={variant} />
        ))
      ) : (
        <p className="progress-muted">No per-variant breakdown was returned yet.</p>
      )}
    </div>
  );
}

export function ProgressView({ refreshToken }: ProgressViewProps) {
  const { signedIn } = useAuthPresence();
  const [phase, setPhase] = useState<ProgressPhase>('hidden');
  const [summary, setSummary] = useState<ProgressSummary | null>(null);
  const [errorKind, setErrorKind] = useState<ProgressErrorKind>('generic');
  const [errorCode, setErrorCode] = useState<string>('INTERNAL_ERROR');

  const mountedRef = useRef(true);
  // Guards against out-of-order/stale responses: every load invalidates the
  // previous one; unmount and cache-clears bump it too.
  const requestSeqRef = useRef(0);
  const lastRefreshRef = useRef(refreshToken ?? 0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = (requestSeqRef.current += 1);
    if (!isSignedInNow()) {
      // Defensive double-check: the progress API is signed-in-only.
      setSummary(null);
      setPhase('hidden');
      return;
    }
    setPhase('loading');
    try {
      const result = await getProgress();
      if (!mountedRef.current || requestSeqRef.current !== seq) return;
      setSummary(result);
      setPhase(
        result.gamesStarted === 0 && result.gamesCompleted === 0 ? 'empty' : 'ready'
      );
    } catch (error) {
      if (!mountedRef.current || requestSeqRef.current !== seq) return;
      if (isApiError(error) && error.offline) {
        setErrorKind('offline');
      } else if (isApiError(error) && error.status === 401) {
        setErrorKind('reauth');
      } else {
        setErrorKind('generic');
      }
      setErrorCode(isApiError(error) ? error.code : 'INTERNAL_ERROR');
      setSummary(null);
      setPhase('error');
    }
  }, []);

  // Initial load once the single T-009 bootstrap proves a session; while
  // signed out (or pending) nothing is fetched and nothing renders.
  useEffect(() => {
    if (signedIn) {
      void load();
    } else {
      requestSeqRef.current += 1;
      setSummary(null);
      setPhase('hidden');
    }
  }, [signedIn, load]);

  // Explicit refresh events from the host (the App bumps `refreshToken` on
  // the completion transition only — never on moves or timer ticks).
  useEffect(() => {
    const next = refreshToken ?? 0;
    if (next === lastRefreshRef.current) return;
    lastRefreshRef.current = next;
    if (signedIn) void load();
  }, [refreshToken, signedIn, load]);

  // Sign-out / account deletion clears every protected cache (T-009); drop the
  // rendered account data so it can never linger after the session ends.
  useEffect(
    () =>
      registerProtectedCacheCleaner(() => {
        requestSeqRef.current += 1;
        setSummary(null);
        setPhase('hidden');
      }),
    []
  );

  if (phase === 'hidden') return null;

  const errorCopy =
    errorKind === 'offline'
      ? messageForCode(NETWORK_ERROR)
      : errorKind === 'reauth'
        ? messageForCode(REAUTH_REQUIRED)
        : messageForCode(errorCode);

  return (
    <section
      className="progress-view"
      aria-labelledby="progress-view-heading"
      aria-busy={phase === 'loading'}
    >
      <h2 id="progress-view-heading" className="progress-title">
        Your progress
      </h2>

      {phase === 'loading' ? (
        <p className="progress-loading" role="status">
          Loading your progress…
        </p>
      ) : null}

      {phase === 'error' ? (
        <div className={`progress-notice progress-notice-${errorKind}`} role="alert">
          {/* Fixed copy per error code (REQ-080/083): raw server messages,
              tokens and PII never reach the DOM. */}
          <p>{errorCopy}</p>
          {errorKind === 'reauth' ? (
            <p className="progress-notice-hint">
              Sign in again from the Account panel to sync. Your current game is
              kept on this device — nothing was lost.
            </p>
          ) : null}
          <button type="button" className="progress-retry" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}

      {phase === 'empty' ? (
        <p className="progress-empty" role="status">
          No games recorded yet. Finish a game and your stats will appear here.
        </p>
      ) : null}

      {phase === 'ready' && summary !== null ? <ProgressStats summary={summary} /> : null}
    </section>
  );
}
