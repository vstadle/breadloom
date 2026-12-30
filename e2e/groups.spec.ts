import { expect, test, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

async function open(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  await page.getByRole('button', { name: 'Câblage', exact: true }).click()
  return problems
}
const panel = (page: Page) => page.getByRole('region', { name: 'Calques' })
const row = (page: Page, name: string | RegExp) => panel(page).getByRole('button', typeof name === 'string' ? { name, exact: true } : { name })
const unfold = (page: Page, name: string) => row(page, `Déplier ${name}`).click()
const drawn = (page: Page) => page.locator('.canvas .part').evaluateAll((parts) => parts.map((p) => p.getAttribute('data-ref')!).sort())

const state = (page: Page) => page.evaluate(() => {
  const { doc, selection } = window.testHook.useEditor.getState()
  return { wires: doc.wiring.wires, groups: doc.groups, selection: [...selection], same: window.testHook.sameCircuit(doc) }
})
/** Middle of the longest vertical stretch of a wire, on screen. */
const grip = (page: Page, id: string) => page.evaluate((id) => {
  const { useEditor, toScreen } = window.testHook
  const { doc, view } = useEditor.getState()
  const { points } = doc.wiring.wires[id]!
  const stretches = points.slice(1).map((b, i) => [points[i]!, b] as const).filter(([a, b]) => a.x === b.x)
  const [a, b] = stretches.reduce((m, s) => (Math.abs(s[1].y - s[0].y) > Math.abs(m[1].y - m[0].y) ? s : m))
  const p = toScreen(view, { x: a.x, y: (a.y + b.y) / 2 })
  const box = document.querySelector('.canvas')!.getBoundingClientRect()
  return { x: p.x + box.left, y: p.y + box.top }
}, id)
const pick = (page: Page, ids: string[]) => page.evaluate((ids) => window.testHook.useEditor.setState({ selection: new Set(ids) }), ids)

test('lists what a layer holds, and moves it by drag and drop', async ({ page }) => {
  const problems = await open(page)
  await unfold(page, 'LED')
  await expect(row(page, /^R1/)).toBeVisible()
  await row(page, /^R1/).click()
  await expect(row(page, /^R1/)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('textbox', { name: 'Repère' })).toHaveValue('R1')

  // The breadboard carries several layers: it is listed apart, and can be given one.
  await unfold(page, 'Sans calque')
  await row(page, 'Breadboard (400 points)').click()
  await expect(page.getByRole('combobox', { name: 'Calque' })).toHaveValue('follows')
  await row(page, 'Breadboard (400 points)').dragTo(row(page, 'LED'))
  await row(page, 'BMP280').click()
  await row(page, 'Cachés').click()
  await expect(page.locator('.canvas .board')).toHaveCount(0)
  await row(page, 'Visibles').click()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await row(page, 'Replier Sans calque').click()

  // One part, then two at once.
  await row(page, /^R1/).dragTo(row(page, 'BMP280'))
  await row(page, 'BMP280').click()
  await row(page, 'Cachés').click()
  expect(await drawn(page)).toEqual(['R1', 'U2'])
  await row(page, 'Visibles').click()
  await unfold(page, 'BMP280')
  await row(page, /^R1/).click()
  await row(page, /^U2/).click({ modifiers: ['Shift'] })
  await row(page, /^U2/).dragTo(row(page, 'LED'))
  await row(page, 'LED').click()
  await row(page, 'Cachés').click()
  expect(await drawn(page)).toEqual(['D1', 'R1', 'U2'])

  await page.getByRole('button', { name: 'Annuler' }).click()
  await page.getByRole('button', { name: 'Annuler' }).click()
  expect(await drawn(page)).toEqual(['D1', 'R1'])
  expect(problems).toEqual([])
})

test('groups wires, moves them together and puts them in a layer', async ({ page }) => {
  const problems = await open(page)
  const ids = await page.evaluate(() => {
    // Three wires that leave the Raspberry Pi for the breadboard, each with a long vertical stretch.
    const { doc } = window.testHook.useEditor.getState()
    const tall = Object.values(doc.wiring.wires).map((w) => ({ id: w.id, length: Math.max(...w.points.slice(1).map((b, i) => (b.x === w.points[i]!.x ? Math.abs(b.y - w.points[i]!.y) : 0))) }))
    return tall.sort((a, b) => b.length - a.length).slice(0, 3).map((w) => w.id)
  })
  await pick(page, ids)
  await page.keyboard.press('Control+g')
  await expect(page.getByRole('button', { name: 'Dissocier le groupe' }).first()).toBeVisible()
  const before = await state(page)
  expect(before.groups).toHaveLength(1)

  // A click on one of them takes the three, and they move as one.
  await page.keyboard.press('Escape')
  const at = await grip(page, ids[0]!)
  await page.mouse.click(at.x, at.y)
  expect((await state(page)).selection.sort()).toEqual([...ids].sort())
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 12, at.y)
  await page.mouse.move(at.x + 24, at.y)
  await page.mouse.up()
  const after = await state(page)
  expect(after.same).toBe(true)
  const changed = Object.keys(before.wires).filter((id) => JSON.stringify(before.wires[id]) !== JSON.stringify(after.wires[id]))
  expect(changed.length).toBeGreaterThanOrEqual(1)
  expect(changed.filter((id) => !ids.includes(id))).toEqual([])
  for (const id of ids) expect([after.wires[id]!.points[0], after.wires[id]!.points.at(-1)]).toEqual([before.wires[id]!.points[0], before.wires[id]!.points.at(-1)])

  // The group has its row in the tree, and goes to a layer as a whole.
  const name = after.groups[0]!.name
  if (!(await row(page, name).isVisible())) {
    for (const layer of ['Humidité du sol', 'BMP280', 'LED', 'Sans calque']) {
      if (await row(page, name).isVisible()) break
      await unfold(page, layer)
    }
  }
  await row(page, name).dragTo(row(page, 'BMP280'))
  await row(page, 'BMP280').click()
  await row(page, 'Cachés').click()
  expect((await page.locator('.canvas .jumper').evaluateAll((w) => w.map((e) => e.getAttribute('data-id')!))).filter((id) => ids.includes(id)).sort()).toEqual([...ids].sort())
  await row(page, 'Visibles').click()

  await page.waitForTimeout(500)
  await page.reload()
  await page.locator('.canvas .jumper').first().waitFor()
  expect((await state(page)).groups).toHaveLength(1)
  await pick(page, ids)
  await page.keyboard.press('Control+Shift+g')
  expect((await state(page)).groups).toEqual([])
  expect(problems).toEqual([])
})
