import type { Locator } from '@playwright/test'
import { expect, test, type Page } from './test.ts'
import type { TestHook } from '../src/testHook.ts'

declare const window: Window & { testHook: TestHook }

async function open(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  await page.goto('/')
  await page.locator('.canvas .component').first().waitFor()
  return problems
}
const blank = async (page: Page) => {
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.getByRole('button', { name: 'Nouveau schéma' }).click()
  await expect(page.locator('.canvas .component')).toHaveCount(0)
}
const state = (page: Page) => page.evaluate(() => {
  const { doc, past, mode, selection, cursor } = window.testHook.useEditor.getState()
  const refs = Object.values(doc.components).map((c) => c.ref)
  return { name: doc.name, steps: past.length, mode: mode.type, refs, parts: refs.length, modules: doc.customModules.length, selected: selection.size, keyboard: cursor !== null }
})
const select = (page: Page, ref: string) => page.evaluate((ref) => {
  const { useEditor } = window.testHook
  const c = Object.values(useEditor.getState().doc.components).find((c) => c.ref === ref)!
  useEditor.setState({ selection: new Set([c.id]) })
}, ref)
const panel = (page: Page) => page.getByRole('region', { name: 'Calques' })
const row = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true })

test('gives up what was typed with Escape, in every field', async ({ page }) => {
  const problems = await open(page)
  const { steps } = await state(page)
  await select(page, 'R1')
  const ref = page.getByRole('textbox', { name: 'Repère' }), value = page.getByRole('textbox', { name: /^Valeur/ })
  await ref.fill('R99')
  await page.keyboard.press('Escape')
  await expect(ref).toHaveValue('R1')

  // A wrong value leaves no reproach behind, whether it was tried before or not.
  for (const tried of [false, true]) {
    await value.fill('abc')
    if (tried) {
      await page.keyboard.press('Enter')
      await expect(page.getByRole('alert')).toContainText('Écris par exemple')
    }
    await page.keyboard.press('Escape')
    await expect(value).toHaveValue('220')
    await expect(page.getByRole('alert')).toHaveCount(0)
  }

  // The name of a wire: giving it the name of another would join them.
  await page.evaluate(() => {
    const { useEditor } = window.testHook
    useEditor.setState({ selection: new Set([Object.keys(useEditor.getState().doc.labels)[0]!]) })
  })
  const wire = page.getByRole('textbox', { name: 'Nom du fil' }), named = await wire.inputValue()
  await wire.fill('AUTRE')
  await page.keyboard.press('Escape')
  await expect(wire).toHaveValue(named)

  const name = page.getByLabel('Nom du schéma')
  await name.fill('Oups')
  await page.keyboard.press('Escape')
  await expect(name).toHaveValue('Nœud Plant-GPT')
  expect(await state(page)).toMatchObject({ name: 'Nœud Plant-GPT', steps })

  // Enter still keeps it.
  await name.fill('Serre')
  await page.keyboard.press('Enter')
  expect(await state(page)).toMatchObject({ name: 'Serre', steps: steps + 1 })

  await page.getByRole('button', { name: 'Nouveau module' }).click()
  await page.getByLabel('Nom', { exact: true }).fill('SHT31')
  await page.getByLabel('Broches').fill('VCC, GND')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await state(page)).modules).toBe(0)
  await page.getByRole('button', { name: 'Nouveau module' }).click()
  await expect(page.getByLabel('Nom', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Broches')).toHaveValue('')
  expect(problems).toEqual([])
})

test('never takes a text longer than a schematic can hold', async ({ page }) => {
  await open(page)
  await select(page, 'R1')
  for (const field of [page.getByLabel('Nom du schéma'), page.getByRole('textbox', { name: 'Repère' }), page.getByRole('textbox', { name: /^Valeur/ }), page.getByRole('searchbox')]) {
    await expect(field).toHaveAttribute('maxlength', '200')
  }
  await page.keyboard.press('/')
  await expect(page.locator('.quick-add input')).toHaveAttribute('maxlength', '200')
  await page.keyboard.press('Escape')
  const p = await page.locator('.canvas .component[data-ref="R1"] .value').boundingBox()
  await page.mouse.dblclick(p!.x + p!.width / 2, p!.y + p!.height / 2)
  await expect(page.locator('.inline-edit input')).toHaveAttribute('maxlength', '200')
})

