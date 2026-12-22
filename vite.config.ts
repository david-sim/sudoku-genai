import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    // REQ-021 / ARCHITECTURE §6.5: production builds ship no source maps
    // (no `*.map`, no sourceMappingURL references in dist). `build.sourcemap`
    // only affects `vite build` output — the dev server serves original ESM
    // with native inline maps regardless, so local DX is unchanged.
    sourcemap: false,
  },
  server: {
    port: 3000,
  },
})
