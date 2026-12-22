import { defineConfig } from 'vitest/config'

// Vitest configuration for the frontend unit/component tests.
// Kept separate from vite.config.ts so that `vite build` and the test
// runner can evolve independently.
export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // T-026 (SA-04 toolchain refresh): Vitest 5's parallel fork pool oversubscribes
    // the CPU; src/sudokuGenerator.ts enforces a wall-clock `generationBudgetMs`
    // deadline (Date.now()), so scheduler contention can make one seeded run of a
    // determinism test hit its budget while the paired run completes -> flaky
    // inequality (e.g. "is deterministic for anti-knight 12x12 with a fixed seed").
    // Files run sequentially for stable timing; per-file isolation is unchanged.
    fileParallelism: false,
  },
})
