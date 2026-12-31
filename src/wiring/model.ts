import { boundsOf, defOf, findDef, isReal, pinsOf } from '../catalog/index.ts'
import { connect, dropLoneSymbols } from '../core/commands.ts'
import { without } from '../core/doc.ts'
import { add, crosses, key, onPolyline, overlaps, same, sub, toSheet } from '../core/geometry.ts'
import { sameGroups, tiedPins } from '../core/nets.ts'
import { endsOf, isTagged, normalizeWires } from '../core/wires.ts'
import type { Component, Id, Jumper, Point, SchematicDoc, Wire } from '../core/types.ts'
import { holeAt, isStrip } from './boards.ts'
import { replug } from './connect.ts'
import { moveInWiring } from './edit.ts'
import { withWiring } from './place.ts'
import { footprintOf, legsOf, partRect } from './footprints.ts'
import { contactsOf, wiringNets } from './nets.ts'
import { sameCircuit, syncSchematic, syncWiring } from './sync.ts'

const ORIGIN: Point = { x: 0, y: 0 }

/** Shift that leaves the most pins where they were. */
function bestShift(old: ReadonlyMap<string, Point>, now: ReadonlyMap<string, Point>): Point {
  const votes = new Map<string, { by: Point; count: number }>()
  for (const [pin, p] of now) {
    const before = old.get(pin)
    if (!before) continue
    const by = sub(before, p)
    votes.set(key(by), { by, count: (votes.get(key(by))?.count ?? 0) + 1 })
  }
  return [...votes.values()].reduce((a, b) => (b.count > a.count ? b : a), { by: ORIGIN, count: 0 }).by
}

const placesOf = (doc: SchematicDoc, c: Component): Map<string, Point> => new Map(pinsOf(doc, c).map((p) => [p.def.id, p.pos]))
/** Holes of the legs. A push button has two legs for one pin: they are told apart by their order. */
function holesFor(doc: SchematicDoc, c: Component): Map<string, Point> {
  const holes = new Map<string, Point>()
  for (const l of legsOf(doc, c, doc.wiring.parts[c.id]!)) {
    let name = l.pin
    while (holes.has(name)) name += "'"
    holes.set(name, l.pos)
  }
  return holes
}

/** Net of a pin that is joined to this one inside the part: one more GND goes with the others. */
function twin(doc: SchematicDoc, pin: string, old: ReadonlyMap<string, string>): string | undefined {
  const at = pin.indexOf('/'), id = pin.slice(0, at), name = pin.slice(at + 1)
  const ties = tiedPins(defOf(doc, doc.components[id]!.kind)).find((t) => t.includes(name)) ?? []
  return ties.map((p) => old.get(`${id}/${p}`)).find((n) => n !== undefined)
}

/** True when the pins of `after` are joined as they were, and the new ones to nothing. */
function sameNets(before: SchematicDoc, after: SchematicDoc): boolean {
  const old = wiringNets(before).ofPin
  return sameGroups([...wiringNets(after).ofPin].map(([pin, now]) => [old.get(pin) ?? twin(after, pin, old) ?? `new:${pin}`, now]))
}

/** The symbol grows or shrinks around the pins that can stay. The wires of the others follow them, or go with them. */
function changeSymbol(doc: SchematicDoc, id: Id, kind: string): SchematicDoc {
  const c = doc.components[id]!
  const old = placesOf(doc, c)
  const pos = add(c.pos, bestShift(old, placesOf(doc, { ...c, kind })))
  const changed: Component = { ...c, kind, pos }
  let next: SchematicDoc = { ...doc, components: { ...doc.components, [id]: changed } }
  const now = placesOf(next, changed)
  const left = new Map<string, Point | undefined>() // by place: where that pin is now, if it still exists
  for (const [pin, p] of old) if (!now.has(pin) || !same(now.get(pin)!, p)) left.set(key(p), now.get(pin))
  const stay = new Set([...old.values()].map(key).filter((k) => !left.has(k)))
  const fresh = [...now.values()].filter((p) => !stay.has(key(p)))
  const follow = (p: Point) => (left.has(key(p)) ? left.get(key(p)) : p)

  const area = boundsOf(next, changed)
  const inTheWay = (w: Wire): boolean => {
    const ends = endsOf(w).map(key)
    if (ends.some((e) => left.has(e))) return true
    return (!ends.some((e) => stay.has(e)) && crosses(w.points, area)) || fresh.some((p) => onPolyline(p, w.points))
  }
  const again = Object.values(next.wires).filter(inTheWay).map((w) => ({ wire: w, ends: endsOf(w) }))
  // A ground or supply symbol keeps its place beside the pin.
  const symbols = { ...next.components }
  for (const s of Object.values(symbols)) { // put right on the pin, without a wire
    const to = !isReal(next, s) && left.get(key(s.pos))
    if (to) symbols[s.id] = { ...s, pos: to }
  }
  for (const { ends } of again) {
    for (const [near, far] of [ends, [ends[1], ends[0]]] as const) {
      const to = left.get(key(near))
      const symbol = Object.values(symbols).find((s) => !isReal(next, s) && same(s.pos, far))
      if (!to || !symbol || Object.values(next.wires).filter((w) => onPolyline(far, w.points)).length > 1) continue
      const moved = { ...symbol, pos: add(symbol.pos, sub(to, near)) }
      if (Object.values(symbols).some((o) => o.id !== symbol.id && overlaps(boundsOf(next, moved), boundsOf(next, o)))) continue
      symbols[symbol.id] = moved
      left.set(key(far), moved.pos)
    }
  }
  const kept = <T>(items: readonly (readonly [Id, T, Point | undefined])[], at: (v: T, p: Point) => T): Record<Id, T> =>
    Object.fromEntries(items.flatMap(([k, v, p]) => (p ? [[k, at(v, p)]] : [])))
  next = normalizeWires({
    ...next, components: symbols, wires: without(next.wires, (_, w) => inTheWay(w)),
    labels: kept(Object.values(next.labels).map((l) => [l.id, l, follow(l.pos)] as const), (l, p) => ({ ...l, pos: p })),
    noConnects: kept(Object.entries(next.noConnects).map(([k, p]) => [k, p, follow(p)] as const), (_, p) => p),
  })
  for (const { wire, ends } of again) {
    const from = follow(ends[0]), to = follow(ends[1])
    if (from && to) next = connect(next, from, to, [], wire)
  }
  return dropLoneSymbols(doc, next)
}

