import { defOf } from '../catalog/index.ts'
import { cleanText } from '../core/text.ts'
import type { Breadboard, Component, Id, SchematicDoc, Wire } from '../core/types.ts'
import { newId } from '../core/wires.ts'
import { allWires, changeWires, groupOf, membersOf, wireOf } from './groups.ts'

/**
 * Layers split a circuit into parts to look at one by one: the soil sensor and its converter, the LED… A part belongs to
 * one layer at most. A wire follows the parts it joins and a breadboard those it holds, unless a layer was chosen for them.
 * Names and power symbols always follow (see seen.ts).
 * Layers change nothing to the circuit: nets, alerts, simulation and KiCad export ignore them.
 */
export type Level = 'full' | 'faint' | 'hidden'

/** How each layer is shown, by layer id. A layer that isn't there is fully shown. Belongs to the screen, not to the document. */
export type Levels = ReadonlyMap<string, Level>
export const ALL_SHOWN: Levels = new Map()
export const levelOf = (levels: Levels, layer: string): Level => levels.get(layer) ?? 'full'

/** Stands for the parts that belong to no layer, wherever a layer id is expected. */
export const NO_LAYER = ''

/** Power symbols only exist on the schematic: they name a net, they aren't parts to buy. */
export const isReal = (doc: SchematicDoc, c: Component): boolean => !defOf(doc, c.kind).netName

const exists = (doc: SchematicDoc, layer: string): boolean => layer === NO_LAYER || doc.layers.some((l) => l.id === layer)

/** Layer chosen for a wire, for its group or for a breadboard. Undefined when it follows the parts it joins or holds. */
export function chosenLayer(doc: SchematicDoc, item: Wire | Breadboard): string | undefined {
  const layer = 'group' in item && item.group !== undefined ? groupOf(doc, item)?.layer : item.layer
  return layer !== undefined && exists(doc, layer) ? layer : undefined
}

/** What has a layer only when one was chosen for it: a wire or a breadboard. */
export const followerOf = (doc: SchematicDoc, id: Id): Wire | Breadboard | undefined => wireOf(doc, id) ?? doc.wiring.boards[id]

/** Layer of a part, or the one chosen for a wire or a breadboard. */
export function layerOf(doc: SchematicDoc, id: Id): string {
  const follower = followerOf(doc, id)
  const layer = follower ? chosenLayer(doc, follower) : doc.components[id]?.layer
  return layer && exists(doc, layer) ? layer : NO_LAYER
}

/** Every layer that has a row in the panel, the parts without a layer last. */
export const layerIds = (doc: SchematicDoc): string[] => [...doc.layers.map((l) => l.id), NO_LAYER]

/** Real parts of a layer. */
export const partsOf = (doc: SchematicDoc, layer: string): Id[] =>
  Object.values(doc.components).filter((c) => isReal(doc, c) && layerOf(doc, c.id) === layer).map((c) => c.id)

/**
 * Moves parts, breadboards, wires and groups of wires to a layer. Null lets the wires and the breadboards follow their
 * parts again. A wire that goes without the rest of its group leaves it.
 */
export function moveToLayer(doc: SchematicDoc, ids: Iterable<Id>, layer: string | null): SchematicDoc {
  const chosen = new Set(ids)
  const place = <T extends { readonly layer?: string }>(item: T): T => {
    if (item.layer === (layer ?? undefined)) return item
    const { layer: _, ...rest } = item
    return (layer === null ? rest : { ...rest, layer }) as T
  }
  const whole = new Set(doc.groups.filter((g) => chosen.has(g.id) || membersOf(doc, g.id).every((id) => chosen.has(id))).map((g) => g.id))
  const groups = doc.groups.map((g) => (whole.has(g.id) ? place(g) : g))
  let next = groups.some((g, i) => g !== doc.groups[i]) ? { ...doc, groups } : doc
  next = changeWires(next, (w) => {
    if (!chosen.has(w.id) || (w.group !== undefined && whole.has(w.group))) return w
    const { group: _, ...alone } = w
    return place(w.group === undefined ? w : alone as typeof w)
  })
  const boards = Object.values(next.wiring.boards).map((b) => (chosen.has(b.id) ? place(b) : b))
  if (boards.some((b) => b !== doc.wiring.boards[b.id])) next = { ...next, wiring: { ...next.wiring, boards: Object.fromEntries(boards.map((b) => [b.id, b])) } }
  if (layer === null) return next
  const moved: Record<Id, Component> = {}
  for (const id of chosen) {
    const c = doc.components[id]
    if (!c || !isReal(doc, c) || layerOf(doc, id) === layer) continue
    const { layer: _, ...rest } = c
    moved[id] = layer === NO_LAYER ? rest : { ...rest, layer }
  }
  return Object.keys(moved).length ? { ...next, components: { ...next.components, ...moved } } : next
}

