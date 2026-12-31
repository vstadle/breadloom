import type { Id, SchematicDoc, WireGroup } from '../core/types.ts'
import type { Sheet } from '../wiring/sync.ts'
import { isReal } from '../catalog/index.ts'
import { boardOf, isStrip } from '../wiring/boards.ts'
import { chosenLayer, layerIds, layerOf, NO_LAYER } from './layers.ts'
import { drawnLinks, wiredLinks, type Links } from './seen.ts'

/** What the panel lists under a layer. */
export interface LayerContent {
  readonly parts: readonly Id[]
  /** Breadboards. Only the wiring view has some. */
  readonly boards: readonly Id[]
  readonly groups: readonly { readonly group: WireGroup; readonly wires: readonly Id[] }[]
  /** Wires without a group. */
  readonly wires: readonly Id[]
}

/** Layer of a wire that follows its parts: the first one met, starting from its ends. Parts without a layer count last. */
function followed(doc: SchematicDoc, { nodesOf, partsAt }: Links, wiresAt: ReadonlyMap<string, readonly Id[]>, wire: Id): string {
  let nodes = new Set(nodesOf.get(wire))
  const known = new Set(nodes), order = layerIds(doc)
  for (;;) {
    const layers = new Set([...nodes].flatMap((n) => partsAt.get(n) ?? []).map((id) => layerOf(doc, id)))
    if (layers.size) return order.find((l) => layers.has(l))!
    const next = new Set([...nodes].flatMap((n) => wiresAt.get(n) ?? []).flatMap((id) => nodesOf.get(id)!).filter((n) => !known.has(n)))
    if (!next.size) return NO_LAYER
    for (const n of next) known.add(n)
    nodes = next
  }
}

const cache = new WeakMap<SchematicDoc, Partial<Record<Sheet, ReadonlyMap<string, LayerContent>>>>()

/** Parts, breadboards, groups and wires of every layer, NO_LAYER included, for the view on screen. */
export function contentsOf(doc: SchematicDoc, sheet: Sheet): ReadonlyMap<string, LayerContent> {
  const known = cache.get(doc) ?? {}
  const found = known[sheet] ?? list(doc, sheet)
  cache.set(doc, { ...known, [sheet]: found })
  return found
}

function list(doc: SchematicDoc, sheet: Sheet): ReadonlyMap<string, LayerContent> {
  const links = sheet === 'wiring' ? wiredLinks(doc) : drawnLinks(doc)
  const wiresAt = new Map<string, Id[]>()
  for (const [id, nodes] of links.nodesOf) for (const n of nodes) wiresAt.set(n, [...(wiresAt.get(n) ?? []), id])
  const out = new Map(layerIds(doc).map((id) => [id, { parts: [] as Id[], boards: [] as Id[], groups: [] as { group: WireGroup; wires: Id[] }[], wires: [] as Id[] }]))
  for (const c of Object.values(doc.components)) if (isReal(doc, c)) out.get(layerOf(doc, c.id))!.parts.push(c.id)
  if (sheet === 'wiring') {
    // One that follows its parts is listed with them when they agree. It usually carries the whole circuit: no layer.
    const held = new Map<Id, Set<string>>()
    for (const [node, ids] of links.partsAt) {
      if (!isStrip(node)) continue
      const board = boardOf(node)
      held.set(board, new Set([...(held.get(board) ?? []), ...ids.map((id) => layerOf(doc, id))]))
    }
    for (const b of Object.values(doc.wiring.boards)) {
      const layers = [...(held.get(b.id) ?? [])]
      out.get(chosenLayer(doc, b) ?? (layers.length === 1 ? layers[0]! : NO_LAYER))!.boards.push(b.id)
    }
  }
  const grouped = new Map<Id, Id[]>()
  for (const w of Object.values(sheet === 'wiring' ? doc.wiring.wires : doc.wires)) {
    if (w.group !== undefined && doc.groups.some((g) => g.id === w.group)) grouped.set(w.group, [...(grouped.get(w.group) ?? []), w.id])
    else out.get(chosenLayer(doc, w) ?? followed(doc, links, wiresAt, w.id))!.wires.push(w.id)
  }
  for (const group of doc.groups) {
    const wires = grouped.get(group.id)
    if (!wires) continue // it belongs to the other view
    const first = (sheet === 'wiring' ? doc.wiring.wires : doc.wires)[wires[0]!]!
    let home = chosenLayer(doc, first)
    if (home === undefined) {
      // Where most of its wires go.
      const votes = new Map<string, number>()
      for (const id of wires) {
        const layer = followed(doc, links, wiresAt, id)
        votes.set(layer, (votes.get(layer) ?? 0) + 1)
      }
      home = [...votes].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
    }
    out.get(home)!.groups.push({ group, wires })
  }
  return out
}
