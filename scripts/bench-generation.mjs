// Generation benchmark for 9x9 and 12x12 classic + Anti-Knight (T-012).
//
// Runs the synchronous generator in Node via Vite's SSR module loader (no new
// dependency: Vite is already a devDependency) and measures, per combination:
//   - attempts, successes, successes within the 5,000 ms budget
//   - p50 / p95 / max successful duration
//   - removed/clue counts against the configured target and tolerance band
//   - independent uniqueness (countSolutions(2) === 1) and rule validity
//   - any GenerationFailedError failures (name/code/message, no stacks)
//
// The 5,000 ms budget is enforced inside the generator; this script never
// raises it or weakens uniqueness. Total runtime is therefore bounded by
// attempts * 5,000 ms.
//
// Browser main-thread long tasks (>250 ms) cannot be measured in Node; that
// item remains pending real-browser/Q8-device measurement (T-034).

import os from 'node:os';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';

const BUDGET_MS = 5000;
const VARIANT_VERSION = 1;

const COMBINATIONS = [
  { size: 9, difficulty: 'easy', variant: 'classic', attempts: 20 },
  { size: 9, difficulty: 'hard', variant: 'classic', attempts: 20 },
  { size: 9, difficulty: 'easy', variant: 'anti_knight', attempts: 20 },
  { size: 9, difficulty: 'hard', variant: 'anti_knight', attempts: 20 },
  { size: 12, difficulty: 'easy', variant: 'classic', attempts: 10 },
  { size: 12, difficulty: 'hard', variant: 'classic', attempts: 10 },
  { size: 12, difficulty: 'easy', variant: 'anti_knight', attempts: 10 },
  { size: 12, difficulty: 'hard', variant: 'anti_knight', attempts: 10 },
];