/**
 * Wires that led to a leg which is gone. One alone goes too, then the next one, up to a leg, a rail or a wire that serves
 * elsewhere. Several that met there become one from end to end, unless a strip still joins them.
 */
function dropHangingWires(before: SchematicDoc, doc: SchematicDoc, id: Id): SchematicDoc {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  let next = doc
  const drop = (w: Jumper) => { next = withWiring(next, { wires: without(next.wiring.wires, (k) => k === w.id) }) }
  const waiting = legsOf(before, before.components[id]!, before.wiring.parts[id]!).map((l) => l.pos)
  for (const p of waiting) {
    const node = nodeAt(p)
    if (legsAtNode.has(node) || holeAt(doc.wiring, p)?.sign) continue
    const here = Object.values(next.wiring.wires).filter((w) => endsOf(w).some((e) => nodeAt(e) === node))
    if (!here.length || (here.length > 1 && isStrip(node))) continue
    const farEnd = (w: Jumper) => endsOf(w).find((e) => nodeAt(e) !== node)
    // The others take over from this one: rather not from one that has a group or a layer to lose.
    const first = here.find((w) => !isTagged(w)) ?? here[0]!, to = farEnd(first)
    for (const w of here) {
      const far = farEnd(w)
      if (w === first) continue
      if (to && far && nodeAt(far) !== nodeAt(to)) next = replug(next, w.id, nodeAt(endsOf(w)[0]) === node ? 0 : 1, to)
      else drop(w)
    }
    drop(first)
    if (to) waiting.push(to)
  }
  return next
}

/** Holes to try on each side of the part when a leg it gains would touch something. */
const REACH = 8

/**
 * Changes the model of a part: a module sold with 4 or 6 pins, a connector with more pins. The pins found in both models
 * keep their connections in both views, and the new ones are connected to nothing. Returns null when the breadboard has
 * no room for them.
 */
export function changeKind(doc: SchematicDoc, id: Id, kind: string): SchematicDoc | null {
  const c = doc.components[id]
  if (!c || !findDef(doc, kind) || !doc.wiring.parts[id]) return null
  if (c.kind === kind) return doc

  /** The new model in the holes of the old one. */
  const swap = (from: SchematicDoc): { doc: SchematicDoc; fits: boolean } => {
    const at = from.wiring.parts[id]!
    const changed = { ...c, kind }
    const old = holesFor(from, c)
    const plain = holesFor({ ...from, components: { ...from.components, [id]: changed } }, changed)
    const by = bestShift(old, plain)
    const parts = { ...from.wiring.parts, [id]: { ...at, pos: add(at.pos, by) } }
    const next = withWiring({ ...from, components: { ...from.components, [id]: changed } }, { parts })
    return { doc: next, fits: [...plain].every(([pin, p]) => !old.has(pin) || key(add(p, by)) === key(old.get(pin)!)) }
  }
  const finish = (from: SchematicDoc, swapped: SchematicDoc): SchematicDoc | null => {
    const wiring = dropHangingWires(from, swapped, id).wiring
    const next = syncSchematic(from, { ...changeSymbol(from, id, kind), wiring })
    return sameNets(doc, next) && sameCircuit(next) ? next : null
  }

  const here = swap(doc)
  if (!here.fits) { // the legs are laid out in another way: the part is wired again from the schematic
    const parts = without(doc.wiring.parts, (k) => k === id)
    const next = syncWiring(doc, withWiring(changeSymbol(doc, id, kind), { parts }))
    return sameNets(doc, next) && sameCircuit(next) ? next : null
  }
  if (sameNets(doc, here.doc)) return finish(doc, here.doc)

  // A leg it gains would touch something. Slide the part along its row, with its wires, to the nearest place that suits.
  const row = toSheet({ x: 2, y: 0 }, { pos: ORIGIN, rot: doc.wiring.parts[id]!.rot, mirror: false })
  for (let n = 1; n <= REACH; n++) {
    for (const k of [-n, n]) {
      const moved = moveInWiring(doc, new Set([id]), { x: k * row.x, y: k * row.y })
      const next = swap(moved).doc
      const body = partRect(next, kind, next.wiring.parts[id]!)
      const covers = Object.entries(next.wiring.parts).some(([other, at]) => other !== id && footprintOf(next, next.components[other]!.kind).plugs && overlaps(body, partRect(next, next.components[other]!.kind, at)))
      if (covers || !sameNets(doc, next)) continue
      const done = finish(moved, next)
      if (done) return done
    }
  }
  return null
}
