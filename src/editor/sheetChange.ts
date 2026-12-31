import { key, U } from '../core/geometry.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { endsOf } from '../core/wires.ts'
import type { Seen } from '../layers/seen.ts'
import { play, type Rhythm } from '../motion/motion.ts'
import { coverOf } from '../motion/mover.ts'
import type { Sheet } from '../store/editor.ts'
import { isStrip } from '../wiring/boards.ts'
import { contactsOf } from '../wiring/nets.ts'
import { fadesAway, partLeaves, ripple, weave, wireLeaves } from './passing.ts'
import { inPixels, inSight, itemOn, lengthOf, middleOf, partsOn, pinsOn, placeOf, rectOn, wiresOn, type Place } from './places.ts'
import { FADE, offsetsWith, SIZE, X, Y, type Scene, type SheetMover } from './sheetMover.ts'

/** What moves when the document changes: the parts and the wires that come, go, or have another place. */

/** Items that move at the same time. Beyond, the eye follows nothing any more, and the browser neither. */
export const MOST = 60

/** What the user has just done, for what the document alone doesn't tell. */
export interface Cause {
  readonly type: 'placed' | 'added' | 'back' | 'other'
  /** Where the box that adds a part was open. */
  readonly at?: Point
  /** Where the wire being drawn started. */
  readonly from?: Point
}

export interface Memory {
  readonly seen: Seen
  readonly shown: SchematicDoc
  readonly selection: ReadonlySet<Id>
  readonly draft: boolean
  readonly ghost: Id | null
  readonly notice: string | null
  readonly items: ReadonlyMap<Id, SVGElement>
  /** Outlines of the selected parts, to fade them once React has taken them away. */
  readonly outlines: ReadonlyMap<Id, SVGElement>
  readonly ghostItem: SVGElement | null
}

/** One change of the drawing, looked at once for all that moves because of it. */
interface Change {
  readonly was: Memory
  readonly is: Memory
  readonly cause: Cause
  readonly scene: Scene
  readonly mover: SheetMover
  /** What was drawn, and what is now. */
  readonly a: SchematicDoc
  readonly b: SchematicDoc
  /** Only what the layers let through has changed. */
  readonly layers: boolean
  readonly dropped: boolean
  /** What was dropped can't stay there: it goes back. */
  readonly refused: boolean
  /** Parts that were not there. */
  readonly news: readonly Id[]
  /** From a copy to its model, when the new parts are copies. */
  readonly copied: Point | null
  readonly moved: readonly { readonly id: Id; readonly from: Place; readonly to: Place }[]
  readonly rhythm: Rhythm
  /** False for what is out of sight, and once enough things move. Counts what it lets through. */
  readonly allows: (points: readonly Point[]) => boolean
}

/** Shift between copies and what they were copied from, when all of them have a model at the same distance. */
function shiftOfCopies(sheet: Sheet, was: SchematicDoc, is: SchematicDoc, copies: readonly Id[]): Point | null {
  const look = (doc: SchematicDoc, id: Id): string => {
    const c = doc.components[id]
    return `${c ? `${c.kind} ${c.value}` : doc.wiring.boards[id]?.kind} ${placeOf(sheet, doc, id)?.rot}`
  }
  const models = partsOn(sheet, was).map((id) => ({ look: look(was, id), at: placeOf(sheet, was, id)! }))
  const news = copies.map((id) => ({ look: look(is, id), at: placeOf(sheet, is, id)! }))
  const first = news[0]!
  const shifts = models.filter((m) => m.look === first.look).map((m) => ({ x: m.at.x - first.at.x, y: m.at.y - first.at.y })).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
  return shifts.find((s) => news.every((n) => models.some((m) => m.look === n.look && m.at.x - n.at.x === s.x && m.at.y - n.at.y === s.y))) ?? null
}

function changeOf(was: Memory, is: Memory, cause: Cause, scene: Scene, mover: SheetMover): Change {
  const { sheet } = scene
  const a = was.seen.doc, b = is.seen.doc
  const layers = was.shown === is.shown
  const dropped = was.draft && !is.draft
  const before = new Set(partsOn(sheet, a)), after = partsOn(sheet, b)
  const news = after.filter((id) => !before.has(id))
  const moved: { id: Id; from: Place; to: Place }[] = []
  // A step with the arrows is small and often repeated, undoing is looked at.
  let far = 0
  for (const id of after) {
    if (!before.has(id) || itemOn(sheet, a, id) === itemOn(sheet, b, id)) continue
    const from = placeOf(sheet, a, id)!, to = placeOf(sheet, b, id)!
    if (from.x === to.x && from.y === to.y && from.rot === to.rot && from.mirror === to.mirror) continue
    far = Math.max(far, Math.hypot(from.x - to.x, from.y - to.y), from.rot !== to.rot || from.mirror !== to.mirror ? 999 : 0)
    moved.push({ id, from, to })
  }
  const seen = inSight()
  let left = MOST
  return {
    was, is, cause, scene, mover, a, b, layers, dropped, news, moved,
    refused: dropped && is.notice !== null && is.notice !== was.notice,
    copied: !layers && cause.type === 'other' && news.length > 0 && news.every((id) => is.selection.has(id)) ? shiftOfCopies(sheet, a, b, news) : null,
    rhythm: far <= 50 ? 'quick' : 'base',
    allows: (points) => left > 0 && seen(points) && left-- > 0,
  }
}

