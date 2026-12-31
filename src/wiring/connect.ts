import { without } from '../core/doc.ts'
import { contains, key, pointAt, same } from '../core/geometry.ts'
import { pinKey, WireIndex } from '../core/nets.ts'
import type { Id, Jumper, Point, Rect, SchematicDoc, Wiring } from '../core/types.ts'
import { endsOf, newId } from '../core/wires.ts'
import { holeAt, holesOf, isStrip, stripHoles } from './boards.ts'
import { supplyOf, wireColor, type PinRef } from './colors.ts'
import { contactsOf, wiringNets } from './nets.ts'
import { coversOf, distance, withWiring } from './place.ts'
import { jumperPath, jumperVia } from './route.ts'

/** A leg fills its hole: a wire that goes to it takes another hole of the same strip, the closest to `toward`. */
function plugPoint(doc: SchematicDoc, p: Point, toward: Point, taken: ReadonlySet<string>): Point {
  const { nodeAt } = contactsOf(doc)
  const node = nodeAt(p)
  if (!isStrip(node) || !taken.has(key(p))) return p
  const free = stripHoles(doc.wiring, node).map((h) => h.pos).filter((q) => !taken.has(key(q)) && nodeAt(q) === node)
  const covers = coversOf(doc)
  const cost = (q: Point) => distance(q, p) * 3 + distance(q, toward) + (underWire(doc, q) || covers.some((r) => contains(r, q)) ? HIDDEN : 0)
  return free.length ? free.reduce((a, b) => (cost(b) < cost(a) ? b : a)) : p
}

function addJumper(doc: SchematicDoc, points: readonly Point[], color: string, auto: boolean): SchematicDoc {
  const w: Jumper = { id: newId('j'), points, auto, color }
  return withWiring(doc, { wires: { ...doc.wiring.wires, [w.id]: w } })
}

const indexes = new WeakMap<Wiring['wires'], WireIndex>()
/** True when a wire passes over a hole: another wire plugged there would be hard to follow. */
function underWire(doc: SchematicDoc, p: Point): boolean {
  const { wires } = doc.wiring
  let index = indexes.get(wires)
  if (!index) indexes.set(wires, (index = new WireIndex(Object.values(wires))))
  return index.at(p).size > 0
}

/** Path shown while a wire is being drawn: the same as the one connectPoints will add. */
export function jumperBetween(doc: SchematicDoc, from: Point, to: Point, via: readonly Point[] = []): Point[] {
  const { taken } = wiringNets(doc)
  const a = plugPoint(doc, from, via[0] ?? to, taken)
  const b = plugPoint(doc, to, via.at(-1) ?? a, new Set([...taken, key(a)]))
  return jumperVia(doc, a, via, b)
}

export function connectPoints(doc: SchematicDoc, from: Point, to: Point, via: readonly Point[] = []): SchematicDoc {
  const { nodeAt } = contactsOf(doc)
  if (nodeAt(from) === nodeAt(to)) return doc
  const points = jumperBetween(doc, from, to, via)
  if (points.length < 2) return doc
  return addJumper(doc, points, colorBetween(doc, from, to), via.length === 0)
}

function colorBetween(doc: SchematicDoc, from: Point, to: Point): string {
  const nets = wiringNets(doc)
  const joined = [nets.netAt(from), nets.netAt(to)]
  const existing = Object.values(doc.wiring.wires).find((w) => joined.includes(nets.ofWire.get(w.id)!))
  const pins = joined.flatMap((n) => nets.pinsOf.get(n) ?? [])
  const signs = [from, to].map((p) => holeAt(doc.wiring, p)?.sign)
  if (existing) return existing.color
  if (!supplyOf(doc, pins) && signs.some(Boolean)) return signs.includes('-') ? 'black' : 'red'
  return wireColor(doc, pins)
}

/** Extra length accepted to avoid a hole that lies under a part. */
export const HIDDEN = 40

interface Terminal {
  readonly pos: Point
  readonly cost: number
}

/** Places where a wire can be plugged to reach a net. */
function terminalsOf(doc: SchematicDoc, nodes: Iterable<string>, bodies: readonly Rect[]): Terminal[] {
  const { taken } = wiringNets(doc)
  const { nodeAt } = contactsOf(doc)
  const list: Terminal[] = []
  for (const node of nodes) {
    if (!isStrip(node)) {
      const pos = pointAt(node.slice(1))
      list.push({ pos, cost: taken.has(key(pos)) && Object.values(doc.wiring.wires).some((w) => endsOf(w).some((e) => same(e, pos))) ? 14 : 0 })
      continue
    }
    // A board lying over the breadboard hides some holes: a wire put there would reach its pin instead.
    const holes = stripHoles(doc.wiring, node).filter((h) => nodeAt(h.pos) === node)
    const free = holes.filter((h) => !taken.has(key(h.pos)))
    for (const h of free.length ? free : holes) list.push({ pos: h.pos, cost: (bodies.some((r) => contains(r, h.pos)) ? HIDDEN : 0) + (underWire(doc, h.pos) ? HIDDEN : 0) })
  }
  return list
}

