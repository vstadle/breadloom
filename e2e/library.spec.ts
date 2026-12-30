import { expect, test, type Page } from './test.ts'

async function open(page: Page, view: 'Schéma' | 'Câblage') {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: 'Nouveau schéma' }).click()
  await expect(page.locator('.canvas .component')).toHaveCount(0)
  if (view === 'Câblage') await page.getByRole('button', { name: 'Câblage' }).click()
  return problems
}
const middle = async (page: Page) => {
  const b = (await page.locator('.canvas').boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
const saved = (page: Page) => page.waitForTimeout(400)

test('finds a part in the library, drops it and credits its author', async ({ page }) => {
  const problems = await open(page, 'Câblage')
  await page.getByRole('searchbox').fill('DHT22')
  const tile = page.getByRole('region', { name: 'Bibliothèque' }).getByRole('button', { name: /^DHT22/ }).first()
  await tile.hover()
  await page.mouse.down()
  const c = await middle(page)
  await page.mouse.move(c.x, c.y, { steps: 6 })
  await expect(page.locator('.part.ghost image')).toBeVisible()
  await page.mouse.up()
  await expect(page.locator('.part[data-ref="U1"] image')).toHaveAttribute('href', /^\/library\/.*\.(svg|webp)$/)
  await expect(page.getByRole('complementary', { name: 'Sélection' })).toContainText('CC BY-SA 3.0')
  await saved(page)
  await page.reload()
  await expect(page.locator('.part[data-ref="U1"] image')).toBeVisible()
  // The same part is on the schematic, with named pins.
  await page.getByRole('button', { name: 'Schéma', exact: true }).click()
  await expect(page.locator('.canvas .component .pin-name').filter({ hasText: 'DATA' })).toBeVisible()
  expect(problems).toEqual([])
})

test('adds a part of the library from the box opened by a double click', async ({ page }) => {
  const problems = await open(page, 'Schéma')
  const c = await middle(page)
  await page.mouse.dblclick(c.x, c.y)
  await page.keyboard.type('hc-sr04')
  await expect(page.getByRole('option', { name: /HC-SR04/ }).first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.canvas .component .pin-name').filter({ hasText: 'TRIG' })).toBeVisible()
  // Our own parts keep the first place.
  await page.mouse.dblclick(c.x - 250, c.y - 200)
  await page.keyboard.type('res 220')
  await expect(page.getByRole('option').first()).toContainText('Résistance')
  expect(problems).toEqual([])
})

/** Archive without compression, enough for a test. */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), data = Buffer.from(text)
    const head = Buffer.alloc(30), entry = Buffer.alloc(46)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26)
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42)
    parts.push(head, n, data); list.push(entry, n)
    at += 30 + n.length + data.length
  }
  const directory = Buffer.concat(list), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length / 2, 8); end.writeUInt16LE(list.length / 2, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, directory, end])
}
const pin = (i: number, name: string) => `<connector id="connector${i}" name="${name}" type="male"><views><breadboardView><p layer="breadboard" svgId="connector${i}pin"/></breadboardView></views></connector>`
const TRAPPED = zip({
  'part.trap.fzp': `<?xml version="1.0"?><module><title>Mon capteur</title><author>Moi</author><views><breadboardView><layers image="breadboard/trap.svg"/></breadboardView></views><connectors>${pin(0, 'VCC')}${pin(1, 'GND')}${pin(2, 'OUT')}</connectors></module>`,
  'svg.breadboard.trap.svg': `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="0.5in" height="0.4in" viewBox="0 0 50 40" onload="window.trapped=1">
    <script>window.trapped = 2</script><style>@import url(http://trap.test/a.css); body { display: none } rect { fill: url(http://trap.test/b) }</style>
    <foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.trapped=3"/></body></foreignObject>
    <image xlink:href="http://trap.test/c.png" width="5" height="5"/><rect width="50" height="40" fill="#246" onclick="window.trapped=4"/>
    ${[15, 25, 35].map((x, i) => `<circle id="connector${i}pin" cx="${x}" cy="35" r="2" fill="#fc0"/>`).join('')}</svg>`,
})

test('imports a .fzpz file without running anything it contains', async ({ page }) => {
  const problems = await open(page, 'Câblage')
  const outside: string[] = []
  page.on('request', (r) => { if (r.url().includes('trap.test')) outside.push(r.url()) })
  await page.getByLabel('Fichier .fzpz').setInputFiles({ name: 'trap.fzpz', mimeType: 'application/zip', buffer: TRAPPED })
  const tile = page.getByRole('button', { name: 'Mon capteur', exact: true })
  await expect(tile).toBeVisible()
  const c = await middle(page)
  await page.mouse.move(c.x, c.y, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
  await expect(page.locator('.part[data-ref="U1"] image')).toHaveAttribute('href', /^data:image\/svg\+xml;base64,/)
  const drawing = await page.locator('.part[data-ref="U1"] image').evaluate((i) => atob(i.getAttribute('href')!.split(',')[1]!))
  expect(drawing).toContain('connector2pin')
  expect(drawing).not.toMatch(/script|onload|onclick|onerror|foreignObject|trap\.test|@import/)
  expect(await page.evaluate(() => (window as unknown as { trapped?: number }).trapped)).toBeUndefined()
  expect(outside).toEqual([])
  // Kept for the next schematics, until the user removes it.
  await saved(page)
  await page.reload()
  await expect(page.locator('.part[data-ref="U1"] image')).toBeVisible()
  await page.getByRole('button', { name: 'Mon capteur', exact: true }).hover()
  await page.getByRole('button', { name: 'Retirer Mon capteur de la liste' }).click()
  await expect(page.getByRole('heading', { name: 'Composants importés' })).toHaveCount(0)
  await expect(page.locator('.part[data-ref="U1"] image')).toBeVisible()
  expect(problems).toEqual([])
})

test('explains why a file can’t be imported', async ({ page }) => {
  await open(page, 'Câblage')
  await page.getByLabel('Fichier .fzpz').setInputFiles({ name: 'photo.fzpz', mimeType: 'application/zip', buffer: Buffer.from('not a zip file at all, only some text') })
  await expect(page.locator('.hint-bar')).toContainText('n’est pas un composant Fritzing')
})
