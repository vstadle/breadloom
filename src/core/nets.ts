import { defOf, netNameOf, pinsOf } from '../catalog/index.ts'
import { key } from './geometry.ts'
import type { Id, PinDef, Point, SchematicDoc, SymbolDef, Wire } from './types.ts'
import { endsOf } from './wires.ts'

export interface NetPin {
  readonly component: Id
  readonly pin: PinDef
  readonly pos: Point
}

export interface Net {
  readonly index: number
  /** Given by a power symbol or a label, otherwise generated. */
  readonly name: string
  readonly named: boolean
  /** Every name found on the net. Two different supplies here mean a short circuit. */
  readonly names: readonly string[]
  readonly pins: readonly NetPin[]
  readonly wires: readonly Id[]
}

export interface Netlist {
  readonly nets: readonly Net[]
  readonly ofWire: ReadonlyMap<Id, number>
  /** Key: pinKey(component id, pin id). */
  readonly ofPin: ReadonlyMap<string, number>
  /** Net at a point that carries a pin, a label or a wire end. Key: "x,y". */
  readonly ofPoint: ReadonlyMap<string, number>
  readonly junctions: readonly Point[]
  /** Wire ends and pins connected to nothing. */
  readonly openWireEnds: readonly Point[]
}

export const pinKey = (component: Id, pin: string): string => `${component}/${pin}`

export class UnionFind {
  private parent = new Map<string, string>()
  find(a: string): string {
    let root = a
    for (let p = this.parent.get(root); p !== undefined && p !== root; p = this.parent.get(root)) root = p
    if (!this.parent.has(a)) this.parent.set(a, a)
    for (let n = a; n !== root;) {
      const next = this.parent.get(n)!
      this.parent.set(n, root)
      n = next
    }
    return root
  }
  union(a: string, b: string): void {
    const ra = this.find(a), rb = this.find(b)
    if (ra !== rb) this.parent.set(rb, ra)
  }
}

const tiesCache = new WeakMap<SymbolDef, readonly (readonly string[])[]>()

/** Groups of pins joined inside a part: all the GND pins of a Raspberry Pi are one and the same. */
export function tiedPins(def: SymbolDef): readonly (readonly string[])[] {
  let ties = tiesCache.get(def)
  if (!ties) {
    const byName = new Map<string, string[]>()
    for (const p of def.pins) {
      if (p.type !== 'ground' && p.type !== 'power_out' && p.type !== 'power_in') continue
      byName.set(p.name, [...(byName.get(p.name) ?? []), p.id])
    }
    // Two groups that share a pin are one: the grounds of a board are often given both by name and as a track.
    const groups: Set<string>[] = []
    for (const ids of [...byName.values(), ...(def.ties ?? [])]) {
      const touching = groups.filter((g) => ids.some((id) => g.has(id)))
      const merged = new Set([...touching.flatMap((g) => [...g]), ...ids])
      for (const g of touching) groups.splice(groups.indexOf(g), 1)
      groups.push(merged)
    }
    ties = groups.filter((g) => g.size > 1).map((g) => [...g])
    tiesCache.set(def, ties)
  }
  return ties
}

/** Finds the wires passing through a point without scanning them all. */
export class WireIndex {
  private rows = new Map<number, { from: number; to: number; id: Id }[]>()
  private columns = new Map<number, { from: number; to: number; id: Id }[]>()

  constructor(wires: Iterable<Wire>) {
    for (const w of wires) {
      for (let i = 1; i < w.points.length; i++) {
        const a = w.points[i - 1]!, b = w.points[i]!
        const horizontal = a.y === b.y
        const lines = horizontal ? this.rows : this.columns
        const at = horizontal ? a.y : a.x
        const entry = horizontal
          ? { from: Math.min(a.x, b.x), to: Math.max(a.x, b.x), id: w.id }
          : { from: Math.min(a.y, b.y), to: Math.max(a.y, b.y), id: w.id }
        const list = lines.get(at)
        if (list) list.push(entry)
        else lines.set(at, [entry])
      }
    }
  }

  at(p: Point): Set<Id> {
    const found = new Set<Id>()
    for (const s of this.rows.get(p.y) ?? []) if (p.x >= s.from && p.x <= s.to) found.add(s.id)
    for (const s of this.columns.get(p.x) ?? []) if (p.y >= s.from && p.y <= s.to) found.add(s.id)
    return found
  }
}

/**
 * The only definition of "connected" in the application. Two things are connected when a pin, a wire end or a label
 * sits on a pin or a wire, or when two nets carry the same name. Wires that merely cross are not connected.
 */
export function computeNets(doc: SchematicDoc): Netlist {
  let nets = cache.get(doc)
  if (!nets) cache.set(doc, (nets = compute(doc)))
  return nets
}

const cache = new WeakMap<SchematicDoc, Netlist>()

/** Same, but names connect nothing: only what is joined on the sheet itself. Tells where on a large net a mistake is. */
export const drawnNets = (doc: SchematicDoc): Netlist => compute(doc, false)

