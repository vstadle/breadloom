import { expect, test, type Page } from './test.ts'
import { add, download, drag, lift, middleOf, open, rename, saved, screen, setState, stepsOf, type Spot } from './tools.ts'

test.setTimeout(40_000) // several pages, or many gestures

/** Where a part is, on the view shown. */
const placeOf = (page: Page, ref: string) => page.evaluate((r) => {
  const { doc, sheet } = window.testHook.useEditor.getState()
  const c = Object.values(doc.components).find((v) => v.ref === r)
  const at = c && (sheet === 'wiring' ? doc.wiring.parts[c.id] : c)
  return at ? { ...at.pos, rot: at.rot } : null
}, ref)
const name = (page: Page) => page.getByLabel('Nom du schéma')

test('survives the deletion of what the pointer rests on', async ({ page }) => {
  await open(page, { empty: true, view: 'wiring' })
  await add(page, await screen(page, 0, 0), 'breadboard')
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
  await add(page, await screen(page, 0, 0), 'res 1k')
  await add(page, await screen(page, 0, 10), 'res 2k')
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
})

/** Once the application is built, its components have no name. Chrome then says what is null, Firefox only that there is an error. */
const NAMELESS = [/\bnull\b/, /^Error\b/]

test('keeps everything else when a view can’t be drawn', async ({ page, problems }) => {
  problems.allow(/\bMarks\b/, ...NAMELESS) // the component that is given something it can't draw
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

test('offers a way out when the application stops, and doesn’t stop for ever', async ({ page, problems }) => {
  problems.allow(/\bLayerPanel\b/, ...NAMELESS) // the first component that needs the levels taken away below
  await open(page, { empty: true })
  await rename(page, 'Piège')
  await saved(page)
  await page.reload()
  await expect(name(page)).toHaveValue('Piège')

  await setState(page, { levels: null })
  await expect(page.getByRole('heading', { name: 'BreadLoom s’est arrêté' })).toBeVisible()
  expect((await download(page, page.getByRole('button', { name: 'Télécharger ce schéma' }))).name).toBe('Piège.json')
  await page.getByRole('button', { name: 'Recharger la page' }).click()
  // It had just been opened: it waits in the menu.
  await expect(page.locator('.hint-bar')).toContainText('« Piège » a arrêté BreadLoom')
  await expect(name(page)).toHaveValue('Nouveau schéma')
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Piège/ }).click()
  await expect(name(page)).toHaveValue('Piège')

  await setState(page, { levels: null })
  await page.getByRole('button', { name: 'Ouvrir un nouveau schéma' }).click()
  await expect(name(page)).toHaveValue('Nouveau schéma')
  await add(page, await screen(page, 0, 0), 'res 1k')
  await saved(page)
  await page.reload()
  await expect(name(page)).toHaveValue('Nouveau schéma')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
})

test('keeps the work of two tabs that change the same schematic', async ({ page }) => {
  await open(page, { empty: true })
  await rename(page, 'Commun')
  await saved(page)
  const other = await page.context().newPage()
  await other.goto('/')
  await expect(name(other)).toHaveValue('Commun')
  await add(other, await screen(other, 0, 0), 'res 2k')
  await saved(other)

  await page.bringToFront()
  await add(page, await screen(page, 0, 0), 'led rouge')
  await expect(name(page)).toHaveValue('Commun (copie)')
  await expect(page.locator('.hint-bar')).toContainText('a aussi changé dans un autre onglet')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await saved(page)
  await page.reload()
  await expect(name(page)).toHaveValue('Commun (copie)')
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Commun(?! \(copie)/ }).click()
  await expect(page.locator('.canvas [data-ref="R1"]')).toHaveCount(1)
})