test('refuses a wire name that is too long instead of cutting it: two could become the same', async ({ page }) => {
  await open(page)
  const { steps } = await state(page)
  const said = page.locator('.hint-bar.notice', { hasText: 'Ce nom est trop long' }), wrong = page.getByRole('alert').filter({ hasText: 'Ce nom est trop long' })
  const box = page.locator('.inline-edit:not(.closing) input'), search = page.locator('.quick-add input')
  const paste = async (field: Locator) => {
    await expect(field).not.toHaveAttribute('maxlength') // the browser would cut it without a word
    await field.fill('N'.repeat(250))
    await page.keyboard.press('Enter')
  }
  /** Selects one item, or opens a box over the sheet, for a wire, its name or a supply symbol. */
  const show = (what: 'label' | 'wire' | 'supply' | 'label box' | 'supply box' | 'search box') => page.evaluate((what) => {
    const { useEditor } = window.testHook
    const { doc } = useEditor.getState()
    const label = Object.values(doc.labels)[0]!, wire = Object.values(doc.wires)[0]!, supply = Object.values(doc.components).find((c) => c.kind === 'supply')!
    useEditor.setState({
      notice: null, inline: null, quickAdd: null, selection: new Set(),
      ...(what === 'label' && { selection: new Set([label.id]) }), ...(what === 'wire' && { selection: new Set([wire.id]) }), ...(what === 'supply' && { selection: new Set([supply.id]) }),
      ...(what === 'label box' && { inline: { type: 'label', at: label.pos } }), ...(what === 'supply box' && { inline: { type: 'value', id: supply.id, at: supply.pos } }),
      ...(what === 'search box' && { quickAdd: { at: { x: 0, y: 60 }, wire: { from: label.pos, via: [] } } }),
    })
  }, what)
  for (const what of ['label', 'wire'] as const) {
    await show(what)
    await paste(page.getByRole('textbox', { name: 'Nom du fil' }))
    await expect(said).toBeVisible()
  }
  await show('supply')
  await paste(page.getByRole('textbox', { name: 'Nom', exact: true }))
  await expect(wrong).toBeVisible()
  await page.keyboard.press('Escape')

  await show('label box')
  await paste(box)
  await expect(said).toBeVisible()
  await show('supply box')
  await paste(box)
  await expect(wrong).toBeVisible()
  await page.keyboard.press('Escape')
  await show('search box')
  await paste(search)
  await expect(said).toBeVisible()
  await expect(search).toHaveValue('N'.repeat(250)) // still there, to be made shorter
  expect((await state(page)).steps).toBe(steps)
})

test('keeps the theme that was chosen, whatever the system turns to', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page)
  const root = page.locator('html')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'dark') // nothing chosen: the system decides
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveAttribute('data-theme', 'light')

  await page.getByRole('button', { name: 'Thème sombre' }).click()
  await page.emulateMedia({ colorScheme: 'dark' }) // in the evening, the system agrees for a while
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.getByRole('button', { name: 'Thème clair' })).toBeVisible()
  await expect(root).toHaveAttribute('data-theme', 'dark')

  // The same as the system again: it is followed again.
  await page.getByRole('button', { name: 'Thème clair' }).click()
  await page.reload()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'dark')
})

test('keeps the keyboard in the list of alerts when one is ignored or brought back', async ({ page }) => {
  await open(page)
  await page.evaluate(() => { // cutting wires leaves modules without power, and names alone
    const { useEditor } = window.testHook
    useEditor.setState({ selection: new Set(Object.keys(useEditor.getState().doc.wires).slice(0, 12)) })
  })
  await page.keyboard.press('Delete')
  const alerts = page.getByRole('button', { name: /alertes?$/ }), list = page.locator('#issue-menu')
  await expect(alerts).not.toHaveText('Aucune alerte')
  // One at a time, down to none.
  await alerts.click()
  await expect(list.locator('.issue')).not.toHaveCount(1)
  const ignore = list.getByRole('button', { name: /^Ignorer/ })
  for (let left = await ignore.count(); left > 0; left--) {
    await ignore.first().focus()
    await page.keyboard.press('Enter')
    await expect(ignore).toHaveCount(left - 1)
    await expect(left > 1 ? list.locator('.issue').first() : list.locator('summary')).toBeFocused()
  }
  await page.keyboard.press('Enter') // opens the ignored ones
  await list.getByRole('button', { name: /^Rétablir/ }).last().focus()
  await page.keyboard.press('Enter')
  await expect(ignore).toHaveCount(1)
  await expect(list.locator(':focus')).toHaveCount(1)
})

