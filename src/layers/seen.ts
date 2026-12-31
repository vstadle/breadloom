import { isReal, pinsOf } from '../catalog/index.ts'
import { without } from '../core/doc.ts'
import { key } from '../core/geometry.ts'
import { WireIndex } from '../core/nets.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { contactsOf } from '../wiring/nets.ts'
import { boardOf, isStrip } from '../wiring/boards.ts'
import { endsOf } from '../core/wires.ts'
import { chosenLayer, layerOf, levelOf, type Levels } from './layers.ts'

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

/** What the wires of a view join. A node is a pin, a wire end or a strip of a breadboard. */
export interface Links {
  readonly nodesOf: ReadonlyMap<Id, readonly string[]>
  /** Real parts with a pin at a node. */
  readonly partsAt: ReadonlyMap<string, readonly Id[]>
}

const push = <T>(map: Map<string, T[]>, at: string, item: T) => {
  const list = map.get(at)
  if (list) list.push(item)
  else map.set(at, [item])
}

/** The schematic. Wires join at their ends, and wherever a pin or another wire ends on them. */
export function drawnLinks(doc: SchematicDoc): Links & { readonly index: WireIndex } {
  const partsAt = new Map<string, Id[]>()
  const anchors = new Map<string, Point>()
  for (const c of Object.values(doc.components)) {
    for (const p of pinsOf(doc, c)) {
      anchors.set(key(p.pos), p.pos)
      if (isReal(doc, c)) push(partsAt, key(p.pos), c.id)
    }
  }
  const wires = Object.values(doc.wires)
  for (const w of wires) for (const p of endsOf(w)) anchors.set(key(p), p)
  const index = new WireIndex(wires)
  const nodesOf = new Map<Id, string[]>(wires.map((w) => [w.id, []]))
  for (const [k, p] of anchors) for (const id of index.at(p)) nodesOf.get(id)!.push(k)
  return { nodesOf, partsAt, index }
}

export function wiredLinks(doc: SchematicDoc): Links {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  return {
    nodesOf: new Map(Object.values(doc.wiring.wires).map((w) => [w.id, endsOf(w).map(nodeAt)])),
    partsAt: new Map([...legsAtNode].map(([node, legs]) => [node, legs.map((l) => l.component)])),
  }
}

/**
 * Rank of each wire, from the parts found at both sides of it. A wire that leads to nothing visible is hidden with it, so
 * that a layer alone shows no loose wires. It is strong when it touches a strong part, or when it is on the way between two.
 * `ranks` gives the rank of the parts, and of the wires that have a layer of their own: these don't follow anything.
 */
function rankWires({ nodesOf: ends, partsAt }: Links, ranks: Map<Id, number>): void {
  const parts = new Map([...partsAt].map(([node, ids]) => [node, Math.max(...ids.map((id) => ranks.get(id)!))]))
  const chosen = new Set([...ends.keys()].filter((id) => ranks.has(id)))
  const wiresAt = new Map<string, Id[]>()
  for (const [id, nodes] of ends) if (ranks.get(id) !== 0) for (const n of nodes) push(wiresAt, n, id)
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
  for (const [id, nodes] of ends) {
    if (chosen.has(id)) continue
    const sides = [...new Set(nodes)].map((n) => reach(n, id)).filter((r) => r >= 0).sort((a, b) => b - a)
    const touches = nodes.some((n) => parts.get(n) === 2)
    ranks.set(id, sides[1] === undefined ? sides[0] ?? 2 : sides[1] === 0 ? 0 : touches ? 2 : sides[1])
  }
}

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
  const { parts, boards, wires: jumpers } = doc.wiring
  for (const f of [...Object.values(doc.wires), ...Object.values(jumpers), ...Object.values(boards)]) {
    const layer = chosenLayer(doc, f)
    if (layer !== undefined) ranks.set(f.id, RANK[levelOf(levels, layer)])
  }
  if ([...ranks.values()].every((r) => r === 2)) return { doc, faint: new Set(), rankAt: () => 2 }

  const drawn = drawnLinks(doc)
  rankWires(drawn, ranks)
  const rankAt = (p: Point): number => {
    const found = [...drawn.index.at(p), ...(drawn.partsAt.get(key(p)) ?? [])].map((id) => ranks.get(id)!)
    return found.length ? Math.max(...found) : 2
  }
  for (const c of Object.values(doc.components)) if (!ranks.has(c.id)) ranks.set(c.id, rankAt(pinsOf(doc, c)[0]!.pos))
  for (const l of Object.values(doc.labels)) ranks.set(l.id, rankAt(l.pos))
  for (const [id, p] of Object.entries(doc.noConnects)) ranks.set(id, rankAt(p))

  const wired = wiredLinks(doc)
  rankWires(wired, ranks)
  // Unless it has a layer of its own, a breadboard is shown as long as one of the parts plugged into it is.
  const plugged = new Map<string, number>()
  for (const [node, ids] of wired.partsAt) {
    if (!isStrip(node)) continue
    const board = boardOf(node)
    plugged.set(board, Math.max(plugged.get(board) ?? 0, ...ids.map((id) => ranks.get(id)!)))
  }
  for (const id of Object.keys(boards)) if (!ranks.has(id)) ranks.set(id, plugged.get(id) ?? 2)

  const hidden = (id: Id) => ranks.get(id) === 0
  const visible: SchematicDoc = {
    ...doc,
    components: without(doc.components, hidden), wires: without(doc.wires, hidden), labels: without(doc.labels, hidden), noConnects: without(doc.noConnects, hidden),
    wiring: { parts: without(parts, hidden), boards: without(boards, hidden), wires: without(jumpers, hidden) },
  }
  return { doc: visible, faint: new Set([...ranks].filter(([, r]) => r === 1).map(([id]) => id)), rankAt }
}