/** The legs that have just entered the breadboard. */
function plugIn(over: SVGGElement, doc: SchematicDoc, ids: ReadonlySet<Id>, delay: number): void {
  const { legs, nodeAt } = contactsOf(doc)
  legs.filter((l) => ids.has(l.component) && isStrip(nodeAt(l.pos))).slice(0, 40).forEach((l, i) => ripple(over, { x: l.pos.x * U, y: l.pos.y * U }, { delay: delay + Math.min(i * 14, 160) }))
}

function partsCome({ was, is, cause, scene: { sheet, items, over }, mover, a, b, layers, dropped, refused, news, copied, moved, allows }: Change): void {
  const ghost = was.ghost ? placeOf(sheet, a, was.ghost) : null
  for (const id of news) {
    const at = placeOf(sheet, b, id)!, middle = middleOf(rectOn(sheet, b, id), at)
    if (!allows([at, middle])) continue
    if (layers) mover.movePart(id, 'quick', offsetsWith({ [SIZE]: -0.05, [FADE]: -1 }))
    else if (cause.type === 'placed') {
      mover.movePart(id, 'lively', offsetsWith({ [X]: ghost ? ghost.x - at.x : 0, [Y]: (ghost ? ghost.y - at.y : 0) - 7, [SIZE]: 0.07, [FADE]: -0.3 }))
      const el = items.get(id)
      el?.toggleAttribute('data-lifted', true)
      setTimeout(() => { if (!mover.lifted.has(id)) el?.removeAttribute('data-lifted') }, 60) // the shadow closes under it
    } else if (cause.type === 'added' && cause.at) mover.movePart(id, 'lively', offsetsWith({ [X]: (cause.at.x * U - middle.x) * 0.8, [Y]: (cause.at.y * U - middle.y) * 0.8, [SIZE]: -0.75, [FADE]: -1 }))
    else if (copied) mover.movePart(id, 'base', offsetsWith({ [X]: copied.x, [Y]: copied.y, [FADE]: -0.6 }))
    else mover.movePart(id, 'base', offsetsWith({ [SIZE]: -0.35, [FADE]: -1 }))
  }
  if (sheet === 'wiring' && !layers && !refused) {
    const landed = new Set([...(cause.type === 'placed' || cause.type === 'added' ? news : []), ...(dropped ? moved.map((m) => m.id).concat([...is.selection]) : [])])
    if (landed.size && landed.size <= 12) plugIn(over, b, landed, cause.type === 'placed' || dropped ? 40 : 160)
  }
}

function partsGo({ was, scene: { sheet, over, under }, mover, a, b, layers, news, allows }: Change): void {
  const here = new Set(partsOn(sheet, b))
  for (const id of partsOn(sheet, a)) {
    if (here.has(id)) continue
    mover.forgetPart(id)
    const at = placeOf(sheet, a, id)!
    const placed = id === was.ghost
    if (placed && news.length) continue // it has just been put down
    if (!allows([at])) continue
    partLeaves(placed ? was.ghostItem : was.items.get(id), a.wiring.boards[id] ? under : over, middleOf(rectOn(sheet, a, id), at), layers ? 'hidden' : 'gone')
  }
}

function wiresChange({ was, cause, scene: { sheet, items, over }, mover, a, b, layers, copied, moved, rhythm, allows }: Change): void {
  const old = wiresOn(sheet, a), now = wiresOn(sheet, b)
  if (old === now) return
  /** Turning part that has a pin at a point. */
  const turning = new Map(moved.filter((m) => m.from.rot !== m.to.rot || m.from.mirror !== m.to.mirror).flatMap(({ id }) => pinsOn(sheet, b, id).map((p) => [key(p), id] as const)))
  // On the schematic a wire is cut in two or joined all the time: what runs over the same line has not moved.
  const drawnBefore = sheet === 'schematic' ? coverOf(Object.values(old).map((w) => w.points)) : () => false
  const drawnAfter = sheet === 'schematic' ? coverOf(Object.values(now).map((w) => w.points)) : () => false
  // Unless a part that moves holds its end: a wire that gets shorter runs over its old line, but must not leave the part.
  const carried = new Set(sheet === 'schematic' ? moved.flatMap(({ id }) => pinsOn(sheet, b, id).map(key)) : [])
  for (const w of Object.values(now)) {
    const o = old[w.id]
    if (o === w) continue
    const points = inPixels(w.points)
    const changed = o ? o.points !== w.points && (o.points.length !== w.points.length || o.points.some((p, i) => p.x !== w.points[i]!.x || p.y !== w.points[i]!.y)) : true
    const follows = o !== undefined && endsOf(w).some((p) => carried.has(key(p)))
    const still = !changed || (!layers && !follows && drawnBefore(w.points))
    if (still || !allows(points)) {
      mover.finishWire(w.id)
      continue
    }
    const el = items.get(w.id)
    if (o) mover.glideWire(w.id, inPixels(o.points), points, rhythm, endsOf(w).map((p) => turning.get(key(p))))
    else if (!el) continue
    else if (layers) play(el, 'come', { opacity: 0 }, 'quick', { easing: 'ease-out' })
    else if (copied) {
      mover.glideWire(w.id, points.map((p) => ({ x: p.x + copied.x, y: p.y + copied.y })), points, 'base')
      play(el, 'come', { opacity: 0.4 }, 'base', { easing: 'ease-out' })
    } else wireComes(over, el, points, lengthOf(w.points), cause)
  }
  for (const w of Object.values(old)) {
    if (now[w.id]) continue
    mover.forgetWire(w.id)
    if ((!layers && drawnAfter(w.points)) || !allows(inPixels(w.points))) continue
    wireLeaves(was.items.get(w.id), w.points, over, layers ? 'hidden' : 'gone')
  }
}