test('keeps the keyboard in the layers when one goes, and when a group is renamed', async ({ page }) => {
  await open(page)
  await row(page, 'LED').click()
  await panel(page).getByRole('button', { name: 'Supprimer le calque' }).focus()
  await page.keyboard.press('Enter')
  await expect(row(page, 'LED')).toHaveCount(0)
  await expect(row(page, 'Sans calque')).toBeFocused()

  await page.evaluate(() => {
    const { useEditor } = window.testHook
    useEditor.setState({ selection: new Set(Object.keys(useEditor.getState().doc.wires).slice(0, 2)) })
  })
  await page.keyboard.press('Control+g')
  const group = await page.evaluate(() => window.testHook.useEditor.getState().doc.groups[0]!.name)
  for (const closed of await panel(page).getByRole('button', { name: /^Déplier/ }).all()) if (!(await row(page, group).count())) await closed.click()
  for (const [key, name] of [['Enter', 'Bus'], ['Escape', 'Bus']] as const) {
    await panel(page).getByRole('button', { name: 'Renommer le groupe' }).click()
    await panel(page).getByRole('textbox', { name: 'Nom du groupe' }).fill(key === 'Enter' ? name : 'Autre')
    await page.keyboard.press(key)
    await expect(row(page, name)).toBeFocused()
  }
})

test('leaves no layer: the keyboard goes to the button that makes one', async ({ page }) => {
  await open(page)
  await blank(page)
  await panel(page).getByRole('button', { name: 'Nouveau calque' }).click()
  await page.keyboard.press('Enter')
  await panel(page).getByRole('button', { name: 'Supprimer le calque' }).focus()
  await page.keyboard.press('Enter')
  await expect(panel(page).getByRole('button', { name: 'Nouveau calque' })).toBeFocused()
})

test('takes a part in hand once, with the mouse, a key or an assistive tool', async ({ page }) => {
  const problems = await open(page)
  await blank(page)
  await page.getByRole('searchbox').fill('hc-sr04')
  const library = page.getByRole('region', { name: 'Bibliothèque' }).locator('.tile').first()
  await expect(library).toBeVisible()
  await library.evaluate((b: HTMLElement) => b.click()) // all that a screen reader may send
  await expect.poll(async () => (await state(page)).mode).toBe('place')
  await page.keyboard.press('Escape')
  await page.getByRole('searchbox').fill('')

  const tile = page.locator('.shelf:not(.off) .tile').first()
  await tile.evaluate((b: HTMLElement) => b.click())
  expect(await state(page)).toMatchObject({ mode: 'place', parts: 0, keyboard: true })
  await page.keyboard.press('Enter')
  expect(await state(page)).toMatchObject({ mode: 'idle', parts: 1 })
  for (const key of ['Enter', 'Space']) {
    const { parts } = await state(page)
    await tile.focus()
    await page.keyboard.press(key)
    expect(await state(page)).toMatchObject({ mode: 'place', parts })
    await page.keyboard.press('Escape')
  }

  await page.mouse.move(700, 300) // the mouse takes the lead again
  await page.mouse.move(720, 320)
  await tile.click()
  expect(await state(page)).toMatchObject({ mode: 'place', parts: 1, keyboard: false })
  await page.mouse.move(900, 300, { steps: 3 })
  await page.mouse.down()
  await page.mouse.up()
  expect(await state(page)).toMatchObject({ mode: 'idle', parts: 2, keyboard: false })
  expect(problems).toEqual([])
})

