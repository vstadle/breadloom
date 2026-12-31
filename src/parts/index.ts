import { ARDUINO_UNO } from './arduinoUno.ts'
import { BREAKOUTS } from './breakouts.ts'
import { ESP32, ESP32_MODELS } from './esp32.ts'
import type { BuiltPart, Model } from './part.ts'
import { PICO } from './pico.ts'
import { RASPBERRY_PI } from './raspberryPi.ts'
import { SENSORS } from './sensors.ts'

/** In the order of their tiles. */
export const PARTS: readonly BuiltPart[] = [...RASPBERRY_PI, ...ARDUINO_UNO, ...SENSORS, ...ESP32, ...PICO, ...BREAKOUTS]

const byKind = new Map(PARTS.map((p) => [p.symbol.kind, p]))
export const partOf = (kind: string): BuiltPart | undefined => byKind.get(kind)

/** One field of the parts that have it, by kind. */
export const fieldOf = <K extends 'address' | 'gpio'>(field: K): Record<string, NonNullable<BuiltPart[K]>> =>
  Object.fromEntries(PARTS.flatMap((p) => (p[field] ? [[p.symbol.kind, p[field]]] : [])))

const FAMILIES: readonly (readonly Model[])[] = [
  [{ kind: 'bmp280', label: '4 broches' }, { kind: 'bmp280_6', label: '6 broches (CSB, SDO)' }],
  ESP32_MODELS,
  [{ kind: 'oled', label: 'GND en premier' }, { kind: 'oled_vcc', label: 'VCC en premier' }],
]
export const modelsOf = (kind: string): readonly Model[] => FAMILIES.find((f) => f.some((m) => m.kind === kind)) ?? []
