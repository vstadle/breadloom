import { memo, type MouseEvent, type ReactNode } from 'react'
import { describePart } from '../catalog/index.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import type { LayerContent } from '../layers/contents.ts'
import { ungroup } from '../layers/groups.ts'
import { commit, select, useEditor, type Sheet } from '../store/editor.ts'
import { jumperColor } from '../wiring/colors.ts'
import { boardWords, wireWords } from '../wiring/words.ts'
import { Icon } from './Icon.tsx'
import { Fold } from './Moving.tsx'
import { PartDrawing } from './PartDrawing.tsx'
import { lift, outdated } from './rowDrag.tsx'

/** Selects the items of a row. With Shift or Ctrl, adds them to the selection, or takes them out of it. */
function pick(e: MouseEvent, ids: readonly Id[]): void {
  if (outdated(ids)) return
  if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
    select(ids)
    return
  }
  const next = new Set(useEditor.getState().selection)
  const held = ids.every((id) => next.has(id))
  for (const id of ids) if (held) next.delete(id)
  else next.add(id)
  select(next)
}

export function Chevron({ open, name, onToggle }: { open: boolean; name: string; onToggle: () => void }) {
  return (
    <button type="button" className="chevron" aria-expanded={open} aria-label={`${open ? 'Replier' : 'Déplier'} ${name}`} onClick={onToggle}><Icon name="chevron" size={13} /></button>
  )
}

/** Tells that something selected is inside what is closed. */
export const Mark = () => <span className="holds" title="Contient la sélection" />

/** One line of the tree: a click selects its items, and it can be dragged to another layer. */
function Row({ id, ids, name, icon, pressed, children, chevron, mark = false, onRename }: {
  /** Its own key in the whole tree. */
  id: string; ids: readonly Id[]; name: string; icon: ReactNode; pressed: boolean; children?: ReactNode; chevron?: ReactNode; mark?: boolean; onRename?: () => void
}) {
  return (
    <div className="tree-row" data-glide={id}>
      {chevron ?? <span className="chevron" />}
      <button type="button" className="tree-name" aria-pressed={pressed} title={name} onPointerDown={(e) => lift(e, ids, name)} onClick={(e) => pick(e, ids)} onDoubleClick={onRename}>{icon}<span>{name}</span></button>
      {mark && <Mark />}
      {children}
    </div>
  )
}

const PartRow = memo(function PartRow({ doc, sheet, id, selected }: { doc: SchematicDoc; sheet: Sheet; id: Id; selected: boolean }) {
  const { kind, value } = doc.components[id]!
  return <li><Row id={id} ids={[id]} name={describePart(doc, id)} pressed={selected} icon={<PartDrawing sheet={sheet} modules={doc.customModules} kind={kind} value={value} />} /></li>
})

const BoardRow = memo(function BoardRow({ doc, id, selected }: { doc: SchematicDoc; id: Id; selected: boolean }) {
  return <li className="of-view"><Row id={id} ids={[id]} name={boardWords(doc, id)} pressed={selected} icon={<PartDrawing sheet="wiring" modules={doc.customModules} kind={doc.wiring.boards[id]!.kind} value="" />} /></li>
})

const WireRow = memo(function WireRow({ doc, sheet, id, selected }: { doc: SchematicDoc; sheet: Sheet; id: Id; selected: boolean }) {
  const name = sheet === 'wiring' ? doc.wiring.wires[id]!.color : ''
  const color = name && jumperColor(name)
  return <li><Row id={id} ids={[id]} name={wireWords(doc, sheet, id)} pressed={selected} icon={color ? <i className={`wire-dot ${name}`} style={{ background: color.core, borderColor: color.edge }} /> : <Icon name="wire" size={14} />} /></li>
})

export interface TreeState {
  readonly doc: SchematicDoc
  readonly sheet: Sheet
  readonly selection: ReadonlySet<Id>
  readonly open: ReadonlySet<string>
  readonly toggle: (row: string) => void
  /** Group under the dragged rows. */
  readonly over: Id | null
  /** Field that replaces the name of a group, while it is being renamed. */
  readonly nameField: (group: Id, name: string) => ReactNode
  readonly rename: (group: Id) => void
}

/** Row of `open` for the wires of a layer that have no group. */
export const wiresRow = (layer: string): string => `wires:${layer}`

/** What is under an open layer: its parts, its breadboards, its groups of wires, then its other wires. */
export function LayerItems({ layer, name, content, tree }: { layer: string; name: string; content: LayerContent; tree: TreeState }) {
  const { doc, sheet, selection, open, toggle, over } = tree
  const all = (ids: readonly Id[]) => ids.length > 0 && ids.every((id) => selection.has(id))
  const wires = (ids: readonly Id[]) => <ul>{ids.map((id) => <WireRow key={id} doc={doc} sheet={sheet} id={id} selected={selection.has(id)} />)}</ul>
  const mark = (ids: readonly Id[], shown: boolean) => !shown && !all(ids) && ids.some((id) => selection.has(id))
  const rest = wiresRow(layer)
  return (
    <ul className="tree">
      {content.parts.map((id) => <PartRow key={id} doc={doc} sheet={sheet} id={id} selected={selection.has(id)} />)}
      {content.boards.map((id) => <BoardRow key={id} doc={doc} id={id} selected={selection.has(id)} />)}
      {content.groups.map(({ group, wires: ids }) => {
        const shown = open.has(group.id), field = tree.nameField(group.id, group.name)
        const chevron = <Chevron open={shown} name={group.name} onToggle={() => toggle(group.id)} />
        return (
          <li key={group.id} data-group={group.id} className={`of-view${over === group.id ? ' over' : ''}`}>
            {field ? <div className="tree-row" data-glide={group.id}>{chevron}{field}</div> : (
              <Row id={group.id} ids={ids} name={group.name} pressed={all(ids)} mark={mark(ids, shown)} chevron={chevron} icon={<Icon name="bundle" size={14} />} onRename={() => tree.rename(group.id)}>
                {all(ids) && (
                  <>
                    <button type="button" className="layer-tool" aria-label="Renommer le groupe" title="Renommer" onClick={() => tree.rename(group.id)}><Icon name="pencil" size={14} /></button>
                    <button type="button" className="layer-tool" aria-label="Dissocier le groupe" title="Dissocier le groupe (ses fils restent)" onClick={() => commit(ungroup(doc, group.id))}><Icon name="ungroup" size={14} /></button>
                  </>
                )}
                <span className="tree-count">{ids.length}</span>
              </Row>
            )}
            <Fold open={shown}>{wires(ids)}</Fold>
          </li>
        )
      })}
      {content.wires.length > 0 && (
        <li className="of-view">
          <Row id={rest} ids={content.wires} name={`Fils (${content.wires.length})`} pressed={all(content.wires)} mark={mark(content.wires, open.has(rest))} icon={<Icon name="wire" size={14} />}
            chevron={<Chevron open={open.has(rest)} name={`les fils de ${name}`} onToggle={() => toggle(rest)} />} />
          <Fold open={open.has(rest)}>{wires(content.wires)}</Fold>
        </li>
      )}
    </ul>
  )
}
