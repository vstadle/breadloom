import type { ModulePin, SymbolDef } from '../core/types.ts'
import { moduleSymbol } from './module.ts'

type Side = ModulePin['side']
/** `maxVolts`: above it, the module burns. Boards with a regulator, or a chip that takes 5 V, are sold for 3.3 to 5 V. */
const vcc = (name: string, maxVolts = 5.5): ModulePin => ({ name, side: 'top', type: 'power_in', maxVolts })
const gnd = (number?: string): ModulePin => ({ name: 'GND', ...(number && { number }), side: 'bottom', type: 'ground' })
const io = (name: string, side: Side = 'right', type: ModulePin['type'] = 'bidi'): ModulePin => ({ name, side, type })
const sda = (side: Side = 'right'): ModulePin => ({ name: 'SDA', side, type: 'bidi', role: 'sda' })
const scl = (side: Side = 'right'): ModulePin => ({ name: 'SCL', side, type: 'bidi', role: 'scl' })

/** 40-pin header in its physical order: odd pins on the left, even pins on the right. */
const RPI_HEADER = [
  '3V3', '5V', 'GPIO2 SDA', '5V', 'GPIO3 SCL', 'GND', 'GPIO4', 'GPIO14 TXD', 'GND', 'GPIO15 RXD',
  'GPIO17', 'GPIO18', 'GPIO27', 'GND', 'GPIO22', 'GPIO23', '3V3', 'GPIO24', 'GPIO10 MOSI', 'GND',
  'GPIO9 MISO', 'GPIO25', 'GPIO11 SCLK', 'GPIO8 CE0', 'GND', 'GPIO7 CE1', 'GPIO0 ID_SD', 'GPIO1 ID_SC', 'GPIO5', 'GND',
  'GPIO6', 'GPIO12', 'GPIO13', 'GND', 'GPIO19', 'GPIO16', 'GPIO26', 'GPIO20', 'GND', 'GPIO21',
] as const

const rpiPins = RPI_HEADER.map((name, i): ModulePin => {
  const base = { name, number: String(i + 1), side: i % 2 === 0 ? 'left' : 'right' } as const
  if (name === 'GND') return { ...base, type: 'ground' }
  if (name === '3V3' || name === '5V') return { ...base, type: 'power_out' }
  const role = name.endsWith('SDA') ? 'sda' : name.endsWith('SCL') ? 'scl' : undefined
  return { ...base, type: 'bidi', maxVolts: 3.3, ...(role && { role }) }
})

const unoPin = (name: string, side: Side): ModulePin => {
  if (name === 'GND') return { name, side, type: 'ground' }
  if (name === '3V3' || name === '5V') return { name, side, type: 'power_out' }
  if (name === 'VIN') return { name, side, type: 'power_in', maxVolts: 20 } // 6 to 20 V, 7 to 12 V recommended (docs.arduino.cc)
  if (name === 'IOREF') return { name, side, type: 'power_out' } // the supply of the board, for the shields to read
  const role = name === 'SDA' ? 'sda' : name === 'SCL' ? 'scl' : undefined
  return { name, side, type: name === 'RESET' || name === 'AREF' ? 'input' : 'bidi', maxVolts: 5, ...(role && { role }) }
}
export const UNO_LEFT = ['IOREF', 'RESET', '3V3', '5V', 'GND', 'GND', 'VIN', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'] as const
export const UNO_RIGHT = ['SCL', 'SDA', 'AREF', 'GND', ...Array.from({ length: 14 }, (_, i) => `D${13 - i}`)] as const

export const MODULES: readonly SymbolDef[] = [
  {
    ...moduleSymbol('uno', { name: 'Arduino Uno', pins: [...UNO_LEFT.map((n) => unoPin(n, 'left')), ...UNO_RIGHT.map((n) => unoPin(n, 'right'))] }),
    ties: [['SDA', 'A4'], ['SCL', 'A5']], // same tracks on the Uno R3 board
  },
  moduleSymbol('rpi', { name: 'Raspberry Pi', pins: rpiPins }),
  moduleSymbol('bmp280', { name: 'BMP280 (4 broches)', pins: [vcc('VCC'), gnd(), scl(), sda()] }),
  // No regulator on this one: the chip itself takes 3.6 V at most (Bosch BST-BMP280-DS001, table 2).
  moduleSymbol('bmp280_6', { name: 'BMP280 (6 broches)', pins: [vcc('VCC', 3.6), gnd(), scl(), sda(), io('CSB', 'right', 'input'), io('SDO', 'right', 'input')] }),
  moduleSymbol('ads1015', {
    name: 'ADS1015 / ADS1115',
    // 5.5 V at most (TI ADS1015 datasheet, section 7.3).
    // ALRT only pulls its wire down: several can share one, so it is not a plain output.
    pins: [vcc('VDD'), gnd(), scl(), sda(), io('ADDR', 'right', 'input'), io('ALRT'),
      io('A0', 'left', 'input'), io('A1', 'left', 'input'), io('A2', 'left', 'input'), io('A3', 'left', 'input')],
  }),
  moduleSymbol('yl69', { name: 'YL-69 (humidité du sol)', pins: [vcc('VCC'), gnd(), io('AO', 'right', 'output'), io('DO', 'right', 'output')] }),
  moduleSymbol('bh1750', { name: 'BH1750 (lumière)', pins: [vcc('VCC'), gnd(), scl(), sda(), io('ADDR', 'right', 'input')] }),
]
