import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { emptyDoc } from '../core/commands.ts'
import { cleanText, MAX_TEXT } from '../core/text.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { act } from '../motion/acts.ts'
import { useLeaving, useLeavingOne } from '../motion/lists.ts'
import { play } from '../motion/motion.ts'
import { commit, fit, loadDoc, redo, showSheet, toggleSimulation, undo, useEditor, zoomCenter } from '../store/editor.ts'
import { deleteDoc, listDocs, openBackup, openDoc, restoreDoc, saveDoc, type SavedDoc, type StoredDoc } from '../store/storage.ts'
import { DeleteDialog } from './Dialogs.tsx'
import { ExportMenu } from './ExportMenu.tsx'
import { Icon } from './Icon.tsx'
import { IssueMenu } from './IssueMenu.tsx'
import { growFromButton, useClosingGap } from './menu.ts'
import { toggleTheme, useDark } from './theme.ts'

/** Without storage the menu still works: the top bar already says that nothing is saved. */
const saveCurrent = () => saveDoc(useEditor.getState().doc).catch(() => undefined)

const MAX_BACKUP = 100_000_000

interface Removed {
  readonly stored: StoredDoc
  /** What was opened in its place, when it was the one on screen. */
  readonly instead: SchematicDoc | null
  /** That is an empty sheet, for want of another schematic. */
  readonly filler: boolean
}

