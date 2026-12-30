import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { emptyDoc } from '../core/commands.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { act } from '../motion/acts.ts'
import { play } from '../motion/motion.ts'
import { commit, fit, loadDoc, redo, showSheet, toggleSimulation, undo, useEditor, zoomCenter } from '../store/editor.ts'
import { listDocs, openBackup, openDoc, saveDoc, type SavedDoc } from '../store/storage.ts'
import { ExportMenu } from './ExportMenu.tsx'
import { Icon } from './Icon.tsx'
import { IssueMenu } from './IssueMenu.tsx'
import { growFromButton } from './menu.ts'
import { toggleTheme, useDark } from './theme.ts'

/** Without storage the menu still works: the top bar already says that nothing is saved. */
const saveCurrent = () => saveDoc(useEditor.getState().doc).catch(() => undefined)

const MAX_BACKUP = 100_000_000

function DocMenu() {
  const [docs, setDocs] = useState<SavedDoc[]>([])
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const current = useEditor((s) => s.doc.id)
  const open = (action: () => void | Promise<unknown>) => async () => {
    menu.current?.hidePopover()
    await saveCurrent() // the current schematic first: its last change may not be stored yet
    await action()
    await saveCurrent()
  }
  const openFile = async (file: File) => {
    const opened = file.size <= MAX_BACKUP && await file.text().then(openBackup).catch(() => false)
    useEditor.setState(opened ? { notice: null, info: `Ouvert : ${useEditor.getState().doc.name}` } : { notice: `${file.name} : ce fichier n’est pas un schéma BreadLoom, ou il est abîmé.` })
  }
  return (
    <>
      <button type="button" className="bar-button" popoverTarget="doc-menu" aria-label="Mes schémas"><Icon name="down" size={16} /></button>
      <div id="doc-menu" className="menu" popover="auto" ref={menu} onBeforeToggle={growFromButton} onToggle={(e) => { if (e.newState === 'open') listDocs().then(setDocs, () => setDocs([])) }}>
        <button type="button" onClick={open(() => loadDoc(emptyDoc('Nouveau schéma')))}><Icon name="plus" size={16} /> Nouveau schéma</button>
        <button type="button" title="Copie de sécurité faite avec Exporter (.json)" onClick={() => input.current!.click()}><Icon name="open" size={16} /> Ouvrir un fichier…</button>
        <button type="button" onClick={open(() => loadDoc(plantGptNode()))}><Icon name="file" size={16} /> Exemple : nœud Plant-GPT</button>
        {docs.length > 0 && <p className="menu-title">Mes schémas</p>}
        <div className="menu-list">
          {docs.map((d) => (
            <button key={d.id} type="button" aria-current={d.id === current} onClick={open(() => openDoc(d.id))}>
              <span className="grow">{d.name}</span>
              <time>{new Date(d.savedAt).toLocaleString('fr', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
            </button>
          ))}
        </div>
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
    const clean = text?.trim()
    if (clean && clean !== name) commit({ ...useEditor.getState().doc, name: clean.slice(0, 200) })
    setText(null)
  }
  return (
    <header className="top-bar">
      <img src="/favicon.svg" width={24} height={24} alt="" />
      <input ref={title} className="doc-name" aria-label="Nom du schéma" value={text ?? name} size={Math.max((text ?? name).length, 8)}
        onChange={(e) => setText(e.target.value)} onBlur={rename}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }} />
      <DocMenu />
      <Saved failed={storageFailed} />
      <div className="sheets" role="group" aria-label="Vue">
        <button type="button" aria-pressed={sheet === 'schematic'} onClick={() => showSheet('schematic')} title="Symboles normalisés (V pour changer de vue)"><Icon name="symbol" size={17} /> Schéma</button>
        <button type="button" aria-pressed={sheet === 'wiring'} onClick={() => showSheet('wiring')} title="Vrais composants sur breadboard (V pour changer de vue)"><Icon name="breadboard" size={17} /> Câblage</button>
      </div>
      <span className="grow" />
      <button ref={undoButton} type="button" className="bar-button" onClick={undo} disabled={!canUndo} title="Annuler (Ctrl+Z)" aria-label="Annuler"><Icon name="undo" /></button>
      <button ref={redoButton} type="button" className="bar-button" onClick={redo} disabled={!canRedo} title="Refaire (Ctrl+Y)" aria-label="Refaire"><Icon name="redo" /></button>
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
