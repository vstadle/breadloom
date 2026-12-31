import { bundleOf, copyPart, copyWires, deleteSelection, knownLayer, makeComponent, nextRef, orthogonal, stretch, withModule, without } from '../core/commands.ts'
import { add, closestOnPolyline, contains, inflate, key, overlaps, rectOf, same, snapPoint, sub, toSheet, union } from '../core/geometry.ts'
import { computeNets, pinKey, tiedPins, WireIndex } from '../core/nets.ts'
import { defOf } from '../catalog/index.ts'
import type { Breadboard, Id, Jumper, Point, Rect, Rot, SchematicDoc, Wire, Wiring, WiringPart } from '../core/types.ts'
import { isTagged, newId, tagsOf } from '../core/wires.ts'
import { boardRect, BOARDS, holeAt, holesOf, stripHoles } from './boards.ts'
import { supplyOf, wireColor, type PinRef } from './colors.ts'
import { coverRect, footprintOf, legsOf, partRect, plugRotation, type PlacedLeg } from './footprints.ts'
import { contactsOf, isFront, wiringNets } from './nets.ts'
import { jumperPath, jumperVia } from './route.ts'

const PITCH = 2
export const withWiring = (doc: SchematicDoc, patch: Partial<Wiring>): SchematicDoc => ({ ...doc, wiring: { ...doc.wiring, ...patch } })
const distance = (a: Point, b: Point): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
const ends = (w: Jumper): [Point, Point] => [w.points[0]!, w.points.at(-1)!]

// ------------------------------------------------------------------------------------------------------- placement

/** Closest point around `start` that suits, or null when there is none within so many steps. */
function nearest(start: Point, step: number, steps: number, suits: (p: Point) => boolean): Point | null {
  let best: Point | null = null
  let distanceOfBest = Infinity
  for (let ring = 1; ring < steps; ring++) {
    if (best && ring * step > distanceOfBest) break
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]] as const) {
        const d = Math.hypot(dx, dy) * step
        const p = { x: start.x + dx * step, y: start.y + dy * step }
        if (d < distanceOfBest && suits(p)) {
          best = p
          distanceOfBest = d
        }
      }
    }
  }
  return best
}

/** Closest place to `near` where a part keeps clear of the others. */
export function freeSpot(taken: readonly Rect[], body: Rect, near: Point, gap: number, step = PITCH): Point {
  const center = { x: (body.x1 + body.x2) / 2, y: (body.y1 + body.y2) / 2 }
  const start = snapPoint(sub(near, center), step)
  const free = (p: Point) => {
    const r = inflate({ x1: body.x1 + p.x, y1: body.y1 + p.y, x2: body.x2 + p.x, y2: body.y2 + p.y }, gap)
    return !taken.some((t) => overlaps(t, r))
  }
  return free(start) ? start : nearest(start, step, 200, free) ?? start
}

const rectsOf = (doc: SchematicDoc): Rect[] => [
  ...Object.entries(doc.wiring.parts).flatMap(([id, at]) => (doc.components[id] ? [partRect(doc, doc.components[id].kind, at)] : [])),
  ...Object.values(doc.wiring.boards).map(boardRect),
]

export function wiringBounds(doc: SchematicDoc): Rect | null {
  const all = [...rectsOf(doc), ...Object.values(doc.wiring.wires).map((w) => rectOf(w.points))]
  return all.length ? all.reduce(union) : null
}

