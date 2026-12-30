import { memo, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import { describePart } from '../catalog/index.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { Thumb } from '../editor/Thumb.tsx'
import { contentsOf, type LayerContent } from '../layers/contents.ts'
import { addToGroup, ungroup, wireOf } from '../layers/groups.ts'
import { followerOf, movable, moveToLayer } from '../layers/layers.ts'
import { commit, select, useEditor, type Sheet } from '../store/editor.ts'
import { WIRE_COLORS } from '../wiring/colors.ts'
import { PartThumb } from '../wiring/PartThumb.tsx'
import { boardWords, wireWords } from '../wiring/words.ts'
import { Icon } from './Icon.tsx'

/** Selects the items of a row. With Shift or Ctrl, adds them to the selection, or takes them out of it. */
function pick(e: MouseEvent, ids: readonly Id[]): void {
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

// ---------------------------------------------------------------------------------------------------- drag and drop

/** Place where the dragged rows would land. A group is only a place for wires. */
interface Landing {
  readonly layer: string
  readonly group: Id | null
}
interface Drag {
  /** What is dragged, in words. Null when nothing is. */
  readonly what: string | null
  readonly at: Point
  readonly over: Landing | null
}
const STILL: Drag = { what: null, at: { x: 0, y: 0 }, over: null }
export const useRowDrag = create<Drag>()(() => STILL)

function landingAt(p: Point, ids: readonly Id[]): Landing | null {
  const at = document.elementFromPoint(p.x, p.y)
  const layer = at?.closest<HTMLElement>('[data-layer]')?.dataset.layer
  if (layer === undefined) return null
  const { doc } = useEditor.getState()
  const group = ids.some((id) => wireOf(doc, id)) ? at!.closest<HTMLElement>('[data-group]')?.dataset.group : undefined
  return { layer, group: group ?? null }
}

/** The document once these items have landed, or null when they are there already. */
function landed(ids: readonly Id[], { layer, group }: Landing): SchematicDoc | null {
  const { doc, sheet } = useEditor.getState()
  const content = contentsOf(doc, sheet).get(layer)
  if (!content) return null
  const parts = ids.filter((id) => (doc.components[id] && !content.parts.includes(id)) || (doc.wiring.boards[id] && !content.boards.includes(id)))
  const wires = ids.filter((id) => wireOf(doc, id))
  let next: SchematicDoc
  if (group !== null) next = addToGroup(moveToLayer(doc, parts, layer), wires, group)
  else {
    // A wire that is listed here because it follows its parts goes on following them.
    const here = new Set([...content.wires, ...content.groups.filter((g) => g.wires.every((id) => ids.includes(id))).flatMap((g) => g.wires)])
    next = moveToLayer(doc, [...parts, ...wires.filter((id) => !here.has(id))], layer)
  }
  return next === doc ? null : next
}

const THRESHOLD = 5 // pixels
/** Near the top and the bottom of the list, the rows scroll by themselves while something is dragged. */
const EDGE = 26

/** The button is pressed on a row: follows the pointer from there. Made by hand like in the palette, so that it can be tested in every browser. */
function lift(e: PointerEvent<HTMLElement>, ids: readonly Id[], name: string): void {
  if (e.button !== 0) return
  const list = e.currentTarget.closest('.layers-list')!
  const start = { x: e.clientX, y: e.clientY }
  let at = start, frame = 0, tried = ''
  let items: readonly Id[] | null = null
  const look = () => {
    const over = landingAt(at, items!)
    const place = JSON.stringify(over)
    useRowDrag.setState(place === tried ? { at } : { at, over: over && landed(items!, over) ? over : null })
    tried = place
  }
  const scroll = () => {
    const box = list.getBoundingClientRect()
    const by = at.x < box.left || at.x > box.right ? 0 : at.y < box.top + EDGE ? -6 : at.y > box.bottom - EDGE ? 6 : 0
    const before = list.scrollTop
    list.scrollTop += by
    if (list.scrollTop !== before) look()
    frame = requestAnimationFrame(scroll)
  }
  const move = (m: globalThis.PointerEvent) => {
    at = { x: m.clientX, y: m.clientY }
    if (!items) {
      if (Math.hypot(at.x - start.x, at.y - start.y) < THRESHOLD) return
      const { doc, selection } = useEditor.getState()
      const held = ids.length > 0 && ids.every((id) => selection.has(id))
      // Wires and breadboards follow the parts by themselves, unless one of them is what was taken hold of.
      items = !held ? ids : followerOf(doc, ids[0]!) ? [...selection].filter((id) => doc.components[id] || followerOf(doc, id)) : movable(doc, selection)
      useRowDrag.setState({ what: items.length > ids.length ? `${items.length} éléments` : name })
      frame = requestAnimationFrame(scroll)
    }
    look()
  }
  const end = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', drop)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', cancel, true)
    if (items) useRowDrag.setState(STILL)
  }
  const drop = () => {
    const over = items && landingAt(at, items)
    const next = over && landed(items!, over)
    end()
    if (next) commit(next)
  }
  const cancel = (k: KeyboardEvent) => {
    if (k.key !== 'Escape' || !items) return
    k.stopPropagation()
    end()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', drop)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', cancel, true)
}

