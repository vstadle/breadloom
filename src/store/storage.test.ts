import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SchematicDoc } from '../core/types.ts'

/** Longer than the time after which a change is stored. */
const settle = () => new Promise((done) => setTimeout(done, 320))
const raw = () => openDB('shema-electric')
const stored = async (): Promise<{ id: string; name: string; savedAt: number; doc: SchematicDoc }[]> => {
  const d = await raw()
  const all = await d.getAll('docs')
  d.close()
  return all
}
const edit = async (change: (d: Awaited<ReturnType<typeof raw>>) => Promise<unknown>) => {
  const d = await raw()
  await change(d)
  d.close()
}

/** What the browser writes at once, for all the pages. */
const notes = new Map<string, string>()
/** A page of its own, with its own memory, over the same database as the others. */
async function page() {
  vi.unstubAllGlobals()
  vi.resetModules()
  const storage = await import('./storage.ts'), editor = { ...await import('./editor.ts'), ...await import('./view.ts') }, { emptyDoc } = await import('../core/doc.ts')
  const window = new EventTarget(), persist = vi.fn(() => Promise.resolve(false))
  // Only now: the modules must not take this for a page with something to draw on.
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('navigator', { storage: { persist } })
  vi.stubGlobal('localStorage', { getItem: (k: string) => notes.get(k) ?? null, setItem: (k: string, v: string) => notes.set(k, v), removeItem: (k: string) => notes.delete(k) })
  const states: boolean[] = []
  await storage.startAutosave((failed) => { states.push(failed) })
  const state = editor.useEditor.getState
  return {
    ...storage, ...editor, state, states, persist, window,
    rename: (name: string) => editor.commit({ ...state().doc, name }),
    start: async (name: string) => { editor.loadDoc(emptyDoc(name)); await settle(); return state().doc.id },
    /** True when the page asks before it closes. */
    asks: () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented },
  }
}

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); notes.clear() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('stores a change and finds it again', async () => {
  const a = await page()
  await a.start('Un')
  expect(a.persist).not.toHaveBeenCalled() // nothing was changed yet
  a.rename('Deux')
  a.rename('Trois')
  await settle()
  expect(a.persist).toHaveBeenCalledTimes(1)
  expect(a.asks()).toBe(false)
  expect((await page()).state().doc.name).toBe('Trois')
})

it('keeps the work of two pages that change the same schematic', async () => {
  const a = await page()
  const id = await a.start('Commun')
  const b = await page()
  expect(b.state().doc.id).toBe(id)
  a.rename('Fait ici')
  await settle()
  b.rename('Fait là')
  b.rename('Fait là aussi')
  await settle()
  expect((await stored()).map((d) => d.name).sort()).toEqual(['Fait ici', 'Fait là aussi (copie)'])
  // The second page goes on with its copy, and with its history.
  expect(b.state().doc).toMatchObject({ name: 'Fait là aussi (copie)' })
  expect(b.state().info).toContain('« Fait là aussi (copie) »')
  b.undo()
  expect(b.state().doc).toMatchObject({ id: b.state().future[0]!.id, name: 'Fait là' })
  await settle()
  a.rename('Encore ici')
  await settle()
  expect((await stored()).map((d) => d.name).sort()).toEqual(['Encore ici', 'Fait là'])
  expect((await page()).state().doc.name).toBe('Encore ici')
})

it('does not take its own changes for those of another page', async () => {
  const a = await page()
  await a.start('Seul')
  for (const name of ['a', 'b', 'c']) {
    a.rename(name)
    void a.saveDoc(a.state().doc)
    a.rename(`${name}2`)
    await a.saveDoc(a.state().doc)
  }
  await settle()
  expect((await stored()).map((d) => d.name)).toEqual(['c2'])
})

it('says that a schematic is damaged, opens something else, and leaves it as it was', async () => {
  const a = await page()
  const id = await a.start('Cassé')
  await edit(async (d) => { const was = await d.get('docs', id); await d.put('docs', { ...was, doc: { ...was.doc, wires: 3 } }) })
  const b = await page()
  expect(b.state().doc.id).not.toBe(id)
  expect(b.state().notice).toBe('« Cassé » est abîmé et n’a pas pu être ouvert.')
  b.rename('Autre')
  await settle()
  expect((await stored()).find((d) => d.id === id)!.doc.wires).toBe(3)
  expect(await b.openDoc(id)).toBe(false) // from the menu
  expect(b.state()).toMatchObject({ doc: { name: 'Autre' }, notice: '« Cassé » est abîmé et n’a pas pu être ouvert.' })
  // Its backup is another state of it: opening that one must not write over it either.
  expect(await b.openBackup(JSON.stringify({ ...a.state().doc, id }))).toBe(true)
  await settle()
  expect((await stored()).find((d) => d.id === id)!.doc.wires).toBe(3)
})

