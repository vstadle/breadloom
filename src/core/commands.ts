import { bodyOf, boundsOf, defOf, findDef, pinsOf, type PlacedPin } from '../catalog/index.ts'
import {
  add, closestOnPolyline, dirBetween, dirToSheet, key, onPolyline, onSegment, opposite, overlaps, rectOf, same, simplify, snapPoint, sub, toSheet, union,
} from './geometry.ts'
import { computeNets, drawnNets, pinKey, tiedPins, UnionFind, WireIndex, type Net } from './nets.ts'
import { route, routeVia, type RouteEnd } from './router.ts'
import type { Component, Dir, Id, ModuleDef, NetLabel, Point, PropValue, Rect, Rot, SchematicDoc, Wire, WireGroup, Wiring } from './types.ts'
import { labelRect } from './labels.ts'
import { cleanText, MAX_TEXT } from './text.ts'
import { fixedPoints, isTagged, newId, normalizeWires, overlappingWires } from './wires.ts'

/** Parts snap to the pin pitch so that their pins line up; wires may use the positions in between. */
export const PART_GRID = 2

export function emptyDoc(name = 'Sans titre'): SchematicDoc {
  return { version: 1, id: newId('d'), name, components: {}, wires: {}, labels: {}, noConnects: {}, customModules: [], ignoredIssues: [], layers: [], groups: [], wiring: EMPTY_WIRING }
}

export const EMPTY_WIRING: Wiring = { parts: {}, boards: {}, wires: {} }

export function nextRef(doc: SchematicDoc, prefix: string): string {
  const used = new Set(Object.values(doc.components).map((c) => c.ref))
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  return `${prefix}${n}`
}

export interface NewPart {
  readonly kind: string
  readonly value: string
  readonly pos: Point
  readonly rot?: Rot
  readonly mirror?: boolean
}

export function makeComponent(doc: SchematicDoc, part: NewPart): Component {
  return {
    id: newId('c'), kind: part.kind, value: cleanText(part.value), ref: nextRef(doc, defOf(doc, part.kind).refPrefix),
    pos: part.pos, rot: part.rot ?? 0, mirror: part.mirror ?? false, props: {},
  }
}

const withComponent = (doc: SchematicDoc, c: Component): SchematicDoc => ({ ...doc, components: { ...doc.components, [c.id]: c } })
const withWire = (doc: SchematicDoc, w: Wire): SchematicDoc => ({ ...doc, wires: { ...doc.wires, [w.id]: w } })

export function without<T>(record: Readonly<Record<Id, T>>, drop: (id: Id, value: T) => boolean): Readonly<Record<Id, T>> {
  const kept = Object.entries(record).filter(([id, v]) => !drop(id, v))
  return kept.length === Object.keys(record).length ? record : Object.fromEntries(kept)
}

// ------------------------------------------------------------------------------------------------------- placement

/** Wire segment that carries both pins of a two-pin part, if any. */
function wireUnder(doc: SchematicDoc, c: Component): { wire: Wire; segment: number } | null {
  const pins = pinsOf(doc, c)
  if (pins.length !== 2) return null
  const [a, b] = [pins[0]!.pos, pins[1]!.pos]
  for (const wire of Object.values(doc.wires)) {
    for (let i = 1; i < wire.points.length; i++) {
      const p = wire.points[i - 1]!, q = wire.points[i]!
      if (onSegment(a, p, q) && onSegment(b, p, q)) return { wire, segment: i - 1 }
    }
  }
  return null
}

/** Removes the stretch of wire that lies under a two-pin part, which puts the part in series. */
function insertInSeries(doc: SchematicDoc, c: Component): SchematicDoc {
  const found = wireUnder(doc, c)
  if (!found) return doc
  const { wire, segment } = found
  const start = wire.points[segment]!
  const distance = (p: Point) => Math.abs(p.x - start.x) + Math.abs(p.y - start.y)
  const [near, far] = pinsOf(doc, c).map((p) => p.pos).sort((p, q) => distance(p) - distance(q)) as [Point, Point]
  const before = simplify([...wire.points.slice(0, segment + 1), near])
  const after = simplify([far, ...wire.points.slice(segment + 1)])
  const wires = { ...without(doc.wires, (id) => id === wire.id) }
  if (before.length >= 2) wires[wire.id] = { ...wire, points: before }
  if (after.length >= 2) {
    const id = newId('w')
    wires[id] = { ...wire, id, points: after }
  }
  return { ...doc, wires }
}

/** Position and rotation of a part near the pointer: on the pin grid, or on a nearby wire when it can go in series. */
export function snapPart(doc: SchematicDoc, part: NewPart): NewPart {
  const def = defOf(doc, part.kind)
  const free = { ...part, pos: snapPoint(part.pos, PART_GRID) }
  if (def.pins.length !== 2 || def.netName) return free
  const rot = part.rot ?? 0
  const near = snapPoint(part.pos)
  const trial = makeComponent(doc, { ...part, pos: near })
  let best: { part: NewPart; distance: number } | null = null
  for (const r of [rot, ((rot + 90) % 360) as Rot]) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const pos = { x: near.x + dx, y: near.y + dy }
        const distance = Math.hypot(pos.x - part.pos.x, pos.y - part.pos.y)
        if (distance > 1.5 || (best && best.distance <= distance)) continue
        if (wireUnder(doc, { ...trial, pos, rot: r })) best = { part: { ...part, pos, rot: r }, distance }
      }
    }
  }
  return best?.part ?? free
}

