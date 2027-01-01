import type { Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { TestHook } from '../src/testHook.ts'
import { expect, type Page } from './test.ts'

declare global {
  interface Window { testHook: TestHook }
}

export type View = 'schematic' | 'wiring'
/** A point, on screen or on the sheet. */
export interface Spot { readonly x: number; readonly y: number }

// ---------------------------------------------------------------------------------------------------------- opening

/** Waits for the schematic. The first time, everything is loaded from nothing. */
export const ready = (page: Page) => page.locator('.canvas .component').first().waitFor({ timeout: 15_000 })
export async function newSheet(page: Page) {
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: 'Nouveau schéma' }).first().click() // then those that were saved under this name
  await expect(page.locator('.canvas .component')).toHaveCount(0)
}
export async function showWiring(page: Page) {
  await page.getByRole('button', { name: 'Câblage', exact: true }).click()
  await expect(page.locator('.canvas.wiring')).toBeVisible()
}
/** Waits for the application, whatever it opens: the sheet of a first visit is empty. */
export async function started(page: Page) {
  await page.locator('.canvas .component, .canvas .part, .empty-sheet').first().waitFor({ timeout: 15_000 })
  await page.waitForFunction(() => 'testHook' in window)
}
/** Opens the application on a circuit, the sensor node, or on an empty sheet beside it. */
export async function open(page: Page, { empty = false, view = 'schematic' }: { empty?: boolean; view?: View } = {}) {
  await page.goto('/')
  await started(page)
  if (await page.locator('.empty-sheet').count()) await page.evaluate(() => window.testHook.openNode())
  await ready(page)
  if (empty) await newSheet(page)
  if (view === 'wiring') await showWiring(page)
}
export const openFile = (page: Page, name: string, data: string | Buffer) =>
  page.getByLabel('Fichier de schéma').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(data) })
export async function rename(page: Page, to: string) {
  await page.getByLabel('Nom du schéma').fill(to)
  await page.getByLabel('Nom du schéma').press('Enter')
}

// ------------------------------------------------------------------------------------------------ the state of the editor

export const docOf = (page: Page) => page.evaluate(() => window.testHook.useEditor.getState().doc)
/** Number of changes that can be undone. */
export const stepsOf = (page: Page) => page.evaluate(() => window.testHook.useEditor.getState().past.length)
export const setState = (page: Page, state: Record<string, unknown>) => page.evaluate((s) => window.testHook.useEditor.setState(s), state)
/** Selects parts by their references, without the mouse. */
export const select = (page: Page, ...refs: string[]) => page.evaluate((refs) => {
  const { useEditor } = window.testHook
  const { components } = useEditor.getState().doc
  useEditor.setState({ selection: new Set(Object.values(components).filter((c) => refs.includes(c.ref)).map((c) => c.id)) })
}, refs)
/** Pins joined on the schematic, as "D1.K R1.2". The symbols of the supplies and grounds, like "#PWR1", only when asked for. */
export const nets = (page: Page, symbols = false) => page.evaluate((symbols) => {
  const { useEditor, computeNets } = window.testHook
  const { doc } = useEditor.getState()
  return computeNets(doc).nets.map((n) => n.pins.map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).filter((t) => symbols || !t.startsWith('#')).sort().join(' '))
    .filter((t) => t.includes(' ')).sort()
}, symbols)

/** Waits until the browser holds the schematic on screen as it is now, and would open it at the next visit. */
export const saved = (page: Page) => expect.poll(() => page.evaluate(() => new Promise<boolean>((done, fail) => {
  const asked = indexedDB.open('shema-electric')
  asked.onerror = () => fail(asked.error)
  // Read back from a file or the storage, a schematic has the same content, but not always in the same order.
  const text = (v: unknown) => JSON.stringify(v, (_, part: unknown) => (part && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part))
  asked.onsuccess = () => {
    const { doc } = window.testHook.useEditor.getState()
    const read = asked.result.transaction(['docs', 'settings'])
    const stored = read.objectStore('docs').get(doc.id), current = read.objectStore('settings').get('current')
    read.oncomplete = () => {
      asked.result.close()
      done(current.result === doc.id && text(stored.result?.doc) === text(doc))
    }
  }
})), { message: 'the schematic on screen is stored' }).toBe(true)

