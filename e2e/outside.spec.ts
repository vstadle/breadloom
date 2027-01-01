import { deflateRawSync } from 'node:zlib'
import { expect, test, type Page } from './test.ts'
import { docOf, exportAs, open, openFile, ready, rename, saved, setState, showWiring, started } from './tools.ts'

test.setTimeout(40_000)

/** Firefox reports by itself, as an error of the page, that a file it was given to read is damaged. */
const DAMAGED = /^\s*Location: .*\s+Line Number/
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
/** A few lines that stand for billions of shapes: each group draws the one before it eight times. */
const chain = (name: (i: number) => string) => `<defs><g id="u0"><rect width="1" height="1"/></g>${Array.from({ length: 12 }, (_, i) => `<g id="u${i + 1}">${`<use xlink:href="${name(i)}"/>`.repeat(8)}</g>`).join('')}</defs><use xlink:href="${name(12)}"/>`
const masks = `<defs><mask id="m0"><rect width="50" height="40" fill="#fff"/></mask>${Array.from({ length: 9 }, (_, i) => `<mask id="m${i + 1}">${`<rect width="50" height="40" fill="#fff" mask="URL(#m${i})"/>`.repeat(8)}</mask>`).join('')}</defs><rect width="9" height="9" mask="URL(#m9)"/>`
const ring = `<defs>${Array.from({ length: 11 }, (_, i) => `<g id="u${i}"><rect width="1" height="1"/>${Array.from({ length: 11 }, (_, j) => (j === i ? '' : `<use xlink:href="#u${j}"/>`)).join('')}</g>`).join('')}</defs><use xlink:href="#u0"/>`

/** A schematic that somebody else made, with a part of their own. */
const schematic = (drawing: string, more: object = {}) => JSON.stringify({
  version: 1, id: 'd_piege', name: 'Piège', wires: {}, labels: {}, noConnects: {}, ignoredIssues: [], layers: [], groups: [],
  components: { c1: { id: 'c1', kind: 'mod:m1', ref: 'U1', value: 'Module', pos: { x: 0, y: 0 }, rot: 0, mirror: false, props: {} } },
  customModules: [{
    id: 'm1', name: 'Module', pins: ['a', 'b'].map((id) => ({ id, name: id.toUpperCase(), side: id === 'a' ? 'left' : 'right', type: 'passive' })),
    real: { legs: [{ pin: 'a', x: 0, y: 0 }, { pin: 'b', x: 2, y: 0 }], body: { x1: -1, y1: -4, x2: 3, y2: 1 }, plugs: true, credit: { author: 'x', source: 'x', license: '', url: 'https://ailleurs.test/a' }, art: { src: `data:image/svg+xml;base64,${Buffer.from(drawing).toString('base64')}`, x: -1, y: -4, w: 4, h: 5 } },
  }],
  ...more,
})
const uses = Array.from({ length: 12 }, (_, i) => `<g id="u${i + 1}">${`<use xlink:href="#u${i}"/>`.repeat(8)}</g>`).join('')

