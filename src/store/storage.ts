import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { MAX_TEXT } from '../core/text.ts'
import type { Id, ModuleDef, SchematicDoc } from '../core/types.ts'
import { PartError } from '../library/partError.ts'
import { withCleanDrawings } from '../library/received.ts'
import { newId } from '../core/wires.ts'
import { emptyDoc } from '../core/doc.ts'
import { continueAs, QUIET, useEditor } from './editor.ts'
import { loadDoc } from './view.ts'
import { isNewer, parseDoc, parseModule } from './schema.ts'

interface Schema extends DBSchema {
  docs: { key: Id; value: { id: Id; name: string; savedAt: number; doc: SchematicDoc } }
  settings: { key: string; value: string }
  imports: { key: Id; value: ModuleDef }
}

// Name from before the app was called BreadLoom. Changing it would hide every schematic already saved.
const NAME = 'shema-electric'
let connection: Promise<IDBPDatabase<Schema>> | null = null
const EVENTS = {
  // Another tab opens a newer version: let it go on, and reconnect at the next save.
  blocking() {
    void connection?.then((d) => d.close())
    connection = null
  },
  // The browser has closed the storage by itself, to clear it for instance.
  terminated() { connection = null },
}
const db = () => openDB<Schema>(NAME, 2, {
  ...EVENTS,
  upgrade(d, from) {
    if (from < 1) {
      d.createObjectStore('docs', { keyPath: 'id' })
      d.createObjectStore('settings')
    }
    if (from < 2) d.createObjectStore('imports', { keyPath: 'id' })
  },
  blocked: () => useEditor.setState({ notice: 'Ferme les autres onglets de l’éditeur, puis recharge cette page.' }),
}).catch((e: unknown) => {
  // A newer BreadLoom has been opened since, in another tab: what this page holds is stored as it is, not lost.
  if (e instanceof Error && e.name === 'VersionError') return openDB<Schema>(NAME, undefined, EVENTS)
  throw e
})
function open(): Promise<IDBPDatabase<Schema>> {
  if (connection) return connection
  const asked = db()
  connection = asked
  asked.catch(() => { if (connection === asked) connection = null }) // it is tried again next time
  return asked
}

/** Each schematic as this page last read or wrote it, and when it was stored: at another time, it is the work of another tab. */
const kept = new Map<Id, { readonly doc: SchematicDoc; readonly savedAt: number }>()
/** Last state of the schematics that have changed, until it is stored. */
const waiting = new Map<Id, SchematicDoc>()
/** False for a sheet that was never stored, like the one of the first visit. */
export const isStored = (id: Id): boolean => kept.has(id)
const unsaved = (): SchematicDoc[] => [...waiting.values()].filter((doc) => kept.get(doc.id)?.doc !== doc)

const copyOf = (doc: SchematicDoc): SchematicDoc => ({ ...doc, id: newId('d'), name: `${[...doc.name].slice(0, MAX_TEXT - 10).join('')} (copie)` })

export interface SavedDoc {
  readonly id: Id
  readonly name: string
  readonly savedAt: number
}

export async function listDocs(): Promise<SavedDoc[]> {
  // What could not be stored is only in this page: it must be found again, even when nothing can be read.
  const held = unsaved()
  const all = await open().then((d) => d.getAll('docs')).catch((e: unknown) => { if (held.length) return []; throw e })
  return [...held.map(({ id, name }) => ({ id, name, savedAt: Date.now() })), ...all.filter((d) => !held.some((doc) => doc.id === d.id)).map(({ id, name, savedAt }) => ({ id, name, savedAt }))]
    .sort((a, b) => b.savedAt - a.savedAt)
}

