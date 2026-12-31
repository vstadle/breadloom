import { expect, test, type Page } from './test.ts'
import { add, open, pinAt, stepsOf, wire } from './tools.ts'

const panel = (page: Page) => page.getByRole('complementary', { name: 'Simulation' })
const simulateButton = (page: Page) => page.getByRole('button', { name: 'Simuler' })
const glow = (page: Page) => page.locator('.glow')
const reading = (page: Page) => page.locator('.pin-hint')

/** A 9 V battery, a push button, a resistor and a LED in a loop, drawn by hand on an empty sheet. */
async function drawLoop(page: Page) {
  await open(page, { empty: true })
  await add(page, { x: 450, y: 450 }, 'pile')
  await add(page, { x: 600, y: 250 }, 'bouton')
  await add(page, { x: 800, y: 250 }, 'res 470')
  await add(page, { x: 1000, y: 250 }, 'led verte')
  await wire(page, ['BT1', '+'], ['S1', '1'])
  await wire(page, ['S1', '2'], ['R1', '1'])
  await wire(page, ['R1', '2'], ['D1', 'A'])
  await wire(page, ['D1', 'K'], ['BT1', '-'])
}

test('lights the RGB LED of the example color by color, in both views', async ({ page }) => {
  await open(page)
  await simulateButton(page).click()
  await expect(panel(page)).toContainText('éteinte')
  await expect(glow(page)).toHaveCount(0)
  await panel(page).getByLabel('GPIO27').selectOption('Bas')
  await expect(glow(page)).toHaveCount(1)
  await expect(panel(page)).toContainText(/D1\s*allumée/)
  await expect(panel(page)).toContainText(/Rouge\s*5,4 mA/)
  await expect(panel(page)).toContainText('3 composants non simulés')
  await page.keyboard.press('v')
  await expect(page.locator('.canvas.wiring .glow')).toHaveCount(1)

  await page.keyboard.press('Control+z') // the setting is a change like any other
  await expect(glow(page)).toHaveCount(0)
  await page.keyboard.press('s')
  await expect(panel(page)).toBeHidden()
  await expect(simulateButton(page)).toBeVisible()
})

test('says why a LED is off, and lights it', async ({ page }) => {
  await open(page)
  await simulateButton(page).click()
  const fix = (name: string) => panel(page).locator('.fix', { hasText: name })
  await expect(panel(page)).toContainText('Rouge de D1, allumé sur Bas')
  await expect(panel(page)).toContainText('Anode commune : une couleur s’allume quand sa broche est sur Bas.')
  await expect(panel(page)).toContainText(/Rouge\s*GPIO27 en entrée/)
  await panel(page).getByLabel('GPIO27').selectOption('Haut')
  await expect(panel(page)).toContainText(/Rouge\s*GPIO27 sur Haut/)
  await fix('Mettre GPIO27 sur Bas').click()
  await expect(glow(page)).toHaveCount(1)
  await expect(panel(page)).toContainText(/Rouge\s*5,4 mA/)
  await expect(fix('Mettre GPIO27 sur Bas')).toHaveCount(0)
  await expect(panel(page).getByLabel('GPIO27')).toHaveValue('low')
  await page.keyboard.press('Enter') // the next one has the focus
  await expect(panel(page)).toContainText(/Vert\s*\d,\d mA/)
  await page.keyboard.press('Control+z')
  await expect(panel(page)).toContainText(/Vert\s*GPIO22 en entrée/)

  // The same help when the LED is selected.
  await panel(page).getByRole('button', { name: 'D1', exact: true }).click()
  const selected = page.getByRole('complementary', { name: 'Sélection' })
  await selected.locator('.fix', { hasText: 'Mettre GPIO23 sur Bas' }).click()
  await expect(selected).toContainText(/Bleu\s*\d,\d mA/)
})

