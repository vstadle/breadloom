import { expect, test, type Page } from './test.ts'
import { readFile } from 'node:fs/promises'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

async function open(page: Page, wiring = false) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  if (wiring) await page.getByRole('button', { name: 'Câblage', exact: true }).click()
  return problems
}
const panel = (page: Page) => page.getByRole('region', { name: 'Calques' })
const layer = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true })
/** References of the parts drawn on the sheet, faint ones or all of them. */
const drawn = (page: Page, faint = false) => page.locator(`.canvas ${faint ? '.faint ' : ''}.part`).evaluateAll((parts) => parts.map((p) => p.getAttribute('data-ref')!).sort())
const symbols = (page: Page) => page.locator('.canvas .component').evaluateAll((parts) => parts.map((p) => window.testHook.useEditor.getState().doc.components[p.getAttribute('data-id')!]!.ref).filter((r) => !r.startsWith('#')).sort())
const select = (page: Page, ...refs: string[]) => page.evaluate((refs) => {
  const { useEditor } = window.testHook
  const { components } = useEditor.getState().doc
  useEditor.setState({ selection: new Set(Object.values(components).filter((c) => refs.includes(c.ref)).map((c) => c.id)) })
}, refs)

test('shows one layer alone, then the others behind it', async ({ page }) => {
  const problems = await open(page, true)
  await layer(page, 'Humidité du sol').click()
  await panel(page).getByRole('button', { name: 'Cachés' }).click()
  expect(await drawn(page)).toEqual(['U3', 'U4'])
  await page.screenshot({ path: test.info().outputPath('alone.png') })

  // One click goes from one part of the circuit to the next.
  await layer(page, 'LED').click()
  expect(await drawn(page)).toEqual(['D1', 'R1'])
  await page.getByRole('button', { name: 'Schéma', exact: true }).click()
  expect(await symbols(page)).toEqual(['D1', 'R1'])
  await page.getByRole('button', { name: 'Câblage', exact: true }).click()

  await panel(page).getByRole('button', { name: 'Transparents' }).click()
  expect(await drawn(page)).toEqual(['D1', 'R1', 'RPI1', 'U2', 'U3', 'U4'])
  expect(await drawn(page, true)).toEqual(['RPI1', 'U2', 'U3', 'U4'])
  const faint = page.locator('.canvas .faint').first()
  await expect(faint).toHaveAttribute('opacity', '0.25')
  await panel(page).getByRole('slider', { name: 'Opacité des calques transparents' }).fill('50')
  await expect(faint).toHaveAttribute('opacity', '0.5')

  // The eye of a single layer: hidden, then faint again.
  await panel(page).getByRole('button', { name: 'Humidité du sol : transparent' }).click()
  await panel(page).getByRole('button', { name: 'Humidité du sol : visible' }).click()
  expect(await drawn(page)).toEqual(['D1', 'R1', 'RPI1', 'U2'])
  await panel(page).getByRole('button', { name: 'Humidité du sol : caché' }).click()
  expect(await drawn(page, true)).toContain('U4')

  await panel(page).getByRole('button', { name: 'Visibles' }).click()
  await expect(page.locator('.canvas .faint')).toHaveCount(0)
  expect(await drawn(page)).toHaveLength(6)
  expect(problems).toEqual([])
})

