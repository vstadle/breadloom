import { expect, test, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

/** The other files check what the application does, with motion reduced. This one checks that motion never gets in the way. */
test.use({ motion: true })
test.setTimeout(40_000)

async function open(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  return problems
}
const running = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity).length)
const settled = async (page: Page) => {
  await page.waitForTimeout(150)
  await expect.poll(() => running(page), { timeout: 6000 }).toBe(0)
  await page.waitForTimeout(100)
}
/** Where every item is on screen, and what moves or leaves would have left behind. */
const picture = (page: Page) => page.evaluate(() => {
  const round = (v: number) => Math.round(v)
  const items = [...document.querySelectorAll<SVGElement>('.canvas [data-id]')].map((el) => {
    const b = el.getBoundingClientRect()
    return [el.dataset.id!, round(b.x), round(b.y), round(b.width), round(b.height)].join(' ')
  }).sort()
  const styled = [...document.querySelectorAll<SVGElement>('.canvas [data-id]')].filter((el) => (el.style.transform && el.style.transform !== 'none') || el.style.opacity || el.style.translate || el.dataset.lifted !== undefined).map((el) => el.dataset.id)
  return { items, styled, left: document.querySelectorAll('.canvas .passing > *, .passage').length }
})
/** The same drawing without any motion: what must be on screen in the end. */
async function expectFinal(page: Page) {
  await settled(page)
  await expect.poll(async () => (await picture(page)).styled).toEqual([]) // springs are not animations of the browser
  const moved = await picture(page)
  expect(moved.left).toBe(0)
  // Drawn again from nothing by a change of view with motion off.
  await page.evaluate(() => { document.documentElement.dataset.motion = 'reduced' })
  await page.keyboard.press('v')
  await page.keyboard.press('v')
  await page.waitForTimeout(150)
  const still = await picture(page)
  await page.evaluate(() => { document.documentElement.dataset.motion = 'full' })
  expect(moved.items).toEqual(still.items)
}

const steps = (page: Page) => page.evaluate(() => window.testHook.useEditor.getState().past.length)
/** Where to take hold of a part of the view on screen. */
async function bodyOf(page: Page, ref: string) {
  const box = (await page.locator(`.canvas :is(.component, .part)[data-ref="${ref}"]`).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 3 }
}
/** Drags from a point by some pixels, one after the other. */
async function drag(page: Page, from: { x: number; y: number }, ...by: readonly (readonly [number, number])[]) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (const [x, y] of by) await page.mouse.move(from.x + x, from.y + y, { steps: 4 })
  await page.mouse.up()
}

test('lets a hurried user interrupt everything, and ends exactly in place', async ({ page }) => {
  const problems = await open(page)
  // During the opening, then from one view to the other without waiting.
  for (let i = 0; i < 5; i++) await page.keyboard.press('v', { delay: 30 })
  await expect(page.locator('.canvas.wiring')).toBeVisible()
  await expectFinal(page)

  const led = page.locator('.canvas .part[data-ref="D1"]')
  const box = (await led.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3)
  for (let i = 0; i < 5; i++) await page.keyboard.press('r', { delay: 20 })
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight', { delay: 20 })
  await page.keyboard.press('Control+d')
  await page.keyboard.press('Delete')
  for (let i = 0; i < 14; i++) await page.keyboard.press('Control+z', { delay: 15 })
  await expectFinal(page)
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+y', { delay: 15 })
  await page.keyboard.press('f')
  await page.mouse.wheel(0, -300)
  await page.keyboard.press('Control+z')
  await expectFinal(page)
  expect(problems).toEqual([])
})

for (const view of ['schematic', 'wiring'] as const) {
  test(`puts down what was dragged: ${view}`, async ({ page }) => {
    const problems = await open(page)
    if (view === 'wiring') await page.keyboard.press('v')
    await settled(page)
    await drag(page, await bodyOf(page, 'D1'), [60, 90])
    expect(await steps(page)).toBe(1)
    await expectFinal(page)
    // Brought back to where it was: nothing has changed, and it is put down all the same.
    await drag(page, await bodyOf(page, 'D1'), [60, 0], [0, 0])
    expect(await steps(page)).toBe(1)
    await expectFinal(page)
    expect(problems).toEqual([])
  })
}

test('takes many parts again while they still glide', async ({ page }) => {
  const problems = await open(page)
  await settled(page)
  const at = await bodyOf(page, 'D1')
  await page.keyboard.press('Control+a')
  expect(await page.evaluate(() => { const { selection, doc } = window.testHook.useEditor.getState(); return [...selection].filter((id) => doc.components[id]).length })).toBeGreaterThan(12)
  await page.keyboard.press('Shift+ArrowRight')
  await drag(page, at, [40, 40])
  expect(await steps(page)).toBe(2)
  await page.keyboard.press('Escape') // a chosen wire is thicker, which counts in its size in Firefox
  await expectFinal(page)
  expect(problems).toEqual([])
})

test('does not open again a schematic that goes on under another name', async ({ page }) => {
  await open(page)
  await settled(page)
  const styled = await page.evaluate(() => new Promise<number>((done) => { // see continueAs in the store
    const { useEditor } = window.testHook
    useEditor.setState(({ doc }) => ({ doc: { ...doc, id: 'd_other', name: 'Copie' } }))
    requestAnimationFrame(() => requestAnimationFrame(() => done([...document.querySelectorAll<SVGElement>('.canvas [data-id]')].filter((el) => el.style.opacity || el.style.transform).length)))
  }))
  expect(styled).toBe(0)
})

