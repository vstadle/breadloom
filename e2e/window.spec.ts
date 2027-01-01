import { expect, test, type Page } from './test.ts'
import { open, rename, saved, select, setState, showWiring } from './tools.ts'

/** Buttons of the top bar that are not entirely in the window, and the names of all of them. */
const bar = (page: Page) => page.evaluate(() => {
  const buttons = [...document.querySelectorAll<HTMLElement>('.top-bar > button, .sheets > button')]
  const nameOf = (b: HTMLElement) => b.getAttribute('aria-label') ?? b.textContent
  const outside = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return r.left < 0 || r.right > innerWidth || r.width < 24
  }
  return { names: buttons.map(nameOf), outside: buttons.filter(outside).map(nameOf), name: document.querySelector('.doc-name')!.getBoundingClientRect().width }
})
const viewOf = (page: Page) => page.evaluate(() => window.testHook.useEditor.getState().view)
/** A circuit that the next visit opens. */
const stored = async (page: Page) => { await open(page); await saved(page) }
const message = (page: Page) => page.getByRole('heading', { name: 'BreadLoom a besoin d’un plus grand écran' })

test('keeps what can be done with a part in sight, however long its list of pins', async ({ page }) => {
  await open(page)
  const actions = page.locator('.actions button')
  for (const height of [900, 720]) {
    await page.setViewportSize({ width: 1440, height })
    for (const ref of ['R1', 'U3', 'RPI1']) {
      await select(page, ref)
      await expect(actions).toHaveCount(4)
      for (const button of await actions.all()) await expect(button).toBeInViewport({ ratio: 1 })
    }
  }

  // They don't hide what is above them from the keyboard.
  await page.getByRole('button', { name: 'Tourner' }).focus()
  await page.keyboard.press('Shift+Tab')
  const covered = await page.evaluate(() => {
    const field = document.activeElement!.getBoundingClientRect(), under = document.querySelector('.actions')!.getBoundingClientRect()
    return document.activeElement!.closest('.inspector') !== null && field.bottom > under.top
  })
  expect(covered).toBe(false)

  // In a very low window, they would leave no room for the rest: they follow it.
  await page.setViewportSize({ width: 1440, height: 560 })
  await expect(page.getByRole('button', { name: 'Supprimer', exact: true })).not.toBeInViewport()
  await page.getByRole('button', { name: 'Supprimer', exact: true }).click() // scrolled to
  await expect(page.locator('.component', { hasText: 'RPI1' })).toHaveCount(0)
})

test('never pushes a button of the top bar out of the window', async ({ page }) => {
  await open(page)
  await rename(page, 'Serre automatique du jardin, avec deux pompes et un écran')
  const { names } = await bar(page)
  expect(names).toEqual(expect.arrayContaining(['Schéma', 'Câblage', 'Simuler', 'Aucune alerte', 'Exporter', 'Aide']))
  for (const width of [1440, 1344, 1240, 1239, 1100, 1000, 999, 900, 899, 800, 799, 680]) {
    await page.setViewportSize({ width, height: 800 })
    const now = await bar(page)
    expect(now.outside, `outside at ${width}`).toEqual([])
    expect(now.names, `names at ${width}`).toEqual(names)
    expect(now.name, `name of the schematic at ${width}`).toBeGreaterThanOrEqual(64)
  }

  // At the smallest, each one still does its work.
  await page.getByRole('button', { name: 'Câblage', exact: true }).click()
  await expect(page.locator('.canvas.wiring')).toBeVisible()
  await page.getByRole('button', { name: 'Simuler' }).click()
  await expect(page.getByRole('button', { name: 'Arrêter' })).toBeVisible()
  await page.getByRole('button', { name: 'Exporter' }).click()
  await expect(page.locator('#export-menu')).toBeInViewport({ ratio: 1 })
})

