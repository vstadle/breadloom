import { useEffect, useRef, useState } from 'react'
import { emptyDoc, isBlank } from '../core/doc.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { LEAVES, useLeaving, useLeavingOne } from '../motion/lists.ts'
import { useEditor } from '../store/editor.ts'
import { deleteDoc, isStored, listDocs, openBackup, openDoc, restoreDoc, saveDoc, type SavedDoc, type StoredDoc } from '../store/storage.ts'
import { loadDoc } from '../store/view.ts'
import { DeleteDialog } from './Dialogs.tsx'
import { Icon } from './Icon.tsx'
import { growFromButton, useClosingGap } from './menu.ts'

/** Without storage the menu still works: the top bar already says that nothing is saved. */
const saveCurrent = (): Promise<void> => saveDoc(useEditor.getState().doc).catch(() => undefined)
/** The sheet of the first visit, left as it was: there is nothing to keep. */
function isUntouched(): boolean {
  const { doc, past } = useEditor.getState()
  return !past.length && !isStored(doc.id) && isBlank(doc, 'schematic') && isBlank(doc, 'wiring')
}

const MAX_BACKUP = 100_000_000

interface Removed {
  readonly stored: StoredDoc
  /** What was opened in its place, when it was the one on screen. */
  readonly instead: SchematicDoc | null
  /** That is an empty sheet, for want of another schematic. */
  readonly filler: boolean
}

