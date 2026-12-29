import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 12_000,
  expect: { timeout: 2500 },
  use: {
    baseURL: 'http://localhost:5199',
    actionTimeout: 2500,
    channel: 'chrome', // the Chrome already installed on the machine: no browser download
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    // Runs next to `pnpm dev`: its own port, no project lock, and its own cache (see vite.config.ts).
    command: 'pnpm exec vite --port 5199 --strictPort --bypass-lock --mode test',
    url: 'http://localhost:5199',
    reuseExistingServer: true,
  },
})
