import { closestOnPolyline, contains, rectOf, snapPoint } from '../core/geometry.ts'
import type { Id, Point, Rect, SchematicDoc } from '../core/types.ts'
import { boardRect, holeAt } from './boards.ts'
import { partRect, placedParts } from './footprints.ts'
import { contactsOf, isFront } from './nets.ts'
import { PITCH } from './place.ts'

export type WiringHit =
  | { readonly type: 'leg'; readonly pos: Point; readonly component: Id; readonly pin: string }
  | { readonly type: 'hole'; readonly pos: Point; readonly strip: string }
  | { readonly type: 'wire'; readonly id: Id; readonly segment: number }
  | { readonly type: 'part'; readonly id: Id }
  | { readonly type: 'board'; readonly id: Id }

const near = (p: Point, q: Point): number => Math.hypot(p.x - q.x, p.y - q.y)

/** Leg or free hole where a wire can start or end. */
export function terminalNear(doc: SchematicDoc, p: Point, reach: number): Extract<WiringHit, { type: 'leg' | 'hole' }> | null {
  let best: Extract<WiringHit, { type: 'leg' | 'hole' }> | null = null
  let d = reach
  for (const l of contactsOf(doc).legs) {
    if (l.pin && near(l.pos, p) <= d) {
      d = near(l.pos, p)
      best = { type: 'leg', pos: l.pos, component: l.component, pin: l.pin }
    }
  }
  if (best) return best
  for (const q of [snapPoint(p, PITCH), snapPoint(p)]) {
    const hole = holeAt(doc.wiring, q)
    if (hole && near(q, p) <= reach) return { type: 'hole', pos: q, strip: hole.strip }
  }
  return null
}

export function hitWiring(doc: SchematicDoc, p: Point, reach: number): WiringHit | null {
  const terminal = terminalNear(doc, p, Math.min(reach, 0.95))
  let wire: Extract<WiringHit, { type: 'wire' }> | null = null
  let d = Math.min(reach, 0.7)
  for (const w of Object.values(doc.wiring.wires)) {
    const c = closestOnPolyline(p, w.points)
    if (c.distance <= d) {
      d = c.distance
      wire = { type: 'wire', id: w.id, segment: c.segment }
    }
  }
  let part: { id: Id; area: number } | null = null
  for (const [c, at] of placedParts(doc)) {
    const r = partRect(doc, c.kind, at)
    const area = (r.x2 - r.x1) * (r.y2 - r.y1)
    if (contains(r, p) && (!part || area < part.area)) part = { id: c.id, area }
  }
  // What is drawn on top is what gets the click.
  const onTop = part && terminal?.type !== 'leg' && isFront(doc, part.id)
  if (wire && !onTop && !(terminal && near(terminal.pos, p) < d)) return wire
  if (terminal?.type === 'leg') return terminal
  if (part) return { type: 'part', id: part.id }
  if (terminal) return terminal
  const board = Object.values(doc.wiring.boards).findLast((b) => contains(boardRect(b), p))
  return board ? { type: 'board', id: board.id } : null
}

export function inWiringRect(doc: SchematicDoc, r: Rect): Id[] {
  const within = (s: Rect) => s.x1 >= r.x1 && s.x2 <= r.x2 && s.y1 >= r.y1 && s.y2 <= r.y2
  return [
    ...placedParts(doc).filter(([c, at]) => within(partRect(doc, c.kind, at))).map(([c]) => c.id),
    ...Object.values(doc.wiring.boards).filter((b) => within(boardRect(b))).map((b) => b.id),
    ...Object.values(doc.wiring.wires).filter((w) => within(rectOf(w.points))).map((w) => w.id),
  ]
}