/** Adds the wires needed to join some pins, through a supply rail when several parts share a supply, unless told to go straight. */
export function joinPins(doc: SchematicDoc, pins: readonly PinRef[], straight = false): SchematicDoc {
  const supply = supplyOf(doc, pins)
  const known = Object.values(doc.wiring.wires).find((w) => {
    const nets = wiringNets(doc)
    return pins.some((p) => nets.ofPin.get(pinKey(p.component, p.pin)) === nets.ofWire.get(w.id))
  })
  const color = known?.color ?? wireColor(doc, pins)
  const bodies = coversOf(doc)
  let next = doc
  let hub: string | null | undefined
  for (;;) {
    const nets = wiringNets(next)
    const groups = [...new Set(pins.map((p) => nets.ofPin.get(pinKey(p.component, p.pin))).filter((n) => n !== undefined))]
    if (groups.length < 2) return next
    if (hub === undefined) hub = supply && !straight ? railFor(next, groups, supply, bodies) : null
    const sets = new Map(groups.map((g) => [g, terminalsOf(next, nets.nodesOf.get(g)!, bodies)]))
    let pairs: [Terminal[], Terminal[]][] = []
    if (hub) {
      const rail = terminalsOf(next, [hub], bodies)
      const home = nets.netAt(rail[0]!.pos)
      pairs = groups.filter((g) => g !== home).map((g) => [sets.get(g)!, rail])
    } else for (let i = 1; i < groups.length; i++) for (let j = 0; j < i; j++) pairs.push([sets.get(groups[j]!)!, sets.get(groups[i]!)!])
    let best: { a: Point; b: Point; cost: number } | null = null
    for (const [from, to] of pairs) {
      for (const a of from) {
        for (const b of to) {
          const cost = distance(a.pos, b.pos) + a.cost + b.cost + (a.pos.x === b.pos.x || a.pos.y === b.pos.y ? 0 : 4)
          if (!best || cost < best.cost) best = { a: a.pos, b: b.pos, cost }
        }
      }
    }
    if (!best) return next
    const points = jumperPath(next, best.a, best.b)
    if (points.length < 2) return next
    next = addJumper(next, points, color, true)
  }
}

/** Rail shared by a supply: the one it already uses, or a free one of the right sign when three groups or more need it. */
function railFor(doc: SchematicDoc, groups: readonly string[], supply: 'ground' | 'plus', bodies: readonly Rect[]): string | null {
  const nets = wiringNets(doc)
  const { nodeAt } = contactsOf(doc)
  const wanted = supply === 'ground' ? '-' : '+'
  const rails = new Map<string, Point>()
  const busy = new Set<string>()
  for (const b of Object.values(doc.wiring.boards)) {
    for (const h of holesOf(b)) {
      if (h.sign !== wanted || nodeAt(h.pos) !== h.strip) continue
      if (!rails.has(h.strip)) rails.set(h.strip, h.pos)
      if (nets.taken.has(key(h.pos))) busy.add(h.strip)
    }
  }
  for (const [strip, pos] of rails) if (busy.has(strip) && groups.includes(nets.netAt(pos))) return strip
  if (groups.length < 3) return null
  const far = (strip: string) => {
    const holes = stripHoles(doc.wiring, strip).map((h) => ({ pos: h.pos, cost: bodies.some((r) => contains(r, h.pos)) ? HIDDEN : 0 }))
    let total = 0
    for (const g of groups) {
      let near = Infinity
      for (const leg of nets.pinsOf.get(g) ?? []) for (const h of holes) near = Math.min(near, distance(h.pos, leg.pos) + h.cost)
      total += near
    }
    return total
  }
  const free = [...rails.keys()].filter((r) => !busy.has(r))
  return free.length ? free.reduce((a, b) => (far(b) < far(a) ? b : a)) : null
}

/** Puts back the connections of `before` that a move has cut. */
export function rejoin(before: SchematicDoc, after: SchematicDoc): SchematicDoc {
  let next = after
  const now = wiringNets(after)
  for (const legs of wiringNets(before).pinsOf.values()) {
    const left = legs.filter((l) => now.ofPin.has(pinKey(l.component, l.pin)))
    if (new Set(left.map((l) => now.ofPin.get(pinKey(l.component, l.pin)))).size > 1) next = joinPins(next, left)
  }
  return next
}

/** Unplugs one end of a wire and plugs it somewhere else. */
export function replug(doc: SchematicDoc, id: Id, end: 0 | 1, to: Point): SchematicDoc {
  const w = doc.wiring.wires[id]!
  const rest = withWiring(doc, { wires: without(doc.wiring.wires, (k) => k === id) })
  const fixed = endsOf(w)[end === 0 ? 1 : 0]
  const { taken } = wiringNets(rest)
  const plug = plugPoint(rest, to, fixed, taken)
  if (contactsOf(rest).nodeAt(plug) === contactsOf(rest).nodeAt(fixed)) return doc
  const points = jumperPath(rest, end === 0 ? plug : fixed, end === 0 ? fixed : plug)
  return points.length < 2 ? doc : withWiring(rest, { wires: { ...rest.wiring.wires, [id]: { ...w, points, auto: true } } })
}
