import { defineConfig } from 'vitest/config'

// Vitest configuration for the frontend unit/component tests.
// Kept separate from vite.config.ts so that `vite build` and the test
// runner can evolve independently.
export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
