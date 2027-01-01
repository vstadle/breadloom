import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

/**
 * What the page may load and run once it is built: its own files, and nothing from elsewhere, even if a file that is opened
 * tries to. The only script written in index.html is known by its content. Styles are written on the elements all over the
 * application. Who may show the page in a frame can only be said by the server: see vercel.json.
 */
const policy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`)
      const rules = [
        "default-src 'none'", `script-src 'self' ${scripts.join(' ')}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
        "font-src 'self' data:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'",
      ].join('; ')
      const charset = '<meta charset="UTF-8" />' // before anything the policy is about
      if (!scripts.length || !html.includes(charset)) throw new Error('index.html has changed: its policy can no longer be written')
      return html.replace(charset, `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${rules}" />`)
    },
  },
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), policy],
  build: {
    // The first versions that know light-dark() and popover, which the application can't do without. For older ones, light-dark()
    // would be written another way, that doesn't let the paper of the exports stay light in the dark theme.
    cssTarget: ['chrome123', 'edge123', 'firefox125', 'safari17.5'],
    license: { fileName: 'licenses.txt' }, // of what is shipped with the application: the help has a link to it
  },
  // The browser tests start their own server: a separate cache keeps it out of the way of `pnpm dev`.
  ...(mode === 'test' && { cacheDir: 'node_modules/.vite-test' }),
  // Browsers store data per address, port included: a port that changes would hide the saved schematics.
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  // Long random series take a few seconds, and much more on a busy machine.
  test: { testTimeout: 20_000, setupFiles: ['src/wiring/agree.setup.ts'], include: ['src/**/*.test.ts', 'tools/**/*.test.ts'], environment: 'node' },
}))
