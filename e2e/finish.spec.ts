import { expect, test, type Page } from './test.ts'
import { readFile } from 'node:fs/promises'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

async function start(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  return problems
}
async function press(page: Page, ...keys: string[]) {
  for (const k of keys) await page.keyboard.press(k)
}
/** Adds a part where the cursor is, from the search box. */
async function add(page: Page, text: string) {
  await press(page, '/')
  await expect(page.locator('.quick-add input')).toBeFocused()
  await page.keyboard.type(text)
  await press(page, 'Enter')
  await expect(page.locator('.quick-add input')).toHaveCount(0)
}
const blank = async (page: Page) => {
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: 'Nouveau schéma' }).click()
  await expect(page.locator('.canvas .component')).toHaveCount(0)
}
/** Pins joined on the schematic, like "D1.K R1.2". */
const nets = (page: Page) => page.evaluate(() => {
  const { computeNets, useEditor } = window.testHook
  const { doc } = useEditor.getState()
  return computeNets(doc).nets.map((n) => n.pins.filter((p) => !doc.components[p.component]!.ref.startsWith('#') && doc.components[p.component]!.ref)
    .map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).sort().join(' ')).filter((n) => n.includes(' ')).sort()
})
/** Goes to a pin with N and P only. */
async function aim(page: Page, ref: string, pin: string) {
  const at = () => page.evaluate(() => {
    const { useEditor, pinsOf } = window.testHook
    const { cursor, doc } = useEditor.getState()
    for (const c of Object.values(doc.components)) for (const p of pinsOf(doc, c)) if (cursor && p.pos.x === cursor.x && p.pos.y === cursor.y) return `${c.ref}.${p.def.id}`
    return ''
  })
  const chosen = () => page.evaluate(() => {
    const { useEditor } = window.testHook
    const { selection, doc } = useEditor.getState()
    return doc.components[[...selection][0] ?? '']?.ref ?? ''
  })
  for (let i = 0; i < 8 && (await chosen()) !== ref && !(await at()).startsWith(`${ref}.`); i++) await press(page, 'n')
  for (let i = 0; i < 8 && (await at()) !== `${ref}.${pin}`; i++) await press(page, 'p')
  expect(await at()).toBe(`${ref}.${pin}`)
}

