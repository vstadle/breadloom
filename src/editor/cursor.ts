import { useEffect } from 'react'
import { defOf, describePart, pinsOf } from '../catalog/index.ts'
import { hitTest, pinNear } from '../core/hit.ts'
import { add, same, snapPoint, sub } from '../core/geometry.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { editInline, seenDoc, select, useEditor } from '../store/editor.ts'
import { reveal, toScreen, toWorld } from '../store/view.ts'
import { hitWiring, terminalNear } from '../wiring/hit.ts'
import { legsOf } from '../wiring/footprints.ts'
import { nameOf } from '../wiring/words.ts'
import { nudge, onlyWires, pointer } from './actions.ts'

/** The sheet without a mouse: a cursor stands for the pointer, and Enter for its button. */

const { getState: get } = useEditor
const onWiring = (): boolean => get().sheet === 'wiring'
/** Finds the pins and holes that are off the grid of the cursor: half its diagonal step. */
const REACH = 1.42

interface SheetKeys {
  /** The cursor is now there: same as moving the pointer. */
  readonly point: (p: Point) => void
  /** Enter was pressed there: same as a click. */
  readonly press: (p: Point, add: boolean) => void
}
let keys: SheetKeys | null = null

/** Called by the view on screen, to say what the cursor does on it. */
export function useSheetKeys(handlers: SheetKeys, active: boolean): void {
  useEffect(() => {
    if (!active) return
    keys = handlers
    return () => { keys = null }
  })
}

export const focusSheet = (): void => document.querySelector<SVGSVGElement>('.canvas')?.focus({ preventScroll: true })

function put(p: Point): void {
  const doc = seenDoc()
  const near = onWiring() ? terminalNear(doc, p, REACH) : pinNear(doc, p, REACH)
  const at = near?.pos ?? snapPoint(p, 2)
  pointer.world = at
  useEditor.setState({ cursor: at })
  reveal(at)
  keys?.point(at)
}

/** Shows the cursor where the pointer was, or in the middle. */
export function showCursor(): void {
  const { cursor, view, size } = get()
  focusSheet()
  const last = pointer.world && toScreen(view, pointer.world)
  const visible = last && last.x > 0 && last.y > 0 && last.x < size.width && last.y < size.height
  put(cursor ?? (visible ? pointer.world! : toWorld(view, size.width / 2, size.height / 2)))
}

const placeOf = (doc: SchematicDoc, id: Id): Point | undefined => (onWiring() ? doc.wiring.parts[id] ?? doc.wiring.boards[id] : doc.components[id])?.pos

/** Arrows: move what is selected, otherwise the cursor. */
export function arrow(x: number, y: number, far: boolean): void {
  const { doc, cursor, mode, selection } = get()
  // Parts go from hole to hole, wires can stop in between.
  const step = (far ? 5 : 1) * (mode.type === 'idle' && onlyWires(doc, selection) ? 1 : 2)
  const by = { x: x * step, y: y * step }
  if (mode.type === 'idle' && selection.size) {
    focusSheet()
    const id = [...selection][0]!
    const before = placeOf(doc, id)
    nudge(by.x, by.y)
    const after = placeOf(get().doc, id)
    if (cursor && before && after) put(add(cursor, sub(after, before))) // it may have gone further, over a rail
  } else if (cursor) {
    focusSheet()
    put(add(cursor, by))
  } else showCursor()
}

/** Everything that can be reached one after the other, in reading order. */
function stops(doc: SchematicDoc): { id: Id; pos: Point }[] {
  const all = onWiring() ? [...Object.values(doc.wiring.boards), ...Object.entries(doc.wiring.parts).map(([id, at]) => ({ id, pos: at.pos }))] : Object.values(doc.components)
  const row = (p: Point) => Math.round(p.y / 12)
  return all.map(({ id, pos }) => ({ id, pos })).sort((a, b) => row(a.pos) - row(b.pos) || a.pos.x - b.pos.x)
}

function pinsAt(doc: SchematicDoc, id: Id): Point[] {
  const c = doc.components[id]
  if (!c) return []
  if (!onWiring()) return pinsOf(doc, c).map((p) => p.pos)
  const at = doc.wiring.parts[id]
  return at ? legsOf(doc, c, at).filter((l) => l.pin).map((l) => l.pos) : []
}

/** Part reached last, whose pins come next. */
let current: Id | null = null
const next = <T>(items: readonly T[], i: number, back: boolean): T => items[i < 0 ? (back ? items.length - 1 : 0) : (i + (back ? -1 : 1) + items.length) % items.length]!

/** N key: selects the next part. While a wire is being drawn, goes to its first pin instead. */
export function nextPart(back: boolean): void {
  const { mode, selection } = get(), doc = seenDoc()
  const list = stops(doc)
  if (!list.length) return
  const from = selection.size === 1 ? [...selection][0] : current
  const to = next(list, list.findIndex((s) => s.id === from), back)
  current = to.id
  focusSheet()
  if (mode.type === 'idle') select([to.id])
  put(mode.type === 'idle' ? to.pos : pinsAt(doc, to.id)[0] ?? to.pos)
}

/** P key: goes to the next pin of the part. */
export function nextPin(back: boolean): void {
  const { mode, selection, cursor } = get(), doc = seenDoc()
  if (selection.size === 1) current = [...selection][0]!
  const pins = current ? pinsAt(doc, current) : []
  if (!pins.length) {
    nextPart(back)
    return
  }
  focusSheet()
  if (mode.type === 'idle') select([])
  put(next(pins, pins.findIndex((p) => cursor && same(p, cursor)), back))
}

/** Enter key: changes what is selected, otherwise clicks where the cursor is. */
export function press(more: boolean): void {
  const { doc, mode, selection, cursor } = get()
  if (mode.type === 'idle' && selection.size === 1 && !more) {
    const id = [...selection][0]!
    const c = doc.components[id]
    const at = cursor ?? (onWiring() ? doc.wiring.parts[id]?.pos : c?.pos) ?? doc.wires[id]?.points[0] ?? doc.labels[id]?.pos
    if (c && at) editInline({ type: defOf(doc, c.kind).value.type === 'none' ? 'ref' : 'value', id, at })
    else if (doc.wires[id]) editInline({ type: 'label', at: doc.wires[id].points[0]! })
    else if (doc.labels[id]) editInline({ type: 'label', at: doc.labels[id].pos })
  } else if (cursor) keys?.press(cursor, more)
  else showCursor()
}

/** What the cursor is on, in words. */
export function underCursor(doc: SchematicDoc, p: Point): string {
  if (onWiring()) {
    const hit = hitWiring(doc, p, 0.5)
    return hit ? nameOf(doc, hit) || (hit.type === 'hole' ? 'Trou libre' : '') : ''
  }
  const hit = hitTest(doc, p, 1.1)
  if (hit?.type === 'pin') return `${doc.components[hit.component]!.ref || describePart(doc, hit.component)} · ${hit.pin.def.name || `broche ${hit.pin.def.number}`}`
  if (hit?.type === 'component') return describePart(doc, hit.id)
  return hit?.type === 'wire' ? 'Fil' : hit?.type === 'label' ? doc.labels[hit.id]!.name : ''
}
