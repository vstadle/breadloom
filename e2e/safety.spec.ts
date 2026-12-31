import { expect, test, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare global {
  interface Window { testHook: TestHook }
}

test.setTimeout(40_000) // several pages, or many gestures

type Spot = { x: number; y: number }

/** Errors of the page, for the tests where there must be none. */
async function open(page: Page, blank = false, wiring = false) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor({ timeout: 10_000 }) // everything is loaded from nothing
  if (blank) {
    await page.getByRole('button', { name: 'Mes schémas' }).click()
    await page.getByRole('button', { name: 'Nouveau schéma' }).click()
    await expect(page.locator('.canvas .component')).toHaveCount(0)
  }
  if (wiring) {
    await page.getByRole('button', { name: 'Câblage' }).click()
    await expect(page.locator('.canvas.wiring')).toBeVisible()
  }
  return problems
}
const screen = (page: Page, x: number, y: number): Promise<Spot> => page.evaluate(([gx, gy]) => {
  const { useEditor, toScreen } = window.testHook
  const p = toScreen(useEditor.getState().view, { x: gx!, y: gy! })
  const box = document.querySelector('.canvas')!.getBoundingClientRect()
  return { x: p.x + box.left, y: p.y + box.top }
}, [x, y])
async function add(page: Page, x: number, y: number, text: string) {
  const p = await screen(page, x, y)
  await page.mouse.dblclick(p.x, p.y)
  await page.getByRole('combobox', { name: 'Ajouter un composant' }).fill(text)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
}
/** Where a part is, on the view shown. */
const placeOf = (page: Page, ref: string) => page.evaluate((r) => {
  const { doc, sheet } = window.testHook.useEditor.getState()
  const c = Object.values(doc.components).find((v) => v.ref === r)
  const at = c && (sheet === 'wiring' ? doc.wiring.parts[c.id] : c)
  return at ? { ...at.pos, rot: at.rot } : null
}, ref)
const past = (page: Page) => page.evaluate(() => window.testHook.useEditor.getState().past.length)
const setState = (page: Page, state: Record<string, unknown>) => page.evaluate((s) => window.testHook.useEditor.setState(s), state)
const name = (page: Page) => page.getByLabel('Nom du schéma')
async function rename(page: Page, to: string) {
  await name(page).fill(to)
  await name(page).press('Enter')
}

test('survives the deletion of what the pointer rests on', async ({ page }) => {
  const problems = await open(page, true, true)
  await add(page, 0, 0, 'breadboard')
  await page.keyboard.press('f')
  const board = await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.wiring.boards)[0]!.pos)
  const middle = await screen(page, board.x + 21, board.y + 11) // between the two halves, where there is no hole
  await page.mouse.move(middle.x, middle.y)
  await expect(page.locator('.pin-hint')).toContainText('Breadboard')
  await page.mouse.click(middle.x, middle.y)
  await page.keyboard.press('Delete')
  await expect(page.locator('.canvas.wiring .board')).toHaveCount(0)
  await expect(page.locator('.pin-hint')).toHaveCount(0)
  // What comes back under the pointer is named again, without moving it.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.pin-hint')).toContainText('Breadboard')
  await page.keyboard.press('Control+z')
  await expect(page.locator('.canvas.wiring .board')).toHaveCount(0)

  // On the schematic, the net that lights up is the one under the pointer, never another one that took its number.
  await page.getByRole('button', { name: 'Schéma', exact: true }).click()
  await add(page, 0, 0, 'res 1k')
  await add(page, 0, 10, 'res 2k')
  const p = await screen(page, -4, 0)
  await page.mouse.move(p.x, p.y)
  await expect(page.locator('.pin-lit')).toHaveCount(1)
  await page.evaluate(() => {
    const { doc } = window.testHook.useEditor.getState()
    window.testHook.useEditor.setState({ selection: new Set(Object.values(doc.components).filter((c) => c.ref === 'R1').map((c) => c.id)) })
  })
  await page.keyboard.press('Delete')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await expect(page.locator('.pin-lit, .pin-target')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('keeps everything else when a view can’t be drawn', async ({ page }) => {
  await open(page)
  await setState(page, { marks: [null] })
  await expect(page.getByText('Cette vue n’a pas pu être dessinée.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Exporter' })).toBeVisible()
  // The next change of the schematic draws it again.
  await setState(page, { marks: [] })
  await rename(page, 'Encore là')
  await expect(page.locator('.canvas .component').first()).toBeVisible()
  await setState(page, { marks: [null] })
  await expect(page.locator('.canvas')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.canvas .component').first()).toBeVisible()
})

test('offers a way out when the application stops, and doesn’t stop for ever', async ({ page }) => {
  await open(page, true)
  await rename(page, 'Piège')
  await page.waitForTimeout(400)
  await page.reload()
  await expect(name(page)).toHaveValue('Piège')

  await setState(page, { levels: null })
  await expect(page.getByRole('heading', { name: 'BreadLoom s’est arrêté' })).toBeVisible()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Télécharger ce schéma' }).click()])
  expect(file.suggestedFilename()).toBe('Piège.json')
  await page.getByRole('button', { name: 'Recharger la page' }).click()
  // It had just been opened: it waits in the menu.
  await expect(page.locator('.hint-bar')).toContainText('« Piège » a arrêté BreadLoom')
  await expect(name(page)).toHaveValue('Nœud Plant-GPT')
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Piège/ }).click()
  await expect(name(page)).toHaveValue('Piège')

  await setState(page, { levels: null })
  await page.getByRole('button', { name: 'Ouvrir un nouveau schéma' }).click()
  await expect(name(page)).toHaveValue('Nouveau schéma')
  await add(page, 0, 0, 'res 1k')
  await page.waitForTimeout(400)
  await page.reload()
  await expect(name(page)).toHaveValue('Nouveau schéma')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
})

