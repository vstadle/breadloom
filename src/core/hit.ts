import { bodyOf, boundsOf, pinsOf, type PlacedPin } from '../catalog/index.ts'
import { closestOnPolyline, rectOf, snapPoint, union } from './geometry.ts'
import { labelRect } from './labels.ts'
import type { Id, Point, Rect, SchematicDoc } from './types.ts'

/** What is at a point of the sheet, or inside a rectangle. */

export type Hit =
  | { readonly type: 'pin'; readonly pos: Point; readonly component: Id; readonly pin: PlacedPin }
  | { readonly type: 'component'; readonly id: Id }
  | { readonly type: 'label'; readonly id: Id }
  | { readonly type: 'mark'; readonly id: Id }
  | { readonly type: 'wire'; readonly id: Id; readonly segment: number; readonly pos: Point }

export function pinNear(doc: SchematicDoc, p: Point, reach: number): Extract<Hit, { type: 'pin' }> | null {
  let best: Extract<Hit, { type: 'pin' }> | null = null
  let distance = reach
  for (const c of Object.values(doc.components)) {
    for (const pin of pinsOf(doc, c)) {
      const d = Math.hypot(pin.pos.x - p.x, pin.pos.y - p.y)
      if (d <= distance) {
        distance = d
        best = { type: 'pin', pos: pin.pos, component: c.id, pin }
      }
    }
  }
  return best
}

export function wireNear(doc: SchematicDoc, p: Point, reach: number): Extract<Hit, { type: 'wire' }> | null {
  let best: Extract<Hit, { type: 'wire' }> | null = null
  let distance = reach
  for (const w of Object.values(doc.wires)) {
    const c = closestOnPolyline(p, w.points)
    if (c.distance < distance) {
      distance = c.distance
      best = { type: 'wire', id: w.id, segment: c.segment, pos: snapPoint(c.point) }
    }
  }
  return best
}

export function hitTest(doc: SchematicDoc, p: Point, reach: number): Hit | null {
  const pin = pinNear(doc, p, reach)
  if (pin) return pin
  for (const l of Object.values(doc.labels)) {
    const r = labelRect(l)
    if (p.x >= r.x1 && p.x <= r.x2 && p.y >= r.y1 && p.y <= r.y2) return { type: 'label', id: l.id }
  }
  const wire = wireNear(doc, p, reach * 0.8)
  let inside: Hit | null = null
  let smallest = Infinity
  for (const c of Object.values(doc.components)) {
    const r = bodyOf(doc, c)
    const pad = 0.4
    if (p.x < r.x1 - pad || p.x > r.x2 + pad || p.y < r.y1 - pad || p.y > r.y2 + pad) continue
    const area = (r.x2 - r.x1) * (r.y2 - r.y1)
    if (area < smallest) {
      smallest = area
      inside = { type: 'component', id: c.id }
    }
  }
  if (inside) return inside
  for (const [id, m] of Object.entries(doc.noConnects)) if (Math.hypot(m.x - p.x, m.y - p.y) <= reach) return { type: 'mark', id }
  return wire
}

/** Everything that lies entirely inside a rectangle. */
export function inRect(doc: SchematicDoc, r: Rect): Id[] {
  const within = (s: Rect) => s.x1 >= r.x1 && s.x2 <= r.x2 && s.y1 >= r.y1 && s.y2 <= r.y2
  return [
    ...Object.values(doc.components).filter((c) => within(bodyOf(doc, c))).map((c) => c.id),
    ...Object.values(doc.wires).filter((w) => within(rectOf(w.points))).map((w) => w.id),
    ...Object.values(doc.labels).filter((l) => within(labelRect(l))).map((l) => l.id),
    ...Object.entries(doc.noConnects).filter(([, p]) => within({ x1: p.x, y1: p.y, x2: p.x, y2: p.y })).map(([id]) => id),
  ]
}

export function docBounds(doc: SchematicDoc): Rect | null {
  const parts = [
    ...Object.values(doc.components).map((c) => boundsOf(doc, c)),
    ...Object.values(doc.wires).map((w) => rectOf(w.points)),
    ...Object.values(doc.labels).map(labelRect),
  ]
  return parts.length ? parts.reduce(union) : null
}
