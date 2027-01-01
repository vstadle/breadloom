import { boundsOf, defOf, isReal, netNameOf, pinsOf, type PlacedPin } from '../catalog/index.ts'
import { addPart, connect, dropLoneSymbols, setLabel } from '../core/commands.ts'
import { without } from '../core/doc.ts'
import { DX, DY, inflate, key, onPolyline, overlaps, rectOf, same, union } from '../core/geometry.ts'
import { labelRect } from '../core/labels.ts'
import { computeNets, pinKey, sameGroups, tiedPins, UnionFind } from '../core/nets.ts'
import { endsOf, handOver, normalizeWires } from '../core/wires.ts'
import type { Component, Id, Point, Rect, SchematicDoc } from '../core/types.ts'
import { supplyOf, type PinRef } from './colors.ts'
import { joinPins } from './connect.ts'
import { footprintOf } from './footprints.ts'
import { contactsOf, pinsPlugged, wiringNets } from './nets.ts'
import { addBoard, freeSpot, placePart, withWiring } from './place.ts'

export type Sheet = 'schematic' | 'wiring'

/**
 * Both views show the same circuit: the same pins are connected together in each. The view that was changed wins, and stays
 * as it is. The other one is brought in line, touching only what differs and what is in the way: a part that has to move is
 * wired again, and wires make room for a new symbol or label. Without `before`, when a document is opened, the schematic wins.
 *
 * `sameCircuit` must be true at the end. The steps come in the same order in both directions, and stop after the first one
 * when it is enough:
 * 1. place what is new;
 * 2. separate what touches but must not be joined: one of the parts moves away;
 * 3. cut what must no longer be connected;
 * 4. connect what is missing.
 * Last, the wires drawn again for a part that moved, or is gone, get the layer and the group of the old ones.
 *
 * Only syncWiring has something to do before that: take out the parts that the schematic no longer has. A part deleted in the
 * wiring view is already gone from both.
 */
export function syncViews(before: SchematicDoc | null, doc: SchematicDoc, changed: Sheet): SchematicDoc {
  if (before && before.components === doc.components && before.wiring === doc.wiring && before.wires === doc.wires && before.labels === doc.labels) return doc
  const next = before && changed === 'wiring' ? syncSchematic(before, doc) : syncWiring(before, doc)
  // Never expected. The next change would undo in one view what the other one shows, without a word: say it while developing.
  if ((import.meta.env?.DEV || import.meta.env?.MODE === 'test') && !sameCircuit(next)) console.error(`The two views disagree after a change of the ${changed} view.`)
  return next
}

/** True when both views connect the same pins together. */
export function sameCircuit(doc: SchematicDoc): boolean {
  const drawn = schematicNets(doc), wired = wiringNets(doc).ofPin
  return drawn.size === wired.size && [...drawn.keys()].every((pin) => wired.has(pin)) && sameGroups([...drawn].map(([pin, net]) => [net, wired.get(pin)!]))
}

/** Net of each pin of the real parts, as drawn on the schematic. */
function schematicNets(doc: SchematicDoc): Map<string, string> {
  const nets = new Map<string, string>()
  for (const [k, n] of computeNets(doc).ofPin) if (isReal(doc, doc.components[refOf(k).component]!)) nets.set(k, String(n))
  return nets
}

const refOf = (k: string): PinRef => ({ component: k.slice(0, k.indexOf('/')), pin: k.slice(k.indexOf('/') + 1) })

function groupsOf(nets: ReadonlyMap<string, string>): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const [pin, net] of nets) groups.set(net, [...(groups.get(net) ?? []), pin])
  return groups
}

interface Link<T> {
  readonly item: T
  readonly a: string
  readonly b: string
}

/**
 * Links to remove so that pins of different groups are no longer connected. As many links as possible are kept, and a
 * pin that leaves a net loses its own wire rather than breaking the others apart.
 */
function linksToCut<T>(pins: readonly { readonly node: string; readonly group: string }[], inner: Iterable<readonly [string, string]>, links: readonly Link<T>[]): T[] {
  const uf = new UnionFind()
  for (const [a, b] of inner) uf.union(a, b)
  const size = new Map<string, number>()
  const groupOf = new Map<string, string>()
  for (const p of pins) {
    size.set(p.group, (size.get(p.group) ?? 0) + 1)
    groupOf.set(uf.find(p.node), p.group)
  }
  const weight = (l: Link<T>) => Math.min(...[l.a, l.b].map((n) => size.get(groupOf.get(uf.find(n)) ?? '') ?? Infinity))
  const order = links.map((l) => ({ l, w: weight(l) })).sort((x, y) => y.w - x.w)
  const cut: T[] = []
  for (const { l } of order) {
    const a = uf.find(l.a), b = uf.find(l.b)
    if (a === b) continue
    const ga = groupOf.get(a), gb = groupOf.get(b)
    if (ga !== undefined && gb !== undefined && ga !== gb) {
      cut.push(l.item)
      continue
    }
    uf.union(a, b)
    const group = ga ?? gb
    if (group !== undefined) groupOf.set(uf.find(a), group)
  }
  return cut
}