test('keeps the work of two tabs that change the same schematic', async ({ page }) => {
  const problems = await open(page, true)
  await rename(page, 'Commun')
  await page.waitForTimeout(400)
  const other = await page.context().newPage()
  await other.goto('/')
  await expect(name(other)).toHaveValue('Commun')
  await add(other, 0, 0, 'res 2k')
  await other.waitForTimeout(400)

  await page.bringToFront()
  await add(page, 0, 0, 'led rouge')
  await expect(name(page)).toHaveValue('Commun (copie)')
  await expect(page.locator('.hint-bar')).toContainText('a aussi changé dans un autre onglet')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await page.waitForTimeout(400)
  await page.reload()
  await expect(name(page)).toHaveValue('Commun (copie)')
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Commun(?! \(copie)/ }).click()
  await expect(page.locator('.canvas [data-ref="R1"]')).toHaveCount(1)
  expect(problems).toEqual([])
})

test('says when nothing can be stored, and when it works again', async ({ page }) => {
  await open(page, true)
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype
    IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError') }
    Object.assign(window, { room: () => { IDBObjectStore.prototype.put = put } })
  })
  await rename(page, 'Sans place')
  await expect(page.locator('.saved')).toHaveText('Sauvegarde impossible dans ce navigateur')
  let asked = 0
  page.on('dialog', (d) => { asked += d.type() === 'beforeunload' ? 1 : 0; void d.dismiss() })
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => asked).toBe(1)
  await page.evaluate(() => (window as unknown as { room: () => void }).room())
  await expect(page.locator('.saved')).toHaveText('Enregistré dans ce navigateur', { timeout: 7000 }) // tried again by itself
  await page.reload()
  await expect(name(page)).toHaveValue('Sans place')
})