/** Free holes for every leg of a part, each in a strip of its own. */
function plugSpot(doc: SchematicDoc, id: Id): WiringPart | null {
  const c = doc.components[id]!
  const footprint = footprintOf(doc, c.kind)
  const { taken } = wiringNets(doc)
  const { nodeAt } = contactsOf(doc)
  const used = new Set<string>()
  for (const b of Object.values(doc.wiring.boards)) for (const h of holesOf(b)) if (taken.has(key(h.pos))) used.add(h.strip)
  const bodies = Object.entries(doc.wiring.parts).flatMap(([other, at]) => (doc.components[other] && other !== id ? [partRect(doc, doc.components[other].kind, at)] : []))
  let best: { at: WiringPart; score: number } | null = null
  for (const b of Object.values(doc.wiring.boards)) {
    const def = BOARDS[b.kind]
    const tall = footprint.body.y1 < -9.8 || footprint.legs.length > 4
    for (const row of def.rows) {
      for (let column = 0; column < def.columns; column++) {
        const local = { x: 2 * column, y: row.y }
        const rot = (((b.rot === 90 || b.rot === 270 ? 90 : 0) + plugRotation(footprint)) % 360) as Rot
        const lead = footprint.legs.find((l) => !l.socket)!
        const at: WiringPart = { rot, pos: sub(toSheet(local, { ...b, mirror: false }), toSheet(lead, { pos: { x: 0, y: 0 }, rot, mirror: false })) }
        const placed = legsOf(doc, c, at).filter((l) => !l.socket)
        const strips = placed.map((l) => holeAt(doc.wiring, l.pos))
        if (strips.some((s) => !s || s.sign || used.has(s.strip))) continue
        const twins = new Set(placed.map((l) => l.pin)).size
        if (new Set(strips.map((s) => s!.strip)).size < Math.max(twins, placed.length)) continue
        const body = partRect(doc, c.kind, at)
        if (bodies.some((r) => overlaps(inflate(r, 1.8), body))) continue // leave a free column for the wires
        const covered = [...taken].some((k) => {
          const [x, y] = k.split(',').map(Number) as [number, number]
          return contains(body, { x, y }) && !nodeAt({ x, y }).startsWith('@')
        })
        if (covered) continue
        // Tall boards hang over the top edge, so that the holes below them stay free. The rest fills the lower half.
        const wanted = tall ? 'j' : footprint.body.y1 < -2 ? 'c' : 'b'
        // A wide board lets few holes out: keep two of them for the wires on each side when there is a way.
        const room = Math.min(...strips.map((s) => stripHoles(doc.wiring, s!.strip).filter((h) => !contains(body, h.pos)).length))
        const score = Math.max(0, 2 - room) * 1000 + Math.abs(def.rows.findIndex((r) => r.letter === wanted) - def.rows.indexOf(row)) * 30 + Math.abs(column - 2)
        if (!best || score < best.score) best = { at, score }
      }
    }
  }
  return best?.at ?? null
}

/** Finds a place for a part that has none yet: on a breadboard when it can be plugged, next to it otherwise. */
export function placePart(doc: SchematicDoc, id: Id): SchematicDoc {
  const c = doc.components[id]!
  const footprint = footprintOf(doc, c.kind)
  const spot = footprint.plugs && c.kind !== 'yl69' ? plugSpot(doc, id) : null
  let at = spot
  if (!at) {
    const all = rectsOf(doc)
    const around = all.length ? all.reduce(union) : { x1: 0, y1: 0, x2: 0, y2: 0 }
    const boards = Object.values(doc.wiring.boards).map(boardRect)
    const middle = boards.length ? boards.reduce(union) : around
    const cy = (middle.y1 + middle.y2) / 2
    // Controller boards on the left, the rest above, on the side the breadboard fills up last.
    const near = footprint.legs.length > 20 ? { x: middle.x1 - 34, y: cy } : { x: middle.x2 - 8, y: middle.y1 - 14 }
    at = { rot: 0, pos: freeSpot(all, footprint.body, all.length ? near : { x: 0, y: 0 }, 3) }
  }
  return withWiring(doc, { parts: { ...doc.wiring.parts, [id]: at } })
}

/** The place of the component on the schematic is chosen later, by syncSchematic. */
export function addToWiring(doc: SchematicDoc, part: { kind: string; value: string; rot?: Rot }, pos: Point): { doc: SchematicDoc; id: Id } {
  const c = makeComponent(doc, { kind: part.kind, value: part.value, pos: { x: 0, y: 0 } })
  const at = { pos: snapPoint(pos, PITCH), rot: part.rot ?? 0 }
  const next = { ...doc, components: { ...doc.components, [c.id]: c } }
  return { doc: withWiring(next, { parts: { ...doc.wiring.parts, [c.id]: at } }), id: c.id }
}

