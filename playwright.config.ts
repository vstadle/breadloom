import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

/** Playwright only knows where Ubuntu puts Firefox. */
const firefox = ['/usr/lib64/firefox/firefox', '/usr/lib/firefox/firefox'].find((path) => existsSync(path))

/** On GitHub, or with BUILT=1, the application is tested as it is put online: built, with its policy, served as plain files. */
const ci = Boolean(process.env.CI), built = ci || Boolean(process.env.BUILT)
/** The machines of GitHub are slower than a desktop, and have fewer cores. */
const slow = ci ? 4 : 1

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 2 : 4,
  timeout: 12_000 * slow,
  expect: { timeout: 2500 * slow },
  use: {
    baseURL: 'http://localhost:5199',
    actionTimeout: 2500 * slow,
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
  },
  // The browsers already installed on the machine: nothing to download.
  projects: [
    { name: 'chrome', use: { channel: 'chrome' } },
    { name: 'firefox', timeout: 30_000, expect: { timeout: 8000 }, use: { actionTimeout: 8000, browserName: 'firefox', channel: 'moz-firefox', launchOptions: { executablePath: firefox } } },
  ],
  webServer: {
    // Runs next to `pnpm dev`: its own port, no project lock, and its own cache (see vite.config.ts).
    command: built ? 'pnpm exec vite build --mode test --outDir node_modules/.e2e --emptyOutDir && pnpm exec vite preview --outDir node_modules/.e2e --port 5199 --strictPort'
      : 'pnpm exec vite --port 5199 --strictPort --bypass-lock --mode test',
    url: 'http://localhost:5199',
    reuseExistingServer: !built,
  },
})