test('draws and changes a circuit without a mouse', async ({ page }) => {
  const problems = await start(page)
  await page.getByRole('button', { name: 'Mes schémas' }).focus()
  await press(page, 'Enter')
  await page.getByRole('button', { name: 'Nouveau schéma' }).focus()
  await press(page, 'Enter')
  await expect(page.locator('.canvas .component')).toHaveCount(0)

  await press(page, 'ArrowRight')
  await expect(page.locator('.key-cursor')).toBeVisible()
  await add(page, 'pile')
  await press(page, 'Escape', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowUp')
  await add(page, 'res 220')
  await press(page, 'Escape', 'Shift+ArrowRight', 'Shift+ArrowRight')
  await add(page, 'led verte')
  await press(page, 'Escape')

  await aim(page, 'BT1', '+')
  await press(page, 'Enter')
  await aim(page, 'R1', '1')
  await expect(page.locator('.hint-bar')).toContainText('R1 · 1 — Entrée : relier')
  await press(page, 'Enter')
  await aim(page, 'R1', '2')
  await press(page, 'Enter')
  await aim(page, 'D1', 'A')
  await press(page, 'Enter')
  await aim(page, 'D1', 'K')
  await press(page, 'Enter')
  await aim(page, 'BT1', '-')
  await press(page, 'Enter')
  expect(await nets(page)).toEqual(['BT1.+ R1.1', 'BT1.- D1.K', 'D1.A R1.2'])

  // Changes a value, moves the part, and the connections hold.
  await press(page, 'n', 'n')
  const ref = await page.evaluate(() => { const { doc, selection } = window.testHook.useEditor.getState(); return doc.components[[...selection][0]!]!.ref })
  for (let i = 0; i < 3 && ref !== 'R1'; i++) {
    await press(page, 'n')
    if (await page.evaluate(() => { const { doc, selection } = window.testHook.useEditor.getState(); return doc.components[[...selection][0]!]!.ref === 'R1' })) break
  }
  await press(page, 'Enter')
  await expect(page.getByLabel('Valeur', { exact: true }).first()).toBeFocused()
  await page.keyboard.type('470')
  await press(page, 'Enter', 'ArrowUp', 'ArrowUp')
  await expect(page.locator('.canvas .component[data-ref="R1"] .value')).toHaveText('470 Ω')
  expect(await nets(page)).toEqual(['BT1.+ R1.1', 'BT1.- D1.K', 'D1.A R1.2'])

  // The mouse takes the lead again as soon as it moves.
  await press(page, 'Escape')
  await expect(page.locator('.key-cursor')).toBeVisible()
  await page.mouse.move(700, 400)
  await page.mouse.move(720, 420)
  await expect(page.locator('.key-cursor')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('places a part and a wire on the breadboard without a mouse', async ({ page }) => {
  const problems = await start(page)
  await blank(page)
  await page.keyboard.press('v')
  await page.getByRole('searchbox').focus()
  await page.keyboard.type('breadboard')
  await press(page, 'Enter')
  await expect(page.locator('.board.ghost')).toBeVisible()
  await press(page, 'Enter')
  await expect(page.locator('.canvas .board')).toHaveCount(1)
  await press(page, 'Escape')
  await add(page, 'res 1k')
  await press(page, 'p')
  await expect(page.locator('.hint-bar')).toContainText('R1 · 1')
  await press(page, 'Enter', 'Shift+ArrowRight', 'ArrowUp', 'Enter')
  expect(await page.evaluate(() => Object.keys(window.testHook.useEditor.getState().doc.wiring.wires).length)).toBe(1)
  expect(problems).toEqual([])
})

test('has a dark theme that stays, and never reaches the exports', async ({ page }) => {
  const problems = await start(page)
  const background = () => page.evaluate(() => getComputedStyle(document.querySelector('.canvas')!).backgroundColor)
  const svg = async () => {
    await page.getByRole('button', { name: 'Exporter' }).click()
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Image SVG' }).click()])
    return readFile(await file.path(), 'utf8')
  }
  expect(await background()).toBe('rgb(247, 249, 249)')
  const light = await svg()
  await page.getByRole('button', { name: 'Thème sombre' }).click()
  expect(await background()).toBe('rgb(20, 32, 38)')
  expect(await svg()).toBe(light)
  await page.reload()
  await page.locator('.canvas .component').first().waitFor()
  expect(await background()).toBe('rgb(20, 32, 38)')

  // Back to the choice of the system, which is followed again.
  await page.getByRole('button', { name: 'Thème clair' }).click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(background).toBe('rgb(20, 32, 38)')
  expect(problems).toEqual([])
})

test('goes all the way, from an empty sheet to the files', async ({ page }) => {
  const problems = await start(page)
  await blank(page)
  await page.getByLabel('Nom du schéma').fill('Veilleuse')
  await press(page, 'Enter')
  await press(page, 'ArrowRight')
  await add(page, 'pile')
  await press(page, 'Escape', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowUp')
  await add(page, 'led verte')
  await press(page, 'Escape')
  for (const [from, to] of [[['BT1', '+'], ['D1', 'A']], [['D1', 'K'], ['BT1', '-']]] as const) {
    await aim(page, from[0], from[1])
    await press(page, 'Enter')
    await aim(page, to[0], to[1])
    await press(page, 'Enter')
  }
  // The LED has no resistor: it is reported, then corrected by inserting one in the wire.
  await expect(page.getByRole('button', { name: /1 (alerte|erreur|problème)/ })).toBeVisible()
  await page.getByRole('searchbox').fill('res 470')
  await press(page, 'Enter')
  const middle = await page.evaluate(() => {
    const { useEditor, toScreen, computeNets } = window.testHook
    const { doc, view } = useEditor.getState()
    const net = computeNets(doc).nets.find((n) => n.pins.some((p) => p.pin.id === 'A'))!
    const points = net.wires.flatMap((id) => doc.wires[id]!.points.slice(1).map((b, i) => [doc.wires[id]!.points[i]!, b] as const))
    const [a, b] = points.sort(([a, b], [c, d]) => Math.abs(d.x - c.x) + Math.abs(d.y - c.y) - Math.abs(b.x - a.x) - Math.abs(b.y - a.y))[0]!
    return toScreen(view, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  })
  const sheet = (await page.locator('.canvas').boundingBox())!
  await page.mouse.move(sheet.x + middle.x + 5, sheet.y + middle.y)
  await page.mouse.move(sheet.x + middle.x, sheet.y + middle.y)
  await page.mouse.down()
  await page.mouse.up()
  expect((await nets(page)).map((n) => n.replace(/R1\.[12]/, 'R1'))).toEqual(['BT1.+ R1', 'BT1.- D1.K', 'D1.A R1'])
  await expect(page.getByRole('button', { name: 'Aucune alerte' })).toBeVisible()

  await page.getByRole('button', { name: 'Câblage', exact: true }).click()
  await expect(page.locator('.canvas .part')).toHaveCount(3)
  expect(await page.evaluate(() => window.testHook.sameCircuit(window.testHook.useEditor.getState().doc))).toBe(true)
  await page.getByRole('button', { name: 'Simuler' }).click()
  await expect(page.locator('[data-glow="D1"]')).toBeVisible()

  for (const [format, name] of [['PDF', 'Veilleuse - câblage.pdf'], ['Image PNG', 'Veilleuse - câblage.png'], ['Schéma KiCad', 'Veilleuse.kicad_sch'], ['Fichier .json', 'Veilleuse.json']] as const) {
    await page.getByRole('button', { name: 'Exporter' }).click()
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), page.getByRole('button', { name: format }).click()])
    expect(file.suggestedFilename()).toBe(name)
  }
  await page.waitForTimeout(500)
  await page.reload()
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Veilleuse')
  await expect(page.locator('.canvas .part')).toHaveCount(3) // in the view that was left
  expect(problems).toEqual([])
})
