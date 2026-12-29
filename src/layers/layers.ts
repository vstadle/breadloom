import { defOf } from '../catalog/index.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { newId } from '../core/wires.ts'

/**
 * Layers split a circuit into parts to look at one by one: the soil sensor and its converter, the LED… A part belongs to
 * one layer at most. Wires, names and power symbols belong to none: they follow the parts they join (see seen.ts).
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

export function layerOf(doc: SchematicDoc, id: Id): string {
  const layer = doc.components[id]?.layer
  return layer && doc.layers.some((l) => l.id === layer) ? layer : NO_LAYER
}

/** Every layer that has a row in the panel, the parts without a layer last. */
export const layerIds = (doc: SchematicDoc): string[] => [...doc.layers.map((l) => l.id), NO_LAYER]

/** Real parts of a layer. */
export const partsOf = (doc: SchematicDoc, layer: string): Id[] =>
  Object.values(doc.components).filter((c) => isReal(doc, c) && layerOf(doc, c.id) === layer).map((c) => c.id)

/** Moves the real parts among `ids` to a layer. */
export function moveToLayer(doc: SchematicDoc, ids: Iterable<Id>, layer: string): SchematicDoc {
  const moved: Record<Id, Component> = {}
  for (const id of ids) {
    const c = doc.components[id]
    if (!c || !isReal(doc, c) || layerOf(doc, id) === layer) continue
    const { layer: _, ...rest } = c
    moved[id] = layer === NO_LAYER ? rest : { ...rest, layer }
  }
  return Object.keys(moved).length ? { ...doc, components: { ...doc.components, ...moved } } : doc
}

export const MAX_LAYER_NAME = 60
const cleanName = (name: string): string => name.trim().slice(0, MAX_LAYER_NAME)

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

/** Removes a layer. Its parts stay in the circuit, without a layer. */
export function removeLayer(doc: SchematicDoc, id: Id): SchematicDoc {
  const freed = moveToLayer(doc, partsOf(doc, id), NO_LAYER)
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
  const found = new Set(layerIds(doc).filter((id) => id !== layer && (id !== NO_LAYER || partsOf(doc, id).length)).map((id) => levelOf(levels, id)))
  return found.size > 1 ? null : [...found][0] ?? 'full'
}

/** What a click on the eye does: hide, then bring back faint, then in full. */
export const NEXT_LEVEL: Readonly<Record<Level, Level>> = { full: 'hidden', hidden: 'faint', faint: 'full' }
