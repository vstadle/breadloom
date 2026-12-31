import { pinsOf } from '../catalog/index.ts'
import { key, onSegment, same, simplify } from './geometry.ts'
import type { Id, Point, SchematicDoc, Wire } from './types.ts'

let counter = 0
/** Short unique ID. The prefix tells what it points to: component, wire, label, no-connect, document, module, breadboard, jumper, layer, group of wires. */
export function newId(prefix: 'c' | 'w' | 'l' | 'n' | 'd' | 'm' | 'b' | 'j' | 'k' | 'g'): Id {
  return `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

type Tags = Pick<Wire, 'layer' | 'group'>
export const isTagged = (w: Tags): boolean => w.layer !== undefined || w.group !== undefined
/** What a wire hands over to the one that takes its place. Nothing is written when it has neither. */
export const tagsOf = ({ layer, group }: Tags): Tags => ({ ...(layer !== undefined && { layer }), ...(group !== undefined && { group }) })

const first = (w: Wire): Point => w.points[0]!
const last = (w: Wire): Point => w.points[w.points.length - 1]!
/** Where a wire connects, in the order it was drawn. */
export const endsOf = (w: Pick<Wire, 'points'>): [Point, Point] => [w.points[0]!, w.points.at(-1)!]

/** Points where something is attached and that must stay put when a wire is simplified or merged. */
export function fixedPoints(doc: SchematicDoc): Map<string, Point> {
  const fixed = new Map<string, Point>()
  for (const c of Object.values(doc.components)) for (const p of pinsOf(doc, c)) fixed.set(key(p.pos), p.pos)
  for (const l of Object.values(doc.labels)) fixed.set(key(l.pos), l.pos)
  return fixed
}

/** Pins, labels and wire ends: what connects to whatever passes there. */
export const contactPoints = (doc: Pick<SchematicDoc, 'components' | 'labels' | 'wires' | 'customModules'>): Point[] => [
  ...Object.values(doc.components).flatMap((c) => pinsOf(doc, c).map((p) => p.pos)),
  ...Object.values(doc.labels).map((l) => l.pos),
  ...Object.values(doc.wires).flatMap(endsOf),
]

/** Cuts a wire at the given points. Points that aren't strictly inside the wire are ignored. */
export function splitWire(w: Wire, cuts: readonly Point[]): Wire[] {
  const pieces: Point[][] = [[first(w)]]
  for (let i = 1; i < w.points.length; i++) {
    const a = w.points[i - 1]!, b = w.points[i]!
    const along = (p: Point) => Math.abs(p.x - a.x) + Math.abs(p.y - a.y)
    const inside = cuts.filter((p) => onSegment(p, a, b) && !same(p, a)).sort((p, q) => along(p) - along(q))
    for (const p of inside) {
      if (i === w.points.length - 1 && same(p, b)) continue // the wire's own end
      if (same(pieces[pieces.length - 1]!.at(-1)!, p)) continue
      pieces[pieces.length - 1]!.push(p)
      pieces.push([p])
    }
    if (!same(pieces[pieces.length - 1]!.at(-1)!, b)) pieces[pieces.length - 1]!.push(b)
  }
  const valid = pieces.filter((p) => p.length >= 2)
  if (valid.length <= 1) return [w]
  return valid.map((points, i) => ({ ...w, id: i === 0 ? w.id : newId('w'), points }))
}

interface Overlap {
  readonly a: Id
  readonly b: Id
  readonly from: Point
  readonly to: Point
}

/** Stretches where two wires run on top of each other. */
function overlapsOf(wires: readonly Wire[]): Overlap[] {
  const lines = new Map<string, { from: number; to: number; id: Id }[]>()
  for (const w of wires) {
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1]!, b = w.points[i]!
      const horizontal = a.y === b.y
      const line = horizontal ? `h${a.y}` : `v${a.x}`
      const [s, e] = horizontal ? [a.x, b.x] : [a.y, b.y]
      const entry = { from: Math.min(s, e), to: Math.max(s, e), id: w.id }
      const list = lines.get(line)
      if (list) list.push(entry)
      else lines.set(line, [entry])
    }
  }
  const out: Overlap[] = []
  for (const [line, list] of lines) {
    if (list.length < 2) continue
    list.sort((p, q) => p.from - q.from)
    const at = Number(line.slice(1))
    const point = (v: number): Point => (line[0] === 'h' ? { x: v, y: at } : { x: at, y: v })
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j]!.from < list[i]!.to; j++) {
        if (list[i]!.id === list[j]!.id) continue
        out.push({ a: list[i]!.id, b: list[j]!.id, from: point(list[j]!.from), to: point(Math.min(list[i]!.to, list[j]!.to)) })
      }
    }
  }
  return out
}

export const overlappingWires = (wires: readonly Wire[]): [Id, Id][] => overlapsOf(wires).map((o) => [o.a, o.b])

/**
 * Puts the wires in canonical form: every wire runs between two "events" (pin, label, junction, open end) and carries
 * nothing in its middle. Moving a part then only reshapes the wires that touch it.
 */
export function normalizeWires(doc: SchematicDoc): SchematicDoc {
  let wires = Object.values(doc.wires)
    .map((w): Wire => {
      const points = simplify(w.points)
      return points.length === w.points.length ? w : { ...w, points }
    })
    .filter((w) => w.points.length >= 2)

  const fixed = fixedPoints(doc)
  const cuts = new Map(fixed)
  for (const w of wires) for (const p of endsOf(w)) cuts.set(key(p), p)
  for (const o of overlapsOf(wires)) for (const p of [o.from, o.to]) cuts.set(key(p), p)
  const cutList = [...cuts.values()]
  wires = wires.flatMap((w) => splitWire(w, cutList))

  // Overlapping stretches are now identical pieces: keep one of each.
  const kept = new Map<string, Wire>()
  for (const w of wires) {
    if (same(first(w), last(w)) && w.points.length < 4) continue
    const forward = w.points.map(key).join(' '), backward = w.points.map(key).reverse().join(' ')
    const twin = kept.has(forward) ? forward : kept.has(backward) ? backward : null
    if (twin === null) kept.set(forward, w)
    else if (isTagged(w) && !isTagged(kept.get(twin)!)) kept.set(twin, { ...kept.get(twin)!, ...tagsOf(w) })
  }
  wires = [...kept.values()]

  // Join two wires that meet where nothing else is attached.
  const byId = new Map(wires.map((w) => [w.id, w]))
  const ends = new Map<string, Id[]>()
  for (const w of wires) for (const p of endsOf(w)) ends.set(key(p), [...(ends.get(key(p)) ?? []), w.id])
  for (const [k, ids] of ends) {
    if (ids.length !== 2 || ids[0] === ids[1] || fixed.has(k)) continue
    const a = byId.get(ids[0]!)!, b = byId.get(ids[1]!)!
    const head = key(last(a)) === k ? a.points : [...a.points].reverse()
    const tail = key(first(b)) === k ? b.points : [...b.points].reverse()
    const points = simplify([...head, ...tail])
    byId.delete(b.id)
    if (points.length < 2) {
      byId.delete(a.id)
      continue
    }
    byId.set(a.id, { id: a.id, points, auto: a.auto && b.auto, ...tagsOf(isTagged(a) ? a : b) })
    const far = key(tail[tail.length - 1]!)
    ends.set(far, ends.get(far)!.map((id) => (id === b.id ? a.id : id)))
  }

  const result: Record<Id, Wire> = {}
  for (const w of byId.values()) result[w.id] = w
  const before = Object.keys(doc.wires)
  if (before.length === byId.size && before.every((id) => result[id] === doc.wires[id])) return doc
  return { ...doc, wires: result }
}

/** Pins, given as pinKey, that a wire leads to when it ends at a point. */
export type PinsAt = (p: Point) => readonly string[]

/**
 * Wires drawn again after others were taken away: they get the group and the layer of the lost ones that led to the same
 * pins. With `moved`, only the wires of these parts are concerned: they changed place, or are gone.
 */
export function handOver<W extends Wire>(old: Readonly<Record<Id, W>>, now: Readonly<Record<Id, W>>, before: PinsAt, after: PinsAt, moved?: readonly Id[]): Readonly<Record<Id, W>> {
  const sides = (w: W, at: PinsAt) => [at(w.points[0]!), at(w.points.at(-1)!)] as const
  const concerned = (w: W) => !moved || sides(w, before).flat().some((k) => moved.some((id) => k.startsWith(`${id}/`)))
  const lost = Object.values(old).filter((w) => isTagged(w) && !now[w.id] && concerned(w))
  if (!lost.length) return now
  const fresh = new Set(Object.values(now).filter((w) => !old[w.id] && !isTagged(w)))
  const meet = (a: readonly string[], b: readonly string[]) => Number(a.some((k) => b.includes(k)))
  const next = { ...now }
  for (const w of lost) {
    const [a, b] = sides(w, before)
    let best: { wire: W; ends: number } | null = null
    for (const f of fresh) {
      const [c, d] = sides(f, after)
      const ends = Math.max(meet(a, c) + meet(b, d), meet(a, d) + meet(b, c))
      if (ends > (best?.ends ?? 0)) best = { wire: f, ends }
    }
    if (!best) continue
    fresh.delete(best.wire)
    next[best.wire.id] = { ...best.wire, ...tagsOf(w) }
  }
  return next
}