export function addBoard(doc: SchematicDoc, kind: Breadboard['kind'], center: Point, rot: Rot = 0): { doc: SchematicDoc; id: Id } {
  const r = BOARDS[kind].rect
  const middle = toSheet({ x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 }, { pos: { x: 0, y: 0 }, rot, mirror: false })
  const b: Breadboard = { id: newId('b'), kind, rot, pos: snapPoint(sub(center, middle), PITCH) }
  return { doc: withWiring(doc, { boards: { ...doc.wiring.boards, [b.id]: b } }), id: b.id }
}

// ---------------------------------------------------------------------------------------------------------- wiring

/** What the plugged parts hide of the breadboards. */
const coversOf = (doc: SchematicDoc): Rect[] => Object.entries(doc.wiring.parts).flatMap(([id, at]) => {
  const c = doc.components[id]
  return c && footprintOf(doc, c.kind).plugs ? [coverRect(doc, c, at)] : []
})

/** A leg fills its hole: a wire that goes to it takes another hole of the same strip, the closest to `toward`. */
function plugPoint(doc: SchematicDoc, p: Point, toward: Point, taken: ReadonlySet<string>): Point {
  const { nodeAt } = contactsOf(doc)
  const node = nodeAt(p)
  if (node.startsWith('@') || !taken.has(key(p))) return p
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
const HIDDEN = 40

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
    if (node.startsWith('@')) {
      const [x, y] = node.slice(1).split(',').map(Number) as [number, number]
      list.push({ pos: { x, y }, cost: taken.has(`${x},${y}`) && [...Object.values(doc.wiring.wires)].some((w) => ends(w).some((e) => e.x === x && e.y === y)) ? 14 : 0 })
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

type PinsAt = (p: Point) => readonly string[]
/** Pins, given as pinKey, that a wire plugged at a point leads to. */
export function pinsPlugged(doc: SchematicDoc): PinsAt {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  return (p) => (legsAtNode.get(nodeAt(p)) ?? []).map((l) => pinKey(l.component, l.pin))
}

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

/** Puts back the connections of `before` that a move has cut. */
function rejoin(before: SchematicDoc, after: SchematicDoc): SchematicDoc {
  let next = after
  const now = wiringNets(after)
  for (const legs of wiringNets(before).pinsOf.values()) {
    const left = legs.filter((l) => now.ofPin.has(pinKey(l.component, l.pin)))
    if (new Set(left.map((l) => now.ofPin.get(pinKey(l.component, l.pin)))).size > 1) next = joinPins(next, left)
  }
  return next
}

// ------------------------------------------------------------------------------------------------------- transforms

/**
 * Moves parts and breadboards. What is plugged into a breadboard comes with it, and the wires follow the legs. A rough
 * move only stretches the wires: it is meant for the screen, while a part with many wires is being dragged.
 */
function relocate(doc: SchematicDoc, ids: ReadonlySet<Id>, place: (at: WiringPart) => WiringPart, rough = false): SchematicDoc {
  const { wiring } = doc
  const contacts = contactsOf(doc)
  const carried = new Set<string>()
  for (const b of Object.values(wiring.boards)) if (ids.has(b.id)) for (const h of holesOf(b)) carried.add(key(h.pos))
  const onBoard = (p: Point) => carried.has(key(p)) && !contacts.nodeAt(p).startsWith('@')
  const moving = new Set(Object.keys(wiring.parts).filter((id) => ids.has(id)))
  for (const l of contacts.legs) if (onBoard(l.pos)) moving.add(l.component)
  if (moving.size === 0 && carried.size === 0) return doc

  let next = withWiring(doc, {
    parts: Object.fromEntries(Object.entries(wiring.parts).map(([id, at]) => [id, moving.has(id) ? place(at) : at])),
    boards: Object.fromEntries(Object.entries(wiring.boards).map(([id, b]) => [id, ids.has(id) ? { ...b, ...place(b) } : b])),
  })
  const after = contactsOf(next)
  const newLegs = new Map<string, Point>()
  after.legs.forEach((l, i) => newLegs.set(`${l.component}/${i}`, l.pos))
  const legIndex = new Map(contacts.legs.map((l, i) => [l, `${l.component}/${i}`]))
  const taken = new Set(after.legs.map((l) => key(l.pos)))

  type End = { readonly pos: Point; readonly changed: boolean; readonly follow?: { readonly leg: Point; readonly prefer: Point } }
  const target = (e: Point): End => {
    if (onBoard(e)) return { pos: place({ pos: e, rot: 0 }).pos, changed: true }
    const legs = contacts.legsAtNode.get(contacts.nodeAt(e)) ?? []
    if (!legs.length || !legs.every((l) => moving.has(l.component))) return { pos: e, changed: false }
    const leg = legs.reduce((a, b) => (distance(b.pos, e) < distance(a.pos, e) ? b : a))
    const to = newLegs.get(legIndex.get(leg)!)!
    return { pos: to, changed: true, follow: { leg: to, prefer: add(to, sub(e, leg.pos)) } }
  }
  const plans = Object.values(wiring.wires).map((w) => ({ w, a: target(ends(w)[0]), b: target(ends(w)[1]) }))
  for (const p of plans) for (const e of [p.a, p.b]) if (!e.follow) taken.add(key(e.pos))
  const covers = coversOf(next)
  const settleEnd = (e: End): Point => {
    if (!e.follow) return e.pos
    const node = after.nodeAt(e.follow.leg)
    if (node.startsWith('@')) return e.follow.leg
    const holes = stripHoles(next.wiring, node).map((h) => h.pos).filter((h) => after.nodeAt(h) === node)
    const free = holes.filter((h) => !taken.has(key(h)))
    const cost = (h: Point) => distance(h, e.follow!.prefer) + (covers.some((r) => contains(r, h)) ? HIDDEN : 0)
    const pick = (free.length ? free : holes).reduce((a, b) => (cost(b) < cost(a) ? b : a))
    taken.add(key(pick))
    return pick
  }
  const wires: Record<Id, Jumper> = {}
  const redraw: { w: Jumper; a: Point; b: Point }[] = []
  for (const { w, a, b } of plans) {
    if (!a.changed && !b.changed) {
      wires[w.id] = w
      continue
    }
    const [from, to] = [settleEnd(a), settleEnd(b)]
    if (after.nodeAt(from) === after.nodeAt(to)) continue // both ends now meet in the same strip: the wire is useless
    const shift = sub(from, ends(w)[0])
    if (same(shift, sub(to, ends(w)[1]))) wires[w.id] = same(shift, { x: 0, y: 0 }) ? w : { ...w, points: w.points.map((p) => add(p, shift)) }
    else if (a.changed && b.changed && !a.follow && !b.follow) wires[w.id] = { ...w, points: w.points.map((p) => place({ pos: p, rot: 0 }).pos) }
    else if (w.auto && !rough) redraw.push({ w, a: from, b: to })
    else {
      const half = same(from, ends(w)[0]) ? w.points : stretch(w.points, 'first', from)
      const points = same(to, half.at(-1)!) ? half : stretch(half, 'last', to)
      if (points.length >= 2) wires[w.id] = { ...w, points }
      else redraw.push({ w, a: from, b: to })
    }
  }
  next = withWiring(next, { wires })
  for (const { w, a, b } of redraw) {
    const points = jumperPath(next, a, b)
    if (points.length >= 2) next = withWiring(next, { wires: { ...next.wiring.wires, [w.id]: { ...w, points } } })
  }
  return rough ? next : rejoin(doc, next)
}

export function moveInWiring(doc: SchematicDoc, ids: ReadonlySet<Id>, by: Point, rough = false): SchematicDoc {
  if (by.x === 0 && by.y === 0) return doc
  return relocate(doc, ids, (at) => ({ ...at, pos: add(at.pos, by) }), rough)
}

/**
 * Turns parts and breadboards by quarters, then moves them. A part alone turns around one of its legs, which stays in its
 * hole. `inPlace` turns it around the middle of its legs instead: after half a turn, they are back in the same holes.
 */
export function rotateInWiring(
  doc: SchematicDoc, ids: ReadonlySet<Id>,
  { turns = 1, by = { x: 0, y: 0 }, inPlace = false, rough = false }: { turns?: number; by?: Point; inPlace?: boolean; rough?: boolean } = {},
): SchematicDoc {
  const rects = [
    ...Object.entries(doc.wiring.parts).filter(([id]) => ids.has(id)).map(([id, at]) => partRect(doc, doc.components[id]!.kind, at)),
    ...Object.values(doc.wiring.boards).filter((b) => ids.has(b.id)).map(boardRect),
  ]
  if (!rects.length) return doc
  const r = rects.reduce(union)
  const only = rects.length === 1 ? [...ids].find((id) => doc.wiring.parts[id]) : undefined
  let c = snapPoint({ x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 }, PITCH)
  if (only) {
    const at = doc.wiring.parts[only]!
    const legs = rectOf(legsOf(doc, doc.components[only]!, at).map((l) => l.pos))
    const middle = { x: (legs.x1 + legs.x2) / 2, y: (legs.y1 + legs.y2) / 2 }
    // Only when it keeps the legs in line with the holes.
    const aligned = [middle.x - at.pos.x, middle.y - at.pos.y].every((d) => Number.isInteger((2 * d) / PITCH))
    c = inPlace && aligned ? middle : at.pos
  }
  return relocate(doc, ids, (at) => {
    let { x, y } = sub(at.pos, c)
    for (let i = 0; i < turns; i++) [x, y] = [-y, x]
    return { ...at, rot: ((at.rot + 90 * turns) % 360) as Rot, pos: { x: c.x + x + by.x + 0, y: c.y + y + by.y + 0 } }
  }, rough)
}

/**
 * Gives wires the shape chosen by hand: the grabbed segment is shifted sideways, and what runs beside it in the other wires
 * by as much. Their ends stay plugged.
 */
export function bendTogether(doc: SchematicDoc, ids: Iterable<Id>, grabbed: Id, segment: number, by: number): SchematicDoc {
  if (by === 0) return doc
  const wires = { ...doc.wiring.wires }
  for (const [id, s] of bundleOf(wires, ids, grabbed, segment)) {
    const w = wires[id]!
    const a = w.points[s]!, b = w.points[s + 1]!
    const shift = (p: Point): Point => (a.y === b.y ? { x: p.x, y: p.y + by } : { x: p.x + by, y: p.y })
    const points = orthogonal([...w.points.slice(0, s + (s === 0 ? 1 : 0)), shift(a), shift(b), ...w.points.slice(s + (s + 2 === w.points.length ? 1 : 2))])
    if (points.length >= 2) wires[id] = { ...w, points, auto: false }
  }
  return withWiring(doc, { wires })
}

/** Unplugs one end of a wire and plugs it somewhere else. */
export function replug(doc: SchematicDoc, id: Id, end: 0 | 1, to: Point): SchematicDoc {
  const w = doc.wiring.wires[id]!
  const rest = withWiring(doc, { wires: without(doc.wiring.wires, (k) => k === id) })
  const fixed = ends(w)[end === 0 ? 1 : 0]
  const { taken } = wiringNets(rest)
  const plug = plugPoint(rest, to, fixed, taken)
  if (contactsOf(rest).nodeAt(plug) === contactsOf(rest).nodeAt(fixed)) return doc
  const points = jumperPath(rest, end === 0 ? plug : fixed, end === 0 ? fixed : plug)
  return points.length < 2 ? doc : withWiring(rest, { wires: { ...rest.wiring.wires, [id]: { ...w, points, auto: true } } })
}

/** Brings parts in front of the wires, or sends them behind. */
export function setFront(doc: SchematicDoc, ids: ReadonlySet<Id>, front: boolean): SchematicDoc {
  return withWiring(doc, { parts: Object.fromEntries(Object.entries(doc.wiring.parts).map(([id, at]) => [id, ids.has(id) ? { ...at, front } : at])) })
}

export function recolor(doc: SchematicDoc, ids: ReadonlySet<Id>, color: string): SchematicDoc {
  return withWiring(doc, { wires: Object.fromEntries(Object.entries(doc.wiring.wires).map(([id, w]) => [id, ids.has(id) ? { ...w, color } : w])) })
}

/** Deleting a wire cuts a connection. Deleting a breadboard doesn't: the parts it held are wired directly. */
export function deleteFromWiring(doc: SchematicDoc, ids: ReadonlySet<Id>): SchematicDoc {
  const cut = withWiring(doc, { wires: without(doc.wiring.wires, (id) => ids.has(id)) })
  const { nodeAt, legsAtNode } = contactsOf(cut)
  const boards = Object.values(cut.wiring.boards).filter((b) => ids.has(b.id)).map((b) => b.id)
  const lost = (p: Point) => {
    const node = nodeAt(p)
    if (boards.some((b) => node.startsWith(`${b}/`))) return true
    const legs = legsAtNode.get(node) ?? []
    return legs.length > 0 && legs.every((l) => ids.has(l.component))
  }
  const parts = without(cut.wiring.parts, (id) => ids.has(id))
  if (parts === cut.wiring.parts && !boards.length) return cut
  const removed = parts === cut.wiring.parts ? cut : dropLoneSymbols(cut, deleteSelection(cut, ids))
  const next = rejoin(cut, withWiring(removed, {
    parts, boards: without(cut.wiring.boards, (id) => ids.has(id)), wires: without(cut.wiring.wires, (_, w) => ends(w).some(lost)),
  }))
  return withWiring(next, { wires: handOver(cut.wiring.wires, next.wiring.wires, pinsPlugged(cut), pinsPlugged(next)) })
}

/** Removes the power symbols of the schematic that were connected and no longer touch anything. */
export function dropLoneSymbols(before: SchematicDoc, doc: SchematicDoc): SchematicDoc {
  const alone = (d: SchematicDoc, id: Id): boolean => {
    const c = d.components[id]!
    const touched = Object.values(d.wires).some((w) => same(w.points[0]!, c.pos) || same(w.points.at(-1)!, c.pos))
    return !touched && computeNets(d).nets.every((n) => n.pins.every((p) => p.component === id || !same(p.pos, c.pos)))
  }
  const lone = Object.values(doc.components).filter((c) => defOf(doc, c.kind).netName && before.components[c.id] && alone(doc, c.id) && !alone(before, c.id))
  if (!lone.length) return doc
  const gone = new Set(lone.map((c) => c.id))
  return { ...doc, components: without(doc.components, (id) => gone.has(id)) }
}

/** The chosen parts, joined as they are by the breadboards and the wires. A pin that stays behind joins nothing any more. */
function onlyParts(source: SchematicDoc, ids: ReadonlySet<Id>): SchematicDoc {
  const { nodeAt, legsAtNode } = contactsOf(source)
  const comes = (p: Point) => !nodeAt(p).startsWith('@') || (legsAtNode.get(nodeAt(p)) ?? []).some((l) => ids.has(l.component))
  return withWiring(source, { parts: without(source.wiring.parts, (id) => !ids.has(id) || !source.components[id]), wires: without(source.wiring.wires, (_, w) => !ends(w).every(comes)) })
}

/** Shift closest to `by` where the copies of some parts and breadboards touch nothing of what is already there. */
function shiftClear(doc: SchematicDoc, copied: SchematicDoc, boards: readonly Breadboard[], by: Point): Point {
  const { taken } = wiringNets(doc)
  const points = [...taken].map((k) => { const [x, y] = k.split(',').map(Number) as [number, number]; return { x, y } })
  const used = new Set(points.map(contactsOf(doc).nodeAt))
  const nets = wiringNets(copied), { nodeAt, legs } = contactsOf(copied)
  const holes = new Set(boards.flatMap((b) => [...holesOf(b)].map((h) => key(h.pos))))
  const carried = (p: Point) => boards.some((b) => nodeAt(p).startsWith(`${b.id}/`))
  const loose = legs.filter((l) => !carried(l.pos)).map((l) => ({ ...l, plugs: footprintOf(copied, copied.components[l.component]!.kind).plugs && !l.socket }))

  const apart = (s: Point): boolean => {
    if (points.some((p) => holes.has(key(sub(p, s))))) return false
    const strips = new Map<string, string | undefined>()
    return loose.every((l) => {
      const p = add(l.pos, s), strip = l.plugs && l.pin ? holeAt(doc.wiring, p)?.strip : undefined
      if (taken.has(key(p))) return false
      if (strip === undefined) return true
      const net = nets.ofPin.get(pinKey(l.component, l.pin))
      if (used.has(strip) || (strips.get(strip) ?? net) !== net) return false // nor may two of them meet that were apart
      strips.set(strip, net)
      return true
    })
  }
  if (apart(by)) return by

  // Anywhere else, they don't lie over other parts either, and go into a breadboard whole or not at all.
  const bodies = Object.entries(doc.wiring.parts).flatMap(([id, at]) => (doc.components[id] ? [coverRect(doc, doc.components[id], at)] : []))
  const below = Object.values(doc.wiring.boards).map(boardRect)
  const parts = Object.entries(copied.wiring.parts).map(([id, at]) => ({ rect: coverRect(copied, copied.components[id]!, at), pins: loose.filter((l) => l.component === id && !l.socket) }))
  const visible = (s: Point): boolean => {
    const meets = (r: Rect, others: readonly Rect[]) => {
      const moved = { x1: r.x1 + s.x, y1: r.y1 + s.y, x2: r.x2 + s.x, y2: r.y2 + s.y }
      return others.some((o) => overlaps(o, moved))
    }
    const plugged = (pins: typeof loose) => pins.length > 0 && pins.every((l) => l.plugs && holeAt(doc.wiring, add(l.pos, s)))
    return !boards.some((b) => meets(boardRect(b), [...bodies, ...below])) && !parts.some((p) => meets(p.rect, bodies) || (meets(p.rect, below) && !plugged(p.pins)))
  }
  const room = nearest(by, PITCH, 50, (s) => visible(s) && apart(s)) // the length of a breadboard and a half
  if (room) return room
  // Too far to look for a gap: below everything.
  const all = wiringBounds(doc)!, r = wiringBounds(withWiring(copied, { boards: Object.fromEntries(boards.map((b) => [b.id, b])), wires: {} }))!
  return { x: by.x, y: snapPoint({ x: 0, y: all.y2 - r.y1 + 2 * PITCH }, PITCH).y }
}

/**
 * Copies parts, breadboards and what joins them. The copies are connected to each other like their models, and to nothing
 * else: when `by` would bring them into strips already in use, they go to the nearest place that suits. What was joined by a
 * breadboard that isn't copied takes wires of its own.
 */
export function copyInWiring(source: SchematicDoc, ids: ReadonlySet<Id>, doc: SchematicDoc, by: Point): { doc: SchematicDoc; ids: Id[] } {
  const copied = onlyParts(source, ids)
  const boards = Object.values(source.wiring.boards).filter((b) => ids.has(b.id))
  const shift = shiftClear(doc, copied, boards, by)
  let next: SchematicDoc = source.customModules.reduce(withModule, doc)
  const copies = new Map<Id, Id>()
  const made: Id[] = []
  for (const [id, at] of Object.entries(copied.wiring.parts)) {
    const c = source.components[id]!
    const copy = { ...copyPart(doc, c), id: newId('c'), ref: Object.values(next.components).some((o) => o.ref === c.ref) ? nextRef(next, defOf(next, c.kind).refPrefix) : c.ref }
    next = withWiring({ ...next, components: { ...next.components, [copy.id]: copy } }, { parts: { ...next.wiring.parts, [copy.id]: { ...at, pos: add(at.pos, shift) } } })
    copies.set(id, copy.id)
    made.push(copy.id)
  }
  for (const b of boards) {
    const { layer, ...rest } = b
    const copy: Breadboard = { ...rest, id: newId('b'), pos: add(b.pos, shift), ...knownLayer(doc, layer) }
    next = withWiring(next, { boards: { ...next.wiring.boards, [copy.id]: copy } })
    made.push(copy.id)
  }

  const { nodeAt, legsAtNode } = contactsOf(copied), nets = wiringNets(copied), plugged = pinsPlugged(next)
  const copyOf = (l: PlacedLeg): PinRef => ({ component: copies.get(l.component)!, pin: l.pin })
  const led: PinsAt = (p) => (legsAtNode.get(nodeAt(p)) ?? []).map(copyOf).map((l) => pinKey(l.component, l.pin))
  /** The end of a wire still leads there once it is moved with the parts. */
  const holds = (p: Point) => boards.some((b) => nodeAt(p).startsWith(`${b.id}/`)) || led(p).some((k) => plugged(add(p, shift)).includes(k))
  const wires = Object.values(copied.wiring.wires)
  const whole = wires.filter((w) => ends(w).every(holds))
  const lost = wires.filter((w) => !whole.includes(w) && ends(w).some((p) => led(p).length) && (nets.pinsOf.get(nets.ofWire.get(w.id)!)?.length ?? 0) > 1)
  const drawn = copyWires(next, [...whole, ...lost], source)
  const renewed = drawn.wires.map((w): Jumper => ({ ...w, id: newId('j'), points: w.points.map((p) => add(p, shift)) }))
  next = withWiring(drawn.doc, { wires: { ...next.wiring.wires, ...Object.fromEntries(renewed.slice(0, whole.length).map((w) => [w.id, w])) } })
  for (const [net, legs] of nets.pinsOf) {
    const before = next, color = wires.find((w) => nets.ofWire.get(w.id) === net)?.color
    next = joinPins(before, legs.map(copyOf), true)
    if (color && next !== before) next = recolor(next, new Set(Object.keys(next.wiring.wires).filter((id) => !before.wiring.wires[id])), color)
  }
  const old = Object.fromEntries(renewed.slice(whole.length).map((w) => [w.id, w]))
  next = withWiring(next, { wires: handOver(old, next.wiring.wires, (p) => led(sub(p, shift)), pinsPlugged(next)) })
  return { doc: next, ids: [...made, ...Object.keys(next.wiring.wires).filter((id) => !doc.wiring.wires[id])] }
}

/** Parts whose own pins a change puts in the same strip: a module with a row of pins in one rail, a LED along a column. */
export function selfShorts(before: SchematicDoc, after: SchematicDoc): Id[] {
  const pinched = (doc: SchematicDoc) => {
    const found = new Set<Id>()
    for (const legs of contactsOf(doc).legsAtNode.values()) {
      const first = new Map<Id, string>()
      for (const { component, pin } of legs) {
        const other = first.get(component)
        if (other === undefined) first.set(component, pin)
        else if (other !== pin && !tiedPins(defOf(doc, doc.components[component]!.kind)).some((t) => t.includes(pin) && t.includes(other))) found.add(component)
      }
    }
    return found
  }
  const known = pinched(before)
  return [...pinched(after)].filter((id) => !known.has(id))
}

/** Parts of other nets that a change has just connected, to tell the user. What it brings already connected is no news. */
export function newContacts(before: SchematicDoc, after: SchematicDoc): [Id, Id][] {
  const old = wiringNets(before).ofPin
  const pairs = new Map<string, [Id, Id]>()
  for (const legs of wiringNets(after).pinsOf.values()) {
    for (const l of legs.slice(1)) {
      const a = legs[0]!
      if (a.component === l.component || old.get(pinKey(a.component, a.pin)) === old.get(pinKey(l.component, l.pin))) continue
      pairs.set(`${a.component}/${l.component}`, [a.component, l.component])
    }
  }
  return [...pairs.values()]
}

// ------------------------------------------------------------------------------------------------------ hit testing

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
  for (const [id, at] of Object.entries(doc.wiring.parts)) {
    const c = doc.components[id]
    if (!c) continue
    const r = partRect(doc, c.kind, at)
    const area = (r.x2 - r.x1) * (r.y2 - r.y1)
    if (contains(r, p) && (!part || area < part.area)) part = { id, area }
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
    ...Object.entries(doc.wiring.parts).filter(([id, at]) => doc.components[id] && within(partRect(doc, doc.components[id].kind, at))).map(([id]) => id),
    ...Object.values(doc.wiring.boards).filter((b) => within(boardRect(b))).map((b) => b.id),
    ...Object.values(doc.wiring.wires).filter((w) => within(rectOf(w.points))).map((w) => w.id),
  ]
}