let turn: Promise<unknown> = Promise.resolve()
/** One after the other: each one must know what the last has written. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = turn.then(work)
  turn = mine.catch(() => undefined)
  return mine
}

async function write(doc: SchematicDoc): Promise<void> {
  const tx = (await open()).transaction(['docs', 'settings'], 'readwrite')
  tx.done.catch(() => undefined) // waited for below, unless something fails before
  const docs = tx.objectStore('docs'), mine = kept.get(doc.id)
  const work: Promise<unknown>[] = []
  let now = doc, savedAt = mine?.savedAt ?? 0
  if (mine?.doc !== doc) {
    const there = await docs.get(doc.id)
    // Another tab has stored its own changes since: both are kept, and this page goes on with a copy.
    if (there && there.savedAt !== mine?.savedAt) now = copyOf(doc)
    savedAt = Math.max(Date.now(), (there?.savedAt ?? 0) + 1)
    work.push(docs.put({ id: now.id, name: now.name, savedAt, doc: now }))
  }
  const onScreen = () => useEditor.getState().doc.id === doc.id
  if (onScreen()) work.push(tx.objectStore('settings').put(now.id, 'current'))
  await Promise.all([...work, tx.done])
  kept.set(now.id, { doc: now, savedAt })
  if (now === doc) return
  kept.delete(doc.id)
  if (onScreen()) {
    waiting.delete(doc.id) // from here on, its changes are those of the copy
    continueAs(now, doc)
  }
  useEditor.setState({ ...QUIET, info: `« ${doc.name} » a aussi changé dans un autre onglet. Ton travail d’ici est gardé dans « ${now.name} ».` })
}

/** Stores a schematic, when it has changed. When that fails, it is tried again until it works. */
export const saveDoc = (doc: SchematicDoc): Promise<void> => inTurn(async () => {
  try {
    await write(doc)
  } catch (e) {
    if (!waiting.has(doc.id)) waiting.set(doc.id, doc)
    storeIn(RETRY)
    report(true)
    throw e
  }
  if (waiting.get(doc.id) === doc) waiting.delete(doc.id)
  if (!waiting.size) report(false)
})

/** A page that still answers after this time has drawn what it opened, in milliseconds. */
const CALM = 3000
/** A mark as old as this is the one of a page that never came back. Before, it may be another tab that starts slowly. */
const FROZEN = 10_000
const OPENING = 'opening'
/** What was being opened, and since when. */
function marked(): readonly [Id, number] | null {
  try {
    const [id, since] = JSON.parse(localStorage.getItem(OPENING) ?? '[]') as [unknown?, unknown?]
    return typeof id === 'string' && typeof since === 'number' ? [id, since] : null
  } catch { return null }
}
function note(opening: Id | null): void {
  try {
    if (opening === null) localStorage.removeItem(OPENING)
    // Tried again and again in a hurry, it has been stuck since the first time.
    else if (marked()?.[0] !== opening) localStorage.setItem(OPENING, JSON.stringify([opening, Date.now()]))
  } catch { /* storage is blocked: nothing is opened again at the next visit either */ }
}
/** The schematic that a page began to open and never finished. */
function frozen(): Id | null {
  const mark = marked()
  return mark && Date.now() - mark[1] > FROZEN ? mark[0] : null
}
let calm: ReturnType<typeof setTimeout> | undefined
function endOpening(): void {
  if (calm === undefined) return // the mark of another tab
  clearTimeout(calm)
  calm = undefined
  note(null)
}
/**
 * Puts a schematic on screen, and notes it until the page has shown that it still answers. One can be valid and endless to
 * draw: nothing is thrown then, as noteCrash expects, the page never comes back, and it would be the same at each visit. The
 * mark is not with the schematics, since it has to be written at once.
 */
function show(doc: SchematicDoc): void {
  note(doc.id)
  clearTimeout(calm)
  try {
    loadDoc(doc)
  } finally {
    calm = setTimeout(endOpening, CALM)
  }
}

/** Leaves the screen as it is, and says why. */
function refuse(name: string, data: unknown): false {
  useEditor.setState({ ...QUIET, notice: isNewer(data)
    ? `« ${name} » vient d’une version plus récente de BreadLoom. Recharge la page pour mettre BreadLoom à jour, puis réessaie.`
    : `« ${name} » est abîmé et n’a pas pu être ouvert.` })
  return false
}