/** A new wire weaves itself from where it was started, with a spark at each end. */
function wireComes(over: SVGGElement, el: SVGElement, points: readonly Point[], length: number, cause: Cause): void {
  const [first, last] = [points[0]!, points.at(-1)!], from = cause.from && { x: cause.from.x * U, y: cause.from.y * U }
  const backwards = from !== undefined && Math.hypot(from.x - last.x, from.y - last.y) < Math.hypot(from.x - first.x, from.y - first.y)
  const run = weave(el, length, { backwards })
  if (!run || !from || cause.type === 'back') return
  ripple(over, backwards ? last : first, { spark: true, size: 7 })
  ripple(over, backwards ? first : last, { spark: true, size: 9, delay: run.ms * 0.8 })
}

/** Names and marks of the schematic. */
function namesChange({ was, scene: { items, over }, mover, a, b, layers, copied, rhythm }: Change): void {
  if (a.labels !== b.labels) {
    for (const l of Object.values(b.labels)) {
      const o = a.labels[l.id], el = items.get(l.id)
      if (o === l || !el) continue
      if (o && (o.pos.x !== l.pos.x || o.pos.y !== l.pos.y)) mover.shiftPart(l.id, rhythm, { x: (o.pos.x - l.pos.x) * U, y: (o.pos.y - l.pos.y) * U })
      else if (!o) {
        if (copied) mover.movePart(l.id, 'base', offsetsWith({ [X]: copied.x, [Y]: copied.y, [FADE]: -0.6 }))
        else for (const part of el.children) play(part, 'come', { scale: '0.3', opacity: 0 }, 'lively') // out of its tip
      }
      if (o && o.name !== l.name) pulse(el.querySelector('text'))
    }
    for (const l of Object.values(a.labels)) {
      if (b.labels[l.id]) continue
      mover.forgetPart(l.id)
      partLeaves(was.items.get(l.id), over, { x: l.pos.x * U, y: l.pos.y * U }, layers ? 'hidden' : 'gone')
    }
  }
  if (a.noConnects !== b.noConnects) {
    for (const id of Object.keys(b.noConnects)) if (!a.noConnects[id]) { const el = items.get(id); if (el) play(el, 'come', { opacity: 0, scale: '0.3' }, 'lively') }
    for (const id of Object.keys(a.noConnects)) if (!b.noConnects[id]) fadesAway(was.items.get(id), over)
  }
}

/** Shows the way from what was drawn to what is now. */
export function change(was: Memory, is: Memory, cause: Cause, scene: Scene, mover: SheetMover): void {
  const c = changeOf(was, is, cause, scene, mover)
  for (const { id, from, to } of c.moved) if (c.allows([from, to])) mover.glidePart(id, from, to, c.rhythm)
  if (c.refused) mover.shake(c.moved.map((m) => m.id), 130)
  partsCome(c)
  partsGo(c)
  wiresChange(c)
  if (scene.sheet === 'schematic') namesChange(c)
}

/** A text that has just changed. */
const pulse = (el: Element | null | undefined): void => { if (el) play(el, 'pulse', { scale: '1.3' }, 'lively') }

export function pulseTexts(was: SchematicDoc, is: SchematicDoc, { sheet, items }: Scene, mover: SheetMover): void {
  if (was.components === is.components) return
  for (const c of Object.values(is.components)) {
    const o = was.components[c.id]
    if (!o || o === c || (o.value === c.value && o.ref === c.ref)) continue
    const el = items.get(c.id)
    if (sheet === 'schematic') for (const f of ['ref', 'value'] as const) { if (o[f] !== c[f]) pulse(el?.querySelector(`[data-field=${f}]`)) }
    else if (o.value !== c.value && el) mover.movePart(c.id, 'lively', offsetsWith({ [SIZE]: 0.05 })) // drawn in the part itself: its color bands, its light
  }
}
