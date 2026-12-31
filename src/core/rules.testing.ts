import { expect } from 'vitest'
import { CATALOG } from '../catalog/index.ts'
import { parseDoc } from '../store/schema.ts'
import { simplify } from './geometry.ts'
import type { Id, SchematicDoc, Wire } from './types.ts'
import { normalizeWires } from './wires.ts'

/** For the unit tests only: what holds in every document, and the kinds of parts to try it with. */

/** Kinds of the parts that exist in both views. */
export const KINDS: readonly string[] = [...new Set(CATALOG.flatMap((g) => g.items).filter((i) => !i.only).map((i) => i.kind))]
/** Kinds that can be put on the schematic: the symbols that name a net are only there. */
export const DRAWN_KINDS: readonly string[] = [...KINDS, 'gnd', 'supply']

/** The rules that a document breaks, in words. */
export function brokenRules(doc: SchematicDoc): string[] {
  const broken: string[] = []
  const views = [['schematic', doc.wires], ['wiring', doc.wiring.wires]] as const

  for (const [view, wires] of views) {
    for (const w of Object.values<Wire>(wires)) {
      const name = `Wire ${w.id} (${view})`
      if (w.points.length < 2) broken.push(`${name} has fewer than two points`)
      else if (w.points.some((p, i) => i > 0 && p.x !== w.points[i - 1]!.x && p.y !== w.points[i - 1]!.y)) broken.push(`${name} is slanted`)
      else if (simplify(w.points).length < w.points.length) broken.push(`${name} has a point in the middle of a straight stretch`)
      for (const [field, value] of Object.entries(w)) if (value === undefined) broken.push(`${name} has an empty field: ${field}`)
      if (w.group !== undefined && !doc.groups.some((g) => g.id === w.group)) broken.push(`${name} is in a group that doesn't exist: ${w.group}`)
    }
  }
  const normal = normalizeWires(doc)
  if (normal !== doc && !broken.length) {
    const changed = [...new Set([...Object.keys(doc.wires), ...Object.keys(normal.wires)])].filter((id) => doc.wires[id] !== normal.wires[id])
    broken.push(`The wires of the schematic are not in canonical form: ${changed.join(', ')} should be cut, joined or removed`)
  }

  const tables: Record<string, Readonly<Record<Id, { readonly id: Id }>>> = { component: doc.components, wire: doc.wires, label: doc.labels, breadboard: doc.wiring.boards, jumper: doc.wiring.wires }
  for (const [what, table] of Object.entries(tables)) {
    for (const [key, { id }] of Object.entries(table)) if (key !== id) broken.push(`The ${what} stored as ${key} has another id: ${id}`)
  }

  for (const g of doc.groups) {
    const found = views.filter(([, wires]) => Object.values<Wire>(wires).some((w) => w.group === g.id)).length
    if (found === 0) broken.push(`Group ${g.id} (${g.name}) has no wire left`)
    if (found === 2) broken.push(`Group ${g.id} (${g.name}) has wires in both views`)
  }
  return broken
}

/** What must hold after any change, `when` telling which one. */
export function checkRules(doc: SchematicDoc, when = 'here'): void {
  const broken = brokenRules(doc)
  if (broken.length) throw new Error(`${when}: ${broken.join('. ')}.`)
  expect(parseDoc(JSON.parse(JSON.stringify(doc))), `${when}: the saved file doesn't give the same document back`).toStrictEqual(doc)
}