// ----------------------------------------------------------------------------------------------------- places and gestures

/** Position on screen of a point of the sheet. */
export const screen = (page: Page, x: number, y: number): Promise<Spot> => page.evaluate(([x, y]) => {
  const { useEditor, toScreen } = window.testHook
  const p = toScreen(useEditor.getState().view, { x, y })
  const box = document.querySelector('.canvas')!.getBoundingClientRect()
  return { x: p.x + box.left, y: p.y + box.top }
}, [x, y] as const)
/** Place on the sheet of a pin of the schematic, or of a leg on the wiring sheet: whichever is shown. */
export const pinOf = (page: Page, ref: string, pin: string): Promise<Spot> => page.evaluate(([ref, pin]) => {
  const { useEditor, pinsOf, legsOf } = window.testHook
  const { doc, sheet } = useEditor.getState()
  const c = Object.values(doc.components).find((c) => c.ref === ref)!
  return sheet === 'wiring' ? legsOf(doc, c, doc.wiring.parts[c.id]!).find((l) => l.pin === pin)!.pos : pinsOf(doc, c).find((p) => p.def.id === pin)!.pos
}, [ref, pin] as const)
/** Position on screen of a pin or a leg. */
export async function pinAt(page: Page, ref: string, pin: string): Promise<Spot> {
  const { x, y } = await pinOf(page, ref, pin)
  return screen(page, x, y)
}
/** Middle of what is drawn, on screen. */
export async function middleOf(what: Locator): Promise<Spot> {
  const b = (await what.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
/** Presses on the first point and goes to the others, without letting go. The pointer is seen `steps` times on the way to each one. */
export async function lift(page: Page, [from, ...to]: readonly [Spot, ...Spot[]], steps = 8) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (const p of to) await page.mouse.move(p.x, p.y, { steps })
}
export async function drag(page: Page, path: readonly [Spot, ...Spot[]], steps = 8) {
  await lift(page, path, steps)
  await page.mouse.up()
}
/** Draws a wire by dragging from a pin to another, both given as ['R1', '2'], in the view that is shown. */
export async function wire(page: Page, from: readonly [string, string], to: readonly [string, string]) {
  await drag(page, [await pinAt(page, ...from), await pinAt(page, ...to)])
}
/** Presses and lets go where the pointer is: unlike mouse.click, it doesn't move there first. */
export async function clickHere(page: Page) {
  await page.mouse.down()
  await page.mouse.up()
}

/** Adds a part from the search box, opened by a double-click on a point of the screen. The part stays selected. */
export async function quickAdd(page: Page, at: Spot, text: string) {
  await page.mouse.dblclick(at.x, at.y)
  await page.getByRole('combobox', { name: 'Ajouter un composant' }).fill(text)
  await page.keyboard.press('Enter')
}
/** The same, then selects nothing. */
export async function add(page: Page, at: Spot, text: string) {
  await quickAdd(page, at, text)
  await page.keyboard.press('Escape')
}

// ------------------------------------------------------------------------------------------------------ files and layers

/** The file that a button gives. */
export async function download(page: Page, button: Locator) {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }), button.click()])
  return { name: file.suggestedFilename(), data: await readFile(await file.path()) }
}
export async function exportAs(page: Page, format: 'PDF' | 'Image PNG' | 'Image SVG' | 'Schéma KiCad' | 'Fichier .json') {
  await page.getByRole('button', { name: 'Exporter' }).click()
  return download(page, page.getByRole('button', { name: format }))
}

export const layerPanel = (page: Page) => page.getByRole('region', { name: 'Calques' })
/** A row of the layers: the layer itself, or what it holds. */
export const layerRow = (page: Page, name: string | RegExp) => layerPanel(page).getByRole('button', typeof name === 'string' ? { name, exact: true } : { name })
/** References of the parts drawn on the wiring sheet, all of them or the faint ones. */
export const drawnParts = (page: Page, faint = false) =>
  page.locator(`.canvas ${faint ? '.faint ' : ''}.part`).evaluateAll((parts) => parts.map((p) => p.getAttribute('data-ref')!).sort())
