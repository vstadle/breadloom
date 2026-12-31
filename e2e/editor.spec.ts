import { expect, test } from './test.ts'
import { drag, newSheet, nets, open, pinOf, quickAdd, rename, saved, screen, wire } from './tools.ts'

test('draws a LED circuit from an empty sheet, then undoes, reloads and finds it again', async ({ page }) => {
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, -10, 0), 'res 220')
  await expect(page.locator('.canvas')).toContainText('220 Ω')
  // Releasing a wire in the empty space asks what to connect.
  const from = await pinOf(page, 'R1', '2')
  await drag(page, [await screen(page, from.x, from.y), await screen(page, 6, 0)])
  await page.getByRole('combobox', { name: 'Relier ce fil à' }).fill('led verte')
  await page.keyboard.press('Enter')
  const cathode = await pinOf(page, 'D1', 'K')
  await drag(page, [await screen(page, cathode.x, cathode.y), await screen(page, 20, 10)])
  await page.keyboard.press('Enter') // ground is the first suggestion
  const start = await pinOf(page, 'R1', '1')
  await drag(page, [await screen(page, start.x, start.y), await screen(page, -20, -8)])
  await page.getByRole('combobox').fill('3v3')
  await page.keyboard.press('Enter')
  const expected = ['#PWR1.1 D1.K', '#PWR2.1 R1.1', 'D1.A R1.2']
  expect(await nets(page, true)).toEqual(expected)

  await page.locator('.canvas').press('Control+z')
  expect(await nets(page, true)).toEqual(['#PWR1.1 D1.K', 'D1.A R1.2'])
  await page.keyboard.press('Control+y')
  expect(await nets(page, true)).toEqual(expected)

  await saved(page)
  await page.reload()
  await expect(page.locator('.canvas .component')).toHaveCount(4)
  expect(await nets(page, true)).toEqual(expected)
})

test('inserts a part dragged from the palette into a wire, and keeps it wired when it moves', async ({ page }) => {
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, -20, 0), 'res 1k')
  await quickAdd(page, await screen(page, 20, 0), 'res 1k')
  await wire(page, ['R1', '2'], ['R2', '1'])
  expect(await nets(page, true)).toEqual(['R1.2 R2.1'])
  const tile = (await page.getByRole('button', { name: 'LED', exact: true }).boundingBox())!
  await drag(page, [{ x: tile.x + 20, y: tile.y + 20 }, await screen(page, 0.3, 0.6)])
  expect(await nets(page, true)).toEqual(['D1.A R1.2', 'D1.K R2.1'])
  await drag(page, [await screen(page, 0, 0), await screen(page, 2, 12)])
  expect(await nets(page, true)).toEqual(['D1.A R1.2', 'D1.K R2.1'])
  await page.keyboard.press('r')
  expect(await nets(page, true)).toEqual(['D1.A R1.2', 'D1.K R2.1'])
  await page.keyboard.press('Delete')
  expect(await nets(page, true)).toEqual([])
})

test('changes a value by clicking on it and explains what it refuses', async ({ page }) => {
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, 0, 0), 'res')
  await page.locator('.canvas [data-field=value]').click()
  const input = page.getByRole('textbox', { name: 'Valeur', exact: true })
  await input.fill('beaucoup')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('4k7')
  await input.fill('4k7')
  await page.keyboard.press('Enter')
  await expect(page.locator('.canvas [data-field=value]')).toHaveText('4,7 kΩ')
})

test('connects two pins by giving them the same name', async ({ page }) => {
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, -20, 0), 'res 1k')
  await quickAdd(page, await screen(page, 20, 10), 'res 1k')
  for (const [ref, id] of [['R1', '2'], ['R2', '1']] as const) {
    const p = await pinOf(page, ref, id)
    const at = await screen(page, p.x, p.y)
    await page.mouse.move(at.x, at.y)
    await page.keyboard.press('l')
    await page.getByRole('combobox', { name: 'Nom du fil' }).or(page.getByRole('textbox', { name: 'Nom du fil' })).fill('SIG')
    await page.keyboard.press('Enter')
  }
  expect(await nets(page, true)).toEqual(['R1.2 R2.1'])
})

