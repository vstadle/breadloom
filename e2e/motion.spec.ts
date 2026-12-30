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
  const styled = [...document.querySelectorAll<SVGElement>('.canvas [data-id]')].filter((el) => (el.style.transform && el.style.transform !== 'none') || el.style.opacity || el.style.translate).map((el) => el.dataset.id)
  return { items, styled, left: document.querySelectorAll('.canvas .passing > *, .passage').length }
})
/** The same drawing without any motion: what must be on screen in the end. */
async function expectFinal(page: Page) {
  await settled(page)
  const moved = await picture(page)
  expect(moved.styled).toEqual([])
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
