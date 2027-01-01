import { isBlank } from '../core/doc.ts'
import { addHere } from '../editor/actions.ts'
import { focusSheet } from '../editor/cursor.ts'
import { useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'
import { openExample } from './otherDoc.ts'

/** Two presses closer than this, in milliseconds and in pixels, are a double click for most systems. */
const SOON = 500, NEAR = 8

/** The button goes away at the first click. The second press of a double click is not for what has come in its place. */
function onlyOnce(first: MouseEvent): void {
  const types = ['pointerdown', 'mousedown', 'click', 'dblclick'] as const
  let last = first.timeStamp, again = false
  const listen = (e: MouseEvent) => {
    if (e.type === 'pointerdown') { // the only one that doesn't say how many presses there were
      again = e.timeStamp - last < SOON && Math.hypot(e.clientX - first.clientX, e.clientY - first.clientY) < NEAR
      last = e.timeStamp
    } else again ||= e.detail > 1
    if (again) {
      e.stopPropagation()
      e.preventDefault() // what has just received the keyboard keeps it
    } else if (e.type !== 'pointerdown') for (const type of types) window.removeEventListener(type, listen, true)
  }
  for (const type of types) window.addEventListener(type, listen, true)
}

/**
 * In the middle of a sheet that holds nothing: the ways to begin. It leaves as soon as one is taken. The pointer goes through
 * it, except on its buttons: a double click on the words is one on the sheet. In the page, it comes before the sheet: the
 * keyboard would make it leave on its way to the buttons.
 */
export function EmptySheet() {
  const shown = useEditor((s) => s.mode.type === 'idle' && !s.quickAdd && !s.cursor && isBlank(s.doc, s.sheet))
  const wiring = useEditor((s) => s.sheet === 'wiring')
  return shown && (
    <section className="empty-sheet" aria-labelledby="empty-sheet">
      <h2 id="empty-sheet">Ta feuille est vide</h2>
      <p>{wiring ? 'Commence par glisser une breadboard depuis la gauche, ou double-clique n’importe où.' : 'Double-clique n’importe où pour ajouter un composant, ou glisse-le depuis la gauche.'}</p>
      <div>
        <button type="button" className="primary" onClick={(e) => { onlyOnce(e.nativeEvent); addHere() }}><Icon name="plus" size={16} /> Ajouter un composant</button>
        <button type="button" onClick={(e) => { onlyOnce(e.nativeEvent); void openExample().then(focusSheet) }}><Icon name="file" size={16} /> Voir un exemple</button>
      </div>
    </section>
  )
}
