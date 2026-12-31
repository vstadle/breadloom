import type { Component, PropValue } from '../core/types.ts'
import { parseQuantity } from '../core/units.ts'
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
export const ledModel = (value: string): DiodeModel => LEDS[Object.hasOwn(LEDS, value) ? value : 'rouge']!
export const RGB_MODELS: Readonly<Record<'R' | 'G' | 'B', DiodeModel>> = { R: LEDS.rouge!, G: diodeAt(3, 2, 12), B: LEDS.bleue! }

export function diodeModel(value: string): DiodeModel {
  if (/^(1N58|SB|SS|BAT)/i.test(value)) return diodeAt(0.27, 1.2, 0.05) // Schottky
  if (/^1N400|^1N540/i.test(value)) return { is: 7.03e-9, n: 1.808, rs: 0.034 }
  return { is: 2.52e-9, n: 1.752, rs: 0.568 } // 1N4148
}

const isZener = (value: string): boolean => /zener|^(BZ|1N47|1N52|1N53|1N59)/i.test(value)
/** The 1N4728A to 1N4764A follow the E24 series. */
const ZENERS_1N47 = [3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1, 10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91, 100]
/** Voltage at which a Zener diode conducts in reverse, from its name: BZX55C5V1, 1N4733A, "Zener 5V1". Null for another diode. */
export function zenerVolts(value: string): number | 'unknown' | null {
  if (!isZener(value)) return null
  const written = /(\d+(?:V\d+|[.,]\d+V|V))(?!\d)/i.exec(value)?.[1] ?? /C(\d+)$/i.exec(value)?.[1]
  return ZENERS_1N47[Number(/^1N(47\d\d)/i.exec(value)?.[1] ?? 0) - 4728] ?? (written ? parseQuantity(written.toUpperCase()) : null) ?? 'unknown'
}

/** What a diode or a transistor bears without a heatsink. */
export interface Limit { readonly amps: number; readonly watts: number }
/**
 * Continuous current and power at 25 °C. Sources: Vishay 81857 (1N4148) and 88503 (1N400x), onsemi BC546-D, PN2222-D and
 * NDS7002A-D (2N7000). The power MOSFETs have 62 °C/W to the air (Infineon IRLZ44N, Vishay 91017 for the IRF520): 2 W.
 */
export function limitOf(kind: string, value: string): Limit {
  if (kind === 'npn') {
    if (/^BC54/i.test(value)) return { amps: 0.1, watts: 0.625 }
    if (/^2N390/i.test(value)) return { amps: 0.2, watts: 0.625 }
    return /^(TIP|BD)/i.test(value) ? { amps: 3, watts: 2 } : { amps: 0.6, watts: 0.625 }
  }
  if (kind === 'nmos') {
    if (/^(AO3|SI2)/i.test(value)) return { amps: 2.5, watts: 1 }
    return /^(IR|STP|FQP|BUZ)/i.test(value) ? { amps: 9, watts: 2 } : { amps: 0.2, watts: 0.4 }
  }
  if (isZener(value)) return { amps: Infinity, watts: /^1N53/i.test(value) ? 5 : /^(1N47|1N59|BZX85)/i.test(value) ? 1 : 0.5 }
  return { amps: /^(1N540|1N582|S[BSR]3)/i.test(value) ? 3 : /^(1N400|1N58|S[BSR])/i.test(value) ? 1 : /^BAT/i.test(value) ? 0.2 : 0.3, watts: Infinity }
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
  /** Current that a pin may take from a voltage above its supply, when the maker gives one: a large resistor is then enough. */
  readonly inject?: number
}
/** How far the voltage of a signal may go above its supply or below the ground: 0.3 V for the ESP32 and the ADS1015, 0.5 V for the Uno and the Pico. */
export const MARGIN = 0.3
export const GPIO: Readonly<Record<string, GpioModel>> = {
  // Raspberry Pi publishes no output resistance: 40 Ω is a common estimate.
  rpi: { volts: 3.3, out: 40, pull: 50_000, pulldown: true, fixed: { 3: 1800, 5: 1800 }, max: 0.016 },
  // ATmega328P datasheet (7810D), section 28.1: 1 mA of injection current at 5 V. The other boards publish no such figure.
  uno: { volts: 5, out: 25, pull: 35_000, pulldown: false, fixed: {}, max: 0.02, inject: 0.001 },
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