export function addPart(doc: SchematicDoc, part: NewPart): { doc: SchematicDoc; id: Id } {
  const c = makeComponent(doc, part)
  const placed = insertInSeries(withComponent(doc, c), c)
  return { doc: normalizeWires(rerouteAround(untangle(doc, placed), new Set([c.id]))), id: c.id }
}

// ---------------------------------------------------------------------------------------------------------- wiring

/** End of a wire at a point: takes the outward direction of the pin that sits there. */
export function endAt(doc: SchematicDoc, pos: Point): RouteEnd {
  for (const c of Object.values(doc.components)) {
    for (const p of pinsOf(doc, c)) if (same(p.pos, pos)) return { pos, dir: p.dir }
  }
  return { pos }
}

export function wirePath(doc: SchematicDoc, from: Point, to: Point, via: readonly Point[] = []): Point[] {
  const a = endAt(doc, from), b = endAt(doc, to)
  if (via.length) return routeVia(doc, a, via, b)
  // When one end is already wired, joining its wire on the way is shorter and easier to read than going to the pin.
  const atTarget = wiresFrom(doc, to), atSource = wiresFrom(doc, from)
  if (atTarget.length && !atSource.some((w) => atTarget.includes(w))) return route(doc, a, b, undefined, atTarget)
  if (atSource.length && !atTarget.length) return route(doc, b, a, undefined, atSource).reverse()
  return route(doc, a, b)
}

/** Wires physically linked to a point, through other wires if needed. */
function wiresFrom(doc: SchematicDoc, start: Point): Wire[] {
  const found = new Set<Wire>()
  const reached = new Set([key(start)])
  for (let grown = true; grown;) {
    grown = false
    for (const w of Object.values(doc.wires)) {
      const a = key(w.points[0]!), b = key(w.points.at(-1)!)
      if (found.has(w) || !(reached.has(a) || reached.has(b))) continue
      found.add(w)
      reached.add(a).add(b)
      grown = true
    }
  }
  return [...found]
}

/** Pins, labels and wire ends: what connects to whatever passes there. */
const contactPoints = (doc: Pick<SchematicDoc, 'components' | 'labels' | 'wires' | 'customModules'>): Point[] => [
  ...Object.values(doc.components).flatMap((c) => pinsOf(doc, c).map((p) => p.pos)),
  ...Object.values(doc.labels).map((l) => l.pos),
  ...Object.values(doc.wires).flatMap((w) => [w.points[0]!, w.points.at(-1)!]),
]

/** True when a new wire would touch a pin, a label or a wire end other than the two it is meant to join. */
const touchesOthers = (doc: SchematicDoc, points: readonly Point[], from: Point, to: Point): boolean =>
  contactPoints(doc).some((p) => !same(p, from) && !same(p, to) && onPolyline(p, points))

/**
 * Adds a wire. Returns the same document when there is no way to draw it without touching something else. `old` is a wire
 * that was taken away to be drawn again: the new one keeps its id, its group and its layer.
 */
export function connect(doc: SchematicDoc, from: Point, to: Point, via: readonly Point[] = [], old?: Wire): SchematicDoc {
  if (same(from, to)) return doc
  const points = wirePath(doc, from, to, via)
  if (points.length < 2 || touchesOthers(doc, points, from, to)) return doc
  return normalizeWires(withWire(doc, { id: newId('w'), ...old, points, auto: via.length === 0 }))
}

/**
 * Places a part at the end of a wire being drawn, turned so that the wire enters it straight. `blocked` when there is no way
 * to draw this wire: the part is there without it.
 */
export function connectToNewPart(doc: SchematicDoc, from: Point, at: Point, part: Omit<NewPart, 'pos'>, via: readonly Point[] = []): { doc: SchematicDoc; id: Id; blocked: boolean } {
  const def = defOf(doc, part.kind)
  const target = snapPoint(at, PART_GRID)
  if (def.pins.length > 3) {
    // On a module only a matching pin is an obvious choice: SDA with SDA. Otherwise the wire is dropped.
    const role = pinNear(doc, from, 0)?.pin.def.role
    const match = role && def.pins.find((p) => p.role === role)
    const added = addPart(doc, { ...part, pos: match ? snapPoint(sub(target, match.pos), PART_GRID) : target })
    const wired = match ? connect(added.doc, from, target, via) : added.doc
    return { doc: wired, id: added.id, blocked: match !== undefined && wired === added.doc }
  }
  const origin = { pos: { x: 0, y: 0 }, mirror: false }
  let rot: Rot = part.rot ?? 0
  if (!def.netName && def.pins.length <= 3) {
    const travel = dirBetween(via.at(-1) ?? from, target)
    for (const r of [0, 90, 180, 270] as const) if ((def.pins[0]!.dir + r / 90) % 4 === opposite(travel)) rot = r
  }
  const pos = sub(target, toSheet(def.pins[0]!.pos, { ...origin, rot }))
  const c = makeComponent(doc, { ...part, pos, rot })
  const placed = withComponent(doc, c)
  const wired = connect(placed, from, target, via)
  return { doc: normalizeWires(wired), id: c.id, blocked: wired === placed }
}