/** False when it can't be opened: the notice then says why, and what is stored isn't touched. */
export async function openDoc(id: Id): Promise<boolean> {
  const held = unsaved().find((doc) => doc.id === id)
  if (held) { // newer than what is stored
    show(held)
    return true
  }
  const d = await open()
  const stored = await d.get('docs', id)
  if (!stored) {
    useEditor.setState({ ...QUIET, notice: 'Ce schéma n’est plus dans ce navigateur : il a été supprimé dans un autre onglet.' })
    return false
  }
  const doc = parseDoc(stored.doc)
  if (!doc) return refuse(stored.name, stored.doc)
  show(doc)
  kept.set(id, { doc: useEditor.getState().doc, savedAt: stored.savedAt })
  await Promise.all([d.put('settings', id, 'current'), d.delete('settings', 'crashed')])
  return true
}

/** What is stored of a schematic, enough to put it back. */
export type StoredDoc = Schema['docs']['value']

/** Deletes a schematic. The one on screen must be left first: its next change would store it again. */
export const deleteDoc = (id: Id): Promise<StoredDoc | null> => inTurn(async () => {
  const d = await open()
  const stored = await d.get('docs', id)
  await d.delete('docs', id)
  kept.delete(id)
  waiting.delete(id)
  return stored ?? null
})
/** False when it is there again, stored by another tab or read from a file: that one is newer. */
export async function restoreDoc(stored: StoredDoc): Promise<boolean> {
  const d = await open()
  if (await d.get('docs', stored.id)) return false
  await d.put('docs', stored)
  return true
}

/** Far more than anybody draws, parts, wires and names together: a file beyond that was made to stop the page. */
const MAX_ITEMS = 20_000
const itemsOf = ({ components, wires, labels, noConnects, wiring }: SchematicDoc): number =>
  [components, wires, labels, noConnects, wiring.parts, wiring.boards, wiring.wires].reduce((n, items) => n + Object.keys(items).length, 0)

/** What is read from a file, made safe to draw. Null when it can't be: the notice then says why. */
function received(data: unknown): SchematicDoc | null {
  const doc = parseDoc(data)
  if (!doc) return null
  const tooLarge = (why: string) => {
    useEditor.setState({ ...QUIET, notice: `« ${doc.name} » n’a pas été ouvert : ${why}` })
    return null
  }
  if (itemsOf(doc) > MAX_ITEMS) return tooLarge('il est trop grand, et bloquerait la page.')
  try {
    return withCleanDrawings(doc)
  } catch (e) {
    if (e instanceof PartError) return tooLarge('un de ses composants est trop détaillé, et bloquerait la page.')
    throw e
  }
}

/**
 * Opens the text of a backup file. Returns false when it isn't a schematic. When the browser holds another state of the same
 * schematic, even one that can't be read, both are kept: the file is opened as a copy.
 */
export async function openBackup(text: string): Promise<boolean> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return false
  }
  if (isNewer(data)) return refuse(data !== null && typeof data === 'object' && 'name' in data ? String(data.name).slice(0, MAX_TEXT) : 'Ce fichier', data)
  const doc = received(data)
  if (!doc) return false
  // Without storage there is nothing to protect, and the file can still be opened.
  const stored = await open().then((d) => d.get('docs', doc.id)).catch(() => undefined)
  const held = unsaved().some((d) => d.id === doc.id)
  const same = stored && !held && JSON.stringify(parseDoc(stored.doc)) === JSON.stringify(doc)
  show(same || (!stored && !held) ? doc : copyOf(doc))
  if (same) kept.set(doc.id, { doc: useEditor.getState().doc, savedAt: stored.savedAt })
  return true
}

export const listImports = async (): Promise<ModuleDef[]> =>
  (await (await open()).getAll('imports')).flatMap((m) => parseModule(m) ?? []).sort((a, b) => a.name.localeCompare(b.name))