// ------------------------------------------------------------------------------------- the schematic was changed

/** Brings the wiring view in line with the schematic, touching only what differs. */
export function syncWiring(before: SchematicDoc | null, doc: SchematicDoc): SchematicDoc {
  const next = wireAgain(before, doc), old = before ?? doc
  const moved = Object.keys(old.wiring.parts).filter((id) => old.wiring.parts[id] !== next.wiring.parts[id]) // or gone
  if (!moved.length) return next
  const wires = handOver(old.wiring.wires, next.wiring.wires, pinsPlugged(old), pinsPlugged(next), moved)
  return wires === next.wiring.wires ? next : withWiring(next, { wires })
}

function wireAgain(before: SchematicDoc | null, doc: SchematicDoc): SchematicDoc {
  let next = doc
  const real = Object.values(doc.components).filter((c) => isReal(doc, c))
  const known = new Set(real.map((c) => c.id))
  if (Object.keys(doc.wiring.parts).some((id) => !known.has(id))) next = withWiring(next, { parts: without(next.wiring.parts, (id) => !known.has(id)) })
  if (before) next = dropFreedWires(before, next)

  const fresh = real.filter((c) => !next.wiring.parts[c.id])
  if (fresh.length) {
    const blank = !Object.keys(next.wiring.parts).length && !Object.keys(next.wiring.boards).length
    if (blank && fresh.some((c) => footprintOf(doc, c.kind).plugs)) next = addBoard(next, 'bb400', { x: 0, y: 0 }).doc
    // Boards with many pins first: the rest settles around them.
    for (const c of fresh.sort((a, b) => footprintOf(doc, b.kind).legs.length - footprintOf(doc, a.kind).legs.length)) next = placePart(next, c.id)
  }
  if (sameCircuit(next)) return next

  const drawn = schematicNets(next)
  next = separateLegs(next, drawn)
  const contacts = contactsOf(next)
  const pins = contacts.legs.filter((l) => l.pin).map((l) => ({ node: contacts.nodeAt(l.pos), group: drawn.get(pinKey(l.component, l.pin))! }))
  const links = Object.values(next.wiring.wires).map((w) => ({ item: w.id, a: contacts.nodeAt(w.points[0]!), b: contacts.nodeAt(w.points.at(-1)!) }))
  const cut = new Set(linksToCut(pins, contacts.inner, links))
  if (cut.size) next = withWiring(next, { wires: without(next.wiring.wires, (id) => cut.has(id)) })

  const nets = [...groupsOf(drawn).values()].map((g) => g.map(refOf)).filter((g) => g.length > 1)
  // Supplies first: they take the rails of the breadboard.
  const isSupply = new Map(nets.map((n) => [n, supplyOf(next, n) !== null]))
  for (const net of nets.sort((a, b) => Number(isSupply.get(b)) - Number(isSupply.get(a)))) next = joinPins(next, net)
  return next
}

/** Removes the wires that led to a leg which is no longer there. */
function dropFreedWires(before: SchematicDoc, doc: SchematicDoc): SchematicDoc {
  const old = contactsOf(before), now = contactsOf(doc)
  const freed = (p: Point) => old.legsAtNode.has(old.nodeAt(p)) && !now.legsAtNode.has(now.nodeAt(p))
  const wires = without(doc.wiring.wires, (id, w) => before.wiring.wires[id] === w && endsOf(w).some(freed))
  return wires === doc.wiring.wires ? doc : withWiring(doc, { wires })
}

/** Two legs in the same strip whose connection was cut on the schematic: one of the parts has to move. */
function separateLegs(doc: SchematicDoc, drawn: ReadonlyMap<string, string>): SchematicDoc {
  let next = doc
  for (let guard = 0; guard < 100; guard++) {
    const { legsAtNode } = contactsOf(next)
    const clash = [...legsAtNode.values()].find((legs) => new Set(legs.map((l) => drawn.get(pinKey(l.component, l.pin)))).size > 1)
    if (!clash) break
    const smallest = clash.map((l) => l.component).reduce((a, b) => (sizeOf(next, b) < sizeOf(next, a) ? b : a))
    const parts = without(next.wiring.parts, (id) => id === smallest)
    next = placePart(dropFreedWires(next, withWiring(next, { parts })), smallest)
  }
  return next
}
const sizeOf = (doc: SchematicDoc, id: Id): number => footprintOf(doc, doc.components[id]!.kind).legs.length

