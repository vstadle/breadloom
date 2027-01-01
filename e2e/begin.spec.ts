import { expect, test, type Page } from './test.ts'
import { docOf, newSheet, open, ready, saved, select, showWiring } from './tools.ts'

const guide = (page: Page) => page.getByRole('region', { name: 'Ta feuille est vide' })
const search = (page: Page) => page.getByRole('combobox', { name: 'Ajouter un composant' })

test('shows how to begin on an empty sheet, and leaves as soon as it is used', async ({ page }) => {
  await open(page)
  await expect(guide(page)).toHaveCount(0)
  await newSheet(page)
  await expect(guide(page)).toBeVisible()
  await expect(page.locator('.hint-bar')).toContainText('tous les raccourcis') // and not the same words again

  // The pointer goes through the words.
  const words = (await guide(page).getByRole('heading').boundingBox())!
  await page.mouse.dblclick(words.x + words.width / 2, words.y + words.height / 2)
  await expect(search(page)).toBeFocused()
  await expect(guide(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await guide(page).getByRole('button', { name: 'Ajouter un composant' }).click()
  await search(page).fill('res 220')
  await page.keyboard.press('Enter')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await expect(guide(page)).toHaveCount(0)

  await select(page, 'R1')
  await page.keyboard.press('Delete')
  await expect(guide(page)).toBeVisible()
  // The breadboard that came with the part stays in the other view, which can still be exported.
  await page.getByRole('button', { name: 'Exporter' }).click()
  await expect(page.locator('#export-menu')).toContainText('Cette vue est vide.')
  await page.keyboard.press('Escape')
  await showWiring(page)
  await expect(guide(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Exporter' }).click()
  await expect(page.locator('#export-menu').getByRole('button', { name: /^PDF/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Schéma', exact: true }).click()
  await expect(guide(page)).toBeVisible()
  await page.keyboard.press('ArrowRight') // the cursor of the keyboard takes its place
  await expect(guide(page)).toHaveCount(0)
})

test('leads to a breadboard in the wiring view, where a part dragged over the words is put down', async ({ page }) => {
  await open(page, { empty: true, view: 'wiring' })
  await expect(guide(page)).toContainText('breadboard')
  const words = (await guide(page).getByRole('button', { name: 'Voir un exemple' }).boundingBox())!
  await page.getByRole('button', { name: 'Breadboard', exact: true }).hover()
  await page.mouse.down()
  await page.mouse.move(words.x + 10, words.y + 10, { steps: 6 })
  await expect(guide(page)).toHaveCount(0)
  await page.mouse.up()
  expect(Object.keys((await docOf(page)).wiring.boards)).toHaveLength(1)
  await expect(page.locator('.hint-bar')).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(guide(page)).toBeVisible()
})

test('opens the example from an empty sheet, and keeps the sheet', async ({ page }) => {
  await open(page, { empty: true })
  await saved(page)
  await guide(page).getByRole('button', { name: 'Voir un exemple' }).click()
  await ready(page)
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Nœud Plant-GPT')
  await expect(guide(page)).toHaveCount(0)
  await saved(page)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await expect(page.locator('#doc-menu').getByRole('button', { name: /^Nouveau schéma .*\d/ })).toBeVisible()
})

// In the small window the search box opens under the pointer, in the large one beside it.
for (const [width, height] of [[900, 600], [1440, 900]] as const) test(`takes a double click on a button for one, in a window of ${width} by ${height}`, async ({ page }) => {
  await page.setViewportSize({ width, height })
  await open(page, { empty: true })
  const twice = async (name: string) => {
    const at = (await guide(page).getByRole('button', { name }).boundingBox())!
    await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2, { delay: 40 })
  }
  await twice('Ajouter un composant')
  await expect(search(page)).toBeFocused()
  expect(Object.keys((await docOf(page)).components)).toEqual([])
  await page.keyboard.type('res 1k')
  await page.getByRole('option', { name: /Résistance/ }).first().click() // a click of its own counts
  await expect(page.locator('.canvas .component')).toHaveCount(1)

  await newSheet(page)
  await twice('Voir un exemple')
  await ready(page)
  await page.waitForTimeout(400) // the box would be there
  await expect(search(page)).toHaveCount(0)
  await saved(page)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await expect(page.locator('#doc-menu .docs').getByText('Nœud Plant-GPT')).toHaveCount(2) // with the one of the first visit
})

test('can be used without the mouse', async ({ page }) => {
  await open(page, { empty: true })
  await page.getByRole('button', { name: 'Nouveau module' }).focus()
  await page.keyboard.press('Tab')
  await expect(guide(page).getByRole('button', { name: 'Ajouter un composant' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(guide(page).getByRole('button', { name: 'Voir un exemple' })).toBeFocused()
  await page.keyboard.press('Enter')
  await ready(page)
  await expect(page.locator('.canvas').first()).toBeFocused()
})

test('says nothing of an empty sheet while the last schematic is being read', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { guides: 0 })
    new MutationObserver(() => { if (document.querySelector('.empty-sheet')) (window as unknown as { guides: number }).guides++ }).observe(document, { childList: true, subtree: true })
  })
  await open(page)
  await page.reload()
  await ready(page)
  expect(await page.evaluate(() => (window as unknown as { guides: number }).guides)).toBe(0)
})

test('tells of the library beside the search field, until something is searched', async ({ page }) => {
  await open(page)
  const note = page.getByText('2 300 composants')
  await expect(note).toBeInViewport({ ratio: 1 })
  await page.getByRole('searchbox').fill('relais')
  await expect(note).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /^Bibliothèque \(\d+\)/ })).toBeVisible()

  // Words that are cut say nothing.
  const room = await page.evaluate(() => {
    const field = document.querySelector<HTMLInputElement>('.search input')!, pen = document.createElement('canvas').getContext('2d')!
    pen.font = getComputedStyle(field).font
    return field.clientWidth - pen.measureText(field.placeholder).width
  })
  expect(room).toBeGreaterThan(8)
})

test('has nothing to click that is smaller than 24 pixels in the right column', async ({ page }) => {
  await open(page)
  const small = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.side :is(button, summary, select, input)')].filter((el) => el.checkVisibility({ contentVisibilityAuto: true })).flatMap((el) => {
    const { width, height } = el.getBoundingClientRect()
    return Math.min(width, height) < 23.9 && el.getAttribute('type') !== 'range' ? [`${el.className} ${el.textContent} ${width}×${height}`] : []
  }))
  for (const layer of ['Humidité du sol', 'LED', 'Sans calque']) await page.getByRole('button', { name: `Déplier ${layer}`, exact: true }).click()
  expect(await small()).toEqual([])
  await showWiring(page)
  await page.getByRole('button', { name: 'Simuler' }).click()
  await expect(page.getByRole('heading', { name: 'Simulation' })).toBeVisible()
  expect(await small()).toEqual([])
  await page.evaluate(() => {
    const { useEditor } = window.testHook
    useEditor.setState({ selection: new Set([Object.keys(useEditor.getState().doc.wiring.wires)[0]!]) })
  })
  await expect(page.locator('.net-pins button').first()).toBeVisible()
  expect(await small()).toEqual([])
})