// ------------------------------------------------------------------------------------------------------- transforms

/** Moves one end of a hand-shaped wire while keeping its shape as much as possible. */
export function stretch(points: readonly Point[], end: 'first' | 'last', to: Point): Point[] {
  const p = end === 'first' ? [...points] : [...points].reverse()
  const p0 = p[0]!, p1 = p[1]!
  const horizontal = p0.y === p1.y
  let out: Point[]
  if (p.length === 2) {
    if (to.x === p1.x || to.y === p1.y) out = [to, p1]
    else if (horizontal) {
      const mid = Math.round((to.x + p1.x) / 2)
      out = [to, { x: mid, y: to.y }, { x: mid, y: p1.y }, p1]
    } else {
      const mid = Math.round((to.y + p1.y) / 2)
      out = [to, { x: to.x, y: mid }, { x: p1.x, y: mid }, p1]
    }
  } else out = [to, horizontal ? { x: p1.x, y: to.y } : { x: to.x, y: p1.y }, ...p.slice(2)]
  out = simplify(out)
  return end === 'first' ? out : out.reverse()
}

/** Auto-routed wires crossing an area go around it, unless they are attached to one of the given points. */
function clear(doc: SchematicDoc, area: Rect, attached: readonly Point[]): SchematicDoc {
  let next = doc
  for (const w of Object.values(doc.wires)) {
    if (!w.auto || !crosses(w.points, area) || attached.some((p) => onPolyline(p, w.points))) continue
    const points = route(next, endAt(next, w.points[0]!), endAt(next, w.points.at(-1)!), new Set([w.id]))
    if (points.length >= 2) next = withWire(next, { ...w, points })
  }
  return next
}

/** Same for the bodies of the given parts. */
function rerouteAround(doc: SchematicDoc, parts: ReadonlySet<Id>): SchematicDoc {
  let next = doc
  for (const id of parts) {
    const c = doc.components[id]
    if (c) next = clear(next, bodyOf(doc, c), pinsOf(doc, c).map((p) => p.pos))
  }
  return next
}

export function crosses(points: readonly Point[], r: Rect): boolean {
  for (let i = 1; i < points.length; i++) {
    const s = rectOf([points[i - 1]!, points[i]!])
    if (s.x1 < r.x2 && s.x2 > r.x1 && s.y1 < r.y2 && s.y2 > r.y1) return true
  }
  return false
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
    const named = defOf(doc, c.kind).netName !== undefined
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
    const ends = wires.flatMap((w) => [w.points[0]!, w.points.at(-1)!].map((pos) => ({ pos, net: nets.get(w.id)! })))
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
function untangle(before: SchematicDoc, after: SchematicDoc): SchematicDoc {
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

const endsOf = (w: Wire): [Point, Point] => [w.points[0]!, w.points.at(-1)!]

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

/** Applies a rigid transform to a selection and lets the attached wires follow. `face` turns the side on which a name is written. */
function transform(doc: SchematicDoc, selection: ReadonlySet<Id>, move: (p: Point) => Point, turn: (c: Component) => Component, face = (d: Dir): Dir => d): SchematicDoc {
  const moving = Object.values(doc.components).filter((c) => selection.has(c.id))
  const movingPins = new Set(moving.flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))
  const still = new Set(Object.values(doc.components).filter((c) => !selection.has(c.id)).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))

  // Points that move: pins of the selected parts, and the ends of the selected wires not held by another part.
  const points = new Set(movingPins)
  for (const w of Object.values(doc.wires)) {
    if (!selection.has(w.id)) continue
    for (const p of [w.points[0]!, w.points.at(-1)!]) if (!still.has(key(p))) points.add(key(p))
  }
  for (const l of Object.values(doc.labels)) if (selection.has(l.id) && !still.has(key(l.pos))) points.add(key(l.pos))

  const components = { ...doc.components }
  for (const c of moving) components[c.id] = turn(c)
  const labels = { ...doc.labels }
  for (const l of Object.values(doc.labels)) {
    if (points.has(key(l.pos)) || selection.has(l.id)) labels[l.id] = { ...l, pos: move(l.pos), dir: face(l.dir) }
  }
  const noConnects = { ...doc.noConnects }
  for (const [id, p] of Object.entries(doc.noConnects)) if (points.has(key(p)) || selection.has(id)) noConnects[id] = move(p)

  let next: SchematicDoc = { ...doc, components, labels, noConnects }
  const reshape: { wire: Wire; first: Point; last: Point }[] = []
  const wires = { ...doc.wires }
  for (const w of Object.values(doc.wires)) {
    const a = w.points[0]!, b = w.points.at(-1)!
    const moveA = points.has(key(a)), moveB = points.has(key(b))
    if (moveA && moveB) wires[w.id] = { ...w, points: w.points.map(move) }
    else if (moveA || moveB) {
      delete wires[w.id]
      reshape.push({ wire: w, first: moveA ? move(a) : a, last: moveB ? move(b) : b })
    }
  }
  // Two parts that touched pin to pin stay connected: a wire appears between them.
  for (const k of movingPins) {
    if (!still.has(k)) continue
    const [x, y] = k.split(',').map(Number) as [number, number]
    const from = { x, y }, to = move(from)
    if (!same(from, to)) reshape.push({ wire: { id: newId('w'), points: [from, from], auto: true }, first: from, last: to })
  }
  // Same thing for a label pulled off a pin.
  for (const l of Object.values(doc.labels)) {
    if (!selection.has(l.id) || !still.has(key(l.pos)) || movingPins.has(key(l.pos))) continue
    reshape.push({ wire: { id: newId('w'), points: [l.pos, l.pos], auto: true }, first: l.pos, last: move(l.pos) })
  }
  next = { ...next, wires }
  // Shortest first: short wires have fewer ways to go, long ones can go around them.
  const size = (r: { first: Point; last: Point }) => Math.abs(r.first.x - r.last.x) + Math.abs(r.first.y - r.last.y)
  for (const r of reshape.sort((p, q) => size(p) - size(q))) {
    if (same(r.first, r.last)) continue
    let shape: Point[]
    if (r.wire.auto) shape = route(next, endAt(next, r.first), endAt(next, r.last))
    else {
      shape = [...r.wire.points]
      if (!same(shape[0]!, r.first)) shape = stretch(shape, 'first', r.first)
      if (!same(shape.at(-1)!, r.last)) shape = stretch(shape, 'last', r.last)
    }
    if (shape.length >= 2) next = withWire(next, { ...r.wire, points: shape })
  }
  return rerouteAround(untangle(doc, next), new Set(moving.map((c) => c.id)))
}