// ----------------------------------------------------------------------------------------- the wiring was changed

/** Brings the schematic in line with the wiring view, touching only what differs. */
export function syncSchematic(before: SchematicDoc, doc: SchematicDoc): SchematicDoc {
  let next = doc
  // The parts added on the breadboard. A power symbol only exists on the schematic: it already has its place.
  for (const c of Object.values(doc.components)) if (!before.components[c.id] && doc.wiring.parts[c.id]) next = placeOnSheet(next, c.id)
  if (sameCircuit(next)) return next

  const wired = wiringNets(next).ofPin
  next = separatePins(next, wired)
  next = cutOnSheet(next, wired)
  for (const pins of groupsOf(wired).values()) if (pins.length > 1) next = joinOnSheet(next, pins)
  const moved = Object.values(before.components).filter((c) => !next.components[c.id] || !same(c.pos, next.components[c.id]!.pos)).map((c) => c.id)
  if (!moved.length) return next
  const at = (d: SchematicDoc) => {
    const pins = new Map<string, string[]>()
    for (const c of Object.values(d.components)) if (isReal(d, c)) for (const p of pinsOf(d, c)) pins.set(key(p.pos), [...(pins.get(key(p.pos)) ?? []), pinKey(c.id, p.def.id)])
    return (p: Point) => pins.get(key(p)) ?? []
  }
  return { ...next, wires: handOver(before.wires, next.wires, at(before), at(next), moved) }
}

/** Gives a component added in the wiring view a free place on the schematic. */
function placeOnSheet(doc: SchematicDoc, id: Id): SchematicDoc {
  const c: Component = { ...doc.components[id]!, pos: { x: 0, y: 0 } }
  const others = sheetRects(doc, id).filter((r) => r.x2 - r.x1 < 1000)
  const all = others.length ? others.reduce(union) : null
  const near = all ? { x: (all.x1 + all.x2) / 2, y: (all.y1 + all.y2) / 2 } : { x: 0, y: 0 }
  const pos = freeSpot(others, boundsOf(doc, c), near, 4)
  return { ...doc, components: { ...doc.components, [id]: { ...c, pos } } }
}

function sheetRects(doc: SchematicDoc, except?: Id): Rect[] {
  return [
    ...Object.values(doc.components).filter((c) => c.id !== except).map((c) => boundsOf(doc, c)),
    ...Object.values(doc.labels).map(labelRect),
    ...Object.values(doc.wires).flatMap((w) => w.points.slice(1).map((p, i) => rectOf([w.points[i]!, p]))),
  ]
}

/** Two pins placed on top of each other on the schematic, that are no longer connected: one part moves away. */
function separatePins(doc: SchematicDoc, wired: ReadonlyMap<string, string>): SchematicDoc {
  let next = doc
  for (let guard = 0; guard < 100; guard++) {
    const at = new Map<string, { net: string; id: Id }>()
    let clash: Id | null = null
    for (const c of Object.values(next.components)) {
      if (!isReal(next, c)) continue
      for (const p of pinsOf(next, c)) {
        const net = wired.get(pinKey(c.id, p.def.id))!
        const other = at.get(key(p.pos))
        if (other && other.net !== net) clash = pinsOf(next, next.components[other.id]!).length < pinsOf(next, c).length ? other.id : c.id
        at.set(key(p.pos), { net, id: c.id })
      }
    }
    if (!clash) break
    next = placeOnSheet(next, clash)
  }
  // The wires of a part that moved away lead nowhere: it is wired again where it is now.
  return next === doc ? normalizeWires(next) : tidy(doc, normalizeWires(next))
}

