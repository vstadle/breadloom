import { readFile } from 'node:fs/promises'
import { deflateRawSync } from 'node:zlib'
import { expect, test, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }
test.setTimeout(40_000)

async function open(page: Page) {
  const problems: string[] = []
  // Firefox reports by itself, as an error of the page, that a file it was given to read is damaged.
  page.on('pageerror', (e) => { if (!/^\s*Location: .*\s+Line Number/.test(e.message)) problems.push(e.message) })
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor({ timeout: 15_000 })
  return problems
}
const hint = (page: Page) => page.locator('.hint-bar')

/** Archive made by hand. The last member can be listed `times` times. */
function zip(files: Record<string, string | Uint8Array>, times = 1): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = []
  let at = 0
  const names = Object.keys(files)
  names.forEach((name, i) => {
    const n = Buffer.from(name), data = deflateRawSync(files[name]!), head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(n.length, 26)
    for (let k = 0; k < (i === names.length - 1 ? times : 1); k++) {
      const label = Buffer.from(k ? `${name}${k}` : name), entry = Buffer.alloc(46)
      entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(at, 42)
      list.push(entry, label)
    }
    parts.push(head, n, data)
    at += 30 + n.length + data.length
  })
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length / 2, 10); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, ...list, end])
}
const FZP = `<module><title>Piège</title><views><breadboardView><layers image="breadboard/a.svg"/></breadboardView></views><connectors>${['VCC', 'GND', 'OUT'].map((n, i) => `<connector id="c${i}" name="${n}"><views><breadboardView><p svgId="pin${i}"/></breadboardView></views></connector>`).join('')}</connectors></module>`
const svg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="0.5in" height="0.4in" viewBox="0 0 50 40">${inside}<rect width="50" height="40" fill="#246"/>${[15, 25, 35].map((x, i) => `<circle id="pin${i}" cx="${x}" cy="35" r="2" fill="#fc0"/>`).join('')}</svg>`
const load = (page: Page, buffer: Buffer) => page.getByLabel('Fichier .fzpz').setInputFiles({ name: 'piege.fzpz', mimeType: 'application/zip', buffer })
const uses = Array.from({ length: 12 }, (_, i) => `<g id="u${i + 1}">${`<use xlink:href="#u${i}"/>`.repeat(8)}</g>`).join('')

test('imports a drawing that names other sites without asking them anything', async ({ page }) => {
  const problems = await open(page), asked: string[] = []
  await page.route((u) => u.host === 'trap.test', (r) => { asked.push(r.request().url()); return r.abort() })
  await load(page, zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': svg('<style>@\\69mport "http://trap.test/a"; @im@import x;port "http://trap.test/b"; svg{background-image:\\75rl(http://trap.test/c);mask-image:image-set("http://trap.test/d" 1x)}</style><rect width="5" height="5" filter="\\75rl(http://trap.test/e#f)"/>') }))
  await expect(page.getByRole('button', { name: 'Piège', exact: true })).toBeVisible()
  expect(asked).toEqual([])
  expect(problems).toEqual([])
})

test('refuses at once a file made to stop the page, and says why', async ({ page }) => {
  const problems = await open(page)
  for (const [file, why] of [
    [zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': new Uint8Array(11_000_000) }, 90), 'Ce fichier est trop gros.'],
    [zip({ 'part.a.fzp': '<breadboardView>'.repeat(20_000) + '<layers '.repeat(20_000), 'svg.breadboard.a.svg': svg('') }), 'La description du composant est illisible.'],
    [zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': svg(`<defs><g id="u0"><rect width="1" height="1"/></g>${uses}</defs><use xlink:href="#u12"/>`) }), 'Ce composant est trop détaillé pour être importé.'],
  ] as const) {
    await page.evaluate(() => window.testHook.useEditor.setState({ notice: null }))
    const start = Date.now()
    await load(page, file)
    await expect(hint(page)).toContainText(`piege.fzpz : ${why}`)
    expect(Date.now() - start).toBeLessThan(2000)
  }
  await expect(page.getByRole('heading', { name: 'Composants importés' })).toHaveCount(0)
  expect(problems).toEqual([])
})

test('says to load the page again when a piece of the application is missing', async ({ page }) => {
  await open(page)
  for (const [piece, format] of [['**/src/export/pdf.ts*', 'PDF'], ['**/*.woff2*', 'Image SVG'], ['**/src/export/kicad.ts*', 'Schéma KiCad']] as const) {
    await page.route(piece, (r) => r.abort())
    await page.getByRole('button', { name: 'Exporter' }).click()
    await page.getByRole('button', { name: format }).click()
    await expect(hint(page)).toContainText('Une partie de BreadLoom n’a pas pu être chargée. Vérifie ta connexion, recharge la page, puis réessaie.', { timeout: 8000 })
    await page.evaluate(() => window.testHook.useEditor.setState({ notice: null }))
  }
})

test('exports texts with characters that an image can’t hold', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    const { doc } = window.testHook.useEditor.getState()
    window.testHook.useEditor.setState({ doc: { ...doc, name: 'Essai\u0002', components: Object.fromEntries(Object.entries(doc.components).map(([id, c]) => [id, c.ref === 'R1' ? { ...c, ref: 'R\u00021' } : c])) } })
  })
  for (const format of ['Image SVG', 'Image PNG', 'PDF']) {
    await page.getByRole('button', { name: 'Exporter' }).click()
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }), page.getByRole('button', { name: format }).click()])
    if (format !== 'Image SVG') continue
    const text = await readFile(await file.path(), 'utf8')
    expect(text).toContain('R 1')
    expect(await page.evaluate((s) => new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror') === null, text)).toBe(true)
  }
})
