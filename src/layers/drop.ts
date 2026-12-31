import type { Id, SchematicDoc } from '../core/types.ts'
import type { Sheet } from '../wiring/sync.ts'
import { contentsOf } from './contents.ts'
import { addToGroup, wireOf } from './groups.ts'
import { followerOf, movable, moveToLayer } from './layers.ts'

/** Rows of the panel that are taken to another layer, or to a group of wires: what goes, where it can land, and what it changes. */

/** Place where the dragged rows would land. A group is only a place for wires. */
export interface Landing {
  readonly layer: string
  readonly group: Id | null
}

/** What goes with a row that is taken hold of: the whole selection when the row belongs to it. */
export function takenWith(doc: SchematicDoc, selection: ReadonlySet<Id>, ids: readonly Id[]): readonly Id[] {
  const held = ids.length > 0 && ids.every((id) => selection.has(id))
  // Wires and breadboards follow the parts by themselves, unless one of them is what was taken hold of.
  return !held ? ids : followerOf(doc, ids[0]!) ? [...selection].filter((id) => doc.components[id] || followerOf(doc, id)) : movable(doc, selection)
}

/** Where these items land when they are over a layer, and maybe over one of its groups. */
export const landingOn = (doc: SchematicDoc, ids: readonly Id[], layer: string, group: Id | undefined): Landing =>
  ({ layer, group: group !== undefined && ids.some((id) => wireOf(doc, id)) ? group : null })

/** The document once these items have landed, or null when they are there already. */
export function landed(doc: SchematicDoc, sheet: Sheet, ids: readonly Id[], { layer, group }: Landing): SchematicDoc | null {
  const content = contentsOf(doc, sheet).get(layer)
  if (!content) return null
  const parts = ids.filter((id) => (doc.components[id] && !content.parts.includes(id)) || (doc.wiring.boards[id] && !content.boards.includes(id)))
  const wires = ids.filter((id) => wireOf(doc, id))
  let next: SchematicDoc
  if (group !== null) next = addToGroup(moveToLayer(doc, parts, layer), wires, group)
  else {
    // A wire that is listed here because it follows its parts goes on following them.
    const here = new Set([...content.wires, ...content.groups.filter((g) => g.wires.every((id) => ids.includes(id))).flatMap((g) => g.wires)])
    next = moveToLayer(doc, [...parts, ...wires.filter((id) => !here.has(id))], layer)
  }
  return next === doc ? null : next
}
