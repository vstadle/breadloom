import { defOf } from '../catalog/index.ts'
import { partOf } from '../parts/index.ts'
import { rectOf, rectToSheet, toSheet, union } from '../core/geometry.ts'
import { parseQuantity } from '../core/units.ts'
import type { Component, Point, RealPart, Rect, Rot, SchematicDoc, SymbolDef, WiringPart } from '../core/types.ts'

type Modules = Pick<SchematicDoc, 'customModules'>

export interface Leg {
  /** Pin of the symbol. Empty for a leg that is connected to nothing. */
  readonly pin: string
  readonly x: number
  readonly y: number
  /** Reached by a wire only: a side connector, a header that faces up. */
  readonly socket?: boolean
}

/** The real part: where its legs are (1 unit = 1.27 mm) and the room its body takes. */
export interface Footprint {
  readonly legs: readonly Leg[]
  readonly body: Rect
  /** False for boards and batteries, which are wired from a distance and never pushed into a breadboard. */
  readonly plugs: boolean
}

const box = (x1: number, y1: number, x2: number, y2: number): Rect => ({ x1, y1, x2, y2 })
const legs = (...list: [string, number, number][]): Leg[] => list.map(([pin, x, y]) => ({ pin, x, y }))

/** Printed order of the pins on the usual breakout boards. */
const MODULE_ORDER: Record<string, readonly string[]> = {
  bmp280: ['VCC', 'GND', 'SCL', 'SDA'],
  bmp280_6: ['VCC', 'GND', 'SCL', 'SDA', 'CSB', 'SDO'],
  ads1015: ['VDD', 'GND', 'SCL', 'SDA', 'ADDR', 'ALRT', 'A0', 'A1', 'A2', 'A3'],
  yl69: ['VCC', 'GND', 'DO', 'AO'],
  bh1750: ['VCC', 'GND', 'SCL', 'SDA', 'ADDR'],
}
/** Height of the board above its row of pins. */
const MODULE_HEIGHT: Record<string, number> = { bmp280: 11, bmp280_6: 9.5, ads1015: 13.5, yl69: 52, bh1750: 11 }

/** Uno R3 headers, from the board drawing: 50 mil per unit, seen with the USB socket at the top. */
const UNO_ORIGIN = { x: 20, y: 26 }
const UNO_ROWS: Record<string, readonly [number, number]> = {
  IOREF: [2, 24], RESET: [2, 26], '3V3': [2, 28], '5V': [2, 30], GND: [2, 32], 'GND#2': [2, 34], VIN: [2, 36],
  A0: [2, 40], A1: [2, 42], A2: [2, 44], A3: [2, 46], A4: [2, 48], A5: [2, 50],
  SCL: [40, 15], SDA: [40, 17], AREF: [40, 19], 'GND#3': [40, 21],
  ...Object.fromEntries([13, 12, 11, 10, 9, 8].map((n, i) => [`D${n}`, [40, 23 + 2 * i] as const])),
  ...Object.fromEntries([7, 6, 5, 4, 3, 2, 1, 0].map((n, i) => [`D${n}`, [40, 36 + 2 * i] as const])),
}

const first = (count: number): number => -2 * Math.floor((count - 1) / 2)
const row = (pins: readonly string[], y = 0): Leg[] => pins.map((pin, i) => ({ pin, x: first(pins.length) + 2 * i, y }))

/** Capacitors from 1 µF up are drawn as electrolytic cans, with a polarity. */
export const isElectrolytic = (value: string): boolean => (parseQuantity(value) ?? 0) >= 0.99e-6

function moduleFootprint(ids: readonly string[], height: number): Footprint {
  if (ids.length > 20) { // long boards have a row of pins on each side
    const half = Math.ceil(ids.length / 2)
    const top = row(ids.slice(0, half), -14), bottom = row(ids.slice(half))
    const x1 = first(half) - 1.6
    return { legs: [...top, ...bottom], body: box(x1, -15.4, x1 + 2 * half + 1.2, 1.4), plugs: true }
  }
  const line = row(ids)
  const middle = (line[0]!.x + line.at(-1)!.x) / 2
  const half = Math.max(ids.length + 0.4, 4.6)
  return { legs: line, body: box(middle - half, -height, middle + half, 1.3), plugs: true }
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
    case 'rpi': return {
      // Pi 5 outline (85 x 56 mm), seen with the USB sockets at the bottom. The origin is pin 1.
      legs: def.pins.map((p) => ({ pin: p.id, x: (Number(p.id) - 1) % 2 * 2, y: 2 * Math.floor((Number(p.id) - 1) / 2) })),
      body: box(-40.3, -6.6, 3.8, 60.3), plugs: false,
    }
    case 'uno': return {
      legs: def.pins.map((p) => ({ pin: p.id, x: UNO_ROWS[p.id]![0] - UNO_ORIGIN.x, y: UNO_ROWS[p.id]![1] - UNO_ORIGIN.y })),
      body: box(-UNO_ORIGIN.x, -UNO_ORIGIN.y, 42 - UNO_ORIGIN.x, 54 - UNO_ORIGIN.y), plugs: false,
    }
  }
  const longest = Math.max(...def.pins.map((p) => p.name.length))
  return moduleFootprint(MODULE_ORDER[kind] ?? customOrder(doc, def), MODULE_HEIGHT[kind] ?? Math.max(10, 6 + longest * 0.55))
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
