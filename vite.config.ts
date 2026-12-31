import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // The browser tests start their own server: a separate cache keeps it out of the way of `pnpm dev`.
  ...(mode === 'test' && { cacheDir: 'node_modules/.vite-test' }),
  // Browsers store data per address, port included: a port that changes would hide the saved schematics.
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  // Long random series take a few seconds, and much more on a busy machine.
  test: { testTimeout: 20_000, setupFiles: ['src/wiring/agree.setup.ts'], include: ['src/**/*.test.ts', 'tools/**/*.test.ts'], environment: 'node' },
}))
