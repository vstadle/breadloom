import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Id } from '../core/types.ts'
import {
  addLayer, isReal, layerIds, levelOf, MAX_LAYER_NAME, NEXT_LEVEL, NO_LAYER, othersLevel, partsOf, removeLayer, renameLayer, type Level,
} from '../layers/layers.ts'
import { chooseLayer, commit, currentLayer, select, setLevel, setOthers, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'

const STATE: Readonly<Record<Level, string>> = { full: 'visible', faint: 'transparent', hidden: 'caché' }
const CLICK: Readonly<Record<Level, string>> = { full: 'Cacher', hidden: 'Afficher en transparence', faint: 'Afficher normalement' }
const OTHERS: readonly (readonly [Level, string])[] = [['full', 'Visibles'], ['faint', 'Transparents'], ['hidden', 'Cachés']]

function NameInput({ id, name, onDone }: { id: Id; name: string; onDone: () => void }) {
  return (
    <input className="layer-name" aria-label="Nom du calque" defaultValue={name} maxLength={MAX_LAYER_NAME} autoFocus onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        const { doc } = useEditor.getState()
        const renamed = renameLayer(doc, id, e.currentTarget.value)
        if (renamed !== doc) commit(renamed)
        onDone()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        const input = e.currentTarget, row = input.closest('li')
        if (e.key === 'Escape') input.value = name
        else if (e.key !== 'Enter') return
        flushSync(() => input.blur())
        row?.querySelector<HTMLElement>('.layer-name')?.focus() // the keyboard stays on the row
      }} />
  )
}

/** The layers of the circuit: what each one shows, and which one receives the new parts. */
export function LayerPanel() {
  const doc = useEditor((s) => s.doc)
  const current = useEditor(currentLayer)
  const levels = useEditor((s) => s.levels)
  const faintness = useEditor((s) => s.faintness)
  const selected = useEditor((s) => [...s.selection].some((id) => s.doc.components[id] && isReal(s.doc, s.doc.components[id])))
  const [renaming, setRenaming] = useState<Id | null>(null)
  const list = useRef<HTMLUListElement>(null)

  const rows = layerIds(doc).map((id) => ({ id, name: doc.layers.find((l) => l.id === id)?.name ?? 'Sans calque', parts: partsOf(doc, id), level: levelOf(levels, id) }))
    .filter((r) => r.id !== NO_LAYER || (doc.layers.length > 0 && (r.parts.length > 0 || current === NO_LAYER)))
  const others = othersLevel(doc, current, levels)

  /** A layer that comes or goes doesn't end « Cachés » or « Transparents »: it applies around the new current one. */
  const keepOthers = () => { if (others && others !== 'full') setOthers(others) }
  const add = () => {
    const { selection } = useEditor.getState()
    const added = addLayer(doc, selection)
    commit(added.doc)
    chooseLayer(added.id)
    keepOthers()
    flushSync(() => setRenaming(added.id))
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }
  const drop = (id: Id) => {
    commit(removeLayer(doc, id))
    chooseLayer(NO_LAYER)
    setLevel(NO_LAYER, 'full') // its parts must not vanish with it
    keepOthers()
  }

  return (
    <section className="layers" aria-label="Calques">
      <div className="layers-title">
        <h2>Calques</h2>
        <button type="button" className="layer-tool" aria-label="Nouveau calque" title={selected ? 'Nouveau calque avec la sélection' : 'Nouveau calque'} onClick={add}><Icon name="plus" size={16} /></button>
      </div>
      {rows.length === 0 && <p className="note">Sélectionne des composants, puis + pour les ranger dans un calque.</p>}
      {rows.length > 0 && (
        <ul ref={list}>
          {rows.map(({ id, name, parts, level }) => (
            <li key={id} className={level} aria-current={id === current || undefined}>
              <button type="button" className="layer-tool eye" aria-label={`${name} : ${STATE[level]}`} title={CLICK[level]} onClick={() => setLevel(id, NEXT_LEVEL[level])}><Icon name={level === 'hidden' ? 'eyeOff' : 'eye'} size={17} /></button>
              {renaming === id ? <NameInput id={id} name={name} onDone={() => setRenaming(null)} /> : (
                <button type="button" className="layer-name" aria-pressed={id === current} title={name}
                  onClick={() => chooseLayer(id)} onDoubleClick={() => { if (id !== NO_LAYER) setRenaming(id) }}>{name}</button>
              )}
              {id === current && id !== NO_LAYER && renaming !== id && (
                <>
                  <button type="button" className="layer-tool" aria-label="Renommer le calque" title="Renommer" onClick={() => setRenaming(id)}><Icon name="pencil" size={15} /></button>
                  <button type="button" className="layer-tool" aria-label="Supprimer le calque" title="Supprimer le calque (ses composants restent)" onClick={() => drop(id)}><Icon name="trash" size={15} /></button>
                </>
              )}
              <button type="button" className="layer-count" disabled={parts.length === 0} aria-label={`Sélectionner les composants de ${name}`} title="Sélectionner ses composants" onClick={() => select(parts)}>{parts.length}</button>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 1 && (
        <div className="layers-others">
          <span aria-hidden="true">Autres calques</span>
          <div role="group" aria-label="Autres calques">
            {OTHERS.map(([level, label]) => <button key={level} type="button" aria-pressed={others === level} onClick={() => setOthers(level)}>{label}</button>)}
          </div>
        </div>
      )}
      {rows.some((r) => r.level === 'faint') && (
        <label className="layers-faint">
          <span>Opacité</span>
          <input type="range" min={10} max={70} step={5} aria-label="Opacité des calques transparents" value={Math.round(faintness * 100)} onChange={(e) => useEditor.setState({ faintness: e.target.valueAsNumber / 100 })} />
          <span className="value">{Math.round(faintness * 100)} %</span>
        </label>
      )}
    </section>
  )
}
