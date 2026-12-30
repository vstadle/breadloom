import { expect, test, type Page } from './test.ts'
import { readFile } from 'node:fs/promises'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

async function start(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  return problems
}
const wiring = (page: Page) => page.getByRole('button', { name: 'Câblage', exact: true }).click()
async function download(page: Page, format: 'PDF' | 'Image PNG' | 'Image SVG' | 'Schéma KiCad' | 'Fichier .json') {
  await page.getByRole('button', { name: 'Exporter' }).click()
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('button', { name: format }).click()])
  return { name: file.suggestedFilename(), data: await readFile(await file.path()) }
}
const current = (page: Page) => page.evaluate(() => window.testHook.useEditor.getState().doc)

/** Puts a library part on the wiring view, away from the breadboard. */
async function dropPart(page: Page, query: string) {
  await page.getByRole('searchbox').fill(query)
  await page.getByRole('region', { name: 'Bibliothèque' }).locator('.tile').first().hover()
  await page.mouse.down()
  const b = (await page.locator('.canvas').boundingBox())!
  await page.mouse.move(b.x + b.width * 0.15, b.y + b.height * 0.2, { steps: 6 })
  await expect(page.locator('.part.ghost image')).toBeVisible()
  await page.mouse.up()
  await expect(page.locator('.part.ghost')).toHaveCount(0)
}

/** Shows an image file in the page and counts its pixels that are not white, in a band given in parts of its height. */
const inked = (page: Page, data: Buffer, type: string, from = 0, to = 1) => page.evaluate(async ([url, from, to]) => {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  const top = Math.floor(canvas.height * from)
  const { data } = context.getImageData(0, top, canvas.width, Math.max(1, Math.floor(canvas.height * to) - top))
  let count = 0
  for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 720) count++
  return { width: canvas.width, height: canvas.height, share: count / (data.length / 4) }
}, [`data:${type};base64,${data.toString('base64')}`, from, to] as const)

test('gives both views back from a backup file', async ({ page }) => {
  const problems = await start(page)
  await wiring(page)
  await dropPart(page, 'DHT22')
  await page.waitForTimeout(400)
  const before = await current(page)
  const file = await download(page, 'Fichier .json')
  expect(file.name).toBe('Nœud Plant-GPT.json')
  const upload = { name: file.name, mimeType: 'application/json', buffer: file.data }

  // The same schematic is already here: it opens again, without a second copy.
  await page.getByLabel('Fichier de schéma').setInputFiles(upload)
  await expect(page.locator('.hint-bar')).toContainText('Ouvert : Nœud Plant-GPT')
  expect(await current(page)).toEqual(before)

  // It changed since: the file opens as a copy, and the changed one stays in the list.
  await page.getByLabel('Nom du schéma').fill('Changé depuis')
  await page.keyboard.press('Enter')
  await page.getByLabel('Fichier de schéma').setInputFiles(upload)
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Nœud Plant-GPT (copie)')
  const copy = await current(page)
  expect(copy.id).not.toBe(before.id)
  expect({ ...copy, id: before.id, name: before.name }).toEqual(before)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await expect(page.getByRole('button', { name: /^Changé depuis/ })).toBeVisible()
  expect(problems).toEqual([])
})

test('opens a backup in a browser that never saw it', async ({ page, browser }) => {
  test.setTimeout(30_000) // two pages to open from nothing
  await start(page)
  const file = await download(page, 'Fichier .json')
  const other = await (await browser.newContext()).newPage()
  await start(other)
  await other.getByRole('button', { name: 'Mes schémas' }).click()
  await other.getByRole('button', { name: 'Nouveau schéma' }).click()
  await other.getByLabel('Fichier de schéma').setInputFiles({ name: file.name, mimeType: 'application/json', buffer: file.data })
  await expect(other.locator('.canvas .component').first()).toBeVisible()
  expect(await current(other)).toEqual(await current(page))
  await other.waitForTimeout(400)
  await other.reload()
  await expect(other.getByLabel('Nom du schéma')).toHaveValue('Nœud Plant-GPT')
  await other.context().close()
})