/** Power symbols and labels at the end of a wire that leads to a moving part and nowhere else. They move with it. */
function followers(doc: SchematicDoc, selection: ReadonlySet<Id>): Set<Id> {
  const all = new Set(selection)
  const moving = new Set(Object.values(doc.components).filter((c) => selection.has(c.id)).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))
  const tips = new Map<string, Id>()
  for (const c of Object.values(doc.components)) if (defOf(doc, c.kind).netName) tips.set(key(c.pos), c.id)
  for (const l of Object.values(doc.labels)) tips.set(key(l.pos), l.id)
  const wires = Object.values(doc.wires)
  const degree = new Map<string, number>()
  for (const w of wires) for (const p of [w.points[0]!, w.points.at(-1)!]) degree.set(key(p), (degree.get(key(p)) ?? 0) + 1)
  for (const w of wires) {
    const a = key(w.points[0]!), b = key(w.points.at(-1)!)
    for (const [near, far] of [[a, b], [b, a]] as const) {
      const id = tips.get(far)
      if (moving.has(near) && id && degree.get(far) === 1) all.add(id)
    }
  }
  return all
}

export function moveSelection(doc: SchematicDoc, chosen: ReadonlySet<Id>, delta: Point): SchematicDoc {
  if (delta.x === 0 && delta.y === 0) return doc
  const selection = followers(doc, chosen)
  return transform(doc, selection, (p) => add(p, delta), (c) => ({ ...c, pos: add(c.pos, delta) }))
}

/** To call when a move ends: puts loose two-pin parts in series if they were dropped on a wire. */
export function settle(doc: SchematicDoc, moved: ReadonlySet<Id>): SchematicDoc {
  let next = doc
  for (const id of moved) {
    const c = next.components[id]
    if (!c) continue
    const ends = new Set(Object.values(next.wires).flatMap((w) => [key(w.points[0]!), key(w.points.at(-1)!)]))
    if (pinsOf(next, c).every((p) => !ends.has(key(p.pos)))) next = insertInSeries(next, c)
  }
  return normalizeWires(next)
}

function centerOf(doc: SchematicDoc, parts: readonly Component[]): Point {
  if (parts.length === 1) return parts[0]!.pos
  const r = parts.map((c) => boundsOf(doc, c)).reduce(union)
  return snapPoint({ x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 }, PART_GRID)
}

export function rotateSelection(doc: SchematicDoc, selection: ReadonlySet<Id>): SchematicDoc {
  const parts = Object.values(doc.components).filter((c) => selection.has(c.id))
  if (parts.length === 0) return doc
  const o = centerOf(doc, parts)
  const move = (p: Point): Point => ({ x: o.x - (p.y - o.y), y: o.y + (p.x - o.x) })
  return normalizeWires(transform(doc, selection, move, (c) => ({ ...c, pos: move(c.pos), rot: ((c.rot + 90) % 360) as Rot }), (d) => dirToSheet(d, { pos: o, rot: 90, mirror: false })))
}

