import { moduleSymbol } from '../catalog/module.ts'
import type { ModulePin, SymbolDef } from '../core/types.ts'
import type { BuiltPart } from './part.ts'

const pinOf = (name: string, side: ModulePin['side']): ModulePin => {
  if (name === 'GND') return { name, side, type: 'ground' }
  if (name === '3V3' || name === '5V') return { name, side, type: 'power_out' }
  if (name === 'VIN') return { name, side, type: 'power_in', maxVolts: 20 } // 6 to 20 V, 7 to 12 V recommended (docs.arduino.cc)
  if (name === 'IOREF') return { name, side, type: 'power_out' } // the supply of the board, for the shields to read
  const role = name === 'SDA' ? 'sda' : name === 'SCL' ? 'scl' : undefined
  return { name, side, type: name === 'RESET' || name === 'AREF' ? 'input' : 'bidi', maxVolts: 5, ...(role && { role }) }
}
const LEFT = ['IOREF', 'RESET', '3V3', '5V', 'GND', 'GND', 'VIN', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'] as const
const RIGHT = ['SCL', 'SDA', 'AREF', 'GND', ...Array.from({ length: 14 }, (_, i) => `D${13 - i}`)] as const

const symbol: SymbolDef = {
  ...moduleSymbol('uno', { name: 'Arduino Uno', pins: [...LEFT.map((n) => pinOf(n, 'left')), ...RIGHT.map((n) => pinOf(n, 'right'))] }),
  ties: [['SDA', 'A4'], ['SCL', 'A5']], // same tracks on the Uno R3 board
}

/** Uno R3 headers, from the board drawing: 50 mil per unit, seen with the USB socket at the top. */
const ORIGIN = { x: 20, y: 26 }
const HEADERS: Readonly<Record<string, readonly [number, number]>> = {
  IOREF: [2, 24], RESET: [2, 26], '3V3': [2, 28], '5V': [2, 30], GND: [2, 32], 'GND#2': [2, 34], VIN: [2, 36],
  A0: [2, 40], A1: [2, 42], A2: [2, 44], A3: [2, 46], A4: [2, 48], A5: [2, 50],
  SCL: [40, 15], SDA: [40, 17], AREF: [40, 19], 'GND#3': [40, 21],
  ...Object.fromEntries([13, 12, 11, 10, 9, 8].map((n, i) => [`D${n}`, [40, 23 + 2 * i] as const])),
  ...Object.fromEntries([7, 6, 5, 4, 3, 2, 1, 0].map((n, i) => [`D${n}`, [40, 36 + 2 * i] as const])),
}

export const ARDUINO_UNO: readonly BuiltPart[] = [{
  symbol,
  tile: { label: 'Arduino Uno', value: 'Arduino Uno', keywords: 'arduino uno r3 atmega carte microcontroleur' },
  footprint: {
    legs: symbol.pins.map((p) => ({ pin: p.id, x: HEADERS[p.id]![0] - ORIGIN.x, y: HEADERS[p.id]![1] - ORIGIN.y })),
    body: { x1: -ORIGIN.x, y1: -ORIGIN.y, x2: 42 - ORIGIN.x, y2: 54 - ORIGIN.y },
    plugs: false,
  },
  // ATmega328P datasheet (7810D), section 28.1: 1 mA of injection current at 5 V. The other boards publish no such figure.
  gpio: { volts: 5, out: 25, pull: 35_000, pulldown: false, fixed: {}, max: 0.02, inject: 0.001 },
}]
