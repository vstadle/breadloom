import { moduleSymbol } from '../catalog/module.ts'
import type { ModulePin } from '../core/types.ts'
import type { BuiltPart } from './part.ts'

/**
 * Raspberry Pi Pico. The Pico W and the Pico 2 have the same 40 pins at the same places.
 * Sources: Raspberry Pi Pico Datasheet, figure 2 (pins), figure 3 (dimensions) and section 2.1 (voltages), at
 * datasheets.raspberrypi.com/pico/pico-datasheet.pdf; RP2040 Datasheet, section 5.5.3 (outputs and pulls), at
 * datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf.
 * Seen from above, the chip up. The names carry the default bus, and the ADC, which only three pins have.
 */
const FROM_1 = [
  'GP0 TX', 'GP1 RX', 'GND', 'GP2', 'GP3', 'GP4 SDA', 'GP5 SCL', 'GND', 'GP6', 'GP7',
  'GP8', 'GP9', 'GND', 'GP10', 'GP11', 'GP12', 'GP13', 'GND', 'GP14', 'GP15',
] as const
const FROM_21 = [
  'GP16 MISO', 'GP17 CS', 'GND', 'GP18 SCK', 'GP19 MOSI', 'GP20', 'GP21', 'GND', 'GP22', 'RUN',
  'GP26 ADC0', 'GP27 ADC1', 'AGND', 'GP28 ADC2', 'ADC_VREF', '3V3', '3V3_EN', 'GND', 'VSYS', 'VBUS',
] as const

const SPECIAL: Readonly<Record<string, Pick<ModulePin, 'type' | 'maxVolts'>>> = {
  GND: { type: 'ground' }, AGND: { type: 'ground' },
  '3V3': { type: 'power_out' },
  VBUS: { type: 'power_out' }, // the 5 V of the USB socket, there as soon as the cable is plugged in
  VSYS: { type: 'power_in', maxVolts: 5.5 },
  '3V3_EN': { type: 'input', maxVolts: 5.5 }, // pulled up to VSYS, not to 3.3 V
  RUN: { type: 'input', maxVolts: 3.3 }, ADC_VREF: { type: 'input', maxVolts: 3.3 },
}

const pinOf = (name: string, number: number): ModulePin => ({
  name, number: String(number), side: number <= 20 ? 'left' : 'right',
  ...(SPECIAL[name] ?? { type: 'bidi', maxVolts: 3.3 }),
  ...(name === 'GP4 SDA' && { role: 'sda' }), ...(name === 'GP5 SCL' && { role: 'scl' }),
})
/** Down the left side from pin 1 to 20, then down the right side from pin 40 to 21, the USB socket at the top. */
const pins: readonly ModulePin[] = [...FROM_1.map((n, i) => pinOf(n, i + 1)), ...FROM_21.map((n, i) => pinOf(n, i + 21)).reverse()]

/** Millimeters, from figure 3. */
const PITCH = 2.54, LENGTH = 51, WIDTH = 21, ROWS = 17.78
const mm = (v: number): number => v / 1.27
/** First pin of a row: the origin is near the middle, like the other boards. */
const X1 = -18
const alongX = mm((LENGTH - 19 * PITCH) / 2), alongY = mm((WIDTH - ROWS) / 2)

export const PICO: readonly BuiltPart[] = [{
  symbol: {
    ...moduleSymbol('pico', { name: 'Raspberry Pi Pico', pins }),
    // The analog ground is a plane of its own on the board, but the chip has a single ground.
    ties: [['33', '38']],
  },
  tile: { label: 'Raspberry Pi Pico', value: 'Pico', keywords: 'raspberry pi pico w 2 rp2040 rp2350 wifi carte microcontroleur' },
  // Lying down to sit across the gap of a breadboard: the USB socket on the left, pins 1 to 20 at the bottom. The socket
  // sticks out 1.3 mm further than the body, which is the board itself.
  footprint: {
    legs: [
      ...FROM_1.map((_, i) => ({ pin: String(i + 1), x: X1 + 2 * i, y: 0 })),
      ...FROM_21.map((_, i) => ({ pin: String(40 - i), x: X1 + 2 * i, y: -mm(ROWS) })),
    ],
    body: { x1: X1 - alongX, y1: -mm(ROWS) - alongY, x2: X1 + 38 + alongX, y2: alongY },
    plugs: true,
  },
  // At the default strength of 4 mA, figure 172 loses 0.45 V at 10 mA on Haut and 0.3 V on Bas: 45 and 30 Ω. The pulls are
  // given for 50 to 80 kΩ. 12 mA is the highest strength of the chip, and 50 mA the limit for all its pins together.
  gpio: { volts: 3.3, out: 40, pull: 65_000, pulldown: true, fixed: {}, max: 0.012 },
}]