export function mirrorSelection(doc: SchematicDoc, selection: ReadonlySet<Id>): SchematicDoc {
  const parts = Object.values(doc.components).filter((c) => selection.has(c.id))
  if (parts.length === 0) return doc
  const o = centerOf(doc, parts)
  const move = (p: Point): Point => ({ x: 2 * o.x - p.x, y: p.y })
  // Mirroring the sheet around a vertical axis turns a rotation by r into a rotation by -r.
  return normalizeWires(transform(doc, selection, move, (c) => ({ ...c, pos: move(c.pos), mirror: !c.mirror, rot: ((360 - c.rot) % 360) as Rot }), (d) => dirToSheet(d, { pos: o, rot: 0, mirror: true })))
}

/** Segment of a wire that runs along a-b: parallel, side by side over the longest stretch, and near. -1 when none is parallel. */
function segmentBeside(points: readonly Point[], a: Point, b: Point): number {
  const horizontal = a.y === b.y
  const spanOf = (p: Point, q: Point) => (horizontal ? [Math.min(p.x, q.x), Math.max(p.x, q.x)] : [Math.min(p.y, q.y), Math.max(p.y, q.y)]) as [number, number]
  const [from, to] = spanOf(a, b)
  let best = -1, score = -Infinity
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!, q = points[i]!
    if (horizontal ? p.y !== q.y : p.x !== q.x) continue
    const [start, end] = spanOf(p, q)
    const common = Math.min(end, to) - Math.max(start, from) // below 0: they are apart, the last resort
    const s = common - Math.abs(horizontal ? p.y - a.y : p.x - a.x) - (common > 0 ? 0 : 10_000)
    if (s > score) [best, score] = [i - 1, s]
  }
  return best
}

/** The segment that each wire of a bundle slides when one of them is grabbed. A wire with no parallel segment isn't in it. */
export function bundleOf(wires: Readonly<Record<Id, Wire>>, ids: Iterable<Id>, grabbed: Id, segment: number): Map<Id, number> {
  const a = wires[grabbed]?.points[segment], b = wires[grabbed]?.points[segment + 1]
  const bundle = new Map<Id, number>()
  if (!a || !b) return bundle
  bundle.set(grabbed, segment)
  for (const id of ids) {
    const beside = id === grabbed || !wires[id] ? -1 : segmentBeside(wires[id].points, a, b)
    if (beside >= 0) bundle.set(id, beside)
  }
  return bundle
}

/** Slides a segment sideways. Segments aligned with it across junctions move along; branches stretch. */
export const moveSegment = (doc: SchematicDoc, wire: Id, segment: number, delta: number): SchematicDoc => moveTogether(doc, [wire], wire, segment, delta)

/** Same, for a bundle: the other wires slide what runs beside the grabbed segment by as much. */
export function moveTogether(doc: SchematicDoc, ids: Iterable<Id>, wireId: Id, segment: number, delta: number): SchematicDoc {
  const a = doc.wires[wireId]?.points[segment], b = doc.wires[wireId]?.points[segment + 1]
  if (!a || !b || delta === 0) return doc
  const horizontal = a.y === b.y
  const shift = (p: Point): Point => (horizontal ? { x: p.x, y: p.y + delta } : { x: p.x + delta, y: p.y })
  const pinned = new Set(Object.values(doc.components).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))

  // Collect the aligned run: wire -> its aligned segment.
  const run = bundleOf(doc.wires, ids, wireId, segment)
  const junctions = new Set<string>()
  const queue: Id[] = [...run.keys()]
  while (queue.length) {
    const w = doc.wires[queue.pop()!]!
    const s = run.get(w.id)!
    for (const [i, p] of [[0, w.points[s]!], [w.points.length - 1, w.points[s + 1]!]] as const) {
      if (!same(w.points[i]!, p) || pinned.has(key(p)) || junctions.has(key(p))) continue
      junctions.add(key(p))
      for (const o of Object.values(doc.wires)) {
        if (run.has(o.id)) continue
        const n = o.points.length
        for (const [e, q] of [[0, 1], [n - 1, n - 2]] as const) {
          const aligned = horizontal ? o.points[q]!.y === p.y : o.points[q]!.x === p.x
          if (same(o.points[e]!, p) && aligned) {
            run.set(o.id, Math.min(e, q))
            queue.push(o.id)
            break
          }
        }
      }
    }
  }

  const wires = { ...doc.wires }
  for (const w of Object.values(doc.wires)) {
    const s = run.get(w.id)
    const n = w.points.length
    if (s !== undefined) {
      // In a bundle, the far end may sit on a junction that another wire carries away.
      const end = (p: Point): Point => (junctions.has(key(p)) ? shift(p) : p)
      const pts: Point[] = s > 0 ? [end(w.points[0]!), ...w.points.slice(1, s)] : []
      if (s === 0 && !junctions.has(key(w.points[0]!))) pts.push(w.points[0]!) // held by a pin: leave it with a corner
      pts.push(shift(w.points[s]!), shift(w.points[s + 1]!))
      if (s + 1 === n - 1 && !junctions.has(key(w.points[n - 1]!))) pts.push(w.points[n - 1]!)
      if (s + 2 < n) pts.push(...w.points.slice(s + 2, n - 1), end(w.points[n - 1]!))
      wires[w.id] = { ...w, points: orthogonal(pts), auto: false }
      continue
    }
    let pts: readonly Point[] = w.points
    if (junctions.has(key(w.points[0]!))) pts = stretch(pts, 'first', shift(w.points[0]!))
    if (junctions.has(key(w.points[n - 1]!))) pts = stretch(pts, 'last', shift(w.points[n - 1]!))
    if (pts !== w.points) wires[w.id] = { ...w, points: pts, auto: false }
  }
  const labels = { ...doc.labels }
  for (const l of Object.values(doc.labels)) if (junctions.has(key(l.pos))) labels[l.id] = { ...l, pos: shift(l.pos) }
  return { ...doc, wires: Object.fromEntries(Object.entries(wires).filter(([, w]) => w.points.length >= 2)), labels }
}

