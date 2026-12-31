import { defOf } from '../catalog/index.ts'
import { partOf } from '../parts/index.ts'
import { boardOnRow, row } from '../parts/pins.ts'
import { rectOf, rectToSheet, toSheet, union } from '../core/geometry.ts'
import { parseQuantity } from '../core/units.ts'
import type { Component, Footprint, Leg, Point, RealPart, Rect, Rot, SchematicDoc, SymbolDef, WiringPart } from '../core/types.ts'

type Modules = Pick<SchematicDoc, 'customModules'>

const box = (x1: number, y1: number, x2: number, y2: number): Rect => ({ x1, y1, x2, y2 })
const legs = (...list: [string, number, number][]): Leg[] => list.map(([pin, x, y]) => ({ pin, x, y }))

/** Capacitors from 1 µF up are drawn as electrolytic cans, with a polarity. */
export const isElectrolytic = (value: string): boolean => (parseQuantity(value) ?? 0) >= 0.99e-6

function moduleFootprint(ids: readonly string[], height: number): Footprint {
  if (ids.length <= 20) return boardOnRow(ids, height)
  // Long boards have a row of pins on each side.
  const half = Math.ceil(ids.length / 2)
  const top = row(ids.slice(0, half), -14), bottom = row(ids.slice(half))
  const x1 = top[0]!.x - 1.6
  return { legs: [...top, ...bottom], body: box(x1, -15.4, x1 + 2 * half + 1.2, 1.4), plugs: true }
}

/** Pins of a user module in the order they were typed, which is the order printed on the board. */
function customOrder(doc: Modules, def: SymbolDef): readonly string[] {
  const module = doc.customModules.find((m) => `mod:${m.id}` === def.kind)
  if (!module) return def.pins.map((p) => p.id)
  const waiting = new Map<string, string[]>()
  for (const p of def.pins) waiting.set(p.name, [...(waiting.get(p.name) ?? []), p.id])
  return module.pins.map((p) => waiting.get(p.name)!.shift()!)
}

/** Drawing and legs of a part that comes from a library. */
export const realPart = (doc: Modules, kind: string): RealPart | undefined =>
  kind.startsWith('mod:') ? doc.customModules.find((m) => `mod:${m.id}` === kind)?.real : undefined

function build(doc: Modules, def: SymbolDef): Footprint {
  const { kind } = def
  const real = realPart(doc, kind)
  if (real) return real
  const made = partOf(kind)
  if (made) return made.footprint
  if (kind.startsWith('conn:')) {
    const line = row(def.pins.map((p) => p.id))
    return { legs: line, body: box(line[0]!.x - 1, -1, line.at(-1)!.x + 1, 1), plugs: true }
  }
  switch (kind) {
    case 'resistor': return { legs: legs(['1', -4, 0], ['2', 4, 0]), body: box(-2.5, -1, 2.5, 1), plugs: true }
    case 'diode': return { legs: legs(['A', -4, 0], ['K', 4, 0]), body: box(-2, -1, 2, 1), plugs: true }
    case 'led': return { legs: legs(['A', 0, 0], ['K', 2, 0]), body: box(-1.3, -9, 3.3, -2), plugs: true }
    case 'led_rgb_ca':
    case 'led_rgb_cc': return { legs: legs(['R', -2, 0], ['COM', 0, 0], ['G', 2, 0], ['B', 4, 0]), body: box(-1.3, -9.6, 3.3, -2.6), plugs: true }
    case 'capacitor': return { legs: legs(['1', -2, 0], ['2', 2, 0]), body: box(-2.4, -6.4, 2.4, -1.4), plugs: true }
    case 'button': return { legs: legs(['1', 0, 0], ['2', 4, 0], ['1', 0, 6], ['2', 4, 6]), body: box(-0.5, 0.6, 4.5, 5.4), plugs: true }
    case 'switch': return { legs: legs(['', -2, 0], ['1', 0, 0], ['2', 2, 0]), body: box(-3.4, -4.4, 3.4, -1), plugs: true }
    case 'potentiometer': return { legs: legs(['1', -2, 0], ['W', 0, 0], ['2', 2, 0]), body: box(-3.8, -8.4, 3.8, -0.8), plugs: true }
    case 'npn': return { legs: legs(['E', -2, 0], ['B', 0, 0], ['C', 2, 0]), body: box(-2, -6.4, 2, -2.4), plugs: true }
    case 'nmos': return { legs: legs(['S', -2, 0], ['G', 0, 0], ['D', 2, 0]), body: box(-2, -6.4, 2, -2.4), plugs: true }
    case 'battery': return { legs: legs(['+', -4, 0], ['-', 6, 0]), body: box(-9.4, 1.6, 11.4, 39), plugs: false }
  }
  const longest = Math.max(...def.pins.map((p) => p.name.length))
  return moduleFootprint(customOrder(doc, def), Math.max(10, 6 + longest * 0.55))
}

/**
 * Rotation that lets a part into a breadboard: some boards are drawn upright, with their two rows of pins side by side,
 * and would have a whole row in one strip.
 */
export function plugRotation(footprint: Footprint): Rot {
  const legs = footprint.legs.filter((l) => !l.socket)
  const crowded = (along: 'x' | 'y', across: 'x' | 'y') =>
    legs.some((a, i) => legs.slice(i + 1).some((b) => a.pin !== b.pin && a[along] === b[along] && Math.abs(a[across] - b[across]) <= 4))
  return footprint.plugs && crowded('x', 'y') && !crowded('y', 'x') ? 90 : 0
}

const footprints = new WeakMap<SymbolDef, Footprint>()

export function footprintOf(doc: Modules, kind: string): Footprint {
  const def = defOf(doc, kind)
  let f = footprints.get(def)
  if (!f) footprints.set(def, (f = build(doc, def)))
  return f
}

export interface PlacedLeg {
  readonly component: string
  readonly pin: string
  readonly pos: Point
  readonly socket?: boolean
}
const placedLegs = new WeakMap<WiringPart, { footprint: Footprint; legs: readonly PlacedLeg[] }>()

export function legsOf(doc: Modules, c: Component, at: WiringPart): readonly PlacedLeg[] {
  const footprint = footprintOf(doc, c.kind)
  const known = placedLegs.get(at)
  if (known?.footprint === footprint && known.legs[0]?.component === c.id) return known.legs
  const list = footprint.legs.map((l) => ({ component: c.id, pin: l.pin, pos: toSheet(l, { ...at, mirror: false }), ...(l.socket && { socket: true }) }))
  placedLegs.set(at, { footprint, legs: list })
  return list
}

/** Area where a part hides the board: its body and the leads between the body and the holes. */
export const coverRect = (doc: Modules, c: Component, at: WiringPart): Rect => union(partRect(doc, c.kind, at), rectOf(legsOf(doc, c, at).map((l) => l.pos)))

export const partRect = (doc: Modules, kind: string, at: WiringPart): Rect => rectToSheet(footprintOf(doc, kind).body, { ...at, mirror: false })

/** Parts of the wiring view, with their place. */
export const placedParts = (doc: SchematicDoc): [Component, WiringPart][] => Object.entries(doc.wiring.parts).flatMap(([id, at]) => {
  const c = doc.components[id]
  return c ? [[c, at]] : []
})
