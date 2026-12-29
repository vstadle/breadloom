import { openDB, type DBSchema } from 'idb'
import type { Id, ModuleDef, SchematicDoc } from '../core/types.ts'
import { newId } from '../core/wires.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { loadDoc, showSheet, useEditor } from './editor.ts'
import { parseDoc, parseModule } from './schema.ts'

interface Schema extends DBSchema {
  docs: { key: Id; value: { id: Id; name: string; savedAt: number; doc: SchematicDoc } }
  settings: { key: string; value: string }
  imports: { key: Id; value: ModuleDef }
}

// Name from before the app was called BreadLoom. Changing it would hide every schematic already saved.
const db = () => openDB<Schema>('shema-electric', 2, {
  upgrade(d, from) {
    if (from < 1) {
      d.createObjectStore('docs', { keyPath: 'id' })
      d.createObjectStore('settings')
    }
    if (from < 2) d.createObjectStore('imports', { keyPath: 'id' })
  },
  // Another tab opens a newer version: let it go on, and reconnect at the next save.
  blocking() {
    void connection?.then((d) => d.close())
    connection = null
  },
  blocked: () => useEditor.setState({ notice: 'Ferme les autres onglets de l’éditeur, puis recharge cette page.' }),
})
let connection: ReturnType<typeof db> | null = null
const open = () => (connection ??= db())

export interface SavedDoc {
  readonly id: Id
  readonly name: string
  readonly savedAt: number
}

export async function listDocs(): Promise<SavedDoc[]> {
  const all = await (await open()).getAll('docs')
  return all.map(({ id, name, savedAt }) => ({ id, name, savedAt })).sort((a, b) => b.savedAt - a.savedAt)
}

export async function saveDoc(doc: SchematicDoc): Promise<void> {
  const d = await open()
  await d.put('docs', { id: doc.id, name: doc.name, savedAt: Date.now(), doc })
  await d.put('settings', doc.id, 'current')
}

export async function openDoc(id: Id): Promise<boolean> {
  const doc = parseDoc((await (await open()).get('docs', id))?.doc)
  if (!doc) return false
  loadDoc(doc)
  await (await open()).put('settings', id, 'current')
  return true
}

/**
 * Opens the text of a backup file. Returns false when it isn't a schematic. When the browser holds another state of the same
 * schematic, both are kept: the file is opened as a copy.
 */
export async function openBackup(text: string): Promise<boolean> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return false
  }
  const doc = parseDoc(data)
  if (!doc) return false
  // Without storage there is nothing to protect, and the file can still be opened.
  const known = parseDoc((await open().then((d) => d.get('docs', doc.id)).catch(() => undefined))?.doc)
  const copy = known && JSON.stringify(known) !== JSON.stringify(doc)
  loadDoc(copy ? { ...doc, id: newId('d'), name: `${doc.name.slice(0, 190)} (copie)` } : doc)
  return true
}

export const listImports = async (): Promise<ModuleDef[]> =>
  (await (await open()).getAll('imports')).flatMap((m) => parseModule(m) ?? []).sort((a, b) => a.name.localeCompare(b.name))
export const saveImport = async (module: ModuleDef): Promise<void> => { await (await open()).put('imports', module) }
export const deleteImport = async (id: Id): Promise<void> => (await open()).delete('imports', id)

/** Reopens the last schematic, or the example on the first visit. */
async function restore(): Promise<void> {
  const current = await (await open()).get('settings', 'current')
  if (!current || !(await openDoc(current))) loadDoc(plantGptNode())
  if ((await (await open()).get('settings', 'sheet')) === 'wiring') showSheet('wiring')
}

let started: Promise<void> | null = null

/** Restores the last document, then saves every change shortly after it happens. Runs once. */
export function startAutosave(onError: () => void): Promise<void> {
  return (started ??= (async () => {
    try {
      await restore()
    } catch {
      loadDoc(plantGptNode())
      onError()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let waiting: SchematicDoc | null = null
    const flush = () => {
      clearTimeout(timer)
      if (!waiting) return
      saveDoc(waiting).catch(onError)
      waiting = null
    }
    useEditor.subscribe((s, before) => {
      if (s.sheet !== before.sheet) void open().then((d) => d.put('settings', s.sheet, 'sheet')).catch(onError)
      if (s.doc === before.doc) return
      if (waiting && waiting.id !== s.doc.id) flush() // another schematic was opened: don't lose the last one
      waiting = s.doc
      clearTimeout(timer)
      timer = setTimeout(flush, 250)
    })
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush() })
    window.addEventListener('pagehide', flush)
  })())
}