/** Adds a corner wherever two consecutive points are not aligned. */
export function orthogonal(pts: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const p of pts) {
    const q = out.at(-1)
    if (q && q.x !== p.x && q.y !== p.y) out.push({ x: q.x, y: p.y })
    out.push(p)
  }
  return simplify(out)
}

// --------------------------------------------------------------------------------------------------------- editing

/**
 * Deletes a selection, together with the wires, labels and marks that only led to the deleted parts. The other parts stay
 * joined as they were, even where a deleted one was in the middle.
 */
export function deleteSelection(doc: SchematicDoc, selection: ReadonlySet<Id>): SchematicDoc {
  const gone = Object.values(doc.components).filter((c) => selection.has(c.id))
  const kept: SchematicDoc = {
    ...doc, components: without(doc.components, (id) => selection.has(id)), wires: without(doc.wires, (id) => selection.has(id)), labels: without(doc.labels, (id) => selection.has(id)),
  }
  const freed = new Map(gone.flatMap((c) => pinsOf(doc, c).map((p) => [key(p.pos), p.pos])))
  for (const c of Object.values(kept.components)) for (const p of pinsOf(kept, c)) freed.delete(key(p.pos))
  const noConnects = without(doc.noConnects, (id, p) => selection.has(id) || freed.has(key(p)))
  return normalizeWires(prune({ ...bridge(kept, gone), noConnects }, freed))
}

/** Power symbols don't count: they only give a name. */
const hasPart = (doc: SchematicDoc, net: Net): boolean => net.pins.some((p) => !defOf(doc, doc.components[p.component]!.kind).netName)

/** Two pins joined inside a deleted part, like the grounds of a board, may have been all that joined two others: a wire does it now. */
function bridge(doc: SchematicDoc, gone: readonly Component[]): SchematicDoc {
  const { nets, ofPoint } = computeNets(doc)
  const uf = new UnionFind()
  const at = new Map<string, { pos: Point; net: number }>()
  for (const c of gone) {
    for (const tie of tiedPins(defOf(doc, c.kind))) {
      const nodes = pinsOf(doc, c).filter((p) => tie.includes(p.def.id)).map(({ pos }) => {
        const net = ofPoint.get(key(pos))
        if (net === undefined) return key(pos)
        if (!at.has(`${net}`)) at.set(`${net}`, { pos, net })
        return `${net}`
      })
      for (const n of nodes.slice(1)) uf.union(nodes[0]!, n)
    }
  }
  const ends = new Map<string, Point>()
  let next = doc
  for (const [node, { pos, net }] of at) {
    if (!hasPart(doc, nets[net]!)) continue
    const from = ends.get(uf.find(node))
    if (from) next = connect(next, from, pos)
    else ends.set(uf.find(node), pos)
  }
  return next
}

/** Removes, from the places where a pin was, the wires and the names that lead to nothing else, all the way back to what still holds. */
function prune(doc: SchematicDoc, freed: ReadonlyMap<string, Point>): SchematicDoc {
  const { nets, ofPoint } = drawnNets(doc)
  const fixed = new Set<string>(), symbols = new Set<string>()
  for (const c of Object.values(doc.components)) {
    const { netName } = defOf(doc, c.kind)
    if (netName) symbols.add(netName === 'value' ? c.value : netName)
    for (const p of pinsOf(doc, c)) fixed.add(key(p.pos))
  }
  const wires = new Map(Object.entries(doc.wires)), labels = new Map(Object.entries(doc.labels))
  // A name joins what is here to the same name elsewhere. Written on a deleted pin and nowhere else, it has no use any more.
  const holds = (k: string, l: NetLabel): boolean => !freed.has(k) || symbols.has(l.name) || [...labels.values()].some((o) => o !== l && o.name === l.name)
  // Wires between names or symbols alone, without a part, joined nothing either, unless they made one of two names.
  const isUseful = (k: string): boolean => {
    const net = nets[ofPoint.get(k)!]!
    return net.names.length > 1 || hasPart(doc, net)
  }
  const loose = new Set(freed.keys())
  for (let changed = true; changed;) {
    changed = false
    for (const k of loose) { // the set grows while it is read
      const here = [...wires.values()].filter((w) => endsOf(w).some((p) => key(p) === k)), written = [...labels.values()].filter((l) => key(l.pos) === k)
      if (!here.length && !written.length) continue
      if (here.length && isUseful(k) && here.length + written.filter((l) => holds(k, l)).length > 1) continue
      changed = true
      for (const l of written) if (!here.length || freed.has(k)) labels.delete(l.id)
      for (const w of here) {
        wires.delete(w.id)
        for (const p of endsOf(w)) if (!fixed.has(key(p))) loose.add(key(p))
      }
    }
  }
  return { ...doc, wires: without(doc.wires, (id) => !wires.has(id)), labels: without(doc.labels, (id) => !labels.has(id)) }
}