test('says when nothing can be stored, and when it works again', async ({ page }) => {
  await open(page, { empty: true })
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
    await open(page, { empty: true, view })
    await add(page, await screen(page, 0, 0), 'res 1k')
    const from = (await placeOf(page, 'R1'))!
    const grip = await middleOf(page.locator('.canvas [data-ref="R1"]'))
    const step = (await screen(page, 1, 0)).x - (await screen(page, 0, 0)).x
    const by = (n: number): Spot => ({ x: grip.x + n * step, y: grip.y + n * step })
    const take = () => lift(page, [grip, by(10)])
    const before = await stepsOf(page)

    await take()
    await page.keyboard.press('Escape')
    await page.mouse.move(by(14).x, by(14).y, { steps: 4 })
    await page.mouse.up()
    expect(await placeOf(page, 'R1')).toEqual(from)
    expect(await stepsOf(page)).toBe(before)

    // R turns the part in hand, which goes on with the pointer.
    await take()
    await page.keyboard.press('r')
    await page.mouse.move(by(12).x, by(12).y, { steps: 4 })
    await page.mouse.up()
    const turned = (await placeOf(page, 'R1'))!
    expect(turned.rot).toBe(90)
    expect(turned.y - from.y).toBeGreaterThanOrEqual(8)
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    expect(await placeOf(page, 'R1')).toEqual(from)

    // A key that has nothing to do changes nothing, even released on the spot.
    await take()
    await page.keyboard.press('Control+y')
    await page.mouse.up()
    expect((await placeOf(page, 'R1'))!.y).toBeGreaterThan(from.y)
    await page.keyboard.press('Control+z')

    await take()
    await page.keyboard.press('Delete')
    await page.mouse.move(by(14).x, by(14).y, { steps: 4 })
    await page.mouse.up()
    expect(await placeOf(page, 'R1')).toBeNull()
  })
}

test('applies what is typed in a field, and takes the click that leaves it', async ({ page }) => {
  await open(page, { empty: true })
  await add(page, await screen(page, 0, 0), 'res 1k')
  await add(page, await screen(page, 0, 10), 'res 2k')
  await page.locator('.canvas [data-ref="R1"]').click()
  await page.getByLabel('Valeur').fill('3k')
  const step = (await screen(page, 1, 0)).x - (await screen(page, 0, 0)).x
  const grip = await middleOf(page.locator('.canvas [data-ref="R2"]')), from = (await placeOf(page, 'R2'))!
  await drag(page, [grip, { x: grip.x + 10 * step, y: grip.y }])
  expect(await placeOf(page, 'R2')).toMatchObject({ x: from.x + 10 })
  expect(await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.components).map((c) => c.value).sort())).toEqual(['2k', '3k'])
})

test('takes a click on a pin for a click, even when the hand shakes', async ({ page }) => {
  await open(page, { empty: true })
  await add(page, await screen(page, 0, 0), 'res 1k')
  const p = await screen(page, -4, 0)
  await drag(page, [p, { x: p.x - 5, y: p.y + 3 }], 3)
  await expect(page.getByRole('combobox')).toHaveCount(0)
  // The wire has started, as after a click.
  expect(await page.evaluate(() => window.testHook.useEditor.getState().mode)).toMatchObject({ type: 'wire', from: { x: -4, y: 0 } })
})

test('says nothing about the breadboard when a wire is plugged elsewhere', async ({ page }) => {
  await open(page, { empty: true, view: 'wiring' })
  await add(page, await screen(page, 0, 0), 'breadboard')
  await page.keyboard.press('f')
  const b = await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.wiring.boards)[0]!.pos)
  const row = (y: number) => b.y + y
  await add(page, await screen(page, b.x + 8, row(18)), 'res 1k')
  await add(page, await screen(page, b.x + 28, row(18)), 'res 1k')
  const wired = () => page.evaluate(() => {
    const { doc } = window.testHook.useEditor.getState()
    return Object.values(doc.wiring.wires).map((w) => [w.points[0]!, w.points.at(-1)!].map((p) => `${p.x},${p.y}`).sort())
  })
  await drag(page, [await screen(page, b.x + 12, row(14)), await screen(page, b.x + 24, row(14))])
  const [made] = await wired()
  await page.evaluate(() => window.testHook.useEditor.setState((s) => ({ selection: new Set(Object.keys(s.doc.wiring.wires)) })))
  await drag(page, [await screen(page, b.x + 24, row(14)), await screen(page, b.x + 32, row(14))])
  expect((await wired())[0]).not.toEqual(made)
  expect(await page.evaluate(() => window.testHook.useEditor.getState().info)).toBeNull()
})
