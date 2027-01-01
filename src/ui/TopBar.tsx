import { useEffect, useLayoutEffect, useRef } from 'react'
import { cleanText, MAX_TEXT } from '../core/text.ts'
import { act } from '../motion/acts.ts'
import { play } from '../motion/motion.ts'
import { commit, redo, toggleSimulation, undo, useEditor } from '../store/editor.ts'
import { fit, showSheet, zoomCenter } from '../store/view.ts'
import { DocMenu } from './DocMenu.tsx'
import { ExportMenu } from './ExportMenu.tsx'
import { Icon } from './Icon.tsx'
import { IssueMenu } from './IssueMenu.tsx'
import { TextField } from './TextField.tsx'
import { toggleTheme, useDark } from './theme.ts'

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

/**
 * Says that everything is kept, and breathes once when it has just been. Anywhere in the bar, what is `long` leaves the screen
 * when room is short, and is still read out: see styles.css.
 */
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
    <span className={`saved${failed ? ' failed' : ''}`} role="status" ref={words} title={failed ? 'Sauvegarde impossible dans ce navigateur' : undefined}>
      {failed && <Icon name="alert" size={16} />}{failed ? 'Sauvegarde impossible' : 'Enregistré'}<span className="long"> dans ce navigateur</span>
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
  const id = useEditor((s) => s.doc.id)
  const title = useRef<HTMLInputElement>(null)
  const shown = useRef(id)
  useLayoutEffect(() => {
    if (shown.current !== id) play(title.current!, 'name', { opacity: 0, translate: '0 7px' }, 'base')
    shown.current = id
  }, [id])
  const rename = (text: string) => {
    const clean = cleanText(text).trim()
    if (clean && clean !== name) commit({ ...useEditor.getState().doc, name: clean })
    return null
  }
  return (
    <header className="top-bar">
      <TextField ref={title} className="doc-name" aria-label="Nom du schéma" value={name} max={MAX_TEXT} least={8} takesAll onApply={rename} />
      <DocMenu />
      <Saved failed={storageFailed} />
      <div className="sheets" role="group" aria-label="Vue">
        <button type="button" aria-pressed={sheet === 'schematic'} onClick={() => showSheet('schematic')} title="Schéma : symboles normalisés (V pour changer de vue)"><Icon name="symbol" size={17} /><span className="long">Schéma</span></button>
        <button type="button" aria-pressed={sheet === 'wiring'} onClick={() => showSheet('wiring')} title="Câblage : vrais composants sur breadboard (V pour changer de vue)"><Icon name="breadboard" size={17} /><span className="long">Câblage</span></button>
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
      <button type="button" className={`bar-button text${simulating ? ' simulating' : ''}`} onClick={toggleSimulation} title={simulating ? 'Arrêter la simulation (S)' : 'Simuler : tensions, courants et LED allumées (S)'}>
        <Icon name={simulating ? 'stop' : 'play'} size={17} /><span className="long">{simulating ? 'Arrêter' : 'Simuler'}</span>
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
