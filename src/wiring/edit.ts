import { deleteSelection, dropLoneSymbols } from '../core/commands.ts'
import { bundleOf } from '../core/slide.ts'
import { copyPart, copyWires, knownLayer } from '../core/clipboard.ts'
import { nextRef, withModule, without } from '../core/doc.ts'
import { add, contains, key, orthogonal, overlaps, pointAt, rectOf, same, snapPoint, stretch, sub, union } from '../core/geometry.ts'
import { pinKey } from '../core/nets.ts'
import { defOf } from '../catalog/index.ts'
import type { Breadboard, Id, Jumper, Point, Rect, Rot, SchematicDoc, WiringPart } from '../core/types.ts'
import { endsOf, handOver, newId, type PinsAt } from '../core/wires.ts'
import { boardOf, boardRect, holeAt, holesOf, isStrip, stripHoles } from './boards.ts'
import type { PinRef } from './colors.ts'
import { HIDDEN, joinPins, rejoin } from './connect.ts'
import { coverRect, footprintOf, legsOf, partRect, placedParts, type PlacedLeg } from './footprints.ts'
import { contactsOf, pinsPlugged, wiringNets } from './nets.ts'
import { coversOf, distance, nearest, PITCH, wiringBounds, withWiring } from './place.ts'
import { jumperPath } from './route.ts'

/**
 * Moves parts and breadboards. What is plugged into a breadboard comes with it, and the wires follow the legs. A rough
 * move only stretches the wires: it is meant for the screen, while a part with many wires is being dragged.
 */
function relocate(doc: SchematicDoc, ids: ReadonlySet<Id>, place: (at: WiringPart) => WiringPart, rough = false): SchematicDoc {
  const { wiring } = doc
  const contacts = contactsOf(doc)
  const carried = new Set<string>()
  for (const b of Object.values(wiring.boards)) if (ids.has(b.id)) for (const h of holesOf(b)) carried.add(key(h.pos))
  const onBoard = (p: Point) => carried.has(key(p)) && isStrip(contacts.nodeAt(p))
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
  const plans = Object.values(wiring.wires).map((w) => ({ w, a: target(endsOf(w)[0]), b: target(endsOf(w)[1]) }))
  for (const p of plans) for (const e of [p.a, p.b]) if (!e.follow) taken.add(key(e.pos))
  const covers = coversOf(next)
  const settleEnd = (e: End): Point => {
    if (!e.follow) return e.pos
    const node = after.nodeAt(e.follow.leg)
    if (!isStrip(node)) return e.follow.leg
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
    const shift = sub(from, endsOf(w)[0])
    if (same(shift, sub(to, endsOf(w)[1]))) wires[w.id] = same(shift, { x: 0, y: 0 }) ? w : { ...w, points: w.points.map((p) => add(p, shift)) }
    else if (a.changed && b.changed && !a.follow && !b.follow) wires[w.id] = { ...w, points: w.points.map((p) => place({ pos: p, rot: 0 }).pos) }
    else if (w.auto && !rough) redraw.push({ w, a: from, b: to })
    else {
      const half = same(from, endsOf(w)[0]) ? w.points : stretch(w.points, 'first', from)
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
    if (boards.includes(boardOf(node))) return true
    const legs = legsAtNode.get(node) ?? []
    return legs.length > 0 && legs.every((l) => ids.has(l.component))
  }
  const parts = without(cut.wiring.parts, (id) => ids.has(id))
  if (parts === cut.wiring.parts && !boards.length) return cut
  const removed = parts === cut.wiring.parts ? cut : dropLoneSymbols(cut, deleteSelection(cut, ids))
  const next = rejoin(cut, withWiring(removed, {
    parts, boards: without(cut.wiring.boards, (id) => ids.has(id)), wires: without(cut.wiring.wires, (_, w) => endsOf(w).some(lost)),
  }))
  return withWiring(next, { wires: handOver(cut.wiring.wires, next.wiring.wires, pinsPlugged(cut), pinsPlugged(next)) })
}

/** The chosen parts, joined as they are by the breadboards and the wires. A pin that stays behind joins nothing any more. */
function onlyParts(source: SchematicDoc, ids: ReadonlySet<Id>): SchematicDoc {
  const { nodeAt, legsAtNode } = contactsOf(source)
  const comes = (p: Point) => isStrip(nodeAt(p)) || (legsAtNode.get(nodeAt(p)) ?? []).some((l) => ids.has(l.component))
  return withWiring(source, { parts: without(source.wiring.parts, (id) => !ids.has(id) || !source.components[id]), wires: without(source.wiring.wires, (_, w) => !endsOf(w).every(comes)) })
}

/** Shift closest to `by` where the copies of some parts and breadboards touch nothing of what is already there. */
function shiftClear(doc: SchematicDoc, copied: SchematicDoc, boards: readonly Breadboard[], by: Point): Point {
  const { taken } = wiringNets(doc)
  const points = [...taken].map(pointAt)
  const used = new Set(points.map(contactsOf(doc).nodeAt))
  const nets = wiringNets(copied), { nodeAt, legs } = contactsOf(copied)
  const holes = new Set(boards.flatMap((b) => [...holesOf(b)].map((h) => key(h.pos))))
  const carried = (p: Point) => boards.some((b) => b.id === boardOf(nodeAt(p)))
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
  const bodies = placedParts(doc).map(([c, at]) => coverRect(doc, c, at))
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
  const holds = (p: Point) => boards.some((b) => b.id === boardOf(nodeAt(p))) || led(p).some((k) => plugged(add(p, shift)).includes(k))
  const wires = Object.values(copied.wiring.wires)
  const whole = wires.filter((w) => endsOf(w).every(holds))
  const lost = wires.filter((w) => !whole.includes(w) && endsOf(w).some((p) => led(p).length) && (nets.pinsOf.get(nets.ofWire.get(w.id)!)?.length ?? 0) > 1)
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
