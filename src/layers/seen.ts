import { pinsOf } from '../catalog/index.ts'
import { without } from '../core/commands.ts'
import { key } from '../core/geometry.ts'
import { WireIndex } from '../core/nets.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { contactsOf } from '../wiring/nets.ts'
import { isReal, layerOf, levelOf, type Levels } from './layers.ts'

/** What the layers let through, in both views. */
export interface Seen {
  /** The document without what is hidden. Its circuit is incomplete: only for drawing, clicking and selecting. */
  readonly doc: SchematicDoc
  /** Items of `doc` drawn faintly: parts, power symbols, wires, names, marks, breadboards. */
  readonly faint: ReadonlySet<Id>
  /** Level of the strongest thing at a point of the schematic: 0 hidden, 1 faint, 2 full. */
  readonly rankAt: (p: Point) => number
}

const RANK = { hidden: 0, faint: 1, full: 2 } as const

/**
 * Rank of each wire, from the parts found at both sides of it. A wire that leads to nothing visible is hidden with it, so
 * that a layer alone shows no loose wires. It is strong when it touches a strong part, or when it is on the way between two.
 */
function rankWires(ends: ReadonlyMap<Id, readonly string[]>, parts: ReadonlyMap<string, number>): Map<Id, number> {
  const wiresAt = new Map<string, Id[]>()
  for (const [id, nodes] of ends) for (const n of nodes) wiresAt.set(n, [...(wiresAt.get(n) ?? []), id])
  /** Best rank reached from one side without going through the wire, or -1 when there is no part there. */
  const reach = (from: string, through: Id): number => {
    let best = -1
    const nodes = new Set([from]), crossed = new Set([through])
    for (const node of nodes) { // grows while it is read
      best = Math.max(best, parts.get(node) ?? -1)
      if (best === 2) return 2
      for (const id of wiresAt.get(node) ?? []) {
        if (crossed.has(id)) continue
        crossed.add(id)
        for (const n of ends.get(id)!) nodes.add(n)
      }
    }
    return best
  }
  const ranks = new Map<Id, number>()
  for (const [id, nodes] of ends) {
    const sides = [...new Set(nodes)].map((n) => reach(n, id)).filter((r) => r >= 0).sort((a, b) => b - a)
    const touches = nodes.some((n) => parts.get(n) === 2)
    ranks.set(id, sides[1] === undefined ? sides[0] ?? 2 : sides[1] === 0 ? 0 : touches ? 2 : sides[1])
  }
  return ranks
}

const strongest = (map: Map<string, number>, at: string, rank: number) => map.set(at, Math.max(map.get(at) ?? 0, rank))

const cache = new WeakMap<SchematicDoc, { readonly levels: Levels; readonly ghost: Id | null; readonly seen: Seen }>()

/** `ghost` is the part that follows the pointer: always shown. */
export function seenOf(doc: SchematicDoc, levels: Levels, ghost: Id | null = null): Seen {
  const cached = cache.get(doc)
  if (cached && cached.levels === levels && cached.ghost === ghost) return cached.seen
  const seen = look(doc, levels, ghost)
  cache.set(doc, { levels, ghost, seen })
  return seen
}

function look(doc: SchematicDoc, levels: Levels, ghost: Id | null): Seen {
  const ranks = new Map<Id, number>()
  for (const c of Object.values(doc.components)) if (isReal(doc, c)) ranks.set(c.id, c.id === ghost ? 2 : RANK[levelOf(levels, layerOf(doc, c.id))])
  if ([...ranks.values()].every((r) => r === 2)) return { doc, faint: new Set(), rankAt: () => 2 }

  // The schematic. Wires join at their ends, and wherever a pin or another wire ends on them.
  const pins = new Map<string, number>()
  const anchors = new Map<string, Point>()
  for (const c of Object.values(doc.components)) {
    for (const p of pinsOf(doc, c)) {
      anchors.set(key(p.pos), p.pos)
      if (ranks.has(c.id)) strongest(pins, key(p.pos), ranks.get(c.id)!)
    }
  }
  const wires = Object.values(doc.wires)
  for (const w of wires) for (const p of [w.points[0]!, w.points.at(-1)!]) anchors.set(key(p), p)
  const index = new WireIndex(wires)
  const joins = new Map<Id, string[]>(wires.map((w) => [w.id, []]))
  for (const [k, p] of anchors) for (const id of index.at(p)) joins.get(id)!.push(k)
  for (const [id, rank] of rankWires(joins, pins)) ranks.set(id, rank)
  const rankAt = (p: Point): number => {
    const found = [...index.at(p)].map((id) => ranks.get(id)!)
    const pin = pins.get(key(p))
    return Math.max(...(pin === undefined ? found : [...found, pin]), found.length || pin !== undefined ? 0 : 2)
  }
  for (const c of Object.values(doc.components)) if (!ranks.has(c.id)) ranks.set(c.id, rankAt(pinsOf(doc, c)[0]!.pos))
  for (const l of Object.values(doc.labels)) ranks.set(l.id, rankAt(l.pos))
  for (const [id, p] of Object.entries(doc.noConnects)) ranks.set(id, rankAt(p))

  // The wiring view. A breadboard is shown as long as one of the parts plugged into it is.
  const { parts, boards, wires: jumpers } = doc.wiring
  const contacts = contactsOf(doc)
  const strips = new Map<string, number>()
  const plugged = new Map<string, number>()
  for (const [node, legs] of contacts.legsAtNode) {
    for (const l of legs) {
      const rank = ranks.get(l.component)!
      strongest(strips, node, rank)
      if (!node.startsWith('@')) strongest(plugged, node.slice(0, node.lastIndexOf('/')), rank)
    }
  }
  const spans = new Map<Id, string[]>(Object.values(jumpers).map((w) => [w.id, [w.points[0]!, w.points.at(-1)!].map(contacts.nodeAt)]))
  for (const [id, rank] of rankWires(spans, strips)) ranks.set(id, rank)
  for (const id of Object.keys(boards)) ranks.set(id, plugged.get(id) ?? 2)

  const hidden = (id: Id) => ranks.get(id) === 0
  const visible: SchematicDoc = {
    ...doc,
    components: without(doc.components, hidden), wires: without(doc.wires, hidden), labels: without(doc.labels, hidden), noConnects: without(doc.noConnects, hidden),
    wiring: { parts: without(parts, hidden), boards: without(boards, hidden), wires: without(jumpers, hidden) },
  }
  return { doc: visible, faint: new Set([...ranks].filter(([, r]) => r === 1).map(([id]) => id)), rankAt }
}
