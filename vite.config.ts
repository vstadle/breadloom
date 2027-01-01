import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

interface Rule { readonly source: string; readonly headers: readonly { readonly key: string; readonly value: string }[] }
const hosting = JSON.parse(readFileSync(new URL('vercel.json', import.meta.url), 'utf8')) as { readonly headers: readonly Rule[] }
/** What the host answers with for an address, as written in vercel.json. */
const headersOf = (path: string) => hosting.headers.filter(({ source }) => new RegExp(`^${source}$`).test(path)).flatMap(({ headers }) => headers)

/**
 * What a page may load and run once it is built: its own files, and nothing from elsewhere, even if a file that is opened
 * tries to. The only script written in index.html is known by its content, and no text becomes a page or a script without
 * going through core/trusted.ts. Attributes are the only styles written on the elements themselves.
 */
const policyOf = (html: string): string[] => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`)
  return scripts.length ? [
    "default-src 'none'", `script-src 'self' ${scripts.join(' ')}`, "style-src 'self'", "style-src-attr 'unsafe-inline'", "img-src 'self' data: blob:",
    "font-src 'self' data:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'", 'trusted-types breadloom',
  ] : ["default-src 'none'", "style-src 'self'", "img-src 'self'", "font-src 'self'", "base-uri 'none'", "form-action 'none'"] // the pages of errors
}

/**
 * Written in the pages, for any host, and sent by ours before the page itself: see vercel.json, where it is copied. Who may
 * show the page in a frame can only be said there.
 */
const policy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, { filename }) {
      const rules = policyOf(html)
      const charset = '<meta charset="UTF-8" />' // before anything the policy is about
      if (!html.includes(charset)) throw new Error(`${basename(filename)} has changed: its policy can no longer be written`)
      if (basename(filename) === 'index.html') {
        const wanted = [...rules, "frame-ancestors 'none'"].join('; ')
        if (headersOf('/').find(({ key }) => key === 'Content-Security-Policy')?.value !== wanted) throw new Error(`The policy in vercel.json is not the one of index.html. It must be:\n${wanted}`)
      }
      return html.replace(charset, `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${rules.join('; ')}" />`)
    },
  },
}

/** `pnpm preview` and the tests of the built version answer as the host does: same headers, same page for what doesn't exist. */
const likeTheHost: Plugin = {
  name: 'like-the-host',
  configurePreviewServer(server) {
    server.middlewares.use((req, res, next) => {
      for (const { key, value } of headersOf(new URL(req.url ?? '/', 'http://localhost').pathname)) res.setHeader(key, value)
      next()
    })
    const out = resolve(server.config.root, server.config.build.outDir)
    return () => server.middlewares.use((req, res, next) => {
      if (new URL(req.url ?? '/', 'http://localhost').pathname === '/index.html') return next() // what Vite has made of « / »
      res.statusCode = 404
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(readFileSync(join(out, '404.html')))
    })
  },
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), policy, likeTheHost],
  // Never called, never installed: the code that is shipped says so, in a line, instead of 390 kB.
  resolve: { alias: Object.fromEntries(['canvg', 'dompurify', 'html2canvas'].map((name) => [name, new URL('src/export/absent.ts', import.meta.url).pathname])) },
  appType: 'mpa', // an address that doesn't exist is not the application
  build: {
    rolldownOptions: { input: ['index.html', '404.html', '500.html'] },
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