export const saveImport = async (module: ModuleDef): Promise<void> => { await (await open()).put('imports', module) }
export const deleteImport = async (id: Id): Promise<void> => (await open()).delete('imports', id)

/** Reopens the last schematic, or an empty sheet on the first visit and when it can't be opened. */
async function restore(): Promise<void> {
  const d = await open()
  const [current, sheet, crashed] = await Promise.all([d.get('settings', 'current'), d.get('settings', 'sheet'), d.get('settings', 'crashed')])
  if (sheet === 'wiring') useEditor.setState({ sheet }) // first, or the other view would show for a moment
  let notice: string | null = null
  const stopped = frozen()
  if (stopped) note(null)
  if (current && (current === crashed || current === stopped)) {
    const name = (await d.get('docs', current))?.name
    await Promise.all([d.delete('settings', 'current'), d.delete('settings', 'crashed')])
    if (name) notice = `« ${name} » a arrêté BreadLoom en s’ouvrant. Il est toujours dans « Mes schémas » : tu peux réessayer de l’ouvrir.`
  } else if (current) {
    if (await openDoc(current)) return
    notice = useEditor.getState().notice
  }
  loadDoc(emptyDoc('Nouveau schéma'))
  useEditor.setState({ notice })
}

/**
 * The application has stopped with the schematic on screen. When nothing was changed since it was opened, opening it is what
 * does that: the next start leaves it in the menu, or it would stop again, for ever.
 */
export async function noteCrash(): Promise<void> {
  const { doc, past, future } = useEditor.getState()
  if (!past.length && !future.length) await (await open()).put('settings', doc.id, 'crashed')
}

/** Between a change and its storage, then between two attempts, in milliseconds. */
const SOON = 250, RETRY = 5000
let timer: ReturnType<typeof setTimeout> | undefined
function storeIn(delay: number): void {
  clearTimeout(timer)
  timer = setTimeout(flush, delay)
}
function flush(): void {
  clearTimeout(timer)
  for (const doc of waiting.values()) saveDoc(doc).catch(() => undefined) // said and tried again by saveDoc
}

let tell: (failed: boolean) => void = () => undefined
let failing = false
const askBeforeClosing = (e: BeforeUnloadEvent) => { if (unsaved().length) e.preventDefault() }
function report(failed: boolean): void {
  if (failed !== failing) window[failed ? 'addEventListener' : 'removeEventListener']('beforeunload', askBeforeClosing as EventListener)
  failing = failed
  tell(failed)
}

let asked = false
/** Asks the browser, once, not to clear the schematics when it runs out of room. It is free to refuse: nothing changes then. */
function keepForGood(): void {
  if (asked) return
  asked = true
  void navigator.storage?.persist?.().catch(() => undefined)
}

let started: Promise<void> | null = null

/** Restores the last document, then saves every change shortly after it happens. Starts once. `onState` hears when saving fails, and when it works again. */
export function startAutosave(onState: (failed: boolean) => void): Promise<void> {
  tell = onState
  if (failing) tell(true)
  return (started ??= (async () => {
    try {
      await restore()
    } catch {
      loadDoc(emptyDoc('Nouveau schéma'))
      report(true)
    }
    useEditor.subscribe((s, before) => {
      // Only a preference: when it can't be stored, neither can the schematics, and they say it.
      if (s.sheet !== before.sheet) void open().then((d) => d.put('settings', s.sheet, 'sheet')).catch(() => undefined)
      if (s.doc === before.doc) return
      if (s.doc.id !== before.doc.id) flush() // another schematic was opened: the last one is stored at once
      else keepForGood()
      waiting.set(s.doc.id, s.doc)
      storeIn(SOON)
    })
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush() })
    window.addEventListener('pagehide', () => {
      flush()
      endOpening() // a page that leaves by itself is not frozen
    })
  })())
}
