import type { Footprint, Leg, ModulePin } from '../core/types.ts'

/** What small modules have in common: their usual pins, and the row these are on. */

/** `maxVolts`: above it, the module burns. Boards with a regulator, or a chip that takes 5 V, are sold for 3.3 to 5 V. */
export const vcc = (name = 'VCC', maxVolts = 5.5): ModulePin => ({ name, side: 'top', type: 'power_in', maxVolts })
export const gnd: ModulePin = { name: 'GND', side: 'bottom', type: 'ground' }
export const scl: ModulePin = { name: 'SCL', side: 'right', type: 'bidi', role: 'scl' }
export const sda: ModulePin = { name: 'SDA', side: 'right', type: 'bidi', role: 'sda' }

/** One row of pins, the first one at the left, with the origin on one near the middle. */
export function row(pins: readonly string[], y = 0): Leg[] {
  const first = -2 * Math.floor((pins.length - 1) / 2)
  return pins.map((pin, i) => ({ pin, x: first + 2 * i, y }))
}

/** Board that stands on its row of pins, hardly wider than it. `height` is counted from the row, in grid units. */
export function boardOnRow(pins: readonly string[], height: number): Footprint {
  const legs = row(pins)
  const middle = (legs[0]!.x + legs.at(-1)!.x) / 2
  const half = Math.max(pins.length + 0.4, 4.6)
  return { legs, body: { x1: middle - half, y1: -height, x2: middle + half, y2: 1.3 }, plugs: true }
}
