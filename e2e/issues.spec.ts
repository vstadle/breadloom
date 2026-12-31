import { expect, test, type Page } from './test.ts'
import { open, pinAt, ready, saved, showWiring } from './tools.ts'

const alerts = (page: Page) => page.getByRole('button', { name: /alertes?$/ })
const issue = (page: Page, text: string) => page.locator('.issue', { hasText: text })
const message = (page: Page) => page.locator('.hint-bar')

async function start(page: Page) {
  await open(page)
  await expect(alerts(page)).toHaveText('Aucune alerte')
}

/** Writes a name on a pin, as a user does: pointer over it, then L. */
async function name(page: Page, ref: string, pin: string, text: string) {
  const at = await pinAt(page, ref, pin)
  await page.mouse.move(at.x, at.y)
  await page.keyboard.press('l')
  await page.locator('.inline-edit input').fill(text)
  await page.keyboard.press('Enter')
}

test('reports a misspelled name, shows where, and forgets it once corrected', async ({ page }) => {
  await start(page)
  await name(page, 'RPI1', '13', 'LED_r')
  await expect(alerts(page)).toHaveText('1 alerte')
  await alerts(page).click()
  await issue(page, 'ne sont pas reliés').click()
  await expect(message(page)).toContainText('écris exactement le même nom')
  await expect(page.locator('.mark')).toHaveCount(2)
  await expect(page.locator('.issue').first()).toBeHidden()
  for (const mark of await page.locator('.mark').all()) await expect(mark).toBeInViewport()

  await page.keyboard.press('Control+z')
  await expect(alerts(page)).toHaveText('Aucune alerte')
  await expect(page.locator('.mark')).toHaveCount(0)
  await expect(message(page)).not.toContainText('nom')
})

test('ignores an alert for good, and brings it back', async ({ page }) => {
  await start(page)
  await name(page, 'U3', 'A3', 'LIBRE')
  await alerts(page).click()
  await page.getByRole('button', { name: /^Ignorer/ }).click()
  await expect(alerts(page)).toHaveText('Aucune alerte')
  await expect(page.getByText('Rien à signaler')).toBeVisible() // the list stays open
  await page.keyboard.press('Escape')
  await expect(page.getByText('Rien à signaler')).toBeHidden()

  await saved(page)
  await page.reload()
  await ready(page)
  await expect(alerts(page)).toHaveText('Aucune alerte')
  await alerts(page).click()
  await page.getByText('1 alerte ignorée').click()
  await page.getByRole('button', { name: /^Rétablir/ }).click()
  await expect(alerts(page)).toHaveText('1 alerte')
})

test('shows a dangerous mistake in the view where the user is', async ({ page }) => {
  await start(page)
  await name(page, 'U4', 'DO', '5V')
  await name(page, 'RPI1', '11', '5V')
  await name(page, 'RPI1', '2', '5V')
  await expect(alerts(page)).toHaveClass(/error/)
  await showWiring(page)
  await alerts(page).click()
  await issue(page, '5 V sur GPIO17').click()
  await expect(message(page)).toHaveClass(/notice/)
  await expect(page.getByRole('button', { name: 'Câblage', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.mark')).toHaveCount(1)
  await expect(page.locator('.mark')).toBeInViewport()
  await expect(page.getByLabel('Sélection', { exact: true })).toContainText('Raspberry Pi')
})

test('leads from the schematic to a loose wire on the breadboard', async ({ page }) => {
  await start(page)
  await page.evaluate(() => {
    const { useEditor } = window.testHook
    const { doc } = useEditor.getState()
    const wires = { ...doc.wiring.wires, loose: { id: 'loose', color: 'red', auto: false, points: [{ x: 0, y: 200 }, { x: 20, y: 200 }] } }
    useEditor.setState({ doc: { ...doc, wiring: { ...doc.wiring, wires } } })
  })
  await alerts(page).click()
  await issue(page, 'Un fil du câblage ne relie rien').click()
  await expect(page.getByRole('button', { name: 'Câblage', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.mark')).toHaveCount(2)
  await expect(page.locator('.mark').first()).toBeInViewport()
})