for (const view of ['schematic', 'wiring'] as const) {
  test(`lets the keys act during a drag, and Escape give it up (${view})`, async ({ page }) => {
    const wiring = view === 'wiring'
    const problems = await open(page, true, wiring)
    await add(page, 0, 0, 'res 1k')
    const from = (await placeOf(page, 'R1'))!
    const held = await page.locator('.canvas [data-ref="R1"]').boundingBox()
    const grip = { x: held!.x + held!.width / 2, y: held!.y + held!.height / 2 }
    const step = (await screen(page, 1, 0)).x - (await screen(page, 0, 0)).x
    const lift = async () => {
      await page.mouse.move(grip.x, grip.y)
      await page.mouse.down()
      await page.mouse.move(grip.x + 5 * step, grip.y + 5 * step, { steps: 4 })
      await page.mouse.move(grip.x + 10 * step, grip.y + 10 * step, { steps: 4 })
    }
    const before = await past(page)

    await lift()
    await page.keyboard.press('Escape')
    await page.mouse.move(grip.x + 14 * step, grip.y + 14 * step, { steps: 4 })
    await page.mouse.up()
    expect(await placeOf(page, 'R1')).toEqual(from)
    expect(await past(page)).toBe(before)

    // R turns the part in hand, which goes on with the pointer.
    await lift()
    await page.keyboard.press('r')
    await page.mouse.move(grip.x + 12 * step, grip.y + 12 * step, { steps: 4 })
    await page.mouse.up()
    const turned = (await placeOf(page, 'R1'))!
    expect(turned.rot).toBe(90)
    expect(turned.y - from.y).toBeGreaterThanOrEqual(8)
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    expect(await placeOf(page, 'R1')).toEqual(from)

    // A key that has nothing to do changes nothing, even released on the spot.
    await lift()
    await page.keyboard.press('Control+y')
    await page.mouse.up()
    expect((await placeOf(page, 'R1'))!.y).toBeGreaterThan(from.y)
    await page.keyboard.press('Control+z')

    await lift()
    await page.keyboard.press('Delete')
    await page.mouse.move(grip.x + 14 * step, grip.y + 14 * step, { steps: 4 })
    await page.mouse.up()
    expect(await placeOf(page, 'R1')).toBeNull()
    expect(problems).toEqual([])
  })
}

test('applies what is typed in a field, and takes the click that leaves it', async ({ page }) => {
  await open(page, true)
  await add(page, 0, 0, 'res 1k')
  await add(page, 0, 10, 'res 2k')
  await page.locator('.canvas [data-ref="R1"]').click()
  await page.getByLabel('Valeur').fill('3k')
  const step = (await screen(page, 1, 0)).x - (await screen(page, 0, 0)).x
  const at = (await page.locator('.canvas [data-ref="R2"]').boundingBox())!
  const grip = { x: at.x + at.width / 2, y: at.y + at.height / 2 }, from = (await placeOf(page, 'R2'))!
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x + 5 * step, grip.y, { steps: 4 })
  await page.mouse.move(grip.x + 10 * step, grip.y, { steps: 4 })
  await page.mouse.up()
  expect(await placeOf(page, 'R2')).toMatchObject({ x: from.x + 10 })
  expect(await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.components).map((c) => c.value).sort())).toEqual(['2k', '3k'])
})

test('takes a click on a pin for a click, even when the hand shakes', async ({ page }) => {
  await open(page, true)
  await add(page, 0, 0, 'res 1k')
  const p = await screen(page, -4, 0)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x - 5, p.y + 3, { steps: 3 })
  await page.mouse.up()
  await expect(page.getByRole('combobox')).toHaveCount(0)
  // The wire has started, as after a click.
  expect(await page.evaluate(() => window.testHook.useEditor.getState().mode)).toMatchObject({ type: 'wire', from: { x: -4, y: 0 } })
})

test('says nothing about the breadboard when a wire is plugged elsewhere', async ({ page }) => {
  await open(page, true, true)
  await add(page, 0, 0, 'breadboard')
  await page.keyboard.press('f')
  const b = await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.wiring.boards)[0]!.pos)
  const row = (y: number) => b.y + y
  await add(page, b.x + 8, row(18), 'res 1k')
  await add(page, b.x + 28, row(18), 'res 1k')
  const plug = async (from: Spot, to: Spot) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 })
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await page.mouse.up()
  }
  const wired = () => page.evaluate(() => {
    const { doc } = window.testHook.useEditor.getState()
    return Object.values(doc.wiring.wires).map((w) => [w.points[0]!, w.points.at(-1)!].map((p) => `${p.x},${p.y}`).sort())
  })
  await plug(await screen(page, b.x + 12, row(14)), await screen(page, b.x + 24, row(14)))
  const [made] = await wired()
  await page.evaluate(() => window.testHook.useEditor.setState((s) => ({ selection: new Set(Object.keys(s.doc.wiring.wires)) })))
  await plug(await screen(page, b.x + 24, row(14)), await screen(page, b.x + 32, row(14)))
  expect((await wired())[0]).not.toEqual(made)
  expect(await page.evaluate(() => window.testHook.useEditor.getState().info)).toBeNull()
})
