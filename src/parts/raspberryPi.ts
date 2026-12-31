import { moduleSymbol } from '../catalog/module.ts'
import type { ModulePin } from '../core/types.ts'
import type { BuiltPart } from './part.ts'

/** 40-pin header in its physical order: odd pins on the left, even pins on the right. */
const HEADER = [
  '3V3', '5V', 'GPIO2 SDA', '5V', 'GPIO3 SCL', 'GND', 'GPIO4', 'GPIO14 TXD', 'GND', 'GPIO15 RXD',
  'GPIO17', 'GPIO18', 'GPIO27', 'GND', 'GPIO22', 'GPIO23', '3V3', 'GPIO24', 'GPIO10 MOSI', 'GND',
  'GPIO9 MISO', 'GPIO25', 'GPIO11 SCLK', 'GPIO8 CE0', 'GND', 'GPIO7 CE1', 'GPIO0 ID_SD', 'GPIO1 ID_SC', 'GPIO5', 'GND',
  'GPIO6', 'GPIO12', 'GPIO13', 'GND', 'GPIO19', 'GPIO16', 'GPIO26', 'GPIO20', 'GND', 'GPIO21',
] as const

const pins = HEADER.map((name, i): ModulePin => {
  const base = { name, number: String(i + 1), side: i % 2 === 0 ? 'left' : 'right' } as const
  if (name === 'GND') return { ...base, type: 'ground' }
  if (name === '3V3' || name === '5V') return { ...base, type: 'power_out' }
  const role = name.endsWith('SDA') ? 'sda' : name.endsWith('SCL') ? 'scl' : undefined
  return { ...base, type: 'bidi', maxVolts: 3.3, ...(role && { role }) }
})
const symbol = moduleSymbol('rpi', { name: 'Raspberry Pi', pins })

export const RASPBERRY_PI: readonly BuiltPart[] = [{
  symbol,
  tile: { label: 'Raspberry Pi', value: 'Raspberry Pi 5', keywords: 'raspberry pi rpi gpio 40 broches carte' },
  // Pi 5 outline (85 x 56 mm), seen with the USB sockets at the bottom. The origin is pin 1.
  footprint: {
    legs: symbol.pins.map((p) => ({ pin: p.id, x: (Number(p.id) - 1) % 2 * 2, y: 2 * Math.floor((Number(p.id) - 1) / 2) })),
    body: { x1: -40.3, y1: -6.6, x2: 3.8, y2: 60.3 },
    plugs: false,
  },
  // Raspberry Pi publishes no output resistance: 40 Ω is a common estimate.
  gpio: { volts: 3.3, out: 40, pull: 50_000, pulldown: true, fixed: { 3: 1800, 5: 1800 }, max: 0.016 },
}]