/** Contrast of the focus ring with what is around it, from 1 to 21. */
const ring = (page: Page) => page.evaluate(() => {
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const light = (color: string) => {
    paint.clearRect(0, 0, 1, 1)
    paint.fillStyle = color
    paint.fillRect(0, 0, 1, 1)
    const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const el = document.activeElement!, box = el.closest('dialog, .menu')!
  if (!el.matches(':focus-visible') || getComputedStyle(el).outlineStyle === 'none') return 0
  const [a, b] = [light(getComputedStyle(el).outlineColor), light(getComputedStyle(box).backgroundColor)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
})

for (const theme of ['light', 'dark'] as const) {
  test(`shows where the keyboard is in the menus and in the question, ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await open(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await blank(page) // the example is saved, and listed
    const button = page.getByRole('button', { name: 'Mes schémas' })
    await button.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await expect(page.locator('#doc-menu').getByRole('button', { name: 'Nouveau schéma' }).first()).toBeFocused()
    expect(await ring(page)).toBeGreaterThan(3)
    await page.locator('#doc-menu .delete').first().focus()
    expect(await ring(page)).toBeGreaterThan(3)
    await page.keyboard.press('Enter')
    const ask = page.getByRole('alertdialog')
    for (const name of ['Annuler', 'Supprimer']) {
      await expect(ask.getByRole('button', { name })).toBeFocused()
      expect(await ring(page)).toBeGreaterThan(3)
      await page.keyboard.press('Tab')
    }
  })
}

test('opens the help at its top, and closes it with its button or beside it only', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 520 }) // lower than the help, which scrolls
  await open(page)
  const help = page.getByRole('dialog', { name: 'Aide' }), close = help.getByRole('button', { name: 'Fermer' })
  await page.keyboard.press('?')
  await expect(close).toBeFocused()
  await expect(close).toBeInViewport({ ratio: 1 })
  expect(await help.evaluate((d) => ({ top: d.scrollTop, scrolls: d.scrollHeight > d.clientHeight }))).toEqual({ top: 0, scrolls: true })
  for (const keys of ['Ctrl + X', 'Échap', '?']) await expect(help.locator('dt').filter({ hasText: keys }).first()).toBeAttached()

  // The scroll bar is a part of the dialog itself: what a press on it sends.
  const at = (await help.boundingBox())!
  const press = (x: number, y: number) => help.evaluate((d, [clientX, clientY]) => { d.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX, clientY })) }, [x, y] as const)
  await press(at.x + at.width - 4, at.y + 60)
  await expect(close).toBeVisible()
  await close.click()
  await expect(help).toHaveCount(0)
  await page.keyboard.press('?')
  await expect(help).toBeVisible()
  await page.mouse.click(5, 300)
  await expect(help).toHaveCount(0)
})

test('leaves Ctrl + Shift + C, X and D to the browser', async ({ page }) => {
  await open(page)
  await select(page, 'R1')
  const before = await state(page)
  const taken = await page.evaluate(() => ['C', 'X', 'D', 'V', 'A'].filter((key) => !document.body.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))))
  expect(taken).toEqual([])
  expect(await state(page)).toEqual(before)
  // Without Shift, and the two that go with it.
  await page.keyboard.press('Control+d')
  expect((await state(page)).parts).toBe(before.parts + 1)
  await page.keyboard.press('Control+z')
  expect((await state(page)).parts).toBe(before.parts)
  await page.keyboard.press('Control+Shift+z')
  expect((await state(page)).parts).toBe(before.parts + 1)
})

test('names the list of results of the search box', async ({ page }) => {
  await open(page)
  await page.keyboard.press('/')
  await expect(page.getByRole('listbox', { name: 'Résultats' })).toBeVisible()
})

test('says that a saved schematic can’t be read, instead of doing nothing', async ({ page }) => {
  await open(page)
  await blank(page)
  await page.waitForTimeout(400) // stored
  await page.evaluate(() => new Promise<void>((done, fail) => {
    const asked = indexedDB.open('shema-electric')
    asked.onerror = () => fail(asked.error)
    asked.onsuccess = () => {
      const change = asked.result.transaction('docs', 'readwrite')
      change.objectStore('docs').put({ id: 'broken', name: 'Vieux schéma', savedAt: Date.now(), doc: { id: 'broken' } })
      change.oncomplete = () => { asked.result.close(); done() }
    }
  }))
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Vieux schéma/ }).click()
  const said = page.locator('.hint-bar.notice'), name = page.getByLabel('Nom du schéma')
  await expect(said).toContainText('« Vieux schéma » est abîmé')
  await expect(name).toHaveValue('Nouveau schéma')

  // The storage itself gives up.
  await page.evaluate(() => { IDBObjectStore.prototype.get = () => { throw new DOMException('Gone', 'UnknownError') } })
  await page.getByRole('button', { name: 'Mes schémas' }).click()
  await page.locator('#doc-menu').getByRole('button', { name: /^Nœud Plant-GPT/ }).click()
  await expect(said).toContainText('« Nœud Plant-GPT » n’a pas pu être ouvert')
  await expect(name).toHaveValue('Nouveau schéma')
})

test('says why a file can’t be opened', async ({ page }) => {
  await open(page)
  const said = page.locator('.hint-bar.notice')
  const give = (name: string, text: string) => page.getByLabel('Fichier de schéma').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) })
  await give('photo.json', '[]')
  await expect(said).toContainText('photo.json : ce fichier n’est pas un schéma BreadLoom')
  await give('demain.json', JSON.stringify({ name: 'Demain', version: 999 }))
  await expect(said).toContainText('« Demain » vient d’une version plus récente de BreadLoom')
  await give('photo.json', '[]')
  await expect(said).toContainText('photo.json')
})

test.describe('on a touch screen', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'Playwright has no touch screen for Firefox')
  test.use({ isMobile: true, hasTouch: true })

  test('shows the cross that forgets an imported part', async ({ page }) => {
    await open(page)
    const seen = await page.evaluate(() => {
      const cross = Object.assign(document.createElement('button'), { className: 'forget' })
      const slot = Object.assign(document.createElement('div'), { className: 'slot' })
      slot.append(cross)
      document.querySelector('.palette-scroll')!.append(slot)
      return { touch: matchMedia('(hover: none)').matches, opacity: getComputedStyle(cross).opacity, scale: getComputedStyle(cross).scale }
    })
    expect(seen).toEqual({ touch: true, opacity: '1', scale: '1' })
  })
})
