import { defOf } from '../catalog/index.ts'
import { cleanText } from './text.ts'
import type { Component, Id, ModuleDef, Point, Rot, SchematicDoc, Wire, Wiring } from './types.ts'
import { newId } from './wires.ts'

/** Makes a document and its parts, and adds or removes entries without looking at what they touch. */

export function emptyDoc(name = 'Sans titre'): SchematicDoc {
  return { version: 1, id: newId('d'), name, components: {}, wires: {}, labels: {}, noConnects: {}, customModules: [], ignoredIssues: [], layers: [], groups: [], wiring: EMPTY_WIRING }
}

export const EMPTY_WIRING: Wiring = { parts: {}, boards: {}, wires: {} }

/** Nothing is drawn on a sheet. The other one may still hold something: a breadboard stays when its last part goes. */
export const isBlank = ({ components, wires, labels, noConnects, wiring }: SchematicDoc, sheet: 'schematic' | 'wiring'): boolean =>
  (sheet === 'wiring' ? [wiring.parts, wiring.boards, wiring.wires] : [components, wires, labels, noConnects]).every((items) => Object.keys(items).length === 0)

export function nextRef(doc: SchematicDoc, prefix: string): string {
  const used = new Set(Object.values(doc.components).map((c) => c.ref))
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  return `${prefix}${n}`
}

export interface NewPart {
  readonly kind: string
  readonly value: string
  readonly pos: Point
  readonly rot?: Rot
  readonly mirror?: boolean
}

export function makeComponent(doc: SchematicDoc, part: NewPart): Component {
  return {
    id: newId('c'), kind: part.kind, value: cleanText(part.value), ref: nextRef(doc, defOf(doc, part.kind).refPrefix),
    pos: part.pos, rot: part.rot ?? 0, mirror: part.mirror ?? false, props: {},
  }
}

export const withComponent = (doc: SchematicDoc, c: Component): SchematicDoc => ({ ...doc, components: { ...doc.components, [c.id]: c } })
export const withWire = (doc: SchematicDoc, w: Wire): SchematicDoc => ({ ...doc, wires: { ...doc.wires, [w.id]: w } })

export function without<T>(record: Readonly<Record<Id, T>>, drop: (id: Id, value: T) => boolean): Readonly<Record<Id, T>> {
  const kept = Object.entries(record).filter(([id, v]) => !drop(id, v))
  return kept.length === Object.keys(record).length ? record : Object.fromEntries(kept)
}

/** Makes a part of the library known to the document, which then holds all it needs to be opened elsewhere. */
export const withModule = (doc: SchematicDoc, module: ModuleDef | undefined): SchematicDoc =>
  !module || doc.customModules.some((m) => m.id === module.id) ? doc : { ...doc, customModules: [...doc.customModules, module] }

/** Forgets the parts of the library that are no longer used. Modules typed by the user stay. */
export function dropUnusedModules(doc: SchematicDoc): SchematicDoc {
  if (!doc.customModules.some((m) => m.real)) return doc
  const used = new Set(Object.values(doc.components).map((c) => c.kind))
  const kept = doc.customModules.filter((m) => !m.real || used.has(`mod:${m.id}`))
  return kept.length === doc.customModules.length ? doc : { ...doc, customModules: kept }
}

export function addModule(doc: SchematicDoc, module: Omit<ModuleDef, 'id'>): { doc: SchematicDoc; kind: string } {
  const id = newId('m')
  return { doc: { ...doc, customModules: [...doc.customModules, { ...module, name: cleanText(module.name).trim(), id }] }, kind: `mod:${id}` }
}