test('draws a wire click by click, then slides one of its segments', async ({ page }) => {
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, -20, 0), 'res 1k')
  await quickAdd(page, await screen(page, 20, 0), 'res 1k')
  const clicks = [await pinOf(page, 'R1', '2'), { x: -10, y: -10 }, { x: 10, y: -10 }, await pinOf(page, 'R2', '1')]
  for (const c of clicks) {
    const p = await screen(page, c.x, c.y)
    await page.mouse.move(p.x, p.y, { steps: 2 })
    await page.mouse.click(p.x, p.y)
  }
  expect(await nets(page, true)).toEqual(['R1.2 R2.1'])
  await drag(page, [await screen(page, 0, -10), await screen(page, 0, -14)])
  expect(await nets(page, true)).toEqual(['R1.2 R2.1'])
  const top = await page.evaluate(() => Math.min(...Object.values(window.testHook.useEditor.getState().doc.wires).flatMap((w) => w.points.map((p) => p.y))))
  expect(top).toBe(-14)
})

test('copies, pastes and opens another schematic without losing the first', async ({ page }) => {
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, 0, 0), 'res 1k')
  await page.keyboard.press('Control+c')
  const p = await screen(page, 0, 12)
  await page.mouse.move(p.x, p.y)
  await page.keyboard.press('Control+v')
  await expect(page.locator('.canvas .component')).toHaveCount(2)
  await rename(page, 'Mon essai')
  await newSheet(page)
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: /^Mon essai/ }).click()
  await expect(page.locator('.canvas .component')).toHaveCount(2)
})

test('deletes a schematic, and brings it back', async ({ page }) => {
  await open(page, { empty: true }) // next to the example, which is saved too
  const name = page.getByLabel('Nom du schéma')
  const menu = page.locator('#doc-menu')
  const row = (text: string) => menu.getByRole('button', { name: new RegExp(`^${text}`) })
  const openMenu = async () => { if (!(await menu.isVisible())) await page.getByRole('button', { name: 'Mes schémas' }).click() }
  const undo = menu.getByRole('button', { name: 'Annuler la suppression' })
  const ask = page.getByRole('alertdialog')
  const remove = async (text: string) => {
    await menu.getByRole('button', { name: `Supprimer ${text}` }).click()
    await ask.getByRole('button', { name: 'Supprimer' }).click()
    await expect(ask).toHaveCount(0)
  }

  // Nothing goes without a yes: neither by Enter alone, nor by Escape, nor by a click beside the question.
  await openMenu()
  for (const no of [() => page.keyboard.press('Enter'), () => page.keyboard.press('Escape'), () => page.mouse.click(5, 600)]) {
    await menu.getByRole('button', { name: 'Supprimer Nœud Plant-GPT' }).click()
    await expect(ask).toContainText('Supprimer « Nœud Plant-GPT » ?')
    await expect(ask.getByRole('button', { name: 'Annuler' })).toBeFocused()
    await no()
    await expect(ask).toHaveCount(0)
    await expect(row('Nœud Plant-GPT')).toHaveCount(1)
  }

  // One that isn't open.
  await remove('Nœud Plant-GPT')
  await expect(menu).toContainText('« Nœud Plant-GPT » supprimé')
  await expect(row('Nœud Plant-GPT')).toHaveCount(0)
  await expect(name).toHaveValue('Nouveau schéma')
  await expect(undo).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row('Nœud Plant-GPT')).toBeFocused()
  await expect(menu).not.toContainText('supprimé')
  await page.keyboard.press('Escape')

  // The one on screen, right after a change that isn't stored yet: another one takes its place.
  await quickAdd(page, await screen(page, 0, 0), 'res 1k')
  await openMenu()
  await remove('Nouveau schéma')
  await expect(name).toHaveValue('Nœud Plant-GPT')
  await expect(row('Nouveau schéma')).toHaveCount(1) // the command, not a saved one
  await undo.click()
  await expect(name).toHaveValue('Nouveau schéma')
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await expect(page.locator('.canvas')).toContainText('1 kΩ')

  // All of them: an empty sheet is left. They come back one by one, the last one first.
  await remove('Nœud Plant-GPT')
  await expect(menu).toContainText('« Nœud Plant-GPT » supprimé')
  await remove('Nouveau schéma')
  await expect(menu).toContainText('« Nouveau schéma » supprimé')
  await expect(page.locator('.canvas .component')).toHaveCount(0)
  await undo.click()
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await expect(menu).toContainText('« Nœud Plant-GPT » supprimé')

  // Deleted for good once the page is left.
  await saved(page)
  await page.reload()
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await openMenu()
  await expect(menu.getByRole('button', { name: 'Supprimer Nouveau schéma' }).first()).toBeAttached()
  await expect(menu.getByRole('button', { name: 'Supprimer Nœud Plant-GPT' })).toHaveCount(0)
  await expect(menu).not.toContainText('supprimé')
})