/** Same, for a program that doesn't know which pins are joined inside a part. */
export const untiedNets = (doc: SchematicDoc): Netlist => compute(doc, true, false)

function compute(doc: SchematicDoc, byName = true, byPart = true): Netlist {
  const uf = new UnionFind()
  const wires = Object.values(doc.wires)
  const index = new WireIndex(wires)
  const wireNode = (id: Id) => `w:${id}`
  const pointNode = (p: Point) => `p:${key(p)}`
  const nameNode = (name: string) => `n:${name}`

  const pins: NetPin[] = []
  const anchors = new Map<string, Point>()
  const pinCount = new Map<string, number>()
  for (const c of Object.values(doc.components)) {
    const def = defOf(doc, c.kind)
    for (const p of pinsOf(doc, c)) {
      pins.push({ component: c.id, pin: p.def, pos: p.pos })
      anchors.set(key(p.pos), p.pos)
      pinCount.set(key(p.pos), (pinCount.get(key(p.pos)) ?? 0) + 1)
      const name = netNameOf(doc, c)
      if (name && byName) uf.union(nameNode(name), pointNode(p.pos))
    }
    for (const tie of byPart ? tiedPins(def) : []) {
      const at = tie.map((id) => pinsOf(doc, c).find((p) => p.def.id === id)!.pos)
      for (const pos of at.slice(1)) uf.union(pointNode(at[0]!), pointNode(pos))
    }
  }
  const endCount = new Map<string, number>()
  for (const w of wires) {
    for (const end of endsOf(w)) {
      anchors.set(key(end), end)
      endCount.set(key(end), (endCount.get(key(end)) ?? 0) + 1)
    }
  }
  const labelled = new Set<string>()
  for (const l of Object.values(doc.labels)) {
    anchors.set(key(l.pos), l.pos)
    labelled.add(key(l.pos))
    if (byName) uf.union(nameNode(l.name), pointNode(l.pos))
  }

  const junctions: Point[] = []
  const openWireEnds: Point[] = []
  for (const [k, p] of anchors) {
    const through = index.at(p)
    for (const id of through) uf.union(pointNode(p), wireNode(id))
    const ends = endCount.get(k) ?? 0
    // A wire that ends here counts for one branch, a wire that passes through counts for two.
    let passing = 0
    for (const id of through) {
      if (endsOf(doc.wires[id]!).every((p) => key(p) !== k)) passing++
    }
    const pinsHere = pinCount.get(k) ?? 0
    const branches = ends + 2 * passing + pinsHere
    if (branches >= 3) junctions.push(p)
    else if (ends === 1 && branches === 1 && !labelled.has(k)) openWireEnds.push(p)
  }

  // Number the nets in a stable order: by first pin, then by first wire.
  const indexOfRoot = new Map<string, number>()
  const draft: { names: Set<string>; pins: NetPin[]; wires: Id[] }[] = []
  const netAt = (node: string): number => {
    const root = uf.find(node)
    let i = indexOfRoot.get(root)
    if (i === undefined) {
      i = draft.length
      indexOfRoot.set(root, i)
      draft.push({ names: new Set(), pins: [], wires: [] })
    }
    return i
  }
  const ofPin = new Map<string, number>()
  const ofWire = new Map<Id, number>()
  const ofPoint = new Map<string, number>()
  for (const p of pins) {
    const n = netAt(pointNode(p.pos))
    draft[n]!.pins.push(p)
    ofPin.set(pinKey(p.component, p.pin.id), n)
    const name = netNameOf(doc, doc.components[p.component]!)
    if (name) draft[n]!.names.add(name)
  }
  for (const w of wires) {
    const n = netAt(wireNode(w.id))
    draft[n]!.wires.push(w.id)
    ofWire.set(w.id, n)
  }
  for (const l of Object.values(doc.labels)) draft[netAt(pointNode(l.pos))]!.names.add(l.name)
  for (const [k, p] of anchors) ofPoint.set(k, netAt(pointNode(p)))

  let generated = 0
  const nets = draft.map((d, i): Net => {
    const names = [...d.names]
    return { index: i, name: names[0] ?? `N${++generated}`, named: names.length > 0, names, pins: d.pins, wires: d.wires }
  })
  return { nets, ofWire, ofPin, ofPoint, junctions, openWireEnds }
}

/** Given the net of each pin in two circuits, tells whether the same pins are together in both, whatever the nets are called. */
export function sameGroups<A extends string | number, B extends string | number>(pins: Iterable<readonly [A, B]>): boolean {
  const forward = new Map<A, B>(), backward = new Map<B, A>()
  for (const [a, b] of pins) {
    if ((forward.get(a) ?? b) !== b || (backward.get(b) ?? a) !== a) return false
    forward.set(a, b)
    backward.set(b, a)
  }
  return true
}

/** True when the same pins are connected together in both documents. Pins present in only one of them are ignored. */
export function sameNets(a: SchematicDoc, b: SchematicDoc): boolean {
  const inB = computeNets(b).ofPin
  return sameGroups([...computeNets(a).ofPin].filter(([pin]) => inB.has(pin)).map(([pin, net]) => [net, inB.get(pin)!]))
}