test('keeps the wires on the parts that move or turn', async ({ page }) => {
  await open(page)
  await settled(page)
  const at = await bodyOf(page, 'D1')
  await drag(page, at, [60, 90])
  await expectFinal(page)
  /** Largest distance on screen, frame after frame, between a pin of D1 and the end of the wire that holds it. */
  const apart = (key: string) => page.evaluate((key) => new Promise<number>((done) => {
    const { useEditor, pinsOf } = window.testHook
    window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: key === 'z' }))
    const { doc, view } = useEditor.getState()
    const led = Object.values(doc.components).find((c) => c.ref === 'D1')!, pins = pinsOf(doc, led).map((p) => p.pos)
    const itemOf = (id: string) => document.querySelector<SVGElement>(`.canvas [data-id="${id}"]`)!
    const until = performance.now() + 900
    let worst = 0
    const look = () => {
      const turn = new DOMMatrix(getComputedStyle(itemOf(led.id)).transform)
      for (const w of Object.values(doc.wires)) for (const end of [0, -1]) {
        const p = w.points.at(end)!
        if (!pins.some((q) => q.x === p.x && q.y === p.y)) continue
        const drawn = itemOf(w.id).getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number), [x, y] = end ? drawn.slice(-2) : drawn
        const pin = turn.transformPoint(new DOMPoint(p.x * 10, p.y * 10))
        worst = Math.max(worst, Math.hypot(pin.x - x!, pin.y - y!) * view.zoom)
      }
      if (performance.now() < until) requestAnimationFrame(look)
      else done(worst)
    }
    requestAnimationFrame(look)
  }), key)
  expect(await apart('z')).toBeLessThan(0.5) // the wire that had been stretched gets shorter with it
  await page.mouse.click(at.x, at.y)
  for (let i = 0; i < 4; i++) expect(await apart('r')).toBeLessThan(0.5)
})

test('leaves no shadow under a part put down just before the view changes', async ({ page }) => {
  await open(page)
  await settled(page)
  await page.getByRole('complementary', { name: 'Composants' }).getByRole('button', { name: 'LED', exact: true }).first().click()
  const sheet = (await page.locator('.canvas').boundingBox())!
  await page.mouse.move(sheet.x + 60, sheet.y + 60, { steps: 3 })
  await page.mouse.down()
  await Promise.all([page.mouse.up(), page.keyboard.press('v')])
  expect(await steps(page)).toBe(1)
  await expect(page.locator('.canvas.wiring')).toBeVisible()
  await page.waitForTimeout(200)
  await expect(page.locator('[data-lifted]')).toHaveCount(0)
})

test('shows the current in the view on screen', async ({ page }) => {
  const problems = await open(page)
  await page.keyboard.press('s')
  await page.getByRole('complementary', { name: 'Simulation' }).locator('.fix').first().click()
  /** Whether something is drawn on the canvas of the charges, in front. */
  const flowing = () => page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.stage.front .charges-canvas')
    if (!canvas?.width) return false
    const { width, height } = canvas, copy = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })! // or the browser complains
    copy.drawImage(canvas, 0, 0)
    return copy.getImageData(0, 0, width, height).data.some((v) => v > 0)
  })
  await expect.poll(flowing).toBe(true)
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('v')
    await settled(page)
    await expect.poll(flowing).toBe(true)
    await expect(page.locator('.charges-canvas')).toHaveCount(1)
  }
  await page.keyboard.press('s')
  await expect(page.locator('.charges-canvas')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('acts at once while things are still moving', async ({ page }) => {
  const problems = await open(page)
  await page.keyboard.press('v')
  await page.keyboard.press('s') // the passage is under way
  const simulation = page.getByRole('complementary', { name: 'Simulation' })
  await simulation.locator('.fix').first().click()
  const lit = () => page.evaluate(() => { const { useEditor, simulate } = window.testHook; const { doc, pressed } = useEditor.getState(); return Math.max(...[...simulate(doc, pressed).lights.values()].flatMap((l) => Object.values(l))) })
  expect(await lit()).toBeGreaterThan(0)
  await expect(page.locator('.canvas.wiring .glow')).toHaveCount(1)

  // A menu that is closed while it opens, a dialog that is left while it comes.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Exporter' }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('#export-menu')).toBeHidden()
  await page.keyboard.press('?')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('s')
  await expect(page.locator('.glow')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('can be turned off, for good', async ({ page }) => {
  const problems = await open(page)
  await page.keyboard.press('?')
  const choice = page.getByRole('switch', { name: 'Animations' })
  await expect(choice).toBeChecked()
  await choice.click()
  await expect(choice).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('v')
  expect(await page.evaluate(() => document.querySelectorAll('.passage, .canvas .passing > *').length)).toBe(0)
  await page.reload()
  await page.locator('.canvas .part, .canvas .component').first().waitFor()
  expect(await page.evaluate(() => document.documentElement.dataset.motion)).toBe('reduced')
  expect(problems).toEqual([])
})

test('keeps the choice that was made, whatever the system says later', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'the installed Firefox doesn’t pass on the setting of the system')
  const motion = () => page.evaluate(() => document.documentElement.dataset.motion)
  await open(page)
  await page.keyboard.press('?')
  await page.getByRole('switch', { name: 'Animations' }).click()
  await page.emulateMedia({ reducedMotion: 'reduce' }) // the system comes to agree with the choice, then changes back
  await page.reload()
  await page.locator('.canvas .component').first().waitFor()
  expect(await motion()).toBe('reduced')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.waitForTimeout(100)
  expect(await motion()).toBe('reduced')
  // Without a choice, it follows the system.
  await page.evaluate(() => localStorage.removeItem('motion'))
  await page.reload()
  await page.locator('.canvas .component').first().waitFor()
  expect(await motion()).toBe('full')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(motion).toBe('reduced')
})