it('refuses a schematic of a newer version, and says so', async () => {
  const a = await page()
  const id = await a.start('Demain')
  await edit(async (d) => { const was = await d.get('docs', id); await d.put('docs', { ...was, doc: { ...was.doc, version: 2 } }) })
  const b = await page()
  expect(b.state().notice).toContain('« Demain » vient d’une version plus récente de BreadLoom')
  expect(await b.openBackup(JSON.stringify({ ...a.state().doc, version: 2 }))).toBe(false)
  expect(b.state().notice).toContain('version plus récente')
})

it('opens the backup of what is stored without making a copy', async () => {
  const a = await page()
  const id = await a.start('Même')
  const text = JSON.stringify(a.state().doc)
  await a.start('Autre')
  expect(await a.openBackup(text)).toBe(true)
  a.rename('Même, changé')
  await settle()
  expect((await stored()).map((d) => [d.id === id, d.name])).toEqual(expect.arrayContaining([[true, 'Même, changé'], [false, 'Autre']]))
  expect(await stored()).toHaveLength(2)
})

it('tries again when the storage did not open', async () => {
  const good = globalThis.indexedDB
  globalThis.indexedDB = { open: () => { throw new Error('not now') } } as unknown as IDBFactory
  const a = await page()
  expect(a.states).toContain(true)
  globalThis.indexedDB = good
  a.rename('Revenu')
  await settle()
  expect((await stored()).map((d) => d.name)).toEqual(['Revenu'])
  expect(a.states.at(-1)).toBe(false)
})

it('keeps a change that could not be stored, asks before closing, and stores it later', async () => {
  const a = await page()
  const id = await a.start('Plein')
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new Error('quota') })
  a.rename('Plein, changé')
  await settle()
  expect(a.states.at(-1)).toBe(true)
  expect(a.asks()).toBe(true)
  // Another one is opened meanwhile: the change is still there, in the list and when it is opened again.
  a.loadDoc((await import('../core/doc.ts')).emptyDoc('Vide'))
  await settle()
  expect((await a.listDocs()).map((d) => d.name).sort()).toEqual(['Plein, changé', 'Vide'])
  expect(await a.openDoc(id)).toBe(true)
  expect(a.state().doc.name).toBe('Plein, changé')
  put.mockRestore()
  a.window.dispatchEvent(new Event('pagehide')) // or a few seconds later
  await settle()
  expect((await stored()).map((d) => d.name).sort()).toEqual(['Plein, changé', 'Vide'])
  expect(a.states.at(-1)).toBe(false)
  expect(a.asks()).toBe(false)
})

it('goes on storing after the browser has closed the storage, or another page has a newer one', async () => {
  const a = await page()
  await a.start('Ouvert')
  const newer = await openDB('shema-electric', 3) // the page lets it go on
  newer.close()
  a.rename('Toujours là')
  await settle()
  expect((await stored()).map((d) => d.name)).toEqual(['Toujours là'])
  expect(a.states).not.toContain(true)
})

it('does not open again and again a schematic that stops the application', async () => {
  const a = await page()
  const id = await a.start('Piège')
  const b = await page()
  expect(b.state().doc.id).toBe(id)
  await b.noteCrash()
  const c = await page()
  expect(c.state().doc.id).not.toBe(id)
  expect(c.state().notice).toContain('« Piège »')
  expect((await page()).state().doc.id).not.toBe(id)
  // It is still there, and opening it again is a choice.
  expect((await c.listDocs()).map((d) => d.name)).toEqual(['Piège'])
  expect(await c.openDoc(id)).toBe(true)
  expect((await page()).state().doc.id).toBe(id)
  // After a change, the opening is not to blame.
  c.rename('Piège, changé')
  await c.noteCrash()
  await settle()
  expect((await page()).state().doc.id).toBe(id)
})

it('does not open again a schematic that has frozen the page, where nothing is thrown', async () => {
  const a = await page()
  const id = await a.start('Gel')
  const opening = (ago: number) => notes.set('opening', JSON.stringify([id, Date.now() - ago]))
  opening(5000) // another tab is opening it at this moment, slowly
  const since = notes.get('opening')
  const b = await page()
  expect(b.state().doc.id).toBe(id)
  expect(notes.get('opening')).toBe(since) // if it is stuck, it has been since then
  expect(JSON.parse(notes.get('opening')!)[0]).toBe(id) // until the page has shown that it answers
  b.window.dispatchEvent(new Event('pagehide')) // it leaves by itself: it was not frozen
  expect(notes.has('opening')).toBe(false)

  opening(60_000)
  const c = await page()
  expect(c.state().doc.id).not.toBe(id)
  expect(c.state().notice).toContain('« Gel »')
  c.window.dispatchEvent(new Event('pagehide'))
  expect((await c.listDocs()).map((d) => d.name)).toContain('Gel')

  // A mark that says something else, or nothing, changes nothing.
  expect(await c.openDoc(id)).toBe(true)
  for (const mark of ['', '{', '[]', '["autre", 0]', '[3, "x"]']) {
    notes.set('opening', mark)
    expect((await page()).state().doc.id).toBe(id)
  }
})