/** Name of what is dragged, beside the pointer. */
export function DragLabel() {
  const { what, at } = useRowDrag()
  return what !== null && <p className="drag-label" style={{ left: at.x + 12, top: at.y + 10 }}>{what}</p>
}

// -------------------------------------------------------------------------------------------------------------- rows

export function Chevron({ open, name, onToggle }: { open: boolean; name: string; onToggle: () => void }) {
  return (
    <button type="button" className="chevron" aria-expanded={open} aria-label={`${open ? 'Replier' : 'Déplier'} ${name}`} onClick={onToggle}><Icon name="chevron" size={13} /></button>
  )
}

/** Tells that something selected is inside what is closed. */
export const Mark = () => <span className="holds" title="Contient la sélection" />

/** One line of the tree: a click selects its items, and it can be dragged to another layer. */
function Row({ ids, name, icon, pressed, children, chevron, mark = false, onRename }: {
  ids: readonly Id[]; name: string; icon: ReactNode; pressed: boolean; children?: ReactNode; chevron?: ReactNode; mark?: boolean; onRename?: () => void
}) {
  return (
    <div className="tree-row">
      {chevron ?? <span className="chevron" />}
      <button type="button" className="tree-name" aria-pressed={pressed} title={name} onPointerDown={(e) => lift(e, ids, name)} onClick={(e) => pick(e, ids)} onDoubleClick={onRename}>{icon}<span>{name}</span></button>
      {mark && <Mark />}
      {children}
    </div>
  )
}

const PartRow = memo(function PartRow({ doc, sheet, id, selected }: { doc: SchematicDoc; sheet: Sheet; id: Id; selected: boolean }) {
  const { kind, value } = doc.components[id]!
  return <li><Row ids={[id]} name={describePart(doc, id)} pressed={selected} icon={<PartIcon modules={doc.customModules} sheet={sheet} kind={kind} value={value} />} /></li>
})
const PartIcon = memo(function PartIcon({ modules, sheet, kind, value }: { modules: SchematicDoc['customModules']; sheet: Sheet; kind: string; value: string }) {
  const View = sheet === 'wiring' ? PartThumb : Thumb
  return <View doc={{ customModules: modules }} kind={kind} value={value} />
})

const BoardRow = memo(function BoardRow({ doc, id, selected }: { doc: SchematicDoc; id: Id; selected: boolean }) {
  return <li><Row ids={[id]} name={boardWords(doc, id)} pressed={selected} icon={<PartIcon modules={doc.customModules} sheet="wiring" kind={doc.wiring.boards[id]!.kind} value="" />} /></li>
})

const WireRow = memo(function WireRow({ doc, sheet, id, selected }: { doc: SchematicDoc; sheet: Sheet; id: Id; selected: boolean }) {
  const name = sheet === 'wiring' ? doc.wiring.wires[id]!.color : ''
  const color = name && (WIRE_COLORS[name] ?? WIRE_COLORS.green!)
  return <li><Row ids={[id]} name={wireWords(doc, sheet, id)} pressed={selected} icon={color ? <i className={`wire-dot ${name}`} style={{ background: color.core, borderColor: color.edge }} /> : <Icon name="wire" size={14} />} /></li>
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
          <li key={group.id} data-group={group.id} className={over === group.id ? 'over' : undefined}>
            {field ? <div className="tree-row">{chevron}{field}</div> : (
              <Row ids={ids} name={group.name} pressed={all(ids)} mark={mark(ids, shown)} chevron={chevron} icon={<Icon name="bundle" size={14} />} onRename={() => tree.rename(group.id)}>
                {all(ids) && (
                  <>
                    <button type="button" className="layer-tool" aria-label="Renommer le groupe" title="Renommer" onClick={() => tree.rename(group.id)}><Icon name="pencil" size={14} /></button>
                    <button type="button" className="layer-tool" aria-label="Dissocier le groupe" title="Dissocier le groupe (ses fils restent)" onClick={() => commit(ungroup(doc, group.id))}><Icon name="ungroup" size={14} /></button>
                  </>
                )}
                <span className="tree-count">{ids.length}</span>
              </Row>
            )}
            {shown && wires(ids)}
          </li>
        )
      })}
      {content.wires.length > 0 && (
        <li>
          <Row ids={content.wires} name={`Fils (${content.wires.length})`} pressed={all(content.wires)} mark={mark(content.wires, open.has(rest))} icon={<Icon name="wire" size={14} />}
            chevron={<Chevron open={open.has(rest)} name={`les fils de ${name}`} onToggle={() => toggle(rest)} />} />
          {open.has(rest) && wires(content.wires)}
        </li>
      )}
    </ul>
  )
}