function DocMenu() {
  const [docs, setDocs] = useState<SavedDoc[]>([])
  const refresh = () => listDocs().then(setDocs, () => setDocs([]))
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const current = useEditor((s) => s.doc.id)
  const open = (action: () => void | Promise<unknown>) => async () => {
    menu.current?.hidePopover()
    await saveCurrent() // the current schematic first: its last change may not be stored yet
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
  const question = useLeavingOne(asked, 170) // as long as the way out of a dialog: see chrome.css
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
      <button type="button" className="bar-button" popoverTarget="doc-menu" aria-label="Mes schémas"><Icon name="down" size={16} /></button>
      <div id="doc-menu" className="menu" popover="auto" ref={menu} onBeforeToggle={growFromButton} onToggle={(e) => { if (e.newState === 'open') void refresh() }}>
        <button type="button" onClick={open(() => loadDoc(emptyDoc('Nouveau schéma')))}><Icon name="plus" size={16} /> Nouveau schéma</button>
        <button type="button" title="Copie de sécurité faite avec Exporter (.json)" onClick={() => input.current!.click()}><Icon name="open" size={16} /> Ouvrir un fichier…</button>
        <button type="button" onClick={open(() => loadDoc(plantGptNode()))}><Icon name="file" size={16} /> Exemple : nœud Plant-GPT</button>
        {docs.length > 0 && <p className="menu-title">Mes schémas</p>}
        <ul className="menu-list docs" ref={list}>
          {listed.map(({ item: d, leaving }) => (
            <li key={d.id} data-doc={d.id} className={leaving ? 'leaving' : undefined} inert={leaving}>
              <button type="button" aria-current={d.id === current} onClick={open(() => openSaved(d))}>
                <span className="grow">{d.name}</span>
                <time>{new Date(d.savedAt).toLocaleString('fr', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
              </button>
              <button type="button" className="delete" title="Supprimer" aria-label={`Supprimer ${d.name}`} onClick={() => setAsked(d)}><Icon name="trash" size={15} /></button>
            </li>
          ))}
        </ul>
        <div role="status">
          {last && (
            <p className="removed"><span className="name">« {last.stored.name} »</span><span className="grow"> supprimé</span>
              <button type="button" ref={undoRemoval} aria-label="Annuler la suppression" title="Possible tant que cette page reste ouverte" onClick={putBack}>Annuler</button></p>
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

/** Zoom, as a number that slides in the direction it goes. While it runs, during a zoom, the digits are movement enough. */
function Zoom() {
  const percent = useEditor((s) => Math.round(s.view.zoom * 100))
  const box = useRef<HTMLSpanElement>(null)
  const last = useRef({ percent, at: 0 })
  useLayoutEffect(() => {
    const { percent: before, at } = last.current
    if (before === percent) return
    const now = performance.now()
    if (now - at > 160) play(box.current!, 'count', { translate: `0 ${percent > before ? 9 : -9}px`, opacity: 0.15 }, 'quick')
    last.current = { percent, at: now }
  }, [percent])
  return <span className="zoom"><span ref={box}>{percent} %</span></span>
}

/** The time after a change when it is stored, in milliseconds: see startAutosave. */
const STORED = 300

/** Says that everything is kept, and breathes once when it has just been. */
function Saved({ failed }: { failed: boolean }) {
  const doc = useEditor((s) => s.doc)
  const words = useRef<HTMLSpanElement>(null)
  const opened = useRef(doc.id)
  useEffect(() => {
    if (failed || opened.current !== doc.id) {
      opened.current = doc.id // just opened: nothing was changed yet
      return
    }
    const timer = setTimeout(() => play(words.current!, 'breath', [{}, { opacity: 0.3, offset: 0.35 }, {}], 'scene', { easing: 'ease-in-out' }), STORED)
    return () => clearTimeout(timer)
  }, [doc, failed])
  return (
    <span className={`saved${failed ? ' failed' : ''}`} role="status" ref={words}>
      {failed ? 'Sauvegarde impossible dans ce navigateur' : 'Enregistré dans ce navigateur'}
    </span>
  )
}

/** The undo and redo buttons turn whenever something is undone, with the keyboard too. */
function useTurns() {
  const undoButton = useRef<HTMLButtonElement>(null), redoButton = useRef<HTMLButtonElement>(null)
  useEffect(() => useEditor.subscribe((s, before) => {
    if (s.doc === before.doc || s.doc.id !== before.doc.id) return
    if (s.future.length > before.future.length) act(undoButton.current)
    else if (s.future.length < before.future.length && s.past.length > before.past.length && s.doc === before.future[0]) act(redoButton.current)
  }), [])
  return { undoButton, redoButton }
}

export function TopBar({ storageFailed }: { storageFailed: boolean }) {
  const name = useEditor((s) => s.doc.name)
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const sheet = useEditor((s) => s.sheet)
  const simulating = useEditor((s) => s.simulating)
  const dark = useDark()
  const { undoButton, redoButton } = useTurns()
  const [text, setText] = useState<string | null>(null)
  const id = useEditor((s) => s.doc.id)
  const title = useRef<HTMLInputElement>(null)
  const shown = useRef(id)
  useLayoutEffect(() => {
    if (shown.current !== id) play(title.current!, 'name', { opacity: 0, translate: '0 7px' }, 'base')
    shown.current = id
  }, [id])
  const rename = () => {
    const clean = cleanText(text ?? '').trim()
    if (clean && clean !== name) commit({ ...useEditor.getState().doc, name: clean })
    setText(null)
  }
  return (
    <header className="top-bar">
      <input ref={title} className="doc-name" aria-label="Nom du schéma" value={text ?? name} maxLength={MAX_TEXT} size={Math.max((text ?? name).length, 8)}
        onChange={(e) => setText(e.target.value)} onBlur={rename}
        onKeyDown={(e) => {
          if (e.key === 'Escape') flushSync(() => setText(null)) // before the field is left, which applies what it holds
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        }} />
      <DocMenu />
      <Saved failed={storageFailed} />
      <div className="sheets" role="group" aria-label="Vue">
        <button type="button" aria-pressed={sheet === 'schematic'} onClick={() => showSheet('schematic')} title="Symboles normalisés (V pour changer de vue)"><Icon name="symbol" size={17} /> Schéma</button>
        <button type="button" aria-pressed={sheet === 'wiring'} onClick={() => showSheet('wiring')} title="Vrais composants sur breadboard (V pour changer de vue)"><Icon name="breadboard" size={17} /> Câblage</button>
      </div>
      <span className="grow" />
      <button ref={undoButton} type="button" className="bar-button" onClick={undo} disabled={!canUndo} title="Annuler (Ctrl + Z)" aria-label="Annuler"><Icon name="undo" /></button>
      <button ref={redoButton} type="button" className="bar-button" onClick={redo} disabled={!canRedo} title="Refaire (Ctrl + Y)" aria-label="Refaire"><Icon name="redo" /></button>
      <span className="bar-gap" />
      <button type="button" className="bar-button" onClick={() => zoomCenter(1 / 1.25)} title="Réduire" aria-label="Réduire"><Icon name="minus" /></button>
      <Zoom />
      <button type="button" className="bar-button" onClick={() => zoomCenter(1.25)} title="Agrandir" aria-label="Agrandir"><Icon name="plus" /></button>
      <button type="button" className="bar-button" onClick={fit} title="Tout voir (F)" aria-label="Tout voir"><Icon name="fit" /></button>
      <span className="bar-gap" />
      <button type="button" className={`bar-button text${simulating ? ' simulating' : ''}`} onClick={toggleSimulation} title="Tensions, courants et LED allumées (S)">
        <Icon name={simulating ? 'stop' : 'play'} size={17} /> {simulating ? 'Arrêter' : 'Simuler'}
      </button>
      <IssueMenu />
      <ExportMenu />
      <button type="button" className="bar-button" onClick={(e) => toggleTheme(e.currentTarget)} title={dark ? 'Thème clair' : 'Thème sombre'} aria-label={dark ? 'Thème clair' : 'Thème sombre'}>
        <span className={`sky ${dark ? 'dark' : 'light'}`}><Icon name="sun" /><Icon name="moon" /></span>
      </button>
      <button type="button" className="bar-button" onClick={() => useEditor.setState({ helpDialog: true })} title="Aide et raccourcis (?)" aria-label="Aide"><Icon name="help" /></button>
    </header>
  )
}