test('refuses a file that is not a schematic and keeps the current one', async ({ page }) => {
  await start(page)
  const before = await current(page)
  for (const text of ['not json', '{"version":1}', JSON.stringify({ ...before, components: { a: { id: 'b' } } })]) {
    await page.getByLabel('Fichier de schéma').setInputFiles({ name: 'autre.json', mimeType: 'application/json', buffer: Buffer.from(text) })
    await expect(page.locator('.hint-bar')).toContainText('autre.json : ce fichier n’est pas un schéma BreadLoom')
    expect(await current(page)).toEqual(before)
    await page.evaluate(() => window.testHook.useEditor.setState({ notice: null }))
  }
})

test('exports an SVG that needs nothing else', async ({ page }) => {
  const problems = await start(page)
  const schematic = await download(page, 'Image SVG')
  expect(schematic.name).toBe('Nœud Plant-GPT - schéma.svg')
  const text = schematic.data.toString()
  for (const word of ['GPIO2 SDA', '220 Ω', 'SOL_DO', '#00795c', 'font/woff2']) expect(text).toContain(word)
  await wiring(page)
  await dropPart(page, 'DHT22')
  const drawn = (await download(page, 'Image SVG')).data.toString()
  expect(drawn).toContain('data:image/')
  expect(drawn).toContain('CC BY-SA 3.0')
  for (const t of [text, drawn]) expect(t).not.toMatch(/class=|style=|data-id|var\(--|href="(?!data:)|url\((?!data:)/)
  expect((await inked(page, schematic.data, 'image/svg+xml')).share).toBeGreaterThan(0.01)
  expect(problems).toEqual([])
})

test('exports a PNG with the library drawings and their credits', async ({ page }) => {
  const problems = await start(page)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: 'Nouveau schéma' }).click()
  await wiring(page)
  await page.getByRole('button', { name: 'Exporter' }).click()
  await expect(page.getByText('Cette vue est vide.')).toBeVisible()
  await page.keyboard.press('Escape')
  await dropPart(page, 'hc-sr04')
  const { name, data } = await download(page, 'Image PNG')
  expect(name).toBe('Nouveau schéma - câblage.png')
  const all = await inked(page, data, 'image/png')
  expect(all.width).toBeGreaterThan(1200)
  expect(all.share).toBeGreaterThan(0.2) // the blue board
  expect((await inked(page, data, 'image/png', 0.85)).share).toBeGreaterThan(0.01) // the credits
  expect(problems).toEqual([])
})

test('exports an A4 PDF whatever the text', async ({ page }) => {
  const problems = await start(page)
  await page.getByLabel('Nom du schéma').fill('Été 温度 → 1')
  await page.keyboard.press('Enter')
  const { name, data } = await download(page, 'PDF')
  expect(name).toBe('Été 温度 → 1 - schéma.pdf')
  const text = data.toString('latin1')
  expect(text.startsWith('%PDF-')).toBe(true)
  expect(text).toMatch(/\/MediaBox \[0 0 841\.\d+ 595\.\d+\]/)
  expect(text).toContain('/BaseFont /Barlow')
  expect(text).toContain('/Ordering (Identity)  ')
  expect(text).toContain('/Subtype /Image') // the name, which the font can't write
  await wiring(page)
  await dropPart(page, 'DHT22')
  expect((await download(page, 'PDF')).name).toBe('Été 温度 → 1 - câblage.pdf')
  expect(problems).toEqual([])
})

test('says when the image of a part could not be read', async ({ page }) => {
  await start(page)
  await wiring(page)
  await dropPart(page, 'DHT22')
  await page.route('**/library/*.svg', (r) => r.abort())
  const { data } = await download(page, 'Image SVG')
  await expect(page.locator('.hint-bar')).toContainText(/l’image de U\d+ n’a pas pu être lue/)
  expect(data.toString()).toContain('DATA') // the plain board, with its pin names
})

test('gives the schematic to KiCad, from either view', async ({ page }) => {
  const problems = await start(page)
  await wiring(page)
  const file = await download(page, 'Schéma KiCad')
  expect(file.name).toBe('Nœud Plant-GPT.kicad_sch')
  const text = file.data.toString()
  expect(text).toMatch(/^\(kicad_sch \(version 20231120\)/)
  for (const part of ['"RPI1"', '"BMP280 (0x76)"', '"220 Ω"', '(global_label "LED_R"', '(title "Nœud Plant-GPT")']) expect(text).toContain(part)
  await expect(page.locator('.hint-bar')).toContainText('KiCad 8')
  expect(problems).toEqual([])
})