function round1(value) {
  return Math.round(value * 10) / 10;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

function minMax(values) {
  if (values.length === 0) return { min: null, max: null };
  let min = values[0];
  let max = values[0];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

function failureSummary(error) {
  const name = error && typeof error.name === 'string' ? error.name : 'Error';
  const code = error && typeof error.code === 'string' ? error.code : null;
  const rawMessage =
    error && typeof error.message === 'string' ? error.message : 'unknown error';
  return { name, code, message: rawMessage.slice(0, 200) };
}

async function main() {
  const cpus = os.cpus();
  const env = {
    timestamp: new Date().toISOString(),
    os: `${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
    node: process.version,
    cpu: cpus.length > 0 && cpus[0].model ? cpus[0].model.trim() : 'unknown',
    cpuCount: cpus.length,
    totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
  };

  console.log('GENERATION BENCHMARK (synchronous engine, Node)');
  console.log(`Environment: ${JSON.stringify(env)}`);
  console.log(
    `Budget per attempt: ${BUDGET_MS} ms; variant version: ${VARIANT_VERSION}; each attempt's generator deadline = ${BUDGET_MS} ms.`
  );

  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const [{ generateSudoku }, { ConstraintSolver, isGridValid }, { getGridConfig }] =
      await Promise.all([
        server.ssrLoadModule('/src/sudokuGenerator.ts'),
        server.ssrLoadModule('/src/sudoku/solverCore.ts'),
        server.ssrLoadModule('/src/sudoku/config.ts'),
      ]);

    const results = [];
    let totalAttempts = 0;
    let totalWithinBudget = 0;

    for (const combo of COMBINATIONS) {
      const { size, difficulty, variant, attempts } = combo;
      const config = getGridConfig(size);
      const target = config.removal[difficulty];
      const band = config.tolerance[difficulty];

      const durations = [];
      const removedCounts = [];
      const failures = [];
      let success = 0;
      let withinBudget = 0;
      let compliantWithinBudget = 0;
      let uniqueOk = 0;
      let validOk = 0;
      let bandOk = 0;

      for (let attempt = 1; attempt <= attempts; attempt++) {
        const started = performance.now();
        let cells = null;
        let failure = null;
        try {
          cells = generateSudoku(size, difficulty, {
            variant,
            variantVersion: VARIANT_VERSION,
          });
        } catch (error) {
          failure = failureSummary(error);
        }
        const duration = performance.now() - started;

        if (failure !== null || cells === null) {
          failures.push({
            attempt,
            durationMs: round1(duration),
            ...(failure ?? { name: 'Error', code: null, message: 'no puzzle returned' }),
          });
          continue;
        }

        success += 1;
        durations.push(duration);

        const grid = cells.map((row) => row.map((cell) => cell.value));
        let unique = false;
        let valid = false;
        try {
          const solver = new ConstraintSolver(grid, size, {
            variant,
            variantVersion: VARIANT_VERSION,
          });
          unique = solver.countSolutions(2) === 1;
        } catch {
          unique = false;
        }
        try {
          valid = isGridValid(grid, size, {
            variant,
            variantVersion: VARIANT_VERSION,
          });
        } catch {
          valid = false;
        }

        let clues = 0;
        for (let row = 0; row < size; row++) {
          for (let col = 0; col < size; col++) {
            if (grid[row][col] !== 0) clues += 1;
          }
        }
        const removed = size * size - clues;
        removedCounts.push(removed);

        if (unique) uniqueOk += 1;
        if (valid) validOk += 1;
        const inBand = removed >= band.min && removed <= band.max;
        if (inBand) bandOk += 1;

        const inBudget = duration <= BUDGET_MS;
        if (inBudget) withinBudget += 1;
        if (inBudget && unique && valid && inBand) compliantWithinBudget += 1;
      }

      const sortedDurations = [...durations].sort((a, b) => a - b);
      const removedRange = minMax(removedCounts);
      const cluesRange = {
        min: removedRange.max === null ? null : size * size - removedRange.max,
        max: removedRange.min === null ? null : size * size - removedRange.min,
      };
      const successRate = attempts === 0 ? 0 : withinBudget / attempts;
      const p95 = percentile(sortedDurations, 95);

      const result = {
        size,
        difficulty,
        variant,
        attempts,
        success,
        withinBudget,
        compliantWithinBudget,
        successRateWithinBudget: Number((successRate * 100).toFixed(1)),
        p50Ms: percentile(sortedDurations, 50) === null ? null : round1(percentile(sortedDurations, 50)),
        p95Ms: p95 === null ? null : round1(p95),
        maxMs: sortedDurations.length === 0 ? null : round1(sortedDurations[sortedDurations.length - 1]),
        targetRemoved: target,
        toleranceRemoved: `${band.min}-${band.max}`,
        removedRange,
        cluesRange,
        uniqueOk,
        validOk,
        bandOk,
        failures,
      };
      results.push(result);

      totalAttempts += attempts;
      totalWithinBudget += withinBudget;

      const targetMet =
        successRate >= 0.95 && p95 !== null && p95 <= BUDGET_MS && failures.length === 0;
      console.log(
        [
          `\n[${size}x${size} ${variant} ${difficulty}]`,
          `attempts=${attempts}`,
          `success=${success}`,
          `within5s=${withinBudget} (${result.successRateWithinBudget}%)`,
          `compliantWithin5s=${compliantWithinBudget}`,
          `p50=${result.p50Ms}ms`,
          `p95=${result.p95Ms}ms`,
          `max=${result.maxMs}ms`,
          `removed=${removedRange.min}-${removedRange.max} (target ${target}, band ${band.min}-${band.max})`,
          `clues=${cluesRange.min}-${cluesRange.max}`,
          `unique=${uniqueOk}/${success}`,
          `valid=${validOk}/${success}`,
          `bandOk=${bandOk}/${success}`,
          `failures=${failures.length}`,
          `target(>=95%,p95<=5s,no failures)=${targetMet ? 'MET' : 'NOT MET'}`,
        ].join(' ')
      );
      if (failures.length > 0) {
        for (const failure of failures) {
          console.log(
            `  failure attempt=${failure.attempt} duration=${failure.durationMs}ms name=${failure.name} code=${failure.code} message="${failure.message}"`
          );
        }
      }
    }

    console.log('\nSUMMARY');
    console.log(
      `Total attempts=${totalAttempts} within5s=${totalWithinBudget} (${totalAttempts === 0 ? '0' : ((totalWithinBudget / totalAttempts) * 100).toFixed(1)}%)`
    );
    for (const result of results) {
      console.log(
        `  ${result.size}x${result.size} ${result.variant.padEnd(11)} ${result.difficulty.padEnd(4)} within5s=${result.withinBudget}/${result.attempts} p50=${result.p50Ms}ms p95=${result.p95Ms}ms max=${result.maxMs}ms removed=${result.removedRange.min}-${result.removedRange.max} clues=${result.cluesRange.min}-${result.cluesRange.max} unique=${result.uniqueOk}/${result.success} valid=${result.validOk}/${result.success} failures=${result.failures.length}`
      );
    }
    console.log('\nGAPS / NOTES');
    console.log(
      '- Measured on the desktop Node runtime above; this is NOT the Q8 mobile/reference-browser profile.'
    );
    console.log(
      '- Main-thread long-task measurement (>250 ms) and UI feedback (<100 ms) are not observable in Node; pending real-browser/Q8-device measurement in T-034.'
    );
    console.log(
      '- Browser Web Worker startup/message overhead is not included; timings cover the synchronous generator only.'
    );
    console.log(
      '- Unique/valid/band checks are independent post-generation checks against the same engine configuration.'
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  // Fail loudly on unexpected script errors only; genuine generation failures
  // are reported per combination above without failing the script.
  console.error('Benchmark script error:', error);
  process.exitCode = 1;
});
