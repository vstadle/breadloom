import type { Component, PropValue } from '../core/types.ts'
import { fieldOf } from '../parts/index.ts'
import { VT } from './solver.ts'

/** Electrical behaviour of the parts. Typical values: two real LEDs of the same color already differ by 10 %. */

export interface DiodeModel { readonly is: number; readonly n: number; readonly rs: number }

/** Diode that shows a given voltage at 10 mA. */
const diodeAt = (volts: number, n: number, rs: number): DiodeModel => ({ is: 0.01 / Math.exp((volts - 0.01 * rs) / (n * VT)), n, rs })
/** The forward voltage of a LED comes from its color. */
const LEDS: Readonly<Record<string, DiodeModel>> = {
  rouge: diodeAt(1.95, 2, 6), jaune: diodeAt(2.05, 2, 8), verte: diodeAt(2.15, 2, 10), bleue: diodeAt(3.05, 2, 12), blanche: diodeAt(3.05, 2, 12),
}
/** The green of a RGB LED is made like the blue one, unlike the usual green LED. */
export const ledModel = (value: string): DiodeModel => LEDS[value] ?? LEDS.rouge!
export const RGB_MODELS: Readonly<Record<'R' | 'G' | 'B', DiodeModel>> = { R: LEDS.rouge!, G: diodeAt(3, 2, 12), B: LEDS.bleue! }

/** Null for a Zener diode: it works in reverse, which this model doesn't do. */
export function diodeModel(value: string): DiodeModel | null {
  if (/zener|^(BZ|1N47|1N52)/i.test(value)) return null
  if (/^(1N58|SB|SS|BAT)/i.test(value)) return diodeAt(0.27, 1.2, 0.05) // Schottky
  if (/^1N400|^1N540/i.test(value)) return { is: 7.03e-9, n: 1.808, rs: 0.034 }
  return { is: 2.52e-9, n: 1.752, rs: 0.568 } // 1N4148
}

export const NPN = { is: 1e-14, bf: 200, br: 3 } as const
export const BODY_DIODE = { is: 1e-12, n: 1 } as const

/** The gate voltage that opens a MOSFET is what matters here: many don't open at all with the 3.3 V of a Raspberry Pi. */
export function mosfetModel(value: string): { readonly vto: number; readonly beta: number } {
  if (/^(IRL|AO3|SI2|FQP30N06L)/i.test(value)) return { vto: 1.6, beta: 10 }
  if (/^(IRF|STP|FQP|BUZ)/i.test(value)) return { vto: 3.5, beta: 3 }
  return { vto: 2.1, beta: 0.25 } // 2N7000
}

export interface GpioModel {
  readonly volts: number
  /** Resistance of an output, from the voltage it loses under load. */
  readonly out: number
  readonly pull: number
  readonly pulldown: boolean
  /** Pull-up resistors soldered on the board, by pin. */
  readonly fixed: Readonly<Record<string, number>>
  /** Current to stay below, in amperes. */
  readonly max: number
}
export const GPIO: Readonly<Record<string, GpioModel>> = {
  // Raspberry Pi publishes no output resistance: 40 Ω is a common estimate.
  rpi: { volts: 3.3, out: 40, pull: 50_000, pulldown: true, fixed: { 3: 1800, 5: 1800 }, max: 0.016 },
  uno: { volts: 5, out: 25, pull: 35_000, pulldown: false, fixed: {}, max: 0.02 },
  ...fieldOf('gpio'),
}

export type PinState = 'input' | 'pullup' | 'pulldown' | 'high' | 'low'
export const PIN_STATES: Readonly<Record<PinState, string>> = {
  input: 'Entrée', pullup: 'Entrée, pull-up', pulldown: 'Entrée, pull-down', high: 'Haut', low: 'Bas',
}

const read = (c: Component, name: string): PropValue | undefined => c.props[name]
/** Choices made for the simulation, kept with the part. */
export const pinState = (c: Component, pin: string): PinState => {
  const state = read(c, `pin:${pin}`)
  return typeof state === 'string' && Object.hasOwn(PIN_STATES, state) ? (state as PinState) : 'input'
}
export const isClosed = (c: Component): boolean => read(c, 'closed') === true
/** Potentiometer: 0 when the wiper is on pin 1, 1 on pin 2. */
export function wiper(c: Component): number {
  const at = read(c, 'position')
  return typeof at === 'number' && at >= 0 && at <= 1 ? at : 0.5
}