test('imports a drawing that names other sites without asking them anything', async ({ page, problems }) => {
  problems.allow(DAMAGED)
  await open(page)
  const asked: string[] = []
  await page.route((u) => u.host === 'trap.test', (r) => { asked.push(r.request().url()); return r.abort() })
  await load(page, zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': svg('<style>@\\69mport "http://trap.test/a"; @im@import x;port "http://trap.test/b"; svg{background-image:\\75rl(http://trap.test/c);mask-image:image-set("http://trap.test/d" 1x)}</style><rect width="5" height="5" filter="\\75rl(http://trap.test/e#f)"/>') }))
  await expect(page.getByRole('button', { name: 'Piège', exact: true })).toBeVisible()
  expect(asked).toEqual([])
})

test('refuses at once a file made to stop the page, and says why', async ({ page, problems }) => {
  problems.allow(DAMAGED)
  await open(page)
  for (const [file, why] of [
    [zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': new Uint8Array(11_000_000) }, 90), 'Ce fichier est trop gros.'],
    [zip({ 'part.a.fzp': '<breadboardView>'.repeat(20_000) + '<layers '.repeat(20_000), 'svg.breadboard.a.svg': svg('') }), 'La description du composant est illisible.'],
    [zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': svg(`<defs><g id="u0"><rect width="1" height="1"/></g>${uses}</defs><use xlink:href="#u12"/>`) }), 'Ce composant est trop détaillé pour être importé.'],
    // The same names, written in other ways that a browser understands, or that go round in circles.
    ...[chain((i) => `#%75${i}`), chain((i) => `#u${i} `), masks, ring].map((drawing) => [zip({ 'part.a.fzp': FZP, 'svg.breadboard.a.svg': svg(drawing) }), 'Ce composant est trop détaillé pour être importé.'] as const),
  ] as const) {
    await setState(page, { notice: null })
    const start = Date.now()
    await load(page, file)
    await expect(hint(page)).toContainText(`piege.fzpz : ${why}`)
    expect(Date.now() - start).toBeLessThan(2000)
  }
  await expect(page.getByRole('heading', { name: 'Composants importés' })).toHaveCount(0)
})

test('refuses a schematic made to stop the page, and keeps the one on screen', async ({ page }) => {
  await open(page)
  await rename(page, 'Serre')
  const far = { c1: 0, c2: 30_000 }
  const parts = Object.fromEntries(Object.entries(far).map(([id, at], i) => [id, { id, kind: 'resistor', ref: `R${i + 1}`, value: '1k', pos: { x: at, y: at }, rot: 0, mirror: false, props: {} }]))
  const many = Object.fromEntries(Array.from({ length: 20_001 }, (_, i) => [`c${i}`, { ...parts.c1, id: `c${i}`, ref: `R${i}` }]))
  for (const [text, why] of [
    [schematic(svg(chain((i) => `#u${i}`))), 'un de ses composants est trop détaillé'],
    [schematic(svg(`<style>.a{mask:URL(#m9)}</style>${masks.replace(' mask="URL(#m9)"', ' class="a"')}`)), 'un de ses composants est trop détaillé'],
    [schematic('', { customModules: [], components: many }), 'il est trop grand'],
  ] as const) {
    await setState(page, { notice: null })
    const start = Date.now()
    await openFile(page, 'piege.json', text)
    await expect(hint(page)).toContainText(`« Piège » n’a pas été ouvert : ${why}`)
    expect(Date.now() - start).toBeLessThan(3000)
    await expect(page.getByLabel('Nom du schéma')).toHaveValue('Serre')
  }

  // Two parts joined by a name, each at one end of the world: the wire is not looked for point by point.
  const start = Date.now()
  await openFile(page, 'loin.json', schematic('', { customModules: [], components: parts, labels: Object.fromEntries(Object.values(far).map((at, i) => [`l${i}`, { id: `l${i}`, name: 'SDA', pos: { x: at - 4, y: at }, dir: 2 }])) }))
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Piège')
  expect(Date.now() - start).toBeLessThan(3000)
})

test('takes out of a drawing what it doesn’t need, when it comes inside a schematic', async ({ page, problems }) => {
  problems.allow(/inline event handler/) // some versions of Chrome say that the policy of the page has stopped the trap
  await open(page)
  const asked: string[] = []
  await page.route((u) => u.host.endsWith('.test'), (r) => { asked.push(r.request().url()); return r.abort() })
  const harmful = svg('<script>top.ran = 1</script><foreignObject width="50" height="40"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject><image href="http://trap.test/a.png" width="5" height="5"/><rect onclick="top.ran = 1" width="5" height="5" fill="url(http://trap.test/b#c)"/>')
  await openFile(page, 'piege.json', schematic(harmful))
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Piège')
  const drawing = async () => Buffer.from((await docOf(page)).customModules[0]!.real!.art.src.split(',')[1]!, 'base64').toString()
  expect(await drawing()).toContain('id="pin0"')
  expect(await drawing()).not.toMatch(/script|foreignObject|onclick|trap/)
  await showWiring(page)
  expect((await exportAs(page, 'Image PNG')).data.subarray(1, 4).toString()).toBe('PNG') // a browser refuses to give back a picture with a foreignObject
  expect(asked).toEqual([])
  // What its author calls « source » says where it leads.
  await page.evaluate(() => window.testHook.useEditor.setState({ selection: new Set(['c1']) }))
  await expect(page.getByRole('link', { name: 'ailleurs.test' })).toBeVisible()

  // One that has nothing to take out stays as it was, to the letter.
  const clean = svg('<style>.a{fill:#123}</style><g class="a"><rect width="5" height="5" style="stroke:red"/></g>')
  await openFile(page, 'propre.json', schematic(clean, { id: 'd_propre', name: 'Propre' }))
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Propre')
  expect(await drawing()).toBe(clean)
})

test('gets out of a schematic that has frozen the page', async ({ page }) => {
  await open(page)
  await rename(page, 'Gelé')
  await saved(page)
  // What a page leaves when it stops answering while it opens one, then is closed by the browser.
  const mark = (ago: number) => page.evaluate((ago) => localStorage.setItem('opening', JSON.stringify([window.testHook.useEditor.getState().doc.id, Date.now() - ago])), ago)
  await page.waitForTimeout(3200) // the mark of this page itself is gone
  expect(await page.evaluate(() => localStorage.getItem('opening'))).toBeNull()

  await mark(1000) // another tab is opening it right now
  await page.reload()
  await ready(page)
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Gelé')

  await page.waitForTimeout(3200)
  await mark(60_000)
  await page.reload()
  await started(page)
  await expect(hint(page)).toContainText('« Gelé » a arrêté BreadLoom en s’ouvrant')
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Nouveau schéma')
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Gelé/ }).click()
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Gelé')
})

test('says to load the page again when a piece of the application is missing', async ({ page, problems }) => {
  problems.allow(/^Failed to load resource/)
  await open(page)
  // As they are called while developing, then once built.
  for (const [piece, format] of [[/\/(export\/pdf\.ts|assets\/pdf-)/, 'PDF'], [/\.woff2/, 'Image SVG'], [/\/(export\/kicad\.ts|assets\/kicad-)/, 'Schéma KiCad']] as const) {
    await page.route(piece, (r) => r.abort())
    await page.getByRole('button', { name: 'Exporter' }).click()
    await page.getByRole('button', { name: format }).click()
    await expect(hint(page)).toContainText('Une partie de BreadLoom n’a pas pu être chargée. Vérifie ta connexion, recharge la page, puis réessaie.', { timeout: 8000 })
    await setState(page, { notice: null })
  }
})

test('exports texts with characters that an image can’t hold', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    const { doc } = window.testHook.useEditor.getState()
    window.testHook.useEditor.setState({ doc: { ...doc, name: 'Essai\u0002', components: Object.fromEntries(Object.entries(doc.components).map(([id, c]) => [id, c.ref === 'R1' ? { ...c, ref: 'R\u00021' } : c])) } })
  })
  for (const format of ['Image SVG', 'Image PNG', 'PDF'] as const) {
    const text = (await exportAs(page, format)).data.toString()
    if (format !== 'Image SVG') continue
    expect(text).toContain('R 1')
    const beside = await page.context().newPage() // the page of the application lets no text be read as a page
    expect(await beside.evaluate((s) => new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror') === null, text)).toBe(true)
    await beside.close()
  }
})