/** What a selection sends to a layer: its parts, and the rest follows. Its wires and breadboards only when it holds no part. */
export function movable(doc: SchematicDoc, ids: Iterable<Id>): Id[] {
  const all = [...ids]
  const parts = all.filter((id) => doc.components[id] && isReal(doc, doc.components[id]))
  return parts.length ? parts : all.filter((id) => followerOf(doc, id))
}

export const MAX_LAYER_NAME = 60
export const cleanName = (name: string): string => cleanText(name).trim().slice(0, MAX_LAYER_NAME)

/** Adds a layer, with some parts in it already. */
export function addLayer(doc: SchematicDoc, ids: Iterable<Id> = [], name = ''): { doc: SchematicDoc; id: Id } {
  let n = doc.layers.length + 1
  while (doc.layers.some((l) => l.name === `Calque ${n}`)) n++
  const id = newId('k')
  return { doc: moveToLayer({ ...doc, layers: [...doc.layers, { id, name: cleanName(name) || `Calque ${n}` }] }, ids, id), id }
}

export function renameLayer(doc: SchematicDoc, id: Id, name: string): SchematicDoc {
  const clean = cleanName(name)
  const layer = doc.layers.find((l) => l.id === id)
  return !clean || !layer || layer.name === clean ? doc : { ...doc, layers: doc.layers.map((l) => (l === layer ? { ...l, name: clean } : l)) }
}

/** Removes a layer. Its parts stay in the circuit, without a layer. Its wires and breadboards follow their parts again. */
export function removeLayer(doc: SchematicDoc, id: Id): SchematicDoc {
  const followers = [...allWires(doc).filter((w) => w.group === undefined), ...Object.values(doc.wiring.boards)].filter((f) => f.layer === id).map((f) => f.id)
  const freed = moveToLayer(moveToLayer(doc, partsOf(doc, id), NO_LAYER), [...followers, ...doc.groups.filter((g) => g.layer === id).map((g) => g.id)], null)
  return { ...freed, layers: freed.layers.filter((l) => l.id !== id) }
}

/** Puts in a layer the parts that a change has just added, unless they already have one, like copies. */
export function joinLayer(before: SchematicDoc, doc: SchematicDoc, layer: string): SchematicDoc {
  if (before.components === doc.components || layer === NO_LAYER) return doc
  return moveToLayer(doc, Object.keys(doc.components).filter((id) => !before.components[id] && layerOf(doc, id) === NO_LAYER), layer)
}

/** One layer in front, all the others at the same level. */
export const around = (doc: SchematicDoc, layer: string, others: Level): Levels =>
  others === 'full' ? ALL_SHOWN : new Map(layerIds(doc).filter((id) => id !== layer).map((id) => [id, others]))

/** The level shared by all the layers but this one, when it is itself fully shown. Null when there is no such pattern. */
export function othersLevel(doc: SchematicDoc, layer: string, levels: Levels): Level | null {
  if (levelOf(levels, layer) !== 'full') return null
  const found = new Set(layerIds(doc).filter((id) => id !== layer && (id !== NO_LAYER || partsOf(doc, id).length > 0 || [...allWires(doc), ...Object.values(doc.wiring.boards)].some((f) => chosenLayer(doc, f) === id))).map((id) => levelOf(levels, id)))
  return found.size > 1 ? null : [...found][0] ?? 'full'
}

/** What a click on the eye does: hide, then bring back faint, then in full. */
export const NEXT_LEVEL: Readonly<Record<Level, Level>> = { full: 'hidden', hidden: 'faint', faint: 'full' }
