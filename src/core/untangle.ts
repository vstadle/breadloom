import { bodyOf, isReal, pinsOf } from '../catalog/index.ts'
import { without, withWire } from './doc.ts'
import { crosses, key, onPolyline, same } from './geometry.ts'
import { computeNets, pinKey, WireIndex } from './nets.ts'
import { endAt, route } from './router.ts'
import type { Id, Point, Rect, SchematicDoc, Wire } from './types.ts'
import { endsOf, fixedPoints, isTagged, newId, overlappingWires } from './wires.ts'

/** Draws wires again when a change put them in the way of a part, a name or another net. */

/** Auto-routed wires crossing an area go around it, unless they are attached to one of the given points. */
export function clear(doc: SchematicDoc, area: Rect, attached: readonly Point[]): SchematicDoc {
  let next = doc
  for (const w of Object.values(doc.wires)) {
    if (!w.auto || !crosses(w.points, area) || attached.some((p) => onPolyline(p, w.points))) continue
    const points = route(next, endAt(next, w.points[0]!), endAt(next, w.points.at(-1)!), new Set([w.id]))
    if (points.length >= 2) next = withWire(next, { ...w, points })
  }
  return next
}

/** Same for the bodies of the given parts. */
export function rerouteAround(doc: SchematicDoc, parts: ReadonlySet<Id>): SchematicDoc {
  let next = doc
  for (const id of parts) {
    const c = doc.components[id]
    if (c) next = clear(next, bodyOf(doc, c), pinsOf(doc, c).map((p) => p.pos))
  }
  return next
}

const looseCache = new WeakMap<SchematicDoc, ReadonlySet<Id>>()

/** Small parts that touch no wire, label or other pin: dropping one on a wire is a way to connect it. */
function looseParts(doc: SchematicDoc): ReadonlySet<Id> {
  const cached = looseCache.get(doc)
  if (cached) return cached
  const { ofPin, nets } = computeNets(doc)
  const index = new WireIndex(Object.values(doc.wires))
  const loose = new Set<Id>()
  for (const c of Object.values(doc.components)) {
    const pins = pinsOf(doc, c)
    if (pins.length > 3) continue
    const named = !isReal(doc, c)
    const free = pins.every((p) => {
      if (named) return index.at(p.pos).size === 0
      const net = nets[ofPin.get(pinKey(c.id, p.def.id))!]!
      return net.pins.length === 1 && net.wires.length === 0 && !net.named
    })
    if (free) loose.add(c.id)
  }
  looseCache.set(doc, loose)
  return loose
}

/** Finds the wires that touch a pin, a wire end or a wire of a net they didn't belong to. */
function contactFinder(before: SchematicDoc, after: SchematicDoc): {
  find: (doc: SchematicDoc) => { wrong: Set<Id>; index: WireIndex }
  /** Points where the net of a wire is held: its own pins and labels, and loose parts. Not the pins of other nets. */
  anchorsOf: (w: Wire) => ReadonlySet<string>
  netOf: (w: Wire) => string
} {
  const old = computeNets(before)
  const loose = looseParts(before)
  const alias = new Map<string, string>()
  const resolve = (net: string): string => {
    let n = net
    for (let next = alias.get(n); next !== undefined; next = alias.get(n)) n = next
    return n
  }
  const pinNet = new Map<string, string>()
  const pins: { pos: Point; net: string }[] = []
  for (const c of Object.values(after.components)) {
    // A part that didn't exist before counts as loose too when it is small enough to be dropped on a wire.
    if (loose.has(c.id) || (!before.components[c.id] && pinsOf(after, c).length <= 3)) continue
    for (const p of pinsOf(after, c)) {
      const n = old.ofPin.get(pinKey(c.id, p.def.id))
      const net = n === undefined ? `new:${c.id}/${p.def.id}` : String(n)
      const other = pinNet.get(key(p.pos))
      // Pin on pin is a deliberate connection: from now on the two nets are one.
      if (other === undefined) pinNet.set(key(p.pos), net)
      else if (resolve(other) !== resolve(net)) alias.set(resolve(net), resolve(other))
      pins.push({ pos: p.pos, net })
    }
  }
  const drawn = new WireIndex(Object.values(before.wires))
  /** A wire that runs from one point of an old one to another: its second half, once a part is in the middle. */
  const halfOf = (w: Wire): number | undefined => {
    const [from, to] = endsOf(w).map((p) => drawn.at(p)) as [Set<Id>, Set<Id>]
    return old.ofWire.get([...from].find((id) => to.has(id)) ?? '')
  }
  const netOfWire = (w: Wire): string => {
    const n = old.ofWire.get(w.id)
    return resolve(n === undefined ? pinNet.get(key(w.points[0]!)) ?? String(halfOf(w) ?? `new:${w.id}`) : String(n))
  }
  const labels = Object.values(after.labels).map((l) => ({ pos: l.pos, net: String(old.nets.findIndex((n) => n.names.includes(l.name))) }))
  const anchorsOf = (w: Wire): ReadonlySet<string> => {
    const net = netOfWire(w)
    const foreign = new Set([...pins, ...labels].filter((p) => resolve(p.net) !== net).map((p) => key(p.pos)))
    return new Set([...fixedPoints(after).keys()].filter((k) => !foreign.has(k)))
  }
  const find = (doc: SchematicDoc) => {
    const wires = Object.values(doc.wires)
    const index = new WireIndex(wires)
    const nets = new Map(wires.map((w) => [w.id, netOfWire(w)]))
    const wrong = new Set<Id>()
    const ends = wires.flatMap((w) => endsOf(w).map((pos) => ({ pos, net: nets.get(w.id)! })))
    for (const p of [...pins, ...labels, ...ends]) {
      const net = resolve(p.net)
      for (const id of index.at(p.pos)) if (nets.get(id) !== net) wrong.add(id)
    }
    for (const [a, b] of overlappingWires(wires)) {
      if (nets.get(a) !== nets.get(b)) wrong.add(old.ofWire.has(a) && doc.wires[a]!.auto ? a : b)
    }
    return { wrong, index }
  }
  return { find, anchorsOf, netOf: netOfWire }
}

