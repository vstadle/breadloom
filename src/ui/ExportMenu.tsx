import { useEffect, useRef, useState } from 'react'
import type { Format } from '../export/index.ts'
import { load, NotLoaded } from '../export/load.ts'
import { fileName } from '../export/page.ts'
import { seenOf } from '../layers/seen.ts'
import { QUIET, useEditor } from '../store/editor.ts'
import { Icon, type IconName } from './Icon.tsx'
import { growFromButton } from './menu.ts'

const FORMATS: readonly { readonly format: Format; readonly label: string; readonly about: string; readonly icon: IconName }[] = [
  { format: 'pdf', label: 'PDF', about: 'page A4, pour un rapport', icon: 'file' },
  { format: 'png', label: 'Image PNG', about: 's’ouvre partout', icon: 'image' },
  { format: 'svg', label: 'Image SVG', about: 'nette à toute taille', icon: 'image' },
]

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000) // the browser may still be reading it
}

export function ExportMenu() {
  const menu = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  /** The file is there: a check takes the place of the arrow for a moment. */
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), 1600)
    return () => clearTimeout(timer)
  }, [done])
  const wiring = useEditor((s) => s.sheet === 'wiring')
  const empty = useEditor((s) => (s.sheet === 'wiring' ? [s.doc.wiring.parts, s.doc.wiring.boards, s.doc.wiring.wires] : [s.doc.components, s.doc.wires, s.doc.labels, s.doc.noConnects])
    .every((items) => Object.keys(items).length === 0))

  const noParts = useEditor((s) => Object.keys(s.doc.components).length === 0)

  const run = async (format: Format) => {
    menu.current?.hidePopover()
    setBusy(true)
    setDone(false)
    useEditor.setState({ ...QUIET, info: 'Préparation du fichier…' })
    try {
      const { exportView } = await load(import('../export/index.ts')) // only fetched by those who export
      const { doc, sheet, levels, faintness } = useEditor.getState()
      const result = await exportView(doc, sheet, format, { levels, faintness })
      const partly = Object.keys(seenOf(doc, levels).doc.components).length < Object.keys(doc.components).length
      const left = partly ? ' Les calques cachés n’y sont pas.' : ''
      if (result) download(result.blob, result.file)
      setDone(Boolean(result))
      useEditor.setState(result?.missing.length
        ? { info: null, notice: `Exporté, mais l’image de ${result.missing.join(', ')} n’a pas pu être lue : un dessin simple la remplace.${left}` }
        : { info: result ? `Exporté : ${result.file}${left && `.${left}`}` : partly ? 'Rien à exporter : tout est dans des calques cachés.' : 'Cette vue est vide.' })
    } catch (e) {
      console.warn(e)
      useEditor.setState({ info: null, notice: e instanceof NotLoaded ? e.message : 'L’export n’a pas abouti. Réessaie, ou choisis un autre format.' })
    }
    setBusy(false)
  }
  const kicad = async () => {
    menu.current?.hidePopover()
    try {
      const { toKicad } = await load(import('../export/kicad.ts'))
      const { doc } = useEditor.getState()
      const file = fileName(doc.name, null, 'kicad_sch')
      download(new Blob([toKicad(doc)], { type: 'application/octet-stream' }), file)
      setDone(true)
      useEditor.setState({ ...QUIET, info: `Exporté : ${file}. Ouvre-le avec KiCad 8 ou une version plus récente.` })
    } catch (e) {
      console.warn(e)
      useEditor.setState({ ...QUIET, notice: e instanceof NotLoaded ? e.message : 'L’export pour KiCad n’a pas abouti.' })
    }
  }
  const backup = () => {
    menu.current?.hidePopover()
    const { doc } = useEditor.getState()
    const file = fileName(doc.name, null, 'json')
    download(new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' }), file)
    setDone(true)
    useEditor.setState({ ...QUIET, info: `Exporté : ${file}` })
  }
  return (
    <>
      <button type="button" className={`bar-button text${busy ? ' working' : ''}`} popoverTarget="export-menu" disabled={busy} title="Exporter : PDF, image, KiCad ou copie de sécurité"><Icon key={done ? 'done' : 'idle'} name={done ? 'check' : 'export'} size={17} /><span className="long">Exporter</span></button>
      <div id="export-menu" className="menu right" popover="auto" ref={menu} onBeforeToggle={growFromButton}>
        <p className="menu-title">{wiring ? 'Vue Câblage' : 'Vue Schéma'}</p>
        {empty && <p className="empty indent">Cette vue est vide.</p>}
        {!empty && FORMATS.map((f) => (
          <button key={f.format} type="button" className="menu-item" onClick={() => void run(f.format)}><Icon name={f.icon} size={16} /><span className="grow">{f.label}</span><small>{f.about}</small></button>
        ))}
        {!noParts && (
          <>
            <p className="menu-title">Continuer dans un autre logiciel</p>
            <button type="button" className="menu-item" title="Le schéma, avec ses symboles et ses connexions" onClick={() => void kicad()}><Icon name="symbol" size={16} /><span className="grow">Schéma KiCad</span><small>KiCad 8 ou plus</small></button>
          </>
        )}
        <p className="menu-title">Copie de sécurité</p>
        <button type="button" className="menu-item" title="À rouvrir plus tard avec Mes schémas, Ouvrir un fichier" onClick={backup}><Icon name="copy" size={16} /><span className="grow">Fichier .json</span><small>les deux vues</small></button>
      </div>
    </>
  )
}