function cutOnSheet(doc: SchematicDoc, wired: ReadonlyMap<string, string>): SchematicDoc {
  const pins: { node: string; group: string }[] = []
  const inner: [string, string][] = []
  const links: Link<Id>[] = Object.values(doc.wires).map((w) => ({ item: w.id, a: key(w.points[0]!), b: key(w.points.at(-1)!) }))
  for (const c of Object.values(doc.components)) {
    const def = defOf(doc, c.kind)
    const placed = pinsOf(doc, c)
    if (def.netName) {
      links.push({ item: c.id, a: key(placed[0]!.pos), b: `name:${netNameOf(doc, c)}` })
      continue
    }
    for (const p of placed) pins.push({ node: key(p.pos), group: wired.get(pinKey(c.id, p.def.id))! })
    for (const tie of tiedPins(def)) {
      const nodes = tie.map((id) => key(placed.find((p) => p.def.id === id)!.pos))
      for (const n of nodes.slice(1)) inner.push([nodes[0]!, n])
    }
  }
  for (const l of Object.values(doc.labels)) links.push({ item: l.id, a: key(l.pos), b: `name:${l.name}` })
  const cut = new Set(linksToCut(pins, inner, links))
  if (!cut.size) return doc
  return tidy(doc, normalizeWires({
    ...doc,
    wires: without(doc.wires, (id) => cut.has(id)), labels: without(doc.labels, (id) => cut.has(id)),
    components: without(doc.components, (id) => cut.has(id)),
  }))
}

/** Clears the wires, labels and power symbols that a cut has left hanging. */
function tidy(before: SchematicDoc, doc: SchematicDoc): SchematicDoc {
  const hanging = new Set(computeNets(before).openWireEnds.map(key))
  let next = doc
  for (;;) {
    const last = next
    const open = new Set(computeNets(next).openWireEnds.map(key).filter((k) => !hanging.has(k)))
    if (open.size) next = normalizeWires({ ...next, wires: without(next.wires, (_, w) => endsOf(w).some((p) => open.has(key(p)))) })
    next = dropLoneSymbols(before, next)
    const attached = (p: Point) => Object.values(next.wires).some((w) => onPolyline(p, w.points)) || Object.values(next.components).some((c) => pinsOf(next, c).some((q) => same(q.pos, p)))
    const labels = without(next.labels, (_, l) => !attached(l.pos))
    if (labels !== next.labels) next = { ...next, labels }
    if (next === last) return next
  }
}

const LONG_WIRE = 110

function joinOnSheet(doc: SchematicDoc, keys: readonly string[]): SchematicDoc {
  let next = doc
  const all = new Set(keys)
  const refs = keys.map(refOf)
  const placed = (k: string): PlacedPin => {
    const { component, pin } = refOf(k)
    return pinsOf(next, next.components[component]!).find((p) => p.def.id === pin)!
  }
  const netsNow = () => {
    const list = computeNets(next)
    const groups = new Map<number, string[]>()
    for (const k of keys) {
      const n = list.ofPin.get(k)!
      groups.set(n, [...(groups.get(n) ?? []), k])
    }
    return { list, groups }
  }

  const name = supplyName(next, refs)
  if (name && netsNow().groups.size > 1) {
    const { list, groups } = netsNow()
    // The name may already be used by a net that must stay apart: then plain wires do the work.
    const owner = list.nets.find((n) => n.names.includes(name))
    const free = !owner || groups.has(owner.index) || !owner.pins.some((p) => isReal(next, next.components[p.component]!))
    if (free) {
      for (const [n, group] of groups) {
        if (list.nets[n]!.names.includes(name)) continue
        next = attachSymbol(next, group, placed, name, all)
      }
    }
  }
  for (let guard = 0; guard < keys.length + 1; guard++) {
    const { list, groups } = netsNow()
    if (groups.size < 2) return next
    const sets = [...groups.values()]
    let best: { a: string; b: string; d: number } | null = null
    for (let i = 1; i < sets.length; i++) {
      for (let j = 0; j < i; j++) {
        for (const a of sets[i]!) {
          for (const b of sets[j]!) {
            const p = placed(a).pos, q = placed(b).pos
            const d = Math.abs(p.x - q.x) + Math.abs(p.y - q.y)
            if (!best || d < best.d) best = { a, b, d }
          }
        }
      }
    }
    const { a, b, d } = best!
    const wired = d <= LONG_WIRE ? connect(next, placed(a).pos, placed(b).pos) : next
    if (wired !== next && joinedOnly(next, wired, all)) {
      next = wired
      continue
    }
    // No room for a wire: give both ends the same name. The one of a power symbol comes first, since it can't be changed.
    const names = [a, b].map((k) => list.nets[list.ofPin.get(k)!]!.names[0])
    const shared = names.find((n) => n && symbolOf(next, n)) ?? names[0] ?? names[1] ?? freeName(next, a, b)
    const before = next
    for (const [i, k] of [a, b].entries()) if (names[i] !== shared) next = nameNet(next, names[i], shared, () => freeAnchor(next, sets.find((s) => s.includes(k))!, placed))
    if (next === before) return next
  }
  return next
}