test('says what is missing when no setting can light a LED', async ({ page }) => {
  await drawLoop(page)
  await page.keyboard.press('s')
  await expect(panel(page)).toContainText('S1 n’est pas appuyé.')
  await panel(page).locator('.fix', { hasText: 'Appuyer sur S1' }).click()
  await expect(glow(page)).toHaveCount(1)
  await expect(panel(page).locator('.fix')).toHaveCount(0)
  // The LED the wrong way round: no setting helps, so there is no button, only the reason.
  await page.evaluate(() => {
    const { useEditor } = window.testHook
    const { doc } = useEditor.getState()
    const led = Object.values(doc.components).find((c) => c.ref === 'D1')!
    useEditor.setState({ doc: { ...doc, components: { ...doc.components, [led.id]: { ...led, rot: ((led.rot + 180) % 360) as typeof led.rot } } } })
  })
  await expect(glow(page)).toHaveCount(0)
  await expect(panel(page)).toContainText('à l’envers')
  await expect(panel(page).locator('.fix')).toHaveCount(0)
})

test('presses a button on the sheet and reads the values under the pointer', async ({ page }) => {
  await drawLoop(page)
  await page.keyboard.press('s')
  await expect(panel(page)).toContainText('éteinte')
  const a = await pinAt(page, 'S1', '1'), b = await pinAt(page, 'S1', '2')
  await page.mouse.click((a.x + b.x) / 2, a.y - 5)
  await expect(page.locator('[data-contact=S1]')).toHaveCount(1)
  await expect(glow(page)).toHaveCount(1)
  await expect(panel(page).getByRole('button', { name: 'Appuyer sur S1' })).toHaveText('Appuyé')
  await expect(panel(page)).toContainText(/D1\s*14,\d mA/)

  const anode = await pinAt(page, 'D1', 'A')
  await page.mouse.move(anode.x, anode.y)
  await expect(reading(page)).toHaveText(/^2,\d+ V$/)
  const r1 = await pinAt(page, 'R1', '1'), r2 = await pinAt(page, 'R1', '2')
  await page.mouse.move((r1.x + r2.x) / 2, r1.y)
  await expect(reading(page)).toHaveText(/^R1 \(470 Ω\) · 6,\d+ V, 14,\d mA$/)

  await page.mouse.click((r1.x + r2.x) / 2, r1.y) // any other part is selected as usual
  await expect(page.locator('.measures')).toContainText(/Courant14,\d mA/)

  await page.keyboard.press('v')
  const leg = await pinAt(page, 'D1', 'A')
  await page.mouse.move(leg.x, leg.y)
  await expect(reading(page)).toHaveText(/^R1 – D1 · 2,\d+ V$/)
})

test('explains what is missing instead of giving values', async ({ page }) => {
  await open(page, { empty: true })
  await simulateButton(page).click()
  await expect(panel(page).getByRole('alert')).toContainText('encore rien à simuler')
  await page.keyboard.press('s')
  await add(page, { x: 600, y: 250 }, '5v')
  await add(page, { x: 800, y: 300 }, 'res 470')
  const supply = await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.components).find((c) => c.kind === 'supply')!.ref)
  await wire(page, ['R1', '1'], [supply, '1'])
  await page.keyboard.press('s')
  await expect(panel(page).getByRole('alert')).toContainText('Il manque une masse')
  await expect(panel(page).locator('.note')).toHaveCount(0)
})

test('turns a potentiometer, as one undo step', async ({ page }) => {
  await open(page, { empty: true })
  await add(page, { x: 500, y: 450 }, 'pile')
  await add(page, { x: 800, y: 400 }, 'potentiometre')
  await wire(page, ['BT1', '+'], ['RV1', '1'])
  await wire(page, ['RV1', '2'], ['BT1', '-'])
  await page.keyboard.press('s')
  const slider = panel(page).getByRole('slider', { name: 'RV1' })
  await expect(slider).toHaveValue('50')
  const wiperVolts = () => page.evaluate(() => {
    const { useEditor, computeNets, simulate } = window.testHook
    const { doc, pressed } = useEditor.getState()
    const pot = Object.values(doc.components).find((c) => c.kind === 'potentiometer')!
    return simulate(doc, pressed).volts.get(computeNets(doc).ofPin.get(`${pot.id}/W`)!)
  })
  expect(await wiperVolts()).toBeCloseTo(4.5, 2)
  const before = await stepsOf(page)
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 5 })
  await expect(slider).not.toHaveValue('50') // follows the pointer before the release
  expect(await stepsOf(page)).toBe(before)
  await page.mouse.move(box.x, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(slider).toHaveValue('0')
  expect(await stepsOf(page)).toBe(before + 1)
  expect(await wiperVolts()).toBeCloseTo(9, 1)
})
