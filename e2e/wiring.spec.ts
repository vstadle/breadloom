import { expect, test, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare global {
  interface Window { testHook: TestHook }
}

type Spot = { x: number; y: number }

async function open(page: Page, blank: boolean) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  if (blank) {
    await page.getByRole('button', { name: 'Mes schémas' }).click()
    await page.getByRole('button', { name: 'Nouveau schéma' }).click()
    await expect(page.locator('.canvas .component')).toHaveCount(0)
  }
  await page.getByRole('button', { name: 'Câblage' }).click()
  await expect(page.locator('.canvas.wiring')).toBeVisible()
  return problems
}
/** Screen position of a grid point. */
const screen = (page: Page, x: number, y: number): Promise<Spot> => page.evaluate(([gx, gy]) => {
  const { useEditor, toScreen } = window.testHook
  const p = toScreen(useEditor.getState().view, { x: gx!, y: gy! })
  const box = document.querySelector('.canvas')!.getBoundingClientRect()
  return { x: p.x + box.left, y: p.y + box.top }
}, [x, y])
const leg = async (page: Page, ref: string, pin: string): Promise<Spot> => {
  const p = await page.evaluate(([r, i]) => {
    const { useEditor, legsOf } = window.testHook
    const { doc } = useEditor.getState()
    const c = Object.values(doc.components).find((v) => v.ref === r)!
    return legsOf(doc, c, doc.wiring.parts[c.id]!).find((l) => l.pin === i)!.pos
  }, [ref, pin])
  return screen(page, p.x, p.y)
}
/** Hole of the first breadboard: column from 1 to 30, row from "a" to "j". */
const hole = async (page: Page, column: number, row: string): Promise<Spot> => {
  const b = await page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.wiring.boards)[0]!.pos)
  const y = 'jihgf'.includes(row) ? 2 * 'jihgf'.indexOf(row) : 14 + 2 * 'edcba'.indexOf(row)
  return screen(page, b.x + 2 * (column - 1), b.y + y)
}
/** Connections of each view, as text, without the power symbols of the schematic. */
const circuits = (page: Page) => page.evaluate(() => {
  const { useEditor, computeNets, wiringNets } = window.testHook
  const { doc } = useEditor.getState()
  const text = (pins: { component: string; pin: string }[]) => [...new Set(pins.map((p) => `${doc.components[p.component]!.ref}.${p.pin}`))].filter((t) => !t.startsWith('#')).sort().join(' ')
  const keep = (list: string[]) => list.filter((t) => t.includes(' ')).sort()
  return {
    drawn: keep(computeNets(doc).nets.map((n) => text(n.pins.map((p) => ({ component: p.component, pin: p.pin.id }))))),
    wired: keep([...wiringNets(doc).pinsOf.values()].map((l) => text([...l]))),
  }
})
async function drag(page: Page, a: Spot, b: Spot) {
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 })
  await page.mouse.move(b.x, b.y, { steps: 4 })
  await page.mouse.up()
}
async function add(page: Page, at: Spot, text: string) {
  await page.mouse.dblclick(at.x, at.y)
  await page.getByRole('combobox', { name: 'Ajouter un composant' }).fill(text)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
}

