import { useCallback, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Id, SchematicDoc } from '../core/types.ts'
import { contentsOf } from '../layers/contents.ts'
import { renameGroup } from '../layers/groups.ts'
import {
  addLayer, layerIds, levelOf, MAX_LAYER_NAME, movable, NEXT_LEVEL, NO_LAYER, othersLevel, removeLayer, renameLayer, type Level,
} from '../layers/layers.ts'
import { chooseLayer, commit, currentLayer, select, setLevel, setOthers, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'
import { Chevron, DragLabel, LayerItems, Mark, useRowDrag } from './LayerTree.tsx'

const STATE: Readonly<Record<Level, string>> = { full: 'visible', faint: 'transparent', hidden: 'caché' }
const CLICK: Readonly<Record<Level, string>> = { full: 'Cacher', hidden: 'Afficher en transparence', faint: 'Afficher normalement' }
const OTHERS: readonly (readonly [Level, string])[] = [['full', 'Visibles'], ['faint', 'Transparents'], ['hidden', 'Cachés']]

function NameInput({ label, name, apply, onDone }: { label: string; name: string; apply: (doc: SchematicDoc, name: string) => SchematicDoc; onDone: () => void }) {
  return (
    <input className="name-field" aria-label={label} defaultValue={name} maxLength={MAX_LAYER_NAME} autoFocus onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        const { doc } = useEditor.getState()
        const renamed = apply(doc, e.currentTarget.value)
        if (renamed !== doc) commit(renamed)
        onDone()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        const input = e.currentTarget, row = input.parentElement
        if (e.key === 'Escape') input.value = name
        else if (e.key !== 'Enter') return
        flushSync(() => input.blur())
        row?.querySelector<HTMLElement>('[aria-pressed]')?.focus() // the keyboard stays on the row
      }} />
  )
}

/** The layers of the circuit, with what each one holds: what they show, and which one receives the new parts. */
export function LayerPanel() {
  const doc = useEditor((s) => s.doc)
  const sheet = useEditor((s) => s.sheet)
  const selection = useEditor((s) => s.selection)
  const current = useEditor(currentLayer)
  const levels = useEditor((s) => s.levels)
  const faintness = useEditor((s) => s.faintness)
  const over = useRowDrag((s) => s.over)
  /** Layer or group whose name is being typed. */
  const [renaming, setRenaming] = useState<Id | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const list = useRef<HTMLUListElement>(null)
  const toggle = useCallback((row: string) => setOpen((before) => {
    const next = new Set(before)
    if (!next.delete(row)) next.add(row)
    return next
  }), [])

  const contents = contentsOf(doc, sheet)
  const rows = layerIds(doc).map((id) => ({ id, name: doc.layers.find((l) => l.id === id)?.name ?? 'Sans calque', content: contents.get(id)!, level: levelOf(levels, id) }))
    .filter(({ id, content: c }) => id !== NO_LAYER || c.parts.length + c.boards.length + c.groups.length + c.wires.length > 0 || (doc.layers.length > 0 && current === NO_LAYER))
  const others = othersLevel(doc, current, levels)
  const chosen = movable(doc, selection)

  /** A layer that comes or goes doesn't end « Cachés » or « Transparents »: it applies around the new current one. */
  const keepOthers = () => { if (others && others !== 'full') setOthers(others) }
  const add = () => {
    const added = addLayer(doc, chosen)
    commit(added.doc)
    chooseLayer(added.id)
    keepOthers()
    flushSync(() => {
      setRenaming(added.id)
      if (chosen.length) toggle(added.id) // shows what has just been put there
    })
    list.current?.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
  }
  const drop = (id: Id) => {
    commit(removeLayer(doc, id))
    chooseLayer(NO_LAYER)
    setLevel(NO_LAYER, 'full') // its parts must not vanish with it
    keepOthers()
  }
  const nameField = (group: Id, name: string) => renaming === group && <NameInput label="Nom du groupe" name={name} apply={(d, text) => renameGroup(d, group, text)} onDone={() => setRenaming(null)} />

  return (
    <section className="layers" aria-label="Calques">
      <div className="layers-title">
        <h2>Calques</h2>
        <button type="button" className="layer-tool" aria-label="Nouveau calque" title={chosen.length ? 'Nouveau calque avec la sélection' : 'Nouveau calque'} onClick={add}><Icon name="plus" size={16} /></button>
      </div>
      {doc.layers.length === 0 && <p className="note">Sélectionne des composants, puis + pour les ranger dans un calque.</p>}
      <ul ref={list} className="layers-list">
        {rows.map(({ id, name, content, level }) => {
          const shown = open.has(id)
          const inside = () => [content.parts, content.boards, content.wires, ...content.groups.map((g) => g.wires)].some((ids) => ids.some((i) => selection.has(i)))
          return (
            <li key={id} data-layer={id} className={`${level}${id === current ? ' current' : ''}${over?.layer === id && over.group === null ? ' over' : ''}`} aria-current={id === current || undefined}>
              <div className="layer-row">
                <Chevron open={shown} name={name} onToggle={() => toggle(id)} />
                <button type="button" className="layer-tool eye" aria-label={`${name} : ${STATE[level]}`} title={CLICK[level]} onClick={() => setLevel(id, NEXT_LEVEL[level])}><Icon name={level === 'hidden' ? 'eyeOff' : 'eye'} size={17} /></button>
                {renaming === id ? <NameInput label="Nom du calque" name={name} apply={(d, text) => renameLayer(d, id, text)} onDone={() => setRenaming(null)} /> : (
                  <button type="button" className="layer-name" aria-pressed={id === current} title={name}
                    onClick={() => chooseLayer(id)} onDoubleClick={() => { if (id !== NO_LAYER) setRenaming(id) }}>{name}</button>
                )}
                {!shown && inside() && <Mark />}
                {id === current && id !== NO_LAYER && renaming !== id && (
                  <>
                    <button type="button" className="layer-tool" aria-label="Renommer le calque" title="Renommer" onClick={() => setRenaming(id)}><Icon name="pencil" size={15} /></button>
                    <button type="button" className="layer-tool" aria-label="Supprimer le calque" title="Supprimer le calque (ses composants restent)" onClick={() => drop(id)}><Icon name="trash" size={15} /></button>
                  </>
                )}
                <button type="button" className="layer-count" disabled={content.parts.length === 0} aria-label={`Sélectionner les composants de ${name}`} title="Sélectionner ses composants" onClick={() => select(content.parts)}>{content.parts.length}</button>
              </div>
              {shown && <LayerItems layer={id} name={name} content={content} tree={{ doc, sheet, selection, open, toggle, over: over?.layer === id ? over.group : null, nameField, rename: setRenaming }} />}
            </li>
          )
        })}
      </ul>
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
      <DragLabel />
    </section>
  )
}