export function DocMenu() {
  const [docs, setDocs] = useState<SavedDoc[]>([])
  const refresh = () => listDocs().then(setDocs, () => setDocs([]))
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const current = useEditor((s) => s.doc.id)
  const open = (action: () => void | Promise<unknown>) => async () => {
    menu.current?.hidePopover()
    if (!isUntouched()) await saveCurrent() // the current schematic first: its last change may not be stored yet
    await action()
    await saveCurrent()
  }

  // A deletion can be undone as long as the page is open, the last one first.
  const [removed, setRemoved] = useState<readonly Removed[]>([])
  const stack = useRef(removed)
  const setStack = (to: readonly Removed[]) => { stack.current = to; setRemoved(to) }
  const last = removed.at(-1)
  const list = useRef<HTMLUListElement>(null), undoRemoval = useRef<HTMLButtonElement>(null)
  const listed = useLeaving(docs, (d) => d.id)
  const holdPlaces = useClosingGap(list, 'li', listed.length)
  /** One after the other, however fast they are asked for. */
  const queue = useRef(Promise.resolve())
  const alter = (change: () => Promise<void>, failure: string) => {
    queue.current = queue.current.then(async () => {
      useEditor.setState({ info: null, notice: null })
      holdPlaces()
      await change().catch(() => useEditor.setState({ info: null, notice: failure }))
      await refresh()
    })
  }
  const remove = (id: Id) => alter(async () => {
    const { doc } = useEditor.getState()
    let instead: SchematicDoc | null = null, filler = false
    if (doc.id === id) {
      await saveDoc(doc) // its last change may not be stored yet, and must come back with it
      let opened = false
      for (const other of docs) opened ||= other.id !== id && await openDoc(other.id)
      if (!opened) {
        loadDoc(emptyDoc('Nouveau schéma'))
        await saveCurrent()
      }
      instead = useEditor.getState().doc
      filler = !opened
    }
    const stored = await deleteDoc(id)
    if (stored) setStack([...stack.current, { stored, instead, filler }])
  }, 'Ce schéma n’a pas pu être supprimé.')
  const putBack = () => alter(async () => {
    const back = stack.current.at(-1)
    if (!back) return
    const { stored, instead, filler } = back
    const alone = await restoreDoc(stored)
    setStack(stack.current.slice(0, -1))
    if (!stack.current.length) returned.current = stored.id
    const { doc } = useEditor.getState()
    if (instead?.id === doc.id) {
      await openDoc(stored.id)
      if (filler && doc === instead) await deleteDoc(doc.id)
    }
    if (!alone) useEditor.setState({ info: `« ${stored.name} » avait changé ailleurs entre-temps : c’est la version la plus récente qui est gardée.` })
  }, 'Ce schéma n’a pas pu être rétabli.')
  const [asked, setAsked] = useState<SavedDoc | null>(null)
  const question = useLeavingOne(asked, LEAVES.dialog)
  // The keyboard stays in the menu: the undo when a row is gone, the row that comes back when the undo is.
  const returned = useRef<Id | null>(null)
  useEffect(() => {
    if (!returned.current || !docs.some((d) => d.id === returned.current)) return
    list.current?.querySelector<HTMLElement>(`[data-doc="${CSS.escape(returned.current)}"] button`)?.focus()
    returned.current = null
  }, [docs])
  const deletions = useRef(0)
  useEffect(() => {
    if (removed.length > deletions.current) undoRemoval.current?.focus()
    deletions.current = removed.length
  }, [removed])

  /** When what is stored can't be opened, openDoc says why. Here, the storage itself has failed. */
  const openSaved = ({ id, name }: SavedDoc) => openDoc(id).catch(() => useEditor.setState({ info: null, notice: `« ${name} » n’a pas pu être ouvert. Recharge la page, puis réessaie.` }))
  const openFile = async (file: File) => {
    useEditor.setState({ notice: null })
    const opened = file.size <= MAX_BACKUP && await file.text().then(openBackup).catch(() => false)
    if (opened) useEditor.setState({ notice: null, info: `Ouvert : ${useEditor.getState().doc.name}` })
    else if (!useEditor.getState().notice) useEditor.setState({ notice: `${file.name} : ce fichier n’est pas un schéma BreadLoom, ou il est abîmé.` }) // openBackup may have said better
  }
  return (
    <>
      <button type="button" className="bar-button" popoverTarget="doc-menu" title="Mes schémas : en ouvrir un, en commencer un autre" aria-label="Mes schémas"><Icon name="down" size={16} /></button>
      <div id="doc-menu" className="menu" popover="auto" ref={menu} onBeforeToggle={growFromButton} onToggle={(e) => { if (e.newState === 'open') void refresh(); else setAsked(null) /* closed by the message of TooSmall */ }}>
        <button type="button" className="menu-item" onClick={open(() => loadDoc(emptyDoc('Nouveau schéma')))}><Icon name="plus" size={16} /> Nouveau schéma</button>
        <button type="button" className="menu-item" title="Copie de sécurité faite avec Exporter (.json)" onClick={() => input.current!.click()}><Icon name="open" size={16} /> Ouvrir un fichier…</button>
        {docs.length > 0 && <p className="menu-title">Mes schémas</p>}
        <ul className="menu-list docs" ref={list}>
          {listed.map(({ item: d, leaving }) => (
            <li key={d.id} data-doc={d.id} className={leaving ? 'leaving' : undefined} inert={leaving}>
              <button type="button" className="menu-item" aria-current={d.id === current} onClick={open(() => openSaved(d))}>
                <span className="grow">{d.name}</span>
                <time>{new Date(d.savedAt).toLocaleString('fr', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
              </button>
              <button type="button" className="menu-item delete" title="Supprimer" aria-label={`Supprimer ${d.name}`} onClick={() => setAsked(d)}><Icon name="trash" size={15} /></button>
            </li>
          ))}
        </ul>
        <div role="status">
          {last && (
            <p className="removed"><span className="name">« {last.stored.name} »</span><span className="grow"> supprimé</span>
              <button type="button" className="menu-item" ref={undoRemoval} aria-label="Annuler la suppression" title="Possible tant que cette page reste ouverte" onClick={putBack}>Annuler</button></p>
          )}
        </div>
        {/* Inside the menu, which would close under it otherwise. */}
        {question && <DeleteDialog open={!question.leaving} name={question.item.name} onClose={() => setAsked(null)} onDelete={() => { setAsked(null); remove(question.item.id) }} />}
      </div>
      <input ref={input} type="file" accept=".json,application/json" hidden aria-label="Fichier de schéma" onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = '' // the same file can be chosen again
        if (file) void open(() => openFile(file))()
      }} />
    </>
  )
}
