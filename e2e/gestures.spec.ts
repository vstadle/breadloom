import { expect, test as base, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

/**
 * What each gesture of the pointer does, on the schematic and on the wiring sheet, down to the small differences between the
 * two. What the other files already cover isn't here: dragging from pin to pin, bending a wire, keys during a drag.
 */

base.setTimeout(40_000) // many gestures in each test

/** In every test, the page must write no error. */
const test = base.extend<{ quiet: void }>({
  quiet: [async ({ page }, run) => {
    const problems: string[] = []
    page.on('pageerror', (e) => problems.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
    await run()
    expect(problems).toEqual([])
  }, { auto: true }],
})

type Spot = readonly [x: number, y: number]
type View = 'schematic' | 'wiring'

// --------------------------------------------------------------------------------------- the circuit of all the tests

const line = (...points: Spot[]) => points.map(([x, y]) => ({ x, y }))
const byId = <T extends { id: string }>(...items: T[]) => Object.fromEntries(items.map((i) => [i.id, i]))
const resistor = (id: string, x: number, y: number) => ({ id, kind: 'resistor', ref: id, value: '1k', pos: { x, y }, rot: 0, mirror: false, props: {} })
const wire = (id: string, group: string | undefined, ...points: Spot[]) => ({ id, points: line(...points), auto: false, ...(group && { group }) })

/**
 * R1, R2 and R3 in a ring, the same in both views: "w" wires on the schematic, "j" wires on the breadboard. The first two
 * wires of each view are a group. R4 to R7 are loose, and R7 stands upright next to the breadboard.
 */
const CIRCUIT = {
  version: 1, id: 'gestures', name: 'Gestes', customModules: [], ignoredIssues: [], layers: [], noConnects: {},
  components: byId(resistor('R1', 0, 0), resistor('R2', 20, 10), resistor('R3', 40, 0), resistor('R4', 0, -14), resistor('R5', 20, -14), resistor('R6', 40, -14), resistor('R7', 60, 10)),
  labels: byId({ id: 'SIG', name: 'SIG', pos: { x: -4, y: -14 }, dir: 2 }),
  groups: [{ id: 'g1', name: 'Groupe 1' }, { id: 'g2', name: 'Groupe 2' }],
  wires: byId(
    wire('w1', 'g1', [4, 0], [10, 0], [10, 10], [16, 10]),
    wire('w2', 'g1', [24, 10], [30, 10], [30, 0], [36, 0]),
    wire('w3', undefined, [44, 0], [50, 0], [50, 20], [-10, 20], [-10, 0], [-4, 0]),
  ),
  wiring: {
    boards: byId({ id: 'BB', kind: 'bb400', pos: { x: 0, y: 0 }, rot: 0 }), // holes every 2 units: rows 0 to 8, then 14 to 22
    parts: Object.fromEntries(([['R1', 8, 18, 0], ['R2', 24, 18, 0], ['R3', 40, 18, 0], ['R4', 8, 4, 0], ['R5', 20, -16, 0], ['R6', 40, -16, 0], ['R7', 52, -18, 90]] as const)
      .map(([id, x, y, rot]) => [id, { pos: { x, y }, rot }])),
    wires: byId(
      { ...wire('j1', 'g2', [12, 14], [12, 11], [20, 11], [20, 14]), color: 'green' },
      { ...wire('j2', 'g2', [28, 14], [28, 11], [36, 11], [36, 14]), color: 'blue' },
      { ...wire('j3', undefined, [44, 22], [44, 25], [4, 25], [4, 22]), color: 'orange' },
    ),
  },
}

/** Where things are on a sheet. */
interface Places {
  readonly nothing: Spot
  readonly elsewhere: Spot
  readonly R4: Spot
  readonly R5: Spot
  readonly R6: Spot
  /** Right end of R5. */
  readonly pin: Spot
  /** The two wires of the group, a point of each, and where to drag the first one. */
  readonly wires: readonly [string, string]
  readonly first: Spot
  readonly second: Spot
  readonly aside: Spot
  /** Two rectangles, with what the first one takes. */
  readonly around: readonly [Spot, Spot]
  readonly inside: readonly string[]
  readonly aroundR6: readonly [Spot, Spot]
}
const SHEETS: Record<View, Places> = {
  schematic: {
    nothing: [30, -6], elsewhere: [10, -6], R4: [0, -14], R5: [20, -14], R6: [40, -14], pin: [24, -14],
    wires: ['w1', 'w2'], first: [10, 5], second: [30, 5], aside: [12, 5],
    // R5 and R2 are cut by the edge of the rectangle, and so is the wire that goes all around.
    around: [[-12, -18], [17, 12]], inside: ['R1', 'R4', 'SIG', 'w1'], aroundR6: [[34, -18], [46, -10]],
  },
  wiring: {
    nothing: [30, -16], elsewhere: [0, -16], R4: [8, 4], R5: [20, -16], R6: [40, -16], pin: [24, -16],
    wires: ['j1', 'j2'], first: [16, 11], second: [32, 11], aside: [16, 9],
    // The breadboard is cut by the edge, but not what is plugged into it.
    around: [[-6, -20], [31, 16]], inside: ['R4', 'R5', 'j1'], aroundR6: [[34, -20], [46, -12]],
  },
}
const VIEWS = ['schematic', 'wiring'] as const

// ------------------------------------------------------------------------------------------------------------- helpers

async function open(page: Page, view: View) {
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor({ timeout: 10_000 }) // everything is loaded from nothing
  await page.getByLabel('Fichier de schéma').setInputFiles({ name: 'gestes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(CIRCUIT)) })
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Gestes')
  if (view === 'wiring') await page.getByRole('button', { name: 'Câblage', exact: true }).click()
  await expect(page.locator(view === 'wiring' ? '.canvas.wiring .part' : '.canvas:not(.wiring) .component')).toHaveCount(7)
  await click(page, SHEETS[view].nothing) // the message that names the file goes away
}
const state = (page: Page) => page.evaluate(() => {
  const { doc, draft, selection, mode, quickAdd, inline, notice, info, past, view, sheet } = window.testHook.useEditor.getState()
  const places = sheet === 'wiring' ? doc.wiring.parts : doc.components
  return {
    doc, mode, quickAdd, inline, notice, info, view, sheet, dragging: draft !== null, steps: past.length, selection: [...selection].sort(),
    at: Object.fromEntries(Object.entries(places).map(([id, p]) => [id, [p.pos.x, p.pos.y]])),
    wires: Object.fromEntries(Object.values(sheet === 'wiring' ? doc.wiring.wires : doc.wires).map((w) => [w.id, w.points.map((p) => [p.x, p.y])])),
  }
})
const selection = async (page: Page) => (await state(page)).selection
/** Position on screen of a point of the sheet. */
const screen = (page: Page, [x, y]: Spot) => page.evaluate(([gx, gy]) => {
  const { useEditor, toScreen } = window.testHook
  const p = toScreen(useEditor.getState().view, { x: gx!, y: gy! })
  const box = document.querySelector('.canvas')!.getBoundingClientRect()
  return { x: p.x + box.left, y: p.y + box.top }
}, [x, y])
async function go(page: Page, to: Spot) {
  const p = await screen(page, to)
  await page.mouse.move(p.x, p.y)
}
async function click(page: Page, at: Spot, ...keys: string[]) {
  await go(page, at)
  for (const k of keys) await page.keyboard.down(k)
  await page.mouse.down()
  await page.mouse.up()
  for (const k of keys) await page.keyboard.up(k)
}
async function doubleClick(page: Page, at: Spot) {
  const p = await screen(page, at)
  await page.mouse.dblclick(p.x, p.y)
}
/** Presses on the first point and goes to the others, without letting go. */
async function lift(page: Page, from: Spot, ...to: Spot[]) {
  await go(page, from)
  await page.mouse.down()
  for (const p of to) await go(page, p)
}
async function drag(page: Page, from: Spot, ...to: Spot[]) {
  await lift(page, from, ...to)
  await page.mouse.up()
}
const cursorIs = (page: Page, cursor: string) => expect(page.locator('.canvas')).toHaveCSS('cursor', cursor)
const count = (page: Page, what: string, n: number) => expect(page.locator(`.canvas ${what}`)).toHaveCount(n)
const LIT = ':is(.pin-lit, .leg-lit, .hole-lit, .pin-target, .wire.lit, .halo)'
const PREVIEW = ':is(.wire.preview, .jumper-preview)'

// ---------------------------------------------------------------------------------------------- the same on both sheets

for (const view of VIEWS) {
  const on = SHEETS[view]

  test(`selects what lies wholly inside the rectangle, adds with Shift, and Escape gives the selection back (${view})`, async ({ page }) => {
    await open(page, view)
    await click(page, on.R6)
    await lift(page, on.around[0], on.nothing, on.around[1])
    await count(page, '.band', 1)
    expect(await selection(page)).toEqual(on.inside) // R6 is no longer in it, and a wire comes without its group
    await page.mouse.up()
    await count(page, '.band', 0)
    expect(await selection(page)).toEqual(on.inside)

    await page.keyboard.down('Shift')
    await lift(page, ...on.aroundR6)
    const more = [...on.inside, 'R6'].sort()
    expect(await selection(page)).toEqual(more)
    await page.keyboard.press('Escape')
    await count(page, '.band', 0)
    expect(await selection(page)).toEqual(on.inside)
    await go(page, on.nothing) // given up: the pointer has nothing left in hand
    await page.mouse.up()
    expect(await selection(page)).toEqual(on.inside)
    await drag(page, ...on.aroundR6)
    await page.keyboard.up('Shift')
    expect(await selection(page)).toEqual(more)
    expect((await state(page)).steps).toBe(0)
  })

  test(`adds and removes with Shift or Ctrl and a click, takes a wire alone with Alt, and clears with a click on nothing (${view})`, async ({ page }) => {
    await open(page, view)
    const [one, two] = on.wires
    const steps: [Spot, string[], string[]][] = [
      [on.R5, [], ['R5']], [on.R6, ['Shift'], ['R5', 'R6']], [on.R5, ['Control'], ['R6']],
      [on.first, ['Shift'], ['R6', one, two]], [on.second, ['Control'], ['R6']], // a wire comes and goes with its group
      [on.first, [], [one, two]], [on.first, ['Alt'], [one]], [on.second, ['Alt', 'Shift'], [one, two]], [on.first, ['Alt', 'Shift'], [two]],
      [on.nothing, ['Shift'], [two]], [on.nothing, ['Control'], [two]], [on.nothing, [], []],
    ]
    for (const [at, keys, selected] of steps) {
      await click(page, at, ...keys)
      expect(await selection(page), `${keys.join(' + ')} click at ${at}`).toEqual(selected)
    }

    // Dragged, the group moves as one. With Alt, the wire leaves it for the time of the drag.
    const before = (await state(page)).wires
    await page.keyboard.down('Alt')
    await drag(page, on.first, on.aside)
    await page.keyboard.up('Alt')
    const alone = await state(page)
    expect(alone.selection).toEqual([one])
    expect(alone.wires[one]).not.toEqual(before[one])
    expect(alone.wires[two]).toEqual(before[two])
    await page.keyboard.press('Control+z')
    await click(page, on.nothing)
    await drag(page, on.first, on.aside)
    const both = await state(page)
    expect(both.selection).toEqual([one, two])
    expect(both.wires[one]).toEqual(alone.wires[one])
    expect(both.wires[two]).not.toEqual(before[two])
  })

  test(`moves the sheet with the middle button, the right one or Space, and touches nothing else (${view})`, async ({ page }) => {
    await open(page, view)
    await click(page, on.R6)
    for (const button of ['middle', 'right', 'left'] as const) {
      const space = button === 'left'
      await go(page, on.R5)
      await cursorIs(page, 'move')
      const before = await state(page), from = await screen(page, on.R5)
      if (space) {
        await page.keyboard.down('Space')
        await cursorIs(page, 'grab')
      }
      await page.mouse.down({ button })
      await page.mouse.move(from.x + 30, from.y + 10)
      await page.mouse.move(from.x + 60, from.y + 40)
      await cursorIs(page, 'grab')
      await page.mouse.up({ button })
      if (space) {
        await cursorIs(page, 'grab') // as long as the key is held
        await page.keyboard.up('Space')
      }
      await cursorIs(page, 'move')
      const { view: now, ...rest } = await state(page), { view: was, ...same } = before
      expect(rest).toEqual(same)
      expect([now.x - was.x, now.y - was.y, now.zoom]).toEqual([expect.closeTo(60, 3), expect.closeTo(40, 3), was.zoom])
    }
    // A wire being drawn waits meanwhile.
    await click(page, on.pin)
    const { mode } = await state(page), from = await screen(page, on.nothing)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(from.x - 40, from.y)
    await page.mouse.up({ button: 'middle' })
    expect((await state(page)).mode).toEqual(mode)
    expect(mode).toMatchObject({ type: 'wire', via: [] })
  })

  test(`takes a press that moves less than 4 pixels for a click (${view})`, async ({ page }) => {
    await open(page, view)
    const part = await screen(page, on.R5), nothing = await screen(page, on.nothing)
    await page.mouse.move(part.x, part.y)
    await page.mouse.down()
    await page.mouse.move(part.x + 3, part.y)
    expect(await selection(page)).toEqual([]) // nothing has started yet
    await page.mouse.up()
    expect(await selection(page)).toEqual(['R5'])

    await page.mouse.move(nothing.x, nothing.y)
    await page.mouse.down()
    await page.mouse.move(nothing.x, nothing.y + 3)
    expect(await selection(page)).toEqual(['R5'])
    await page.mouse.move(nothing.x, nothing.y + 4) // from here on, it is a rectangle
    await count(page, '.band', 1)
    expect(await selection(page)).toEqual([])
    await page.mouse.up()

    await page.mouse.move(part.x, part.y)
    await page.mouse.down()
    await page.mouse.move(part.x, part.y + 4)
    expect(await selection(page)).toEqual(['R5'])
    await page.mouse.up()
    expect((await state(page)).steps).toBe(0) // too short to reach the next place
  })

  test(`moves the selected parts together, and only the one that is dragged when it isn’t selected (${view})`, async ({ page }) => {
    await open(page, view)
    const { at } = await state(page)
    const by = ([x, y]: Spot, dx: number, dy: number): Spot => [x + dx, y + dy]
    await click(page, on.R5)
    await click(page, on.R6, 'Shift')
    await lift(page, on.R5, by(on.R5, 2, -2), by(on.R5, 4, -4))
    expect(await state(page)).toMatchObject({ dragging: true, steps: 0, at }) // shown, not done yet
    await page.mouse.up()
    const moved = { ...at, R5: by(on.R5, 4, -4), R6: by(on.R6, 4, -4) }
    expect(await state(page)).toMatchObject({ dragging: false, steps: 1, at: moved, selection: ['R5', 'R6'] })
    await drag(page, on.R4, by(on.R4, 0, 2), by(on.R4, 0, 4))
    expect(await state(page)).toMatchObject({ steps: 2, at: { ...moved, R4: by(on.R4, 0, 4) }, selection: ['R4'] })
  })

  test(`keeps the part in hand after a click with Shift, and puts down another one (${view})`, async ({ page }) => {
    await open(page, view)
    await page.getByRole('searchbox').fill('res 1k')
    await page.keyboard.press('Enter')
    await go(page, on.nothing)
    await cursorIs(page, 'none')
    await click(page, on.nothing, 'Shift')
    const first = await state(page)
    expect(Object.keys(first.at)).toHaveLength(8)
    expect(first).toMatchObject({ mode: { type: 'place' }, selection: [], steps: 1 })
    await go(page, on.elsewhere)
    await count(page, '.ghost', 1)
    await click(page, on.elsewhere)
    const second = await state(page)
    const added = Object.keys(second.at).filter((id) => !first.at[id])
    expect(second).toMatchObject({ mode: { type: 'idle' }, selection: added, steps: 2, dragging: false })
    expect(added.map((id) => second.at[id])).toEqual([on.elsewhere])
    await count(page, '.ghost', 0)
  })

  test(`leaves nothing behind when the pointer goes off the sheet (${view})`, async ({ page }) => {
    await open(page, view)
    const palette = (await page.getByRole('complementary', { name: 'Composants' }).boundingBox())!
    const { y } = await screen(page, on.aroundR6[0])
    const leave = () => page.mouse.move(palette.x + palette.width / 2, y)
    await go(page, on.pin)
    await count(page, '.pin-target', 1)
    await leave()
    await count(page, LIT, 0)
    await expect(page.locator('.pin-hint')).toHaveCount(0)

    // The button is let go over the palette: the rectangle and the drag end there.
    await lift(page, on.aroundR6[1], on.aroundR6[0])
    await count(page, '.band', 1)
    await leave()
    await count(page, '.band', 1)
    await page.mouse.up()
    await count(page, '.band', 0)
    const taken = await selection(page)
    expect(taken).toEqual(expect.arrayContaining(['R5', 'R6'])) // it still follows the pointer outside
    await go(page, on.nothing)
    expect(await selection(page)).toEqual(taken)

    await lift(page, on.R5, on.nothing)
    await leave()
    expect((await state(page)).dragging).toBe(true)
    await page.mouse.up()
    const dropped = await state(page)
    expect(dropped).toMatchObject({ dragging: false, steps: 1 })
    expect(dropped.at.R5![0]).toBeLessThan(on.R5[0])
    await go(page, on.nothing)
    expect(await state(page)).toEqual(dropped)
  })

  test(`leaves nothing behind when the view changes in the middle of a gesture (${view})`, async ({ page }) => {
    await open(page, view)
    const before = await state(page)
    const other = VIEWS.find((v) => v !== view)!
    for (const [what, from] of [['drag', on.R5], ['rectangle', on.aroundR6[0]], ['wire', on.pin]] as const) {
      await lift(page, from, on.aroundR6[1], on.nothing)
      expect((await state(page)).dragging).toBe(what === 'drag')
      await count(page, '.band', what === 'rectangle' ? 1 : 0)
      await count(page, PREVIEW, what === 'wire' ? 1 : 0)
      for (const now of [other, view]) {
        await page.keyboard.press('v')
        await expect(page.locator(now === 'wiring' ? '.canvas.wiring' : '.canvas:not(.wiring)')).toBeVisible()
        await go(page, on.elsewhere) // the button is still held the first time
        expect(await state(page), `${what}, then ${now}`).toMatchObject({ sheet: now, dragging: false, mode: { type: 'idle' }, quickAdd: null, steps: 0 })
        await count(page, '.band', 0)
        await count(page, PREVIEW, 0)
        await page.mouse.up()
      }
      await go(page, on.nothing)
      expect(await state(page), what).toMatchObject({ doc: before.doc, dragging: false, mode: { type: 'idle' }, quickAdd: null })
      await click(page, on.nothing)
    }
  })

  test(`stops at once when the browser takes the pointer away (${view})`, async ({ page }) => {
    await open(page, view)
    const before = await state(page)
    const cancel = () => page.locator('.canvas').dispatchEvent('pointercancel', { pointerId: 1 })
    await lift(page, on.R5, on.nothing)
    expect((await state(page)).dragging).toBe(true)
    await cancel()
    await go(page, on.elsewhere)
    await page.mouse.up()
    expect(await state(page)).toEqual({ ...before, selection: ['R5'] })

    // What the rectangle has taken stays selected, unlike with Escape.
    await lift(page, ...on.aroundR6)
    await count(page, '.band', 1)
    await cancel()
    await count(page, '.band', 0)
    await go(page, on.around[0])
    await page.mouse.up()
    expect(await state(page)).toEqual({ ...before, selection: ['R6'] })

    await go(page, on.nothing)
    await page.mouse.down({ button: 'middle' })
    await cursorIs(page, 'grab')
    await cancel()
    await cursorIs(page, 'default')
    await go(page, on.elsewhere)
    await page.mouse.up({ button: 'middle' })
    expect((await state(page)).view).toEqual(before.view)

    // A wire goes on, as after a click on its first pin.
    await lift(page, on.pin, on.nothing)
    await cancel()
    await page.mouse.up()
    expect(await state(page)).toMatchObject({ mode: { type: 'wire', from: { x: on.pin[0], y: on.pin[1] }, via: [] }, quickAdd: null })
  })
}

// ------------------------------------------------------------------------------------------------- the schematic alone

test('draws a wire from anywhere on the schematic, and keeps it when the search box opens', async ({ page }) => {
  await open(page, 'schematic')
  const before = await state(page)
  await go(page, [30, -6])
  await page.keyboard.press('w')
  expect((await state(page)).mode).toEqual({ type: 'wire', from: null, via: [] })
  await cursorIs(page, 'crosshair')
  await click(page, [30, -6])
  await click(page, [33, -6])
  expect((await state(page)).mode).toEqual({ type: 'wire', from: { x: 30, y: -6 }, via: [{ x: 33, y: -6 }] })
  await click(page, [36, -14])
  const drawn = await state(page)
  expect(drawn).toMatchObject({ mode: { type: 'idle' }, steps: 1, selection: [] })
  const added = Object.entries(drawn.wires).filter(([id]) => !before.wires[id]).map(([, points]) => [points[0], points.at(-1)])
  expect(added).toEqual([[[30, -6], [36, -14]]])

  // A second click on the start changes nothing: the wire goes on.
  const from = { x: 24, y: -14 }
  await click(page, [24, -14])
  await click(page, [24, -14])
  expect((await state(page)).mode).toEqual({ type: 'wire', from, via: [] })
  // A double-click on nothing asks what to connect, and the corners made before are kept.
  await click(page, [26, -10])
  await doubleClick(page, [28, -8])
  expect(await state(page)).toMatchObject({ mode: { type: 'idle' }, quickAdd: { at: { x: 28, y: -8 }, wire: { from, via: [{ x: 26, y: -10 }] } } })
  await expect(page.getByRole('combobox', { name: 'Relier ce fil à' })).toBeVisible()
  await count(page, PREVIEW, 1)
  await page.keyboard.press('Escape')
  await count(page, PREVIEW, 0)

  // So does a release on nothing, exactly where the pointer is.
  await drag(page, [24, -14], [26, -10], [28.6, -7.4])
  expect((await state(page)).quickAdd).toEqual({ at: { x: expect.closeTo(28.6, 0), y: expect.closeTo(-7.4, 0) }, wire: { from, via: [] } })
  await expect(page.getByRole('combobox', { name: 'Relier ce fil à' })).toBeVisible()
})

test('moves everything on the schematic by a wire of a mixed selection, and holds back a wire that would touch a pin', async ({ page }) => {
  await open(page, 'schematic')
  const before = await state(page)
  await click(page, [20, -14])
  await click(page, [10, 5], 'Alt', 'Shift')
  expect(await selection(page)).toEqual(['R5', 'w1'])
  await drag(page, [10, 5], [11, 6], [12, 9])
  // The wire itself is held by the pins of R1 and R2, which aren't selected.
  expect(await state(page)).toMatchObject({ at: { ...before.at, R5: [22, -10] }, wires: before.wires, selection: ['R5', 'w1'], steps: 1 })
  await page.keyboard.press('Control+z')

  // Over the pins of R2, the wire around the circuit would join them.
  await drag(page, [0, 20], [0, 10])
  expect(await state(page)).toMatchObject({ doc: before.doc, steps: 0, notice: 'Pas assez de place ici : un fil toucherait une autre broche.' })
  await expect(page.locator('.hint-bar.notice')).toContainText('Pas assez de place ici')
  // It stays at the last good place on the way, and then says nothing.
  await drag(page, [0, 20], [0, 16], [0, 10])
  const after = await state(page)
  expect(after).toMatchObject({ steps: 1, notice: null })
  expect(after.wires.w3).toEqual([[44, 0], [50, 0], [50, 16], [-10, 16], [-10, 0], [-4, 0]])
})

test('opens what fits with a double-click on the schematic: a value, a name, or the search box', async ({ page }) => {
  await open(page, 'schematic')
  for (const [field, name] of [['value', 'Valeur'], ['ref', 'Repère']] as const) {
    const text = (await page.locator(`.canvas [data-ref="R5"] [data-field=${field}]`).boundingBox())!
    await page.mouse.dblclick(text.x + text.width / 2, text.y + text.height / 2)
    expect((await state(page)).inline).toMatchObject({ type: field, id: 'R5' })
    await expect(page.locator('.inline-edit').getByRole('textbox', { name })).toBeVisible()
    await page.keyboard.press('Escape')
  }
  for (const [at, inline] of [
    [[20, -14], { type: 'value', id: 'R5' }],
    [[10, 5], { type: 'label', at: { x: 10, y: 5 } }],
    [[-6, -14], { type: 'label', at: { x: -4, y: -14 } }],
  ] as const) {
    await doubleClick(page, at)
    expect((await state(page)).inline).toMatchObject(inline)
    await page.keyboard.press('Escape')
    expect((await state(page)).inline).toBeNull()
  }
  // On a pin, the wire that the first click has started waits for its other end.
  await doubleClick(page, [24, -14])
  expect((await state(page)).quickAdd).toMatchObject({ wire: { from: { x: 24, y: -14 }, via: [] } })
  await page.keyboard.press('Escape')
  await doubleClick(page, [30, -6])
  const { quickAdd, steps } = await state(page)
  expect(quickAdd).toEqual({ at: { x: expect.closeTo(30, 0), y: expect.closeTo(-6, 0) } })
  expect(steps).toBe(0)
})

test('lights up the net under the pointer on the schematic, and shows what can be done there', async ({ page }) => {
  await open(page, 'schematic')
  const spots: [string, Spot, string, { targets: number; pins: number; wires: number }][] = [
    ['a pin', [16, 10], 'crosshair', { targets: 1, pins: 2, wires: 1 }],
    ['a horizontal wire', [7, 0], 'ns-resize', { targets: 0, pins: 2, wires: 1 }],
    ['a vertical wire', [10, 5], 'ew-resize', { targets: 0, pins: 2, wires: 1 }],
    ['a label', [-6, -14], 'move', { targets: 0, pins: 1, wires: 0 }],
    ['a part', [20, 10], 'move', { targets: 0, pins: 0, wires: 0 }],
    ['nothing', [30, -6], 'default', { targets: 0, pins: 0, wires: 0 }],
  ]
  for (const [what, at, cursor, lit] of spots) {
    await test.step(what, async () => {
      await go(page, at)
      await cursorIs(page, cursor)
      await count(page, '.pin-target', lit.targets)
      await count(page, '.pin-lit', lit.pins)
      await count(page, '.wire.lit', lit.wires)
      await count(page, '.net-label.lit', what === 'a label' ? 1 : 0)
    })
  }
  // The end of a selected wire is nothing special here.
  await click(page, [10, 5], 'Alt')
  await go(page, [4, 0])
  await cursorIs(page, 'crosshair')
  await count(page, '.handle', 0)
})

// ---------------------------------------------------------------------------------------------- the wiring sheet alone

test('draws a wire from a hole or a leg only on the wiring sheet, and a second click there ends it', async ({ page }) => {
  await open(page, 'wiring')
  const before = await state(page)
  await go(page, [30, -16])
  await page.keyboard.press('w')
  for (const at of [[30, -16], [6, 11]] as const) { // beside the breadboard, and in its middle
    await click(page, at)
    expect((await state(page)).mode).toEqual({ type: 'wire', from: null, via: [] })
  }
  await click(page, [0, 14])
  expect((await state(page)).mode).toEqual({ type: 'wire', from: { x: 0, y: 14 }, via: [] })
  await click(page, [0, 18])
  expect(await state(page)).toMatchObject({ doc: before.doc, mode: { type: 'idle' }, notice: 'Ces deux trous sont déjà reliés sous la breadboard.' })
  await expect(page.locator('.hint-bar.notice')).toContainText('déjà reliés')

  await click(page, [0, 14])
  await click(page, [0, 14])
  expect(await state(page)).toMatchObject({ doc: before.doc, mode: { type: 'idle' }, notice: null })

  // Through two corners, clicked beside the breadboard.
  for (const at of [[24, -16], [24, -20], [36, -20]] as const) await click(page, at)
  expect((await state(page)).mode).toEqual({ type: 'wire', from: { x: 24, y: -16 }, via: [{ x: 24, y: -20 }, { x: 36, y: -20 }] })
  await click(page, [36, -16])
  const drawn = await state(page)
  expect(drawn).toMatchObject({ mode: { type: 'idle' }, steps: 1, selection: [] })
  expect(Object.entries(drawn.wires).filter(([id]) => !before.wires[id]).map(([, points]) => points)).toEqual([[[24, -16], [24, -20], [36, -20], [36, -16]]])

  // A release on nothing asks what to connect, at the nearest place for a leg.
  await drag(page, [16, -16], [14, -18], [10.6, -18.6])
  expect((await state(page)).quickAdd).toEqual({ at: { x: 10, y: -18 }, wire: { from: { x: 16, y: -16 }, via: [] } })
  await expect(page.getByRole('combobox', { name: 'Relier ce fil à' })).toBeVisible()
  await page.keyboard.press('Escape')
  // So does a double-click on nothing, and the corners made before are kept.
  await click(page, [16, -16])
  await click(page, [14, -20])
  await doubleClick(page, [6, -20])
  expect(await state(page)).toMatchObject({ mode: { type: 'idle' }, quickAdd: { at: { x: 6, y: -20 }, wire: { from: { x: 16, y: -16 }, via: [{ x: 14, y: -20 }] } } })
  await count(page, '.jumper-preview', 1)
  // The part that is chosen takes the end of the wire.
  const still = await state(page)
  await page.getByRole('combobox', { name: 'Relier ce fil à' }).fill('led verte')
  await page.keyboard.press('Enter')
  const added = await state(page)
  expect(added).toMatchObject({ mode: { type: 'idle' }, quickAdd: null, steps: still.steps + 1 })
  expect(Object.entries(added.wires).filter(([id]) => !still.wires[id]).map(([, points]) => [points[0], points.at(-1)])).toEqual([[[16, -16], [6, -20]]])

  // On a hole, the first click ends the wire there and the second one takes it: nothing is left in hand.
  await click(page, [0, 14])
  await doubleClick(page, [6, 2])
  const ended = await state(page)
  expect(ended).toMatchObject({ mode: { type: 'idle' }, quickAdd: null, steps: added.steps + 1 })
  expect(ended.selection).toEqual(Object.keys(ended.wires).filter((id) => !added.wires[id]))
})

test('bends the wire of a mixed selection on the wiring sheet, and says what the breadboard refuses or joins', async ({ page }) => {
  await open(page, 'wiring')
  const before = await state(page)
  await click(page, [20, -16])
  await click(page, [16, 11], 'Alt', 'Shift')
  await drag(page, [16, 11], [16, 10], [16, 9])
  const bent = await state(page)
  expect(bent).toMatchObject({ at: before.at, selection: ['R5', 'j1'], steps: 1 }) // R5 stays, unlike on the schematic
  expect(bent.wires).toEqual({ ...before.wires, j1: [[12, 14], [12, 9], [20, 9], [20, 14]] })
  await page.keyboard.press('Control+z')

  // R7 stands upright: both legs would be in the same column.
  await drag(page, [52, -18], [52, 0], [52, 18])
  expect(await state(page)).toMatchObject({ doc: before.doc, dragging: false, steps: 0, selection: ['R7'] })
  await expect(page.locator('.hint-bar.notice')).toContainText('Impossible ici : la breadboard relierait entre elles des broches de R7')

  await drag(page, [20, -16], [40, 0], [48, 20])
  expect(await state(page)).toMatchObject({ at: { ...before.at, R5: [48, 20] }, steps: 1, notice: null })
  await expect(page.locator('.hint-bar:not(.notice)')).toContainText(/^Relié par la breadboard : R3 .* – R5 [^,]*$/) // R1 is on the same net, but not beside it
})

test('plugs either end of the selected wire elsewhere, and leaves it as it was when released on nothing', async ({ page }) => {
  await open(page, 'wiring')
  await click(page, [16, 11], 'Alt')
  await count(page, '.handle', 2)
  await drag(page, [12, 14], [14, 15], [16, 16])
  const first = await state(page)
  expect(first).toMatchObject({ steps: 1, selection: ['j1'] })
  expect([first.wires.j1![0], first.wires.j1!.at(-1)]).toEqual([[16, 16], [20, 14]])
  await drag(page, [20, 14], [22, 15], [24, 16])
  const second = await state(page)
  expect([second.wires.j1![0], second.wires.j1!.at(-1)]).toEqual([[16, 16], [24, 16]])
  expect(second.steps).toBe(2)

  await lift(page, [24, 16], [32, 6])
  expect((await state(page)).dragging).toBe(true)
  await go(page, [30, -16])
  await page.mouse.up()
  expect(await state(page)).toEqual(second)
  // With several wires selected, the same drag bends them and unplugs nothing.
  await click(page, [32, 11], 'Shift')
  await count(page, '.handle', 0)
  await drag(page, [24, 16], [26, 16], [28, 16])
  const { wires } = await state(page)
  expect([wires.j1![0], wires.j1!.at(-1)]).toEqual([[16, 16], [24, 16]])
})

test('opens what fits with a double-click on the wiring sheet: a value, one wire of a group, or the search box', async ({ page }) => {
  await open(page, 'wiring')
  await doubleClick(page, [20, -16])
  expect((await state(page)).inline).toMatchObject({ type: 'value', id: 'R5' })
  await expect(page.locator('.inline-edit').getByRole('textbox', { name: 'Valeur' })).toBeVisible()
  await page.keyboard.press('Escape')
  await click(page, [16, 11])
  expect(await selection(page)).toEqual(['j1', 'j2'])
  await doubleClick(page, [16, 11])
  expect(await state(page)).toMatchObject({ selection: ['j1'], inline: null, quickAdd: null })
  // Never with a wire, even on a hole where the first click starts one.
  for (const [at, place] of [[[0, 14], [0, 14]], [[6.4, 10.6], [6, 10]], [[30.4, -15.6], [30, -16]]] as const) {
    await doubleClick(page, at)
    const { quickAdd, mode, steps } = await state(page)
    expect({ quickAdd, mode, steps }).toEqual({ quickAdd: { at: { x: place[0], y: place[1] } }, mode: { type: 'idle' }, steps: 0 })
    await expect(page.getByRole('combobox', { name: 'Ajouter un composant' })).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('lights up the holes and legs under the pointer on the wiring sheet, and shows what can be done there', async ({ page }) => {
  await open(page, 'wiring')
  const spots: [string, Spot, string, { targets: number; legs: number; holes: number; wires: number }][] = [
    ['a leg', [12, 18], 'crosshair', { targets: 1, legs: 2, holes: 10, wires: 1 }],
    ['a free hole', [0, 14], 'crosshair', { targets: 1, legs: 0, holes: 5, wires: 0 }],
    ['a horizontal wire', [16, 11], 'pointer', { targets: 0, legs: 2, holes: 10, wires: 1 }],
    ['a vertical wire', [12, 12.4], 'pointer', { targets: 0, legs: 2, holes: 10, wires: 1 }],
    ['a part', [20, -16], 'move', { targets: 0, legs: 0, holes: 0, wires: 0 }],
    ['the breadboard', [6, 11], 'move', { targets: 0, legs: 0, holes: 0, wires: 0 }],
    ['nothing', [30, -16], 'default', { targets: 0, legs: 0, holes: 0, wires: 0 }],
  ]
  for (const [what, at, cursor, lit] of spots) {
    await test.step(what, async () => {
      await go(page, at)
      await cursorIs(page, cursor)
      await count(page, '.pin-target', lit.targets)
      await count(page, '.leg-lit', lit.legs)
      await count(page, '.hole-lit', lit.holes)
      await count(page, '.jumper .halo', lit.wires)
    })
  }
  // The ends of a wire can be taken once it is selected alone.
  await go(page, [12, 14])
  await cursorIs(page, 'pointer')
  await click(page, [16, 11], 'Alt')
  await cursorIs(page, 'pointer')
  await go(page, [12, 14])
  await cursorIs(page, 'grab')
})