test('builds a LED circuit on a breadboard and finds it on the schematic', async ({ page }) => {
  const problems = await open(page, true)
  await drag(page, await page.getByRole('button', { name: 'Breadboard', exact: true }).boundingBox().then((b) => ({ x: b!.x + 30, y: b!.y + 20 })), await screen(page, 0, 0))
  await expect(page.locator('.canvas .board')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.keyboard.press('f')

  await add(page, await hole(page, 8, 'c'), 'res 220') // legs in columns 6 and 10
  await add(page, await hole(page, 10, 'd'), 'led verte') // anode in column 10
  await expect(page.getByRole('status').last()).toContainText('Relié par la breadboard : R1 (220 Ω) – D1 (Verte)')
  expect(await circuits(page)).toEqual({ drawn: ['D1.A R1.2'], wired: ['D1.A R1.2'] })

  // A wire from the cathode to the other end of the resistor, then to another color.
  await drag(page, await hole(page, 11, 'b'), await hole(page, 6, 'a'))
  await expect(page.locator('.canvas .jumper')).toHaveCount(1)
  expect(await circuits(page)).toEqual({ drawn: ['D1.A R1.2', 'D1.K R1.1'], wired: ['D1.A R1.2', 'D1.K R1.1'] })
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Escape')

  await page.keyboard.press('v')
  await expect(page.locator('.canvas .component')).toHaveCount(2)
  await expect(page.locator('.canvas')).toContainText('220 Ω')
  await page.keyboard.press('v')

  await page.keyboard.press('Control+z')
  expect((await circuits(page)).drawn).toEqual(['D1.A R1.2'])
  await page.keyboard.press('Control+y')
  await page.waitForTimeout(500)
  await page.reload()
  await expect(page.locator('.canvas.wiring .jumper')).toHaveCount(1) // same view, same drawing
  expect(await circuits(page)).toEqual({ drawn: ['D1.A R1.2', 'D1.K R1.1'], wired: ['D1.A R1.2', 'D1.K R1.1'] })
  expect(problems).toEqual([])
})

test('shows what is drawn on the schematic, and keeps it wired when parts move', async ({ page }) => {
  const problems = await open(page, false)
  const before = await circuits(page)
  expect(before.wired).toEqual(before.drawn)
  expect(before.wired).toContain('RPI1.3 U2.SDA U3.SDA')

  for (const [ref, dx, dy] of [['U2', 90, 0], ['RPI1', -40, 30], ['D1', 160, 0]] as const) {
    const b = (await page.locator(`.part[data-ref="${ref}"]`).boundingBox())!
    const grab = ref === 'RPI1' ? { x: b.x + b.width * 0.35, y: b.y + b.height * 0.35 } : { x: b.x + b.width / 2, y: b.y + b.height * 0.4 }
    await drag(page, grab, { x: grab.x + dx, y: grab.y + dy })
  }
  expect(await circuits(page)).toEqual(before)
  expect(problems).toEqual([])
})

test('shows a part picked in the palette whole, beside it and near any edge', async ({ page }) => {
  await open(page, false)
  const sheet = (await page.locator('.canvas').boundingBox())!
  const inside = async () => {
    const g = (await page.locator('.canvas .ghost').boundingBox())!
    expect(g.x).toBeGreaterThanOrEqual(sheet.x)
    expect(g.y).toBeGreaterThanOrEqual(sheet.y)
    expect(g.x + g.width).toBeLessThanOrEqual(sheet.x + sheet.width)
    expect(g.y + g.height).toBeLessThanOrEqual(sheet.y + sheet.height)
  }
  const pick = async (name: string) => {
    // The pointer leaves the sheet by its left edge, on its way to the palette.
    await page.mouse.move(sheet.x + 200, sheet.y + 400)
    await page.mouse.move(sheet.x + 4, sheet.y + 420)
    const tile = page.getByRole('complementary', { name: 'Composants' }).getByRole('button', { name, exact: true }).first()
    await tile.scrollIntoViewIfNeeded()
    await tile.click()
    await inside()
  }
  for (const view of ['Câblage', 'Schéma']) {
    await page.getByRole('button', { name: view, exact: true }).click()
    for (const name of ['Raspberry Pi', 'Résistance']) {
      await pick(name)
      for (const [x, y] of [[3, 300], [sheet.width - 3, 300], [500, 3], [500, sheet.height - 3]] as const) {
        await page.mouse.move(sheet.x + x, sheet.y + y)
        await inside()
      }
      await page.keyboard.press('Escape')
    }
  }
  // What is shown is what is put down.
  await pick('Résistance')
  await page.mouse.move(sheet.x + 3, sheet.y + 300)
  const ghost = await page.evaluate(() => { const s = window.testHook.useEditor.getState(); return s.draft!.components[s.ghost!]!.pos })
  await page.mouse.down()
  await page.mouse.up()
  expect(await page.evaluate(() => { const { doc, selection } = window.testHook.useEditor.getState(); return doc.components[[...selection][0]!]!.pos })).toEqual(ghost)
})

test('turns a part without letting the breadboard join its pins', async ({ page }) => {
  await open(page, true)
  await add(page, await screen(page, 0, 0), 'breadboard')
  await page.keyboard.press('f')
  await add(page, await hole(page, 15, 'c'), 'led rouge')
  await expect(page.locator('.hint-bar.notice')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await add(page, await hole(page, 15, 'c'), 'led rouge')
  await page.locator('.part').click({ position: { x: 20, y: 20 } })
  await page.keyboard.press('r') // after a quarter turn, both legs would sit in the same column
  await expect(page.locator('.hint-bar')).toContainText('Tourné de 180°')
  expect(await page.evaluate(() => { const { doc } = window.testHook.useEditor.getState(); return Object.values(doc.wiring.parts).map((p) => p.rot) })).toEqual([180])
  // Placed upright by hand, it is refused and stays under the pointer.
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await page.getByRole('searchbox').fill('led rouge')
  await page.keyboard.press('Enter')
  await page.keyboard.press('r')
  const at = await hole(page, 15, 'c')
  await page.mouse.move(at.x + 3, at.y)
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.up()
  await expect(page.locator('.hint-bar.notice')).toContainText('relierait entre elles des broches de D1')
  await expect(page.locator('.part.ghost')).toBeVisible()
})

test('gives the same wiring back when a LED is turned all the way, or dragged away and back', async ({ page }) => {
  await open(page, false)
  const wiring = () => page.evaluate(() => window.testHook.useEditor.getState().doc.wiring)
  const start = await wiring()
  await page.locator('.canvas .part[data-ref="D1"]').click()
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Tourner' }).click()
  expect(await wiring()).toEqual(start)

  const box = (await page.locator('.canvas .part[data-ref="D1"]').boundingBox())!
  const pitch = 20 * await page.evaluate(() => window.testHook.useEditor.getState().view.zoom)
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 3 }
  const drag = async (x0: number, x1: number) => {
    await page.mouse.move(x0, from.y)
    await page.mouse.down()
    await page.mouse.move((x0 + x1) / 2, from.y)
    await page.mouse.move(x1, from.y)
    await page.mouse.up()
  }
  await drag(from.x, from.x + 2 * pitch)
  await expect(page.locator('.hint-bar')).toContainText('Relié par la breadboard')
  expect(await wiring()).not.toEqual(start)
  await drag(from.x + 2 * pitch, from.x)
  expect(await wiring()).toEqual(start)
})

test('does not put down a part in hand when a menu is used over the sheet', async ({ page }) => {
  await open(page, false)
  const parts = () => page.evaluate(() => Object.keys(window.testHook.useEditor.getState().doc.wiring.parts).length)
  const before = await parts()
  await page.getByRole('searchbox').fill('led rouge')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Exporter' }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Fichier .json' }).click()])
  expect(file.suggestedFilename()).toContain('.json')
  expect(await parts()).toBe(before)
})

