import { cleanText } from '../core/text.ts'
import type { Id, Jumper, SchematicDoc, Wire, WireGroup } from '../core/types.ts'
import { newId } from '../core/wires.ts'

/**
 * Groups of wires: a bundle that is selected with one click, moved as one and put in a layer as one. A group holds wires of
 * a single view, since each view has its own. It changes nothing to the circuit.
 */

export const wireOf = (doc: SchematicDoc, id: Id): Wire | undefined => doc.wires[id] ?? doc.wiring.wires[id]
export const allWires = (doc: SchematicDoc): Wire[] => [...Object.values(doc.wires), ...Object.values(doc.wiring.wires)]

/** Changes some wires, in both views. The document and its parts stay the same objects when nothing changes. */
export function changeWires(doc: SchematicDoc, change: <W extends Wire>(w: W) => W): SchematicDoc {
  const all = <W extends Wire>(wires: Readonly<Record<Id, W>>): Readonly<Record<Id, W>> => {
    const changed = Object.values(wires).map(change)
    return changed.every((w) => w === wires[w.id]) ? wires : Object.fromEntries(changed.map((w) => [w.id, w]))
  }
  const wires = all(doc.wires), jumpers = all<Jumper>(doc.wiring.wires)
  if (wires === doc.wires && jumpers === doc.wiring.wires) return doc
  return { ...doc, wires, wiring: jumpers === doc.wiring.wires ? doc.wiring : { ...doc.wiring, wires: jumpers } }
}

export const groupOf = (doc: SchematicDoc, w: Wire): WireGroup | undefined => (w.group === undefined ? undefined : doc.groups.find((g) => g.id === w.group))
export const membersOf = (doc: SchematicDoc, group: Id): Id[] => allWires(doc).filter((w) => w.group === group).map((w) => w.id)

/** Adds to a selection the wires grouped with those it holds. */
export function withGroups(doc: SchematicDoc, ids: Iterable<Id>): Set<Id> {
  const all = new Set(ids)
  const groups = new Set([...all].flatMap((id) => wireOf(doc, id)?.group ?? []))
  if (groups.size) for (const w of allWires(doc)) if (w.group !== undefined && groups.has(w.group)) all.add(w.id)
  return all
}

const NAME = 'Groupe'
/** Groups the wires among `ids`. They leave the groups they were in. Null with fewer than two wires. */
export function groupWires(doc: SchematicDoc, ids: Iterable<Id>, name = ''): { doc: SchematicDoc; id: Id } | null {
  const chosen = new Set([...ids].filter((id) => wireOf(doc, id)))
  if (chosen.size < 2) return null
  // The group keeps the layer chosen for its wires when they agree on one.
  const layers = new Set([...chosen].map((id) => { const w = wireOf(doc, id)!; return w.group === undefined ? w.layer : groupOf(doc, w)?.layer }))
  const [layer] = layers
  let n = doc.groups.length + 1
  while (doc.groups.some((g) => g.name === `${NAME} ${n}`)) n++
  const group: WireGroup = { id: newId('g'), name: cleanText(name).trim().slice(0, 60) || `${NAME} ${n}`, ...(layers.size === 1 && layer !== undefined && { layer }) }
  return { doc: addToGroup({ ...doc, groups: [...doc.groups, group] }, chosen, group.id), id: group.id }
}

export function addToGroup(doc: SchematicDoc, ids: Iterable<Id>, group: Id): SchematicDoc {
  if (!doc.groups.some((g) => g.id === group)) return doc
  const chosen = new Set(ids)
  return dropEmptyGroups(changeWires(doc, (w) => {
    if (!chosen.has(w.id) || w.group === group) return w
    const { layer: _, ...rest } = w
    return { ...rest, group } as typeof w
  }))
}

/** Takes wires out of their group. They keep its layer. */
export function leaveGroup(doc: SchematicDoc, ids: Iterable<Id>): SchematicDoc {
  const chosen = new Set(ids)
  return dropEmptyGroups(changeWires(doc, (w) => {
    if (!chosen.has(w.id) || w.group === undefined) return w
    const layer = groupOf(doc, w)?.layer
    const { group: _, layer: __, ...rest } = w
    return { ...rest, ...(layer !== undefined && { layer }) } as typeof w
  }))
}
export const ungroup = (doc: SchematicDoc, group: Id): SchematicDoc => leaveGroup(doc, membersOf(doc, group))

export function renameGroup(doc: SchematicDoc, id: Id, name: string): SchematicDoc {
  const clean = cleanText(name).trim().slice(0, 60)
  const group = doc.groups.find((g) => g.id === id)
  return !clean || !group || group.name === clean ? doc : { ...doc, groups: doc.groups.map((g) => (g === group ? { ...g, name: clean } : g)) }
}

/** A group ends with its last wire. */
export function dropEmptyGroups(doc: SchematicDoc): SchematicDoc {
  if (!doc.groups.length) return doc
  const used = new Set(allWires(doc).map((w) => w.group))
  return doc.groups.every((g) => used.has(g.id)) ? doc : { ...doc, groups: doc.groups.filter((g) => used.has(g.id)) }
}
