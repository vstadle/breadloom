import { defOf } from '../catalog/index.ts'
import { computeNets, pinKey } from '../core/nets.ts'
import type { SchematicDoc } from '../core/types.ts'

export interface PinRef {
  readonly component: string
  readonly pin: string
}

export const WIRE_COLORS: Readonly<Record<string, { readonly label: string; readonly core: string; readonly edge: string }>> = {
  red: { label: 'Rouge', core: '#dd3b3b', edge: '#8f1d1d' },
  black: { label: 'Noir', core: '#3a3f44', edge: '#0f1214' },
  blue: { label: 'Bleu', core: '#3b82e6', edge: '#1c4c93' },
  yellow: { label: 'Jaune', core: '#f4c81f', edge: '#a07d00' },
  green: { label: 'Vert', core: '#2fae57', edge: '#17682f' },
  orange: { label: 'Orange', core: '#f28a26', edge: '#a35208' },
  purple: { label: 'Violet', core: '#9a5fd0', edge: '#5c3286' },
  white: { label: 'Blanc', core: '#fbfbfb', edge: '#8d979c' },
  brown: { label: 'Marron', core: '#9c6b43', edge: '#5b3a1f' },
}
/** Color of a wire by its name. The name comes from a file: one that isn't known gives green. */
export const jumperColor = (name: string): { readonly core: string; readonly edge: string } => (Object.hasOwn(WIRE_COLORS, name) ? WIRE_COLORS[name]! : WIRE_COLORS.green!)
/** For the signals without a usual color, in this order. */
const FREE = ['green', 'orange', 'purple', 'white', 'brown', 'yellow', 'blue'] as const

export type Supply = 'ground' | 'plus' | null

/** Whether some pins form a ground or a supply, from the parts themselves. */
export function supplyOf(doc: SchematicDoc, pins: readonly PinRef[]): Supply {
  let found: Supply = null
  for (const p of pins) {
    const c = doc.components[p.component]
    const pin = c && defOf(doc, c.kind).pins.find((d) => d.id === p.pin)
    if (!pin) continue
    if (pin.type === 'ground' || (c.kind === 'battery' && p.pin === '-')) return 'ground'
    if (pin.type === 'power_out' || pin.type === 'power_in' || (c.kind === 'battery' && p.pin === '+')) found = 'plus'
  }
  if (found) return found
  const nets = computeNets(doc)
  for (const p of pins) {
    const names = nets.nets[nets.ofPin.get(pinKey(p.component, p.pin)) ?? -1]?.names ?? []
    if (names.includes('GND')) return 'ground'
    if (names.some((n) => /^(\+?\d+([.,]\d+)?V\d*|\d+V\d+|VCC|VDD|VIN)$/i.test(n))) return 'plus'
  }
  return null
}

const LED_COLOR: Record<string, string> = { R: 'red', G: 'green', B: 'blue' }

/** Usual color of a wire: black for ground, red for supplies, blue and yellow for I2C, the color of the LED it drives. */
export function wireColor(doc: SchematicDoc, pins: readonly PinRef[]): string {
  const supply = supplyOf(doc, pins)
  if (supply) return supply === 'ground' ? 'black' : 'red'
  const nets = computeNets(doc)
  for (const p of pins) {
    const c = doc.components[p.component]
    if (!c) continue
    const pin = defOf(doc, c.kind).pins.find((d) => d.id === p.pin)
    if (pin?.role) return pin.role === 'sda' ? 'blue' : 'yellow'
    // The LED may sit behind its resistor.
    const beyond = c.kind === 'resistor' ? nets.nets[nets.ofPin.get(pinKey(c.id, p.pin === '1' ? '2' : '1')) ?? -1]?.pins ?? [] : []
    for (const q of [p, ...beyond.map((n) => ({ component: n.component, pin: n.pin.id }))]) {
      if (doc.components[q.component]?.kind.startsWith('led_rgb') && LED_COLOR[q.pin]) return LED_COLOR[q.pin]!
    }
  }
  const used = new Map<string, number>()
  for (const w of Object.values(doc.wiring.wires)) used.set(w.color, (used.get(w.color) ?? 0) + 1)
  return FREE.reduce((best, c) => ((used.get(c) ?? 0) < (used.get(best) ?? 0) ? c : best))
}
