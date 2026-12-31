import { boundsOf, defOf, findDef, isReal, netNameOf, pinsOf } from '../catalog/index.ts'
import { makeComponent, withComponent, without, withWire, type NewPart } from './doc.ts'
import { add, dirBetween, dirToSheet, key, onPolyline, onSegment, opposite, pointAt, same, simplify, snapPoint, stretch, sub, toSheet, union } from './geometry.ts'
import { pinNear } from './hit.ts'
import { labelRect } from './labels.ts'
import { computeNets, drawnNets, tiedPins, UnionFind, type Net } from './nets.ts'
import { endAt, route, routeVia } from './router.ts'
import { cleanText, MAX_TEXT } from './text.ts'
import type { Component, Dir, Id, NetLabel, Point, PropValue, Rot, SchematicDoc, Wire } from './types.ts'
import { clear, rerouteAround, untangle } from './untangle.ts'
import { contactPoints, endsOf, newId, normalizeWires } from './wires.ts'

/** Parts snap to the pin pitch so that their pins line up; wires may use the positions in between. */
export const PART_GRID = 2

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

/** Applies a rigid transform to a selection and lets the attached wires follow. `face` turns the side on which a name is written. */
function transform(doc: SchematicDoc, selection: ReadonlySet<Id>, move: (p: Point) => Point, turn: (c: Component) => Component, face = (d: Dir): Dir => d): SchematicDoc {
  const moving = Object.values(doc.components).filter((c) => selection.has(c.id))
  const movingPins = new Set(moving.flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))
  const still = new Set(Object.values(doc.components).filter((c) => !selection.has(c.id)).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))

  // Points that move: pins of the selected parts, and the ends of the selected wires not held by another part.
  const points = new Set(movingPins)
  for (const w of Object.values(doc.wires)) {
    if (!selection.has(w.id)) continue
    for (const p of endsOf(w)) if (!still.has(key(p))) points.add(key(p))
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
    const [a, b] = endsOf(w)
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
    const from = pointAt(k), to = move(from)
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
  for (const c of Object.values(doc.components)) if (!isReal(doc, c)) tips.set(key(c.pos), c.id)
  for (const l of Object.values(doc.labels)) tips.set(key(l.pos), l.id)
  const wires = Object.values(doc.wires)
  const degree = new Map<string, number>()
  for (const w of wires) for (const p of endsOf(w)) degree.set(key(p), (degree.get(key(p)) ?? 0) + 1)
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
    const ends = new Set(Object.values(next.wires).flatMap(endsOf).map(key))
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
const hasPart = (doc: SchematicDoc, net: Net): boolean => net.pins.some((p) => isReal(doc, doc.components[p.component]!))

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
    const name = netNameOf(doc, c)
    if (name !== undefined) symbols.add(name)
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

/** Removes the power symbols of the schematic that were connected and no longer touch anything. */
export function dropLoneSymbols(before: SchematicDoc, doc: SchematicDoc): SchematicDoc {
  const alone = (d: SchematicDoc, id: Id): boolean => {
    const c = d.components[id]!
    const touched = Object.values(d.wires).some((w) => endsOf(w).some((p) => same(p, c.pos)))
    return !touched && computeNets(d).nets.every((n) => n.pins.every((p) => p.component === id || !same(p.pos, c.pos)))
  }
  const lone = Object.values(doc.components).filter((c) => !isReal(doc, c) && before.components[c.id] && alone(doc, c.id) && !alone(before, c.id))
  if (!lone.length) return doc
  const gone = new Set(lone.map((c) => c.id))
  return { ...doc, components: without(doc.components, (id) => gone.has(id)) }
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
