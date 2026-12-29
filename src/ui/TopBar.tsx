import { useRef, useState } from 'react'
import { emptyDoc } from '../core/commands.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { commit, fit, loadDoc, redo, showSheet, toggleSimulation, undo, useEditor, zoomCenter } from '../store/editor.ts'
import { listDocs, openBackup, openDoc, saveDoc, type SavedDoc } from '../store/storage.ts'
import { ExportMenu } from './ExportMenu.tsx'
import { Icon } from './Icon.tsx'
import { IssueMenu } from './IssueMenu.tsx'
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
      <div id="doc-menu" className="menu" popover="auto" ref={menu} onToggle={(e) => { if (e.newState === 'open') listDocs().then(setDocs, () => setDocs([])) }}>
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

export function TopBar({ storageFailed }: { storageFailed: boolean }) {
  const name = useEditor((s) => s.doc.name)
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const sheet = useEditor((s) => s.sheet)
  const zoom = useEditor((s) => s.view.zoom)
  const simulating = useEditor((s) => s.simulating)
  const dark = useDark()
  const [text, setText] = useState<string | null>(null)
  const rename = () => {
    const clean = text?.trim()
    if (clean && clean !== name) commit({ ...useEditor.getState().doc, name: clean.slice(0, 200) })
    setText(null)
  }
  return (
    <header className="top-bar">
      <img src="/favicon.svg" width={24} height={24} alt="" />
      <input className="doc-name" aria-label="Nom du schéma" value={text ?? name} size={Math.max((text ?? name).length, 8)}
        onChange={(e) => setText(e.target.value)} onBlur={rename}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }} />
      <DocMenu />
      <span className={`saved${storageFailed ? ' failed' : ''}`} role="status">
        {storageFailed ? 'Sauvegarde impossible dans ce navigateur' : 'Enregistré dans ce navigateur'}
      </span>
      <div className="sheets" role="group" aria-label="Vue">
        <button type="button" aria-pressed={sheet === 'schematic'} onClick={() => showSheet('schematic')} title="Symboles normalisés (V pour changer de vue)"><Icon name="symbol" size={17} /> Schéma</button>
        <button type="button" aria-pressed={sheet === 'wiring'} onClick={() => showSheet('wiring')} title="Vrais composants sur breadboard (V pour changer de vue)"><Icon name="breadboard" size={17} /> Câblage</button>
      </div>
      <span className="grow" />
      <button type="button" className="bar-button" onClick={undo} disabled={!canUndo} title="Annuler (Ctrl+Z)" aria-label="Annuler"><Icon name="undo" /></button>
      <button type="button" className="bar-button" onClick={redo} disabled={!canRedo} title="Refaire (Ctrl+Y)" aria-label="Refaire"><Icon name="redo" /></button>
      <span className="bar-gap" />
      <button type="button" className="bar-button" onClick={() => zoomCenter(1 / 1.25)} title="Réduire" aria-label="Réduire"><Icon name="minus" /></button>
      <span className="zoom">{Math.round(zoom * 100)} %</span>
      <button type="button" className="bar-button" onClick={() => zoomCenter(1.25)} title="Agrandir" aria-label="Agrandir"><Icon name="plus" /></button>
      <button type="button" className="bar-button" onClick={fit} title="Tout voir (F)" aria-label="Tout voir"><Icon name="fit" /></button>
      <span className="bar-gap" />
      <button type="button" className={`bar-button text${simulating ? ' simulating' : ''}`} onClick={toggleSimulation} title="Tensions, courants et LED allumées (S)">
        <Icon name={simulating ? 'stop' : 'play'} size={17} /> {simulating ? 'Arrêter' : 'Simuler'}
      </button>
      <IssueMenu />
      <ExportMenu />
      <button type="button" className="bar-button" onClick={toggleTheme} title={dark ? 'Thème clair' : 'Thème sombre'} aria-label={dark ? 'Thème clair' : 'Thème sombre'}><Icon name={dark ? 'sun' : 'moon'} /></button>
      <button type="button" className="bar-button" onClick={() => useEditor.setState({ helpDialog: true })} title="Aide et raccourcis (?)" aria-label="Aide"><Icon name="help" /></button>
    </header>
  )
}
