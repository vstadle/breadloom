import { moduleSymbol } from '../catalog/module.ts'
import type { ModulePin, Rect } from '../core/types.ts'
import type { Footprint } from '../wiring/footprints.ts'
import type { BuiltPart } from './part.ts'

/** Small modules. The order of the pins is the one seen from above, the side that is drawn. */

/** Sold for 3.3 to 5 V, unless said otherwise. */
const vcc = (name = 'VCC', maxVolts = 5.5): ModulePin => ({ name, side: 'top', type: 'power_in', maxVolts })
const gnd: ModulePin = { name: 'GND', side: 'bottom', type: 'ground' }

/** One row of pins, the first one at the left. `body` is given in millimeters, around the middle of the row. */
function rowOf(pins: readonly string[], mm: Rect, plugs = true): Footprint {
  const first = -2 * Math.floor((pins.length - 1) / 2)
  const middle = first + pins.length - 1
  const units = (v: number) => v / 1.27
  return {
    legs: pins.map((pin, i) => ({ pin, x: first + 2 * i, y: 0 })), plugs,
    body: { x1: middle + units(mm.x1), y1: units(mm.y1), x2: middle + units(mm.x2), y2: units(mm.y2) },
  }
}

/** The reader chip takes 3.6 V at most, and no more on its pins than on its supply (NXP MFRC522, tables 150 and 151). */
const RC522_IN = { side: 'left', type: 'input', maxVolts: 3.3 } as const

/**
 * The 0.96" screen is sold in two versions that look alike, with GND and VCC swapped: wired from the wrong one, it burns.
 * The header is at the top of the board, so that the text is upright. The usual address is 0x3C; the other one, 0x3D, takes
 * a soldered jumper: it is written in the value.
 */
const oled = (kind: string, name: string, order: readonly string[], tile: BuiltPart['tile']): BuiltPart => ({
  symbol: moduleSymbol(kind, { name, pins: [vcc(), gnd, { name: 'SCL', side: 'right', type: 'bidi', role: 'scl' }, { name: 'SDA', side: 'right', type: 'bidi', role: 'sda' }] }),
  tile, address: { low: 0x3c },
  footprint: rowOf(order, { x1: -13.5, y1: -1.7, x2: 13.5, y2: 25.3 }),
})
const SCREEN = 'ecran oled ssd1306 ssd1315 afficheur display screen 128x64 0.96 i2c'

export const BREAKOUTS: readonly BuiltPart[] = [
  {
    symbol: moduleSymbol('rc522', {
      name: 'RC522 (RFID)',
      pins: [
        // Printed SDA for the I2C mode of the chip, which this board doesn't use: with SPI, it is the chip select.
        { ...RC522_IN, id: 'SDA', name: 'SDA (SS)' }, { ...RC522_IN, name: 'SCK' }, { ...RC522_IN, name: 'MOSI' },
        // Let go when the board isn't selected: several can share it, so it is not a plain output.
        { name: 'MISO', side: 'right', type: 'bidi' },
        { name: 'IRQ', side: 'right', type: 'output' }, { ...RC522_IN, name: 'RST' },
        vcc('3.3V', 3.6), gnd,
      ],
    }),
    tile: { label: 'RFID RC522', value: 'RC522', keywords: 'rfid nfc badge lecteur carte reader mfrc522 13.56 spi' },
    footprint: rowOf(['SDA', 'SCK', 'MOSI', 'MISO', 'IRQ', 'GND', 'RST', '3.3V'], { x1: -19.8, y1: -57.9, x2: 20.2, y2: 1.6 }),
  },
  oled('oled', 'Écran OLED (GND en premier)', ['GND', 'VCC', 'SCL', 'SDA'], { label: 'Écran OLED', value: 'SSD1306', keywords: SCREEN }),
  oled('oled_vcc', 'Écran OLED (VCC en premier)', ['VCC', 'GND', 'SCL', 'SDA'], { label: 'Écran OLED VCC à gauche', value: 'SSD1306', keywords: SCREEN, hidden: true }),
  {
    // The heater needs 5 V, within 0.1 V (Winsen MQ-2), and about 150 mA. Both outputs then go up to 5 V: too much for a
    // Raspberry Pi or an ESP32.
    symbol: moduleSymbol('mq', { name: 'Capteur de gaz MQ', pins: [vcc('VCC', 5), gnd, { name: 'AO', side: 'right', type: 'output' }, { name: 'DO', side: 'right', type: 'output' }] }),
    tile: { label: 'Gaz MQ', value: 'MQ-2', keywords: 'capteur gaz gas fumee smoke alcool alcohol co co2 monoxyde methane butane gpl qualite air quality mq2 mq3 mq4 mq5 mq6 mq7 mq8 mq9 mq135' },
    // The names are printed underneath, where the row reads the other way round.
    footprint: rowOf(['VCC', 'GND', 'DO', 'AO'], { x1: -10.5, y1: -31, x2: 10.5, y2: 2 }),
  },
  {
    // Nothing is printed on it: brown for the ground, red for 4.8 to 6 V, orange for the signal, which 3.3 V usually drive.
    symbol: moduleSymbol('servo', { name: 'Servomoteur', pins: [vcc('VCC', 6), gnd, { name: 'PWM', side: 'left', type: 'input' }] }, 'M'),
    tile: { label: 'Servo SG90', value: 'SG90', keywords: 'servo servomoteur moteur motor sg90 mg90s 9g pwm' },
    // The connector at the end of its cable, drawn shorter than the 25 cm of the real one, then the servo from above.
    footprint: rowOf(['GND', 'VCC', 'PWM'], { x1: -5.9, y1: -44.9, x2: 5.9, y2: 1.8 }, false),
  },
]
