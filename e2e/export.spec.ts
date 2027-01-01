import { expect, test, type Page } from './test.ts'
import { docOf, exportAs, open, openFile, rename, saved, setState, showWiring } from './tools.ts'

test.use({ warnings: true })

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
  await open(page)
  await showWiring(page)
  await dropPart(page, 'DHT22')
  await saved(page)
  const before = await docOf(page)
  const file = await exportAs(page, 'Fichier .json')
  expect(file.name).toBe('Nœud Plant-GPT.json')

  // The same schematic is already here: it opens again, without a second copy.
  await openFile(page, file.name, file.data)
  await expect(page.locator('.hint-bar')).toContainText('Ouvert : Nœud Plant-GPT')
  expect(await docOf(page)).toEqual(before)

  // It changed since: the file opens as a copy, and the changed one stays in the list.
  await rename(page, 'Changé depuis')
  await openFile(page, file.name, file.data)
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Nœud Plant-GPT (copie)')
  const copy = await docOf(page)
  expect(copy.id).not.toBe(before.id)
  expect({ ...copy, id: before.id, name: before.name }).toEqual(before)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await expect(page.getByRole('button', { name: /^Changé depuis/ })).toBeVisible()
})

test('opens a backup in a browser that never saw it', async ({ page, browser, problems }) => {
  test.setTimeout(30_000) // two pages to open from nothing
  problems.allow(/inline style \(style-src-elem\)/) // of Playwright in Firefox, which takes a picture of the second page before it closes
  await open(page)
  const file = await exportAs(page, 'Fichier .json')
  const context = await browser.newContext()
  problems.watch(context)
  const other = await context.newPage()
  await open(other, { empty: true })
  await openFile(other, file.name, file.data)
  await expect(other.locator('.canvas .component').first()).toBeVisible()
  expect(await docOf(other)).toEqual(await docOf(page))
  await saved(other)
  await other.reload()
  await expect(other.getByLabel('Nom du schéma')).toHaveValue('Nœud Plant-GPT')
  await context.close()
})

test('refuses a file that is not a schematic and keeps the current one', async ({ page }) => {
  await open(page)
  const before = await docOf(page)
  for (const text of ['not json', '{"version":1}', JSON.stringify({ ...before, components: { a: { id: 'b' } } })]) {
    await openFile(page, 'autre.json', text)
    await expect(page.locator('.hint-bar')).toContainText('autre.json : ce fichier n’est pas un schéma BreadLoom')
    expect(await docOf(page)).toEqual(before)
    await setState(page, { notice: null })
  }
})

test('exports an SVG that needs nothing else', async ({ page }) => {
  await open(page)
  const schematic = await exportAs(page, 'Image SVG')
  expect(schematic.name).toBe('Nœud Plant-GPT - schéma.svg')
  const text = schematic.data.toString()
  for (const word of ['GPIO2 SDA', '220 Ω', 'SOL_DO', '#00795c', 'font/woff2']) expect(text).toContain(word)
  await showWiring(page)
  await dropPart(page, 'DHT22')
  const drawn = (await exportAs(page, 'Image SVG')).data.toString()
  expect(drawn).toContain('data:image/')
  expect(drawn).toContain('CC BY-SA 3.0')
  for (const t of [text, drawn]) expect(t).not.toMatch(/class=|style=|data-id|var\(--|href="(?!data:)|url\((?!data:)/)
  expect((await inked(page, schematic.data, 'image/svg+xml')).share).toBeGreaterThan(0.01)
})

test('exports a PNG with the library drawings and their credits', async ({ page }) => {
  await open(page, { empty: true, view: 'wiring' })
  await page.getByRole('button', { name: 'Exporter' }).click()
  await expect(page.getByText('Cette vue est vide.')).toBeVisible()
  await page.keyboard.press('Escape')
  await dropPart(page, 'hc-sr04')
  const { name, data } = await exportAs(page, 'Image PNG')
  expect(name).toBe('Nouveau schéma - câblage.png')
  const all = await inked(page, data, 'image/png')
  expect(all.width).toBeGreaterThan(1200)
  expect(all.share).toBeGreaterThan(0.2) // the blue board
  expect((await inked(page, data, 'image/png', 0.85)).share).toBeGreaterThan(0.01) // the credits
})

test('exports an A4 PDF whatever the text', async ({ page, problems }) => {
  problems.allow(/^Warning: Invalid absolute docBaseUrl/) // Firefox opens what it downloads in its own PDF reader, which says it
  await open(page)
  await rename(page, 'Été 温度 → 1')
  const { name, data } = await exportAs(page, 'PDF')
  expect(name).toBe('Été 温度 → 1 - schéma.pdf')
  const text = data.toString('latin1')
  expect(text.startsWith('%PDF-')).toBe(true)
  expect(text).toMatch(/\/MediaBox \[0 0 841\.\d+ 595\.\d+\]/)
  expect(text).toContain('/BaseFont /Barlow')
  expect(text).toContain('/Ordering (Identity)  ')
  expect(text).toContain('/Subtype /Image') // the name, which the font can't write
  await showWiring(page)
  await dropPart(page, 'DHT22')
  expect((await exportAs(page, 'PDF')).name).toBe('Été 温度 → 1 - câblage.pdf')
})

test('says when the image of a part could not be read', async ({ page, problems }) => {
  problems.allow(/^Failed to load resource/)
  await open(page)
  await showWiring(page)
  await dropPart(page, 'DHT22')
  await page.route('**/library/*.svg', (r) => r.abort())
  const { data } = await exportAs(page, 'Image SVG')
  await expect(page.locator('.hint-bar')).toContainText(/l’image de U\d+ n’a pas pu être lue/)
  expect(data.toString()).toContain('DATA') // the plain board, with its pin names
})

test('gives the schematic to KiCad, from either view', async ({ page }) => {
  await open(page)
  await showWiring(page)
  const file = await exportAs(page, 'Schéma KiCad')
  expect(file.name).toBe('Nœud Plant-GPT.kicad_sch')
  const text = file.data.toString()
  expect(text).toMatch(/^\(kicad_sch \(version 20231120\)/)
  for (const part of ['"RPI1"', '"BMP280 (0x76)"', '"220 Ω"', '(global_label "LED_R"', '(title "Nœud Plant-GPT")']) expect(text).toContain(part)
  await expect(page.locator('.hint-bar')).toContainText('KiCad 8')
})
