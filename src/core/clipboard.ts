import { bodyOf, boundsOf, defOf, pinsOf } from '../catalog/index.ts'
import { nextRef, withComponent, without, withWire } from './doc.ts'
import { add, key, overlaps, rectOf, sub, union } from './geometry.ts'
import { WireIndex } from './nets.ts'
import type { Component, Id, Point, Rect, SchematicDoc, Wire, WireGroup } from './types.ts'
import { contactPoints, endsOf, newId, normalizeWires, overlappingWires } from './wires.ts'

export type Clip = Pick<SchematicDoc, 'components' | 'wires' | 'labels' | 'noConnects' | 'customModules' | 'groups'>

export function copySelection(doc: SchematicDoc, selection: ReadonlySet<Id>): Clip | null {
  const pick = <T>(r: Readonly<Record<Id, T>>) => without(r, (id) => !selection.has(id))
  const components = pick(doc.components)
  const pins = new Set(Object.values(components).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))
  // Wires between two copied parts and labels on copied pins come along even if they weren't selected.
  const wires = without(doc.wires, (id, w) => !selection.has(id) && !endsOf(w).every((p) => pins.has(key(p))))
  const labels = without(doc.labels, (id, l) => !selection.has(id) && !pins.has(key(l.pos)))
  const noConnects = without(doc.noConnects, (id, p) => !selection.has(id) && !pins.has(key(p)))
  if ([components, wires, labels].every((r) => Object.keys(r).length === 0)) return null
  return { components, wires, labels, noConnects, customModules: doc.customModules, groups: doc.groups }
}

export function clipBounds(clip: Clip): Rect {
  const points = [
    ...Object.values(clip.wires).flatMap((w) => [...w.points]), ...Object.values(clip.labels).map((l) => l.pos),
  ]
  const parts = Object.values(clip.components).map((c) => boundsOf(clip, c))
  const all = points.length ? [...parts, rectOf(points)] : parts
  return all.reduce(union)
}

export const knownLayer = (doc: SchematicDoc, layer: string | undefined): { layer?: string } =>
  (layer !== undefined && (layer === '' || doc.layers.some((l) => l.id === layer)) ? { layer } : {})

/** A copied part stays in its layer, unless it comes from a schematic that has other ones. */
export function copyPart(doc: SchematicDoc, c: Component): Component {
  const { layer, ...rest } = c
  return { ...rest, ...knownLayer(doc, layer) }
}

/**
 * Prepares the copy of some wires. Those of a group form a new group of the same name, and one alone has none. They keep the
 * layer chosen for them or for their group, if the document has it.
 */
export function copyWires<W extends Wire>(doc: SchematicDoc, wires: readonly W[], from: Pick<SchematicDoc, 'groups'>): { doc: SchematicDoc; wires: W[] } {
  const groups = new Map<Id, WireGroup>()
  for (const g of from.groups) {
    if (wires.filter((w) => w.group === g.id).length > 1) groups.set(g.id, { id: newId('g'), name: g.name, ...knownLayer(doc, g.layer) })
  }
  return {
    doc: groups.size ? { ...doc, groups: [...doc.groups, ...groups.values()] } : doc,
    wires: wires.map((w) => {
      const { layer, group, ...rest } = w
      const copy = group === undefined ? undefined : groups.get(group)
      const own = group === undefined ? layer : from.groups.find((g) => g.id === group)?.layer
      return { ...rest, ...(copy ? { group: copy.id } : knownLayer(doc, own)) } as W
    }),
  }
}

export function paste(doc: SchematicDoc, clip: Clip, offset: Point): { doc: SchematicDoc; ids: Id[] } {
  const known = new Set(doc.customModules.map((m) => m.id))
  const used = new Set(Object.values(clip.components).map((c) => c.kind))
  let next: SchematicDoc = {
    ...doc, customModules: [...doc.customModules, ...clip.customModules.filter((m) => !known.has(m.id) && used.has(`mod:${m.id}`))],
  }
  const ids: Id[] = []
  const track = <T extends { id: Id }>(v: T): T => {
    ids.push(v.id)
    return v
  }
  for (const c of Object.values(clip.components)) {
    const prefix = defOf(next, c.kind).refPrefix
    const taken = Object.values(next.components).some((o) => o.ref === c.ref)
    next = withComponent(next, track({ ...copyPart(doc, c), id: newId('c'), pos: add(c.pos, offset), ref: taken ? nextRef(next, prefix) : c.ref }))
  }
  const copied = copyWires(next, Object.values(clip.wires), clip)
  next = copied.doc
  for (const w of copied.wires) next = withWire(next, track({ ...w, id: newId('w'), points: w.points.map((p) => add(p, offset)) }))
  const labels = { ...next.labels }, noConnects = { ...next.noConnects }
  for (const l of Object.values(clip.labels)) {
    const copy = track({ ...l, id: newId('l'), pos: add(l.pos, offset) })
    labels[copy.id] = copy
  }
  for (const p of Object.values(clip.noConnects)) {
    const id = newId('n')
    ids.push(id)
    noConnects[id] = add(p, offset)
  }
  return { doc: normalizeWires({ ...next, labels, noConnects }), ids }
}

/**
 * Tells whether a copy laid at some offset would be clear of all that is there: nothing on a pin, a name or the end of a
 * wire, no wire along another one, no part over another. Wires may cross.
 */
export function clearOf(doc: SchematicDoc, clip: Clip): (offset: Point) => boolean {
  const wires = Object.values(doc.wires), copies = Object.values(clip.wires).map((w) => ({ ...w, id: `copy ${w.id}` }))
  const here = new WireIndex(wires), there = new WireIndex(copies)
  const mine = contactPoints(doc), theirs = contactPoints(clip)
  const taken = new Set(mine.map(key))
  const bodies = Object.values(doc.components).map((c) => bodyOf(doc, c)), over = Object.values(clip.components).map((c) => bodyOf(clip, c))
  return (by) => {
    if (theirs.map((p) => add(p, by)).some((p) => taken.has(key(p)) || here.at(p).size > 0) || mine.some((p) => there.at(sub(p, by)).size > 0)) return false
    if (over.some((r) => bodies.some((b) => overlaps(b, { x1: r.x1 + by.x, y1: r.y1 + by.y, x2: r.x2 + by.x, y2: r.y2 + by.y })))) return false
    const laid = copies.map((w) => ({ ...w, points: w.points.map((p) => add(p, by)) })), own = new Set(laid.map((w) => w.id))
    return overlappingWires([...wires, ...laid]).every(([a, b]) => own.has(a) === own.has(b))
  }
}