/** True when a move created a contact that nobody asked for, or cut a connection. */
export function isTangled(before: SchematicDoc, after: SchematicDoc): boolean {
  if (before === after) return false
  if (contactFinder(before, after).find(after).wrong.size > 0) return true
  const now = computeNets(after).ofPin
  const target = new Map<number, number>()
  for (const [pin, net] of computeNets(before).ofPin) {
    const n = now.get(pin)
    if (n === undefined) continue
    if ((target.get(net) ?? n) !== n) return true
    target.set(net, n)
  }
  return false
}

/**
 * Moving things must not create connections by accident. Wires that now touch another net are routed again. Loose
 * small parts are the exception: they connect to what they are dropped on.
 */
export function untangle(before: SchematicDoc, after: SchematicDoc): SchematicDoc {
  const { find, anchorsOf, netOf } = contactFinder(before, after)
  let next = after
  for (let pass = 0; pass < 6; pass++) {
    const { wrong, index } = find(next)
    if (wrong.size === 0) break
    if (pass === 0) {
      for (const id of wrong) {
        const w = next.wires[id]!
        const points = route(next, endAt(next, w.points[0]!), endAt(next, w.points.at(-1)!), new Set([id]))
        if (points.length >= 2) next = withWire(next, { ...w, points })
      }
      continue
    }
    // One wire at a time was not enough: junctions are in the way, or wires block each other. Draw whole nets again.
    if (pass > 1) for (const id of [...wrong]) for (const p of next.wires[id]!.points) for (const other of index.at(p)) wrong.add(other)
    const plans: { tree: Wire[]; ends: Point[] }[] = []
    for (const id of wrong) {
      if (plans.some((p) => p.tree.some((w) => w.id === id))) continue
      const fixed = anchorsOf(next.wires[id]!)
      const net = netOf(next.wires[id]!)
      const siblings = Object.values(next.wires).filter((w) => netOf(w) === net)
      const tree = treeOf(next.wires[id]!, siblings, fixed)
      plans.push({ tree, ends: terminals(tree, siblings, fixed) })
    }
    plans.sort((a, b) => (pass % 2 ? a.tree.length - b.tree.length : b.tree.length - a.tree.length))
    const removed = new Set(plans.flatMap((p) => p.tree.map((w) => w.id)))
    next = { ...next, wires: without(next.wires, (id) => removed.has(id)) }
    for (const { tree, ends } of plans) next = drawTree(next, tree, ends)
  }
  return next
}

/** Auto-routed wires of a net that hang together with the given one without going through a pin. */
function treeOf(start: Wire, siblings: readonly Wire[], fixed: ReadonlySet<string>): Wire[] {
  const tree = new Set([start])
  const touch = (a: Wire, b: Wire) => endsOf(a).some((p) => !fixed.has(key(p)) && onPolyline(p, b.points))
  for (const w of tree) { // the set grows while it is read
    for (const o of siblings) if (o.auto && !tree.has(o) && (touch(w, o) || touch(o, w))) tree.add(o)
  }
  return [...tree]
}

/** Points of a tree that can't move: pins, labels, open ends and contacts with hand-made wires. Junctions can. */
function terminals(tree: readonly Wire[], siblings: readonly Wire[], fixed: ReadonlySet<string>): Point[] {
  const found = new Map<string, Point>()
  const outside = siblings.filter((w) => !tree.includes(w))
  for (const w of tree) {
    for (const p of endsOf(w)) {
      const open = !tree.some((o) => o !== w && onPolyline(p, o.points))
      if (fixed.has(key(p)) || open || outside.some((o) => onPolyline(p, o.points))) found.set(key(p), p)
    }
  }
  for (const o of outside) for (const p of endsOf(o)) if (tree.some((w) => onPolyline(p, w.points))) found.set(key(p), p)
  return [...found.values()]
}

/** Joins points with as few wires as possible, nearest first. They take over from the wires they replace: ID, group and layer. */
function drawTree(doc: SchematicDoc, replaced: readonly Wire[], ends: readonly Point[]): SchematicDoc {
  const gap = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
  const left = [...ends]
  const done: Point[] = left.splice(0, 1)
  const drawn: Wire[] = []
  let next = doc
  const old = [...replaced]
  while (left.length) {
    let best: { i: number; to: Point; d: number } | null = null
    left.forEach((p, i) => { for (const to of done) if (!best || gap(p, to) < best.d) best = { i, to, d: gap(p, to) } })
    const { i, to } = best! as { i: number; to: Point }
    const from = left.splice(i, 1)[0]!
    done.push(from)
    const points = route(next, endAt(next, from), endAt(next, to), undefined, drawn)
    if (points.length < 2) continue
    // Rather the one that led there, and first of all one that has a group or a layer to hand over.
    const led = old.filter((w) => endsOf(w).some((p) => same(p, from) || same(p, to)))
    const taken = led.find(isTagged) ?? led[0] ?? old[0]
    if (taken) old.splice(old.indexOf(taken), 1)
    const wire: Wire = { id: newId('w'), ...taken, points, auto: true }
    drawn.push(wire)
    next = withWire(next, wire)
  }
  return next
}