export function updateComponent(doc: SchematicDoc, id: Id, patch: Partial<Pick<Component, 'value' | 'ref' | 'kind'>> & { props?: Record<string, PropValue> }): SchematicDoc {
  const c = doc.components[id]
  if (!c || (patch.kind && !findDef(doc, patch.kind))) return doc
  if (patch.value !== undefined && isLongName(patch.value) && defOf(doc, patch.kind ?? c.kind).netName) return doc
  const next = { ...c, ...patch, props: patch.props ? { ...c.props, ...patch.props } : c.props }
  for (const field of ['ref', 'value'] as const) if (patch[field] !== undefined) next[field] = cleanText(patch[field]).trim()
  return normalizeWires(withComponent(doc, next))
}

/** Direction for a label: away from the pin, or on the free side of a wire end. */
function labelDir(doc: SchematicDoc, pos: Point): Dir {
  const end = endAt(doc, pos)
  if (end.dir !== undefined) return end.dir
  for (const w of Object.values(doc.wires)) {
    const p = w.points
    if (same(p[0]!, pos)) return dirBetween(p[1]!, p[0]!)
    if (same(p.at(-1)!, pos)) return dirBetween(p.at(-2)!, p.at(-1)!)
  }
  return 0
}

/** What has the same name is connected: once cut, two long names could become one. They are refused instead. */
export const isLongName = (name: string): boolean => [...name.trim()].length > MAX_TEXT

/** Names the net at a point. An existing label at that point is renamed; an empty name removes it. Same document when the name is too long. */
export function setLabel(doc: SchematicDoc, pos: Point, name: string): SchematicDoc {
  if (isLongName(name)) return doc
  const clean = cleanText(name).trim()
  const existing = Object.values(doc.labels).find((l) => same(l.pos, pos))
  if (!clean) return existing ? normalizeWires({ ...doc, labels: without(doc.labels, (id) => id === existing.id) }) : doc
  const label: NetLabel = existing ? { ...existing, name: clean } : { id: newId('l'), name: clean, pos, dir: labelDir(doc, pos) }
  const named = normalizeWires({ ...doc, labels: { ...doc.labels, [label.id]: label } })
  return normalizeWires(clear(named, labelRect(label), [pos]))
}

export function toggleNoConnect(doc: SchematicDoc, pos: Point): SchematicDoc {
  const existing = Object.entries(doc.noConnects).find(([, p]) => same(p, pos))
  if (existing) return { ...doc, noConnects: without(doc.noConnects, (id) => id === existing[0]) }
  return { ...doc, noConnects: { ...doc.noConnects, [newId('n')]: pos } }
}

/** Makes a part of the library known to the document, which then holds all it needs to be opened elsewhere. */
export const withModule = (doc: SchematicDoc, module: ModuleDef | undefined): SchematicDoc =>
  !module || doc.customModules.some((m) => m.id === module.id) ? doc : { ...doc, customModules: [...doc.customModules, module] }

/** Forgets the parts of the library that are no longer used. Modules typed by the user stay. */
export function dropUnusedModules(doc: SchematicDoc): SchematicDoc {
  if (!doc.customModules.some((m) => m.real)) return doc
  const used = new Set(Object.values(doc.components).map((c) => c.kind))
  const kept = doc.customModules.filter((m) => !m.real || used.has(`mod:${m.id}`))
  return kept.length === doc.customModules.length ? doc : { ...doc, customModules: kept }
}

export function addModule(doc: SchematicDoc, module: Omit<ModuleDef, 'id'>): { doc: SchematicDoc; kind: string } {
  const id = newId('m')
  return { doc: { ...doc, customModules: [...doc.customModules, { ...module, name: cleanText(module.name).trim(), id }] }, kind: `mod:${id}` }
}

// ------------------------------------------------------------------------------------------------------- clipboard

export type Clip = Pick<SchematicDoc, 'components' | 'wires' | 'labels' | 'noConnects' | 'customModules' | 'groups'>

export function copySelection(doc: SchematicDoc, selection: ReadonlySet<Id>): Clip | null {
  const pick = <T>(r: Readonly<Record<Id, T>>) => without(r, (id) => !selection.has(id))
  const components = pick(doc.components)
  const pins = new Set(Object.values(components).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))
  // Wires between two copied parts and labels on copied pins come along even if they weren't selected.
  const wires = without(doc.wires, (id, w) => !selection.has(id) && !(pins.has(key(w.points[0]!)) && pins.has(key(w.points.at(-1)!))))
  const labels = without(doc.labels, (id, l) => !selection.has(id) && !pins.has(key(l.pos)))
  const noConnects = without(doc.noConnects, (id, p) => !selection.has(id) && !pins.has(key(p)))
  if ([components, wires, labels].every((r) => Object.keys(r).length === 0)) return null
  return { components, wires, labels, noConnects, customModules: doc.customModules, groups: doc.groups }
}