test('shows the parts in front of the wires, and can send them behind', async ({ page }) => {
  await open(page, false)
  const order = () => page.evaluate(() => {
    const led = document.querySelector('.part[data-ref="D1"]')!, wire = document.querySelector('.jumper')!
    return led.compareDocumentPosition(wire) & Node.DOCUMENT_POSITION_FOLLOWING ? 'behind the wires' : 'in front of the wires'
  })
  expect(await order()).toBe('in front of the wires')
  await page.locator('.part[data-ref="D1"]').click({ position: { x: 18, y: 14 } })
  await page.getByRole('button', { name: 'Mettre à l’arrière-plan' }).click()
  expect(await order()).toBe('behind the wires')
  await page.getByRole('button', { name: 'Mettre au premier plan' }).click()
  expect(await order()).toBe('in front of the wires')
  await page.keyboard.press('Control+z')
  expect(await order()).toBe('behind the wires')
})

test('bends, recolors, unplugs and deletes a wire', async ({ page }) => {
  await open(page, true)
  await add(page, await screen(page, 0, 0), 'breadboard')
  await page.keyboard.press('f')
  await add(page, await hole(page, 5, 'c'), 'res 1k') // columns 3 and 7
  await add(page, await hole(page, 15, 'c'), 'res 1k') // columns 13 and 17
  await drag(page, await hole(page, 7, 'e'), await hole(page, 13, 'e'))
  expect((await circuits(page)).drawn).toEqual(['R1.2 R2.1'])

  const middle = await page.evaluate(() => {
    const [w] = Object.values(window.testHook.useEditor.getState().doc.wiring.wires)
    const i = w!.points.findIndex((p, n) => n > 0 && p.y === w!.points[n - 1]!.y && Math.abs(p.x - w!.points[n - 1]!.x) > 4)
    return { x: (w!.points[i]!.x + w!.points[i - 1]!.x) / 2, y: w!.points[i]!.y }
  })
  await drag(page, await screen(page, middle.x, middle.y), await screen(page, middle.x, middle.y - 5))
  await page.getByRole('button', { name: 'Violet' }).click()
  const wire = () => page.evaluate(() => Object.values(window.testHook.useEditor.getState().doc.wiring.wires).map((w) => ({ color: w.color, auto: w.auto, top: Math.min(...w.points.map((p) => p.y)) }))[0])
  expect(await wire()).toEqual({ color: 'purple', auto: false, top: middle.y - 5 })

  // The selected wire can be unplugged from one end: from R2.1 to R2.2.
  await drag(page, await hole(page, 13, 'e'), await hole(page, 17, 'd'))
  expect(await circuits(page)).toEqual({ drawn: ['R1.2 R2.2'], wired: ['R1.2 R2.2'] })
  await page.keyboard.press('Delete')
  expect(await circuits(page)).toEqual({ drawn: [], wired: [] })
})

test('wires a sensor to an Arduino from a distance', async ({ page }) => {
  await open(page, true)
  await add(page, await screen(page, -20, 0), 'arduino')
  await add(page, await screen(page, 26, 10), 'bmp280')
  await page.keyboard.press('f')
  for (const [a, b] of [['5V', 'VCC'], ['GND#3', 'GND'], ['A4', 'SDA'], ['SCL', 'SCL']] as const) await drag(page, await leg(page, 'U1', a), await leg(page, 'U2', b))
  const both = await circuits(page)
  expect(both.wired).toEqual(both.drawn)
  expect(both.drawn).toContain('U1.A4 U1.SDA U2.SDA') // A4 and SDA are the same track on the board
  await page.mouse.move(5, 5)
  const p = await leg(page, 'U1', 'D13')
  await page.mouse.move(p.x, p.y)
  await expect(page.locator('.pin-hint')).toHaveText('U1 · D13')
})