test('never puts older work over newer one, with the same schematic in two tabs', async ({ page }) => {
  test.setTimeout(40_000)
  await open(page, { empty: true })
  await quickAdd(page, await screen(page, 0, 0), 'res 1k')
  await saved(page)
  const other = await page.context().newPage()
  await other.goto('/')
  await expect(other.locator('.canvas .component')).toHaveCount(1)
  await quickAdd(other, await screen(other, 0, 14), 'res 2k')
  await saved(other)

  // The first tab still shows the old state. Leaving it stores nothing: nothing was changed there.
  const menu = page.locator('#doc-menu')
  await page.bringToFront() // the browser slows down a tab that is behind
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await menu.getByRole('button', { name: /^Nœud Plant-GPT/ }).click()
  await expect(page.getByLabel('Nom du schéma')).toHaveValue('Nœud Plant-GPT')
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await menu.locator('li').getByRole('button', { name: /^Nouveau schéma/ }).click()
  await expect(page.locator('.canvas .component')).toHaveCount(2)

  // Deleted here, changed there: the undo leaves what is there.
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await menu.getByRole('button', { name: 'Supprimer Nouveau schéma' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Supprimer' }).click()
  await expect(menu).toContainText('supprimé')
  await other.bringToFront()
  await quickAdd(other, await screen(other, 0, 28), 'res 3k')
  await saved(other)
  await page.bringToFront()
  await menu.getByRole('button', { name: 'Annuler la suppression' }).click()
  await expect(page.locator('.canvas .component')).toHaveCount(3)
  await expect(page.locator('.hint-bar')).toContainText('la version la plus récente')
})

test('creates a module from a list of pins', async ({ page }) => {
  await open(page, { empty: true })
  await page.getByRole('button', { name: 'Nouveau module' }).click()
  await page.getByLabel('Nom', { exact: true }).fill('SHT31')
  await page.getByLabel('Broches').fill('VCC, GND, SDA, SCL')
  await page.getByRole('button', { name: 'Créer et placer' }).click()
  const p = await screen(page, 0, 0)
  await page.mouse.move(p.x, p.y, { steps: 3 })
  await page.mouse.click(p.x, p.y)
  await expect(page.locator('.canvas .component')).toHaveCount(1)
  await expect(page.locator('.canvas')).toContainText('SDA')
})

test('draws the whole Plant-GPT node with the mouse', async ({ page }) => {
  await open(page, { empty: true })
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Réduire' }).click()
  await quickAdd(page, await screen(page, 40, 0), 'raspberry')
  await quickAdd(page, await screen(page, -4, -26), 'bmp280')
  await quickAdd(page, await screen(page, -4, 0), 'ads1015')
  await quickAdd(page, await screen(page, -34, 0), 'yl69')
  await quickAdd(page, await screen(page, -4, 26), 'rgb anode')
  await page.keyboard.press('Escape')
  await page.keyboard.press('f')
  await wire(page, ['U3', 'SDA'], ['U1', '3'])
  await wire(page, ['U3', 'SCL'], ['U1', '5'])
  await wire(page, ['U2', 'SDA'], ['U3', 'SDA'])
  await wire(page, ['U2', 'SCL'], ['U3', 'SCL'])
  await wire(page, ['U4', 'AO'], ['U3', 'A0'])
  await wire(page, ['U4', 'DO'], ['U1', '11'])
  await wire(page, ['D1', 'R'], ['U1', '13'])
  await wire(page, ['D1', 'G'], ['U1', '15'])
  await wire(page, ['D1', 'B'], ['U1', '16'])
  await quickAdd(page, await screen(page, 17, 5), 'res 220')
  expect((await nets(page, true)).filter((n) => !n.includes('R1'))).toEqual(expect.arrayContaining([
    'D1.B U1.16', 'D1.G U1.15', 'U1.11 U4.DO', 'U1.3 U2.SDA U3.SDA', 'U1.5 U2.SCL U3.SCL', 'U3.A0 U4.AO',
  ]))
  await page.screenshot({ path: 'test-results/plantgpt-drawn.png' })
})
