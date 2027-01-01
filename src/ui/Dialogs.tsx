import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { moduleSymbol, pinsFromText } from '../catalog/module.ts'
import { addModule } from '../core/doc.ts'
import { Thumb } from '../editor/Thumb.tsx'
import FONT_LICENSE from '../export/fonts/OFL.txt?url&no-inline'
import { setMotion, useMotion } from '../motion/motion.ts'
import { commit, startPlacing, useEditor } from '../store/editor.ts'

/** `open` turns false while the dialog is on its way out: closed for the keyboard and the reader, still fading on screen. */
interface Shown { readonly open: boolean }

/** A press on what is around the dialog. Its scroll bar is a part of it, like its backdrop: only the place tells them apart. */
function isBeside(e: PointerEvent<HTMLDialogElement>): boolean {
  const r = e.currentTarget.getBoundingClientRect()
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
}

function Dialog({ title, open, onClose, question, children }: Shown & { title: string; onClose: () => void; /** What the user has to know before answering. */ question?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const d = ref.current!
    if (open && !d.open) d.showModal()
    else if (!open && d.open) {
      d.close()
      // Closed by one of its buttons: the keyboard goes on with the sheet, not with what had opened the dialog.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
  }, [open])
  return (
    <dialog ref={ref} className={question ? 'question' : undefined} role={question ? 'alertdialog' : undefined} aria-label={title} aria-describedby={question ? id : undefined} onClose={onClose} onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => { if (isBeside(e)) e.currentTarget.close() }}>
      <div className="dialog-body"><h2>{title}</h2>{question && <p id={id}>{question}</p>}{children}</div>
    </dialog>
  )
}

/** Asked before a schematic is deleted. « Annuler » comes first, so that Enter alone deletes nothing. */
export function DeleteDialog({ open, name, onClose, onDelete }: Shown & { name: string; onClose: () => void; onDelete: () => void }) {
  return (
    <Dialog title={`Supprimer «\u00a0${name}\u00a0»\u00a0?`} open={open} onClose={onClose}
      question="Le schéma et son câblage seront effacés de ce navigateur. Tu pourras encore annuler tant que cette page reste ouverte.">
      <form method="dialog" className="dialog-actions">
        <button>Annuler</button>
        <button type="button" className="destroy" onClick={onDelete}>Supprimer</button>
      </form>
    </Dialog>
  )
}

export function ModuleDialog({ open }: Shown) {
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const pins = useMemo(() => pinsFromText(text), [text])
  const preview = useMemo(() => ({ customModules: [{ id: 'preview', name: name || 'Module', pins }] }), [name, pins])
  const tooMany = pins.length > 100
  const ready = name.trim() !== '' && pins.length > 0 && !tooMany
  const close = () => useEditor.setState({ moduleDialog: false })
  const create = () => {
    if (!ready) return
    const { doc, kind } = addModule(useEditor.getState().doc, { name: name.trim(), pins })
    commit(doc)
    close()
    startPlacing({ kind, value: name.trim() })
  }
  return (
    <Dialog title="Nouveau module" open={open} onClose={close}>
      <form className="module-form" onSubmit={(e) => { e.preventDefault(); create() }}>
        <div>
          <label className="form-row"><span>Nom</span><input autoFocus value={name} maxLength={60} placeholder="ex. SHT31" onChange={(e) => setName(e.target.value)} /></label>
          <label className="form-row"><span>Broches</span>
            <textarea rows={8} value={text} placeholder={'VCC, GND, SDA, SCL\nou une broche par ligne'} onChange={(e) => setText(e.target.value)} />
          </label>
          <p className="note">{tooMany ? '100 broches au maximum.' : 'Les alimentations se placent en haut, les masses en bas.'}</p>
        </div>
        <div className="module-preview">
          {pins.length > 0 && !tooMany && moduleSymbol('x', { name, pins }) ? <Thumb doc={preview} kind="mod:preview" value={name} detailed /> : <p className="muted">L’aperçu apparaît ici.</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" onClick={close}>Annuler</button>
          <button type="submit" className="primary" disabled={!ready}>Créer et placer</button>
        </div>
      </form>
    </Dialog>
  )
}

const SHORTCUTS: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  ['Dessiner', [['Double-clic ou /', 'Ajouter un composant'], ['Glisser une broche ou un trou', 'Tracer un fil'], ['W', 'Partir d’un fil ou de n’importe où'], ['L', 'Nommer le fil sous le pointeur'], ['X', 'Marquer une broche non utilisée'], ['Échap', 'Annuler ce qui est en cours']]],
  ['Modifier', [['R', 'Tourner'], ['M', 'Miroir'], ['Suppr', 'Supprimer'], ['Flèches', 'Déplacer, fils compris (Maj : loin)'], ['Ctrl + G', 'Grouper les fils (avec Maj : dissocier)'], ['Alt + clic', 'Prendre un seul fil d’un groupe'], ['Clic sur une valeur', 'La changer']]],
  ['Historique et copie', [['Ctrl + Z', 'Annuler'], ['Ctrl + Y', 'Refaire'], ['Ctrl + X', 'Couper'], ['Ctrl + C / V', 'Copier, coller'], ['Ctrl + D', 'Dupliquer'], ['Ctrl + A', 'Tout sélectionner']]],
  ['Voir et simuler', [['Molette ou + et −', 'Zoomer'], ['Clic droit ou espace + glisser', 'Déplacer la vue'], ['F', 'Tout voir'], ['V', 'Schéma ou câblage'], ['S', 'Lancer ou arrêter la simulation'], ['?', 'Ouvrir cette aide']]],
  ['Sans souris', [['Flèches', 'Bouger le curseur'], ['N', 'Composant suivant'], ['P', 'Broche suivante'], ['Entrée', 'Choisir, tracer un fil, poser'], ['Maj + N ou P', 'Revenir au précédent']]],
]

/** What moves can be turned off, for good or until the next visit when nothing can be stored. */
function MotionSwitch() {
  const on = useMotion()
  return (
    <label className="switch-row">
      <span><strong>Animations</strong><small>Par défaut, elles suivent le réglage de ton système.</small></span>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => setMotion(e.target.checked)} />
    </label>
  )
}

export function HelpDialog({ open }: Shown) {
  const close = () => useEditor.setState({ helpDialog: false })
  return (
    <Dialog title="Aide" open={open} onClose={close}>
      {/* First, so that the keyboard starts there: the help would open scrolled down to the switch. */}
      <button type="button" className="dialog-close" onClick={close}>Fermer</button>
      <div className="shortcuts">
        {SHORTCUTS.map(([title, rows]) => (
          <section key={title}><h3>{title}</h3>
            <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          </section>
        ))}
      </div>
      <MotionSwitch />
      <p className="note credit">
        Les composants de la bibliothèque viennent de <a href="https://github.com/fritzing/fritzing-parts" target="_blank" rel="noreferrer">Fritzing</a> et
        d’<a href="https://github.com/adafruit/Fritzing-Library" target="_blank" rel="noreferrer">Adafruit</a>, sous licence{' '}
        <a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noreferrer">CC BY-SA 3.0</a>. Si tu publies un câblage qui les
        contient, cite la source et partage-le sous la même licence.
        <br />
        BreadLoom est un logiciel libre, sous licence MIT. Licences de ce qu’il utilise : <a href="/licenses.txt" target="_blank" rel="noreferrer">bibliothèques</a>,{' '}
        <a href={FONT_LICENSE} target="_blank" rel="noreferrer">police Barlow</a>.
      </p>
    </Dialog>
  )
}