/** True when a change joined the nets of the given pins and nothing else. */
function joinedOnly(before: SchematicDoc, after: SchematicDoc, pins: ReadonlySet<string>): boolean {
  const old = schematicNets(before), now = schematicNets(after)
  const wanted = new Set([...pins].map((p) => old.get(p)))
  const seen = new Map<string, string>()
  for (const [pin, net] of now) {
    const from = wanted.has(old.get(pin)) ? 'joined' : old.get(pin)!
    if ((seen.get(net) ?? from) !== from) return false
    seen.set(net, from)
  }
  return true
}

function supplyName(doc: SchematicDoc, pins: readonly PinRef[]): string | null {
  const defs = pins.map((p) => defOf(doc, doc.components[p.component]!.kind).pins.find((d) => d.id === p.pin)!)
  if (defs.some((d) => d.type === 'ground')) return 'GND'
  const source = defs.find((d) => d.type === 'power_out')
  return source && /\d/.test(source.name) ? source.name : null
}

/** Puts a power symbol next to one of the pins of a net. */
function attachSymbol(doc: SchematicDoc, group: readonly string[], placed: (k: string) => PlacedPin, name: string, all: ReadonlySet<string>): SchematicDoc {
  const typed = (k: string) => ['ground', 'power_in', 'power_out'].includes(placed(k).def.type)
  const pin = placed(group.find(typed) ?? group[0]!)
  const ground = name === 'GND'
  const part = { kind: ground ? 'gnd' : 'supply', value: ground ? '' : name }
  const fits = (r: Rect, others: readonly Rect[]) => !others.some((o) => overlaps(o, r))
  const rects = sheetRects(doc)
  const down = ground ? 1 : -1
  const along = (n: number, side: number): Point => ({ x: pin.pos.x + DX[pin.dir] * n + (DX[pin.dir] ? 0 : side), y: pin.pos.y + DY[pin.dir] * n + (DX[pin.dir] ? side : 0) })
  const spots = DX[pin.dir]
    ? [along(2, 2 * down), along(4, 2 * down), along(6, 2 * down), along(4, 4 * down), along(8, 2 * down), along(6, 6 * down)]
    : [along(2, 0), along(2, 2), along(2, -2), along(4, 0), along(4, 4), along(4, -4)]
  for (const pos of spots) {
    const room = inflate(ground ? { x1: pos.x - 1.2, y1: pos.y, x2: pos.x + 1.2, y2: pos.y + 2 } : { x1: pos.x - 1.4, y1: pos.y - 2.4, x2: pos.x + 1.4, y2: pos.y }, 0.4)
    if (!fits(room, rects)) continue
    const added = addPart(doc, { ...part, pos })
    const wired = connect(added.doc, pin.pos, pos)
    if (wired !== added.doc && joinedOnly(doc, wired, all)) return wired
  }
  const named = setLabel(doc, pin.pos, name)
  return joinedOnly(doc, named, all) ? named : doc
}

const symbolOf = (doc: SchematicDoc, name: string): Component | undefined => Object.values(doc.components).find((c) => netNameOf(doc, c) === name)

/** Short name for a new net, after one of its pins. */
function freeName(doc: SchematicDoc, ...pins: readonly string[]): string {
  const used = new Set(computeNets(doc).nets.flatMap((n) => n.names))
  const named = pins.map(refOf).map((p) => {
    const c = doc.components[p.component]!
    const def = defOf(doc, c.kind).pins.find((d) => d.id === p.pin)!
    return def.role ? def.role.toUpperCase() : `${c.ref}_${(def.name || def.id).split(' ')[0]}`
  })
  const base = [...(named.find((n) => n === 'SDA' || n === 'SCL') ?? named[0]!)].slice(0, 60).join('') // a name that is too long is refused
  let name = base
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`
  return name
}

/**
 * Gives a name to a net. The one it had on labels changes everywhere: on a single pin, it would leave the others behind. A
 * power symbol keeps its own, and takes the new one beside it.
 */
function nameNet(doc: SchematicDoc, old: string | undefined, name: string, anchor: () => Point): SchematicDoc {
  const symbol = old === undefined ? undefined : symbolOf(doc, old)
  if (old === undefined || symbol) return setLabel(doc, symbol?.pos ?? anchor(), name)
  return { ...doc, labels: Object.fromEntries(Object.entries(doc.labels).map(([id, l]) => [id, l.name === old ? { ...l, name } : l])) }
}

/** Pin of a group that carries no label yet: a second name at the same place would replace the first one. */
function freeAnchor(doc: SchematicDoc, group: readonly string[], placed: (k: string) => PlacedPin): Point {
  const labelled = new Set(Object.values(doc.labels).map((l) => key(l.pos)))
  return placed(group.find((k) => !labelled.has(key(placed(k).pos))) ?? group[0]!).pos
}