export function clipBounds(clip: Clip): Rect {
  const points = [
    ...Object.values(clip.wires).flatMap((w) => [...w.points]), ...Object.values(clip.labels).map((l) => l.pos),
  ]
  const parts = Object.values(clip.components).map((c) => boundsOf(clip, c))
  const all = points.length ? [...parts, rectOf(points)] : parts
  return all.reduce(union)
}

export const knownLayer = (doc: SchematicDoc, layer: string | undefined): { layer?: string } =>
  (layer !== undefined && (layer === '' || doc.layers.some((l) => l.id === layer)) ? { layer } : {})

/** A copied part stays in its layer, unless it comes from a schematic that has other ones. */
export function copyPart(doc: SchematicDoc, c: Component): Component {
  const { layer, ...rest } = c
  return { ...rest, ...knownLayer(doc, layer) }
}

/**
 * Prepares the copy of some wires. Those of a group form a new group of the same name, and one alone has none. They keep the
 * layer chosen for them or for their group, if the document has it.
 */
export function copyWires<W extends Wire>(doc: SchematicDoc, wires: readonly W[], from: Pick<SchematicDoc, 'groups'>): { doc: SchematicDoc; wires: W[] } {
  const groups = new Map<Id, WireGroup>()
  for (const g of from.groups) {
    if (wires.filter((w) => w.group === g.id).length > 1) groups.set(g.id, { id: newId('g'), name: g.name, ...knownLayer(doc, g.layer) })
  }
  return {
    doc: groups.size ? { ...doc, groups: [...doc.groups, ...groups.values()] } : doc,
    wires: wires.map((w) => {
      const { layer, group, ...rest } = w
      const copy = group === undefined ? undefined : groups.get(group)
      const own = group === undefined ? layer : from.groups.find((g) => g.id === group)?.layer
      return { ...rest, ...(copy ? { group: copy.id } : knownLayer(doc, own)) } as W
    }),
  }
}

export function paste(doc: SchematicDoc, clip: Clip, offset: Point): { doc: SchematicDoc; ids: Id[] } {
  const known = new Set(doc.customModules.map((m) => m.id))
  const used = new Set(Object.values(clip.components).map((c) => c.kind))
  let next: SchematicDoc = {
    ...doc, customModules: [...doc.customModules, ...clip.customModules.filter((m) => !known.has(m.id) && used.has(`mod:${m.id}`))],
  }
  const ids: Id[] = []
  const track = <T extends { id: Id }>(v: T): T => {
    ids.push(v.id)
    return v
  }
  for (const c of Object.values(clip.components)) {
    const prefix = defOf(next, c.kind).refPrefix
    const taken = Object.values(next.components).some((o) => o.ref === c.ref)
    next = withComponent(next, track({ ...copyPart(doc, c), id: newId('c'), pos: add(c.pos, offset), ref: taken ? nextRef(next, prefix) : c.ref }))
  }
  const copied = copyWires(next, Object.values(clip.wires), clip)
  next = copied.doc
  for (const w of copied.wires) next = withWire(next, track({ ...w, id: newId('w'), points: w.points.map((p) => add(p, offset)) }))
  const labels = { ...next.labels }, noConnects = { ...next.noConnects }
  for (const l of Object.values(clip.labels)) {
    const copy = track({ ...l, id: newId('l'), pos: add(l.pos, offset) })
    labels[copy.id] = copy
  }
  for (const p of Object.values(clip.noConnects)) {
    const id = newId('n')
    ids.push(id)
    noConnects[id] = add(p, offset)
  }
  return { doc: normalizeWires({ ...next, labels, noConnects }), ids }
}

/**
 * Tells whether a copy laid at some offset would be clear of all that is there: nothing on a pin, a name or the end of a
 * wire, no wire along another one, no part over another. Wires may cross.
 */
export function clearOf(doc: SchematicDoc, clip: Clip): (offset: Point) => boolean {
  const wires = Object.values(doc.wires), copies = Object.values(clip.wires).map((w) => ({ ...w, id: `copy ${w.id}` }))
  const here = new WireIndex(wires), there = new WireIndex(copies)
  const mine = contactPoints(doc), theirs = contactPoints(clip)
  const taken = new Set(mine.map(key))
  const bodies = Object.values(doc.components).map((c) => bodyOf(doc, c)), over = Object.values(clip.components).map((c) => bodyOf(clip, c))
  return (by) => {
    if (theirs.map((p) => add(p, by)).some((p) => taken.has(key(p)) || here.at(p).size > 0) || mine.some((p) => there.at(sub(p, by)).size > 0)) return false
    if (over.some((r) => bodies.some((b) => overlaps(b, { x1: r.x1 + by.x, y1: r.y1 + by.y, x2: r.x2 + by.x, y2: r.y2 + by.y })))) return false
    const laid = copies.map((w) => ({ ...w, points: w.points.map((p) => add(p, by)) })), own = new Set(laid.map((w) => w.id))
    return overlappingWires([...wires, ...laid]).every(([a, b]) => own.has(a) === own.has(b))
  }
}

// ------------------------------------------------------------------------------------------------------ hit testing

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