test('says that the window is too small, and gives everything back with more room', async ({ page }) => {
  await open(page)
  await showWiring(page)
  await select(page, 'R1')
  await setState(page, { view: { zoom: 0.8, x: 120, y: 90 } })
  const before = await page.evaluate(() => JSON.stringify(window.testHook.useEditor.getState().doc))

  await page.setViewportSize({ width: 500, height: 800 })
  await expect(message(page)).toBeVisible()
  const reached = await page.evaluate(() => [[20, 20], [300, 24], [120, 400], [250, 780]].filter(([x, y]) => !document.elementFromPoint(x!, y!)?.closest('.too-small')))
  expect(reached, 'places where the application can still be clicked').toEqual([])
  for (const key of ['Escape', 'Delete', 'r', 's', 'v', 'Control+d', 'Control+a']) await page.keyboard.press(key)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(message(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Résistance' })).toBeVisible() // still selected
  await expect(page.locator('.canvas.wiring')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Simuler' })).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(window.testHook.useEditor.getState().doc))).toBe(before)
  expect(await viewOf(page)).toEqual({ zoom: 0.8, x: 120, y: 90 })
})

test('opens in a small window, then shows the whole circuit in a larger one', async ({ page }) => {
  await stored(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(message(page)).toBeVisible({ timeout: 15_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(message(page)).toHaveCount(0)
  for (const ref of ['U4', 'RPI1', 'D1']) await expect(page.locator('.canvas .component', { hasText: ref }).first()).toBeInViewport({ ratio: 1 })
  expect((await viewOf(page)).zoom).toBeGreaterThan(0.7)
})

test('follows a window that is enlarged little by little, until the sheet is used', async ({ page }) => {
  await stored(page)
  await page.setViewportSize({ width: 500, height: 900 })
  await page.reload()
  await expect(message(page)).toBeVisible({ timeout: 15_000 })
  for (const width of [670, 690, 800, 1000, 1250, 1440]) await page.setViewportSize({ width, height: 900 })
  await expect.poll(async () => (await viewOf(page)).zoom).toBeGreaterThan(0.7)

  await page.locator('.canvas').first().click({ position: { x: 20, y: 20 } })
  const before = await viewOf(page)
  await page.setViewportSize({ width: 1000, height: 700 })
  await expect.poll(() => page.evaluate(() => window.testHook.useEditor.getState().size.width)).toBeLessThan(600)
  expect(await viewOf(page)).toEqual(before)
})

test('covers an open dialog, and gives back the text and the keyboard', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Nouveau module' }).click()
  const pins = page.getByLabel('Broches')
  await page.getByLabel('Nom', { exact: true }).fill('SHT31')
  await pins.fill('VCC, GND')

  await page.setViewportSize({ width: 360, height: 225 }) // as enlarged 4 times, on a laptop
  await expect(message(page)).toBeVisible()
  const top = await page.evaluate(() => {
    const over = document.elementFromPoint(innerWidth / 2, innerHeight / 2)!.closest('dialog')!
    return { message: over.matches('.too-small'), image: over.querySelector('img')!.getBoundingClientRect().top }
  })
  expect(top.message).toBe(true)
  expect(top.image).toBeGreaterThanOrEqual(0) // nothing is cut off at the top
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.type('x')
  await expect(message(page)).toBeVisible()

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(message(page)).toHaveCount(0)
  await expect(page.getByLabel('Nom', { exact: true })).toHaveValue('SHT31')
  await expect(pins).toHaveValue('VCC, GND')
  await expect(pins).toBeFocused()
})

test('leaves nothing blocked when the question before a deletion is covered', async ({ page }) => {
  await open(page)
  await rename(page, 'Serre') // the example is only stored once it is changed
  await saved(page)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: 'Supprimer Serre' }).click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await page.setViewportSize({ width: 500, height: 800 })
  await expect(message(page)).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Simuler' }).click()
  await expect(page.getByRole('button', { name: 'Arrêter' })).toBeVisible()
})

test.describe('with the animations', () => {
  test.use({ motion: true })
  test('never lets the list of pins show through the buttons over it', async ({ page }) => {
    await open(page)
    await select(page, 'RPI1')
    const moving = await page.evaluate(() => {
      const bar = document.querySelector('.actions')!
      return { bar: bar.getAnimations().length, buttons: bar.getAnimations({ subtree: true }).length }
    })
    expect(moving.bar).toBe(0)
    expect(moving.buttons).toBeGreaterThan(0)
  })
})
