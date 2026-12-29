import { defOf } from '../catalog/index.ts'
import { key } from '../core/geometry.ts'
import { pinKey, tiedPins, UnionFind } from '../core/nets.ts'
import type { Id, Jumper, Point, SchematicDoc } from '../core/types.ts'
import { holeAt } from './boards.ts'
import { footprintOf, legsOf, type PlacedLeg } from './footprints.ts'

/** What touches what before any wire is added: legs in the same strip, and pins joined inside a part. */
export interface Contacts {
  readonly legs: readonly PlacedLeg[]
  /** Electrical node at a point: a breadboard strip, or the point itself. */
  readonly nodeAt: (p: Point) => string
  readonly legsAtNode: ReadonlyMap<string, readonly PlacedLeg[]>
  /** Pairs of nodes joined inside the parts. */
  readonly inner: readonly (readonly [string, string])[]
}

/** Wires change nothing to the contacts: the same ones serve while a whole circuit is being wired. */
const contactCache = new WeakMap<SchematicDoc['wiring']['parts'], { readonly of: SchematicDoc; readonly contacts: Contacts }>()

export function contactsOf(doc: SchematicDoc): Contacts {
  const cached = contactCache.get(doc.wiring.parts)
  if (cached && cached.of.wiring.boards === doc.wiring.boards && cached.of.components === doc.components && cached.of.customModules === doc.customModules) return cached.contacts
  const legs: PlacedLeg[] = []
  const rigid = new Set<string>() // header pins: a board lying over a breadboard is not plugged into it
  const nodes = new Map<string, string>()
  const nodeAt = (p: Point): string => {
    const k = key(p)
    let node = nodes.get(k)
    if (node === undefined) nodes.set(k, (node = rigid.has(k) ? `@${k}` : holeAt(doc.wiring, p)?.strip ?? `@${k}`))
    return node
  }
  for (const [id, at] of Object.entries(doc.wiring.parts)) {
    const c = doc.components[id]
    if (!c) continue
    const placed = legsOf(doc, c, at)
    legs.push(...placed)
    const { plugs } = footprintOf(doc, c.kind)
    for (const l of placed) if (!plugs || l.socket) rigid.add(key(l.pos))
  }
  const legsAtNode = new Map<string, PlacedLeg[]>()
  const nodeOfPin = new Map<string, string>()
  const inner: [string, string][] = []
  for (const l of legs) {
    if (!l.pin) continue
    const node = nodeAt(l.pos)
    const list = legsAtNode.get(node)
    if (list) list.push(l)
    else legsAtNode.set(node, [l])
    const k = pinKey(l.component, l.pin)
    const twin = nodeOfPin.get(k) // two legs for one pin, like on a push button
    if (twin !== undefined) inner.push([twin, node])
    else nodeOfPin.set(k, node)
  }
  for (const id of Object.keys(doc.wiring.parts)) {
    const c = doc.components[id]
    if (!c) continue
    for (const tie of tiedPins(defOf(doc, c.kind))) {
      for (const pin of tie.slice(1)) inner.push([nodeOfPin.get(pinKey(id, tie[0]!))!, nodeOfPin.get(pinKey(id, pin))!])
    }
  }
  const contacts = { legs, nodeAt, legsAtNode, inner }
  contactCache.set(doc.wiring.parts, { of: doc, contacts })
  return contacts
}

/**
 * True for a part drawn over the wires. A plugged part stands above the board, so the wires pass behind it. A part wired
 * by its own pins stays below, otherwise it would hide where its wires are attached.
 */
export function isFront(doc: SchematicDoc, id: Id): boolean {
  const chosen = doc.wiring.parts[id]?.front
  return chosen ?? isPlugged(doc, id)
}

export function isPlugged(doc: SchematicDoc, id: Id): boolean {
  const { legs, nodeAt } = contactsOf(doc)
  return legs.some((l) => l.component === id && !nodeAt(l.pos).startsWith('@'))
}

export interface DrawingOrder {
  readonly back: readonly Id[]
  readonly front: readonly Id[]
  /** Wire ends attached to the pins of the parts in front. */
  readonly plugs: readonly { readonly wire: Jumper; readonly at: Point }[]
}

/** Drawing order: parts behind the wires, the wires, parts in front, then the wire ends attached to the pins of the latter. */
export function drawingOrder(doc: SchematicDoc, ghost: Id | null = null): DrawingOrder {
  const ids = Object.keys(doc.wiring.parts).filter((id) => doc.components[id])
  const front = ids.filter((id) => id === ghost || isFront(doc, id))
  const wiredByPins = new Set(front.filter((id) => !isPlugged(doc, id)))
  const pins = new Set(contactsOf(doc).legs.filter((l) => wiredByPins.has(l.component)).map((l) => key(l.pos)))
  const plugs = pins.size ? Object.values(doc.wiring.wires).flatMap((wire) => [wire.points[0]!, wire.points.at(-1)!].filter((p) => pins.has(key(p))).map((at) => ({ wire, at }))) : []
  return { back: ids.filter((id) => !front.includes(id)), front, plugs }
}

export interface WiringNets {
  /** Net of each pin. Key: pinKey(component id, pin id). */
  readonly ofPin: ReadonlyMap<string, string>
  readonly ofWire: ReadonlyMap<Id, string>
  readonly netAt: (p: Point) => string
  readonly pinsOf: ReadonlyMap<string, readonly PlacedLeg[]>
  /** Nodes (strips or points) that carry a leg or a wire end, for each net. */
  readonly nodesOf: ReadonlyMap<string, ReadonlySet<string>>
  /** Points that already hold a leg or a wire end. */
  readonly taken: ReadonlySet<string>
}

const netCache = new WeakMap<SchematicDoc, WiringNets>()

/** Same role as computeNets, for the wiring view: what is really connected by the strips and the wires. */
export function wiringNets(doc: SchematicDoc): WiringNets {
  const cached = netCache.get(doc)
  if (cached) return cached
  const { legs, nodeAt, inner } = contactsOf(doc)
  const uf = new UnionFind()
  for (const [a, b] of inner) uf.union(a, b)
  const wires = Object.values(doc.wiring.wires)
  for (const w of wires) uf.union(nodeAt(w.points[0]!), nodeAt(w.points.at(-1)!))
  const ofPin = new Map<string, string>()
  const ofWire = new Map<Id, string>()
  const pinsOf = new Map<string, PlacedLeg[]>()
  const nodesOf = new Map<string, Set<string>>()
  const taken = new Set<string>()
  const mark = (net: string, node: string) => {
    const set = nodesOf.get(net)
    if (set) set.add(node)
    else nodesOf.set(net, new Set([node]))
  }
  for (const l of legs) {
    taken.add(key(l.pos))
    if (!l.pin) continue
    const node = nodeAt(l.pos)
    const net = uf.find(node)
    ofPin.set(pinKey(l.component, l.pin), net)
    const list = pinsOf.get(net)
    if (list) list.push(l)
    else pinsOf.set(net, [l])
    mark(net, node)
  }
  for (const w of wires) {
    const ends = [w.points[0]!, w.points.at(-1)!]
    const net = uf.find(nodeAt(ends[0]!))
    ofWire.set(w.id, net)
    for (const e of ends) {
      taken.add(key(e))
      mark(net, nodeAt(e))
    }
  }
  const nets = { ofPin, ofWire, netAt: (p: Point) => uf.find(nodeAt(p)), pinsOf, nodesOf, taken }
  netCache.set(doc, nets)
  return nets
}