test('makes a layer from the selection, and keeps it', async ({ page }) => {
  const problems = await open(page, true)
  await select(page, 'RPI1', 'U2')
  await panel(page).getByRole('button', { name: 'Nouveau calque' }).click()
  await page.getByRole('textbox', { name: 'Nom du calque' }).fill('Bus I2C')
  await page.keyboard.press('Enter')
  await expect(layer(page, 'Bus I2C')).toHaveAttribute('aria-pressed', 'true')
  await panel(page).getByRole('button', { name: 'Cachés' }).click()
  expect(await drawn(page)).toEqual(['RPI1', 'U2'])

  // What is added goes in the current layer.
  await page.getByRole('searchbox').fill('led rouge')
  await page.keyboard.press('Enter')
  const sheet = (await page.locator('.canvas').boundingBox())!
  await page.mouse.move(sheet.x + sheet.width * 0.2, sheet.y + sheet.height * 0.15)
  await page.mouse.move(sheet.x + sheet.width * 0.15, sheet.y + sheet.height * 0.15)
  await page.mouse.down()
  await page.mouse.up()
  expect(await drawn(page)).toEqual(['D2', 'RPI1', 'U2'])

  // The inspector moves it to another one.
  await page.getByRole('combobox', { name: 'Calque' }).selectOption({ label: 'LED' })
  expect(await drawn(page)).toEqual(['RPI1', 'U2'])

  await page.waitForTimeout(500)
  await page.reload()
  await expect(layer(page, 'Bus I2C')).toBeVisible()
  expect(await drawn(page)).toHaveLength(7) // opens in full

  await layer(page, 'Bus I2C').click()
  await panel(page).getByRole('button', { name: 'Supprimer le calque' }).click()
  await expect(layer(page, 'Bus I2C')).toHaveCount(0)
  expect(await drawn(page)).toHaveLength(7)
  await expect(layer(page, 'Sans calque')).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await expect(layer(page, 'Bus I2C')).toBeVisible()
  expect(problems).toEqual([])
})

test('keeps the selection and the layers on the right, beside the sheet', async ({ page }) => {
  await open(page, true)
  const sheet = (await page.locator('.canvas').boundingBox())!
  await select(page, 'RPI1') // the longest list of pins
  for (const name of ['Sélection', 'Calques']) {
    const box = (await page.getByLabel(name, { exact: true }).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(sheet.x + sheet.width)
    expect(box.y + box.height).toBeLessThanOrEqual(sheet.y + sheet.height + 1)
  }
  // The label of a part near the edge stays whole.
  await page.evaluate(() => window.testHook.useEditor.setState(({ view }) => ({ selection: new Set(), view: { ...view, x: view.x + 60 } })))
  const probe = (await page.locator('.canvas .part[data-ref="U4"]').boundingBox())!
  await page.mouse.move(probe.x + probe.width / 2, probe.y + probe.height * 0.7)
  const label = (await page.locator('.pin-hint').boundingBox())!
  expect(label.x + label.width).toBeLessThanOrEqual(sheet.x + sheet.width)
})

test('lets clicks go through what is hidden, and exports what is seen', async ({ page }) => {
  const problems = await open(page, true)
  const led = (await page.locator('.canvas .part[data-ref="D1"]').boundingBox())!
  await layer(page, 'Humidité du sol').click()
  await panel(page).getByRole('button', { name: 'Transparents' }).click()
  await page.mouse.click(led.x + led.width / 2, led.y + led.height / 3)
  const chosen = page.getByRole('heading', { name: 'LED RGB (anode commune)' })
  await expect(chosen).toBeVisible()
  expect(await drawn(page, true)).not.toContain('D1') // selected: drawn in full
  await page.keyboard.press('Escape')
  await panel(page).getByRole('button', { name: 'Cachés' }).click()
  await page.mouse.click(led.x + led.width / 2, led.y + led.height / 3)
  await expect(chosen).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Exporter' }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Image SVG' }).click()])
  const text = (await readFile(await file.path())).toString()
  expect(text).toContain('YL-69')
  expect(text).not.toContain('Raspberry Pi')
  await expect(page.locator('.hint-bar')).toContainText('Les calques cachés n’y sont pas')
  expect(problems).toEqual([])
})

test('changes the BMP280 for the board with 6 pins without losing a wire', async ({ page }) => {
  const problems = await open(page, true)
  const nets = () => page.evaluate(() => {
    const { useEditor, computeNets, sameCircuit } = window.testHook
    const { doc } = useEditor.getState()
    const all = computeNets(doc).nets.map((n) => n.pins.map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).filter((p) => !p.startsWith('#')).sort().join(' '))
    return { nets: all.filter((n) => n && !/^U2\.(CSB|SDO)$/.test(n)).sort(), same: sameCircuit(doc) }
  })
  const before = await nets()
  await select(page, 'U2')
  const pins = page.getByRole('combobox', { name: 'Broches' })
  await expect(pins).toHaveValue('bmp280_6')
  await pins.selectOption('bmp280')
  expect(await nets()).toEqual(before)
  await pins.selectOption('bmp280_6')
  expect(await nets()).toEqual(before)
  expect(before.same).toBe(true)
  expect(problems).toEqual([])
})
