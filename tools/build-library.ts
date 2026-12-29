/**
 * Prepares public/library from the Fritzing and Adafruit part libraries (CC BY-SA 3.0).
 *
 *   node tools/build-library.ts <fritzing-parts> <Fritzing-Library> [--only=text] [--report=file.json]
 *
 * The two folders are copies of github.com/fritzing/fritzing-parts and github.com/adafruit/Fritzing-Library.
 * Drawings are measured by the Chrome already used for the tests: nothing else has to be installed.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { build } from 'vite'
import type { ModuleDef } from '../src/core/types.ts'
import type { Converted } from '../src/library/convert.ts'
import type { LibraryRow } from '../src/library/library.ts'
import { breadboardImage } from '../src/library/image.ts'

const [fritzing, adafruit] = process.argv.slice(2).filter((a) => !a.startsWith('--')) as [string, string]
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
if (!fritzing || !adafruit) throw new Error('Usage: node tools/build-library.ts <fritzing-parts> <Fritzing-Library>')

const out = path.resolve(import.meta.dirname, '../public/library')
const entry = path.resolve(import.meta.dirname, '../src/library/page.ts')
const bundle = await build({ configFile: false, logLevel: 'error', build: { write: false, minify: false, lib: { entry, formats: ['iife'], name: 'Library' } } })
const code = (Array.isArray(bundle) ? bundle : [bundle]).flatMap((b) => ('output' in b ? b.output : [])).find((o) => o.type === 'chunk')!.code

interface Source { id: string; source: string; read: () => Promise<{ fzp: string; svg: string } | { zip: string }> }
const slug = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48).replace(/-$/, '')
/** The hash covers the folder too: two folders can hold a file of the same name. */
const idOf = (prefix: string, file: string, folder: string) => `${prefix}-${slug(file)}-${createHash('sha256').update(`${folder}/${file}`).digest('hex').slice(0, 5)}`

const sources: Source[] = []
const walk = async (dir: string): Promise<string[]> => (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith('.fzpz')).map((e) => path.join(e.parentPath, e.name))
for (const file of (await walk(adafruit)).sort()) sources.push({ id: idOf('ada', path.basename(file, '.fzpz'), path.relative(adafruit, path.dirname(file))), source: 'Adafruit', read: async () => ({ zip: (await readFile(file)).toString('base64') }) })
for (const folder of ['core', 'contrib']) {
  for (const name of (await readdir(path.join(fritzing, folder))).filter((f) => f.endsWith('.fzp')).sort()) {
    sources.push({ id: idOf('fz', name.slice(0, -4), folder), source: 'Fritzing', read: async () => {
      const fzp = await readFile(path.join(fritzing, folder, name), 'utf8')
      const image = breadboardImage(fzp) ?? ''
      const base = path.resolve(fritzing, 'svg')
      for (const dir of [folder, 'core', 'contrib']) {
        const p = path.resolve(base, dir, image)
        if (!image || !p.startsWith(base)) break
        try { return { fzp, svg: await readFile(p, 'utf8') } } catch { /* try the next folder */ }
      }
      throw new Error('no breadboard drawing')
    } })
  }
}

if (new Set(sources.map((s) => s.id)).size < sources.length) throw new Error('Two parts share an identifier')

const wanted = option('only')?.toLowerCase()
const queue = sources.filter((s) => !wanted || s.id.includes(wanted))
const browser = await chromium.launch({ channel: 'chrome' })
interface Prepared extends Omit<Converted, 'svg'> { id: string; source: string; order: number; drawing: string; type: 'svg' | 'webp' }
const results: Prepared[] = []
const failures: { id: string; error: string }[] = []
const worker = async () => {
  const page: Page = await (await browser.newContext({ offline: true })).newPage() // the drawings can't reach the network
  await page.setContent('<!doctype html><body></body>')
  await page.addScriptTag({ content: code })
  for (let s = queue.shift(); s; s = queue.shift()) {
    try {
      const input = await s.read()
      const part = await page.evaluate(async (i) => (globalThis as unknown as { Library: { prepare: (i: unknown) => Promise<Omit<Prepared, 'id' | 'source' | 'order'>> } }).Library.prepare(i), input)
      results.push({ id: s.id, source: s.source, order: sources.indexOf(s), ...part })
    } catch (e) {
      failures.push({ id: s.id, error: (e as Error).message.split('\n')[0]!.replace(/^page\.evaluate: (\w*Error: )*/, '') })
    }
  }
}
await Promise.all(Array.from({ length: 12 }, worker))
await browser.close()

/** Bare chip outlines, solder jumpers and logos: made for printed circuits, of no use on a breadboard. */
const USELESS = /^(solder jumper|jumper(-.*)?|fritzing logo|(ht ?)?(so|soic|ssop|tssop|qfn|tqfp|lqfp)[- ]?\d.*|.*\b(mounting hole|stand-?off|fiducial)s?\b.*)$/i
/** The original file joins a signal to the ground, which would give a wrong circuit. */
const WRONG = new Set(['FT230XQ', 'dquidio_GPRS board'])
const seen = new Set<string>()
const kept = results.sort((a, b) => a.order - b.order).filter((r) => {
  if (WRONG.has(r.module.name) || USELESS.test(r.module.name) || /solder\)|fiducial|^hole/i.test(r.family)) return false
  const same = JSON.stringify([r.module.name.toLowerCase(), r.module.pins.map((p) => p.name), r.module.real.legs])
  return !seen.has(same) && seen.add(same)
})
const repositories = { Adafruit: 'https://github.com/adafruit/Fritzing-Library', Fritzing: 'https://github.com/fritzing/fritzing-parts' } as const

if (!wanted) {
  // Generated files only: a part that left the library must not stay behind.
  await mkdir(out, { recursive: true })
  for (const f of await readdir(out)) if (/^(ada|fz)-[a-z0-9-]+\.(json|svg|webp)$/.test(f)) await rm(path.join(out, f))
}
await mkdir(out, { recursive: true })
let bytes = 0
await Promise.all(kept.map(async (r) => {
  const file = `${r.id}.${r.type}`
  const module: ModuleDef = { id: r.id, name: r.module.name, pins: r.module.pins, ...(r.module.ties && { ties: r.module.ties }), real: {
    ...r.module.real, art: { src: file, ...r.art },
    credit: { author: r.author || r.source, source: r.source, url: repositories[r.source as keyof typeof repositories], license: 'CC BY-SA 3.0' },
  } }
  const data = r.type === 'webp' ? Buffer.from(r.drawing, 'base64') : Buffer.from(r.drawing)
  bytes += data.length
  await writeFile(path.join(out, file), data)
  await writeFile(path.join(out, `${r.id}.json`), JSON.stringify(module))
}))
/** One row per part: see LibraryRow in src/library/library.ts. */
const rows: LibraryRow[] = kept.map((r) => [r.id, r.module.name, r.variant, `${r.family} ${r.keywords}`.trim(), r.module.pins.length, r.type, r.source])
if (!wanted) await writeFile(path.join(out, 'index.json'), JSON.stringify(rows))
if (option('report')) await writeFile(option('report')!, JSON.stringify({ failures, dropped: results.length - kept.length, drift: kept.map((r) => [r.id, r.drift]) }))
console.log(`${kept.length} parts written (${(bytes / 1e6).toFixed(1)} MB), ${results.length - kept.length} duplicates or bare outlines, ${failures.length} unusable`)
