import { useLayoutEffect, useRef, useState } from 'react'
import { defOf } from '../catalog/index.ts'
import { MAX_TEXT } from '../core/text.ts'
import { labelAt, renameNet, setRef, setValue } from '../editor/actions.ts'
import { play } from '../motion/motion.ts'
import { useEditor, type InlineEdit } from '../store/editor.ts'
import { toScreen } from '../store/view.ts'
import { Pill } from './Moving.tsx'

const close = () => useEditor.setState({ inline: null })

/** Small box over the sheet to change a value, a reference or a net name on the spot. `leaving`: closed, still fading. */
export function InlineEditor({ edit, leaving }: { edit: InlineEdit; leaving: boolean }) {
  const doc = useEditor((s) => s.doc)
  const view = useEditor((s) => s.view)
  const component = edit.type === 'label' ? undefined : doc.components[edit.id]
  const [text, setText] = useState(edit.type === 'label' ? labelAt(edit.at) : (edit.type === 'ref' ? component?.ref : component?.value) ?? '')
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // It says no, once.
  useLayoutEffect(() => { if (error) play(box.current!, 'no', [0, -7, 6, -4, 2, 0].map((x) => ({ translate: `${x}px 0` })), 'quick', { duration: 320, easing: 'ease-out' }) }, [error])
  const p = toScreen(view, edit.at)
  const out = { inert: leaving, 'aria-hidden': leaving || undefined, style: { left: p.x, top: p.y } }
  const gone = leaving ? ' closing' : ''
  const def = component && defOf(doc, component.kind), field = def?.value
  const isWireName = edit.type === 'label' || Boolean(def?.netName) // too long, it is refused and not cut: see setLabel

  if (edit.type === 'value' && field?.type === 'choice') {
    return (
      <div className={`inline-edit choices${gone}`} {...out} role="group" aria-label="Couleur">
        {field.options.map((o, i) => (
          <button key={o.value} type="button" autoFocus={i === 0} aria-pressed={o.value === component!.value}
            onClick={() => { setValue(edit.id, o.value); close() }}>{o.label}</button>
        ))}
        <Pill at="[aria-pressed='true']" when={component!.value} />
      </div>
    )
  }
  const apply = (): boolean => {
    if (edit.type === 'label') {
      renameNet(edit.at, text)
      return true
    }
    const problem = edit.type === 'ref' ? setRef(edit.id, text) : setValue(edit.id, text)
    setError(problem)
    return problem === null
  }
  const names = edit.type === 'label' ? [...new Set(Object.values(doc.labels).map((l) => l.name))].sort() : []
  return (
    <div ref={box} className={`inline-edit${gone}`} {...out}>
      <input autoFocus list={names.length ? 'net-names' : undefined} value={text} maxLength={isWireName ? undefined : MAX_TEXT} aria-invalid={error !== null}
        aria-label={edit.type === 'label' ? 'Nom du fil' : edit.type === 'ref' ? 'Repère' : 'Valeur'}
        placeholder={edit.type === 'label' ? 'Nom du fil, ex. SDA' : ''} size={Math.max(text.length + 2, edit.type === 'label' ? 18 : 8)}
        onFocus={(e) => e.target.select()} onChange={(e) => { setText(e.target.value); setError(null) }}
        onBlur={() => { if (useEditor.getState().inline === edit) { apply(); close() } }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') close()
          if (e.key === 'Enter' && apply()) close()
        }} />
      {names.length > 0 && <datalist id="net-names">{names.map((n) => <option key={n} value={n} />)}</datalist>}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
