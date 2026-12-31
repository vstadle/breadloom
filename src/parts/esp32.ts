import { moduleSymbol } from '../catalog/module.ts'
import type { ModulePin } from '../core/types.ts'
import type { Leg } from '../wiring/footprints.ts'
import type { BuiltPart, Model } from './part.ts'

/**
 * ESP32 development boards, in their two usual forms. Seen from above, antenna up and USB socket down, pins from top to
 * bottom. Checked on:
 * - 38 pins, ESP32-DevKitC V4: Espressif user guide (tables J2 and J3) and its drawing with dimensions,
 *   docs.espressif.com/projects/esp-dev-kits and dl.espressif.com/dl/schematics/esp32_devkitc_v4_dimensions.pdf
 * - 30 pins, DOIT DevKit V1: circuitstate.com/esp32dkpinref, mischianti.org (photo of the board) and espboards.dev (drawing
 *   to scale), which agree on every pin.
 * A pin has the same id on both boards when it is the same signal: changing board keeps the wires.
 */
const SIDES = {
  esp32_30: {
    left: ['EN', '36', '39', '34', '35', '32', '33', '25', '26', '27', '14', '12', '13', 'GND', '5V'],
    right: ['23', '22', '1', '3', '21', '19', '18', '5', '17', '16', '4', '2', '15', 'GND#2', '3V3'],
  },
  esp32_38: {
    left: ['3V3', 'EN', '36', '39', '34', '35', '32', '33', '25', '26', '27', '14', '12', 'GND', '13', '9', '10', '11', '5V'],
    right: ['GND#2', '23', '22', '1', '3', '21', 'GND#3', '19', '18', '5', '17', '16', '4', '0', '2', '15', '8', '7', '6'],
  },
} as const
export type Kind = keyof typeof SIDES

/** Usual role of a GPIO, written after its number. */
const ROLES: Readonly<Record<string, string>> = {
  0: 'BOOT', 1: 'TX0', 3: 'RX0', 5: 'CS', 6: 'CLK', 7: 'SD0', 8: 'SD1', 9: 'SD2', 10: 'SD3', 11: 'CMD', 16: 'RX2', 17: 'TX2', 18: 'SCK', 19: 'MISO', 21: 'SDA', 22: 'SCL',
  23: 'MOSI', 25: 'DAC1', 26: 'DAC2', 36: 'VP', 39: 'VN',
}

const SILK: Readonly<Record<Kind, Readonly<Record<string, string>>>> = {
  // VIN is what the other board calls 5V: the supply before the regulator.
  esp32_30: { 1: 'TX0', 3: 'RX0', 16: 'RX2', 17: 'TX2', 36: 'VP', 39: 'VN', '5V': 'VIN' },
  // Espressif prints D0 to D3 for the memory. SD0 to SD3, as on the clones, can't be taken for GPIO0 to GPIO3.
  esp32_38: { 1: 'TX', 3: 'RX', 6: 'CLK', 7: 'SD0', 8: 'SD1', 9: 'SD2', 10: 'SD3', 11: 'CMD', 36: 'VP', 39: 'VN' },
}
/** What is written beside a pin on the board itself: "D21" on one, "21" on the other. */
export const printed = (kind: Kind, pin: string): string =>
  SILK[kind][pin] ?? (kind === 'esp32_30' ? pin.replace(/^\d+$/, 'D$&') : pin).replace(/#.*/, '')

function pinOf(kind: Kind, id: string, side: ModulePin['side']): ModulePin {
  if (id.startsWith('GND')) return { id, name: 'GND', side, type: 'ground' }
  if (id === '3V3') return { id, name: id, side, type: 'power_out' }
  // Fed by the USB socket through a diode: about 5 V comes out of it, or goes in when the board is powered from there.
  // VIN goes to an AMS1117, which takes 15 V at most (Advanced Monolithic Systems) and gets hot well before.
  if (id === '5V') return { id, name: printed(kind, id), side, type: 'power_in', ...(kind === 'esp32_30' && { maxVolts: 12 }) }
  if (id === 'EN') return { id, name: id, side, type: 'input', maxVolts: 3.3 }
  const number = Number(id), role = ROLES[id]
  return {
    id, name: `GPIO${id}${role ? ` ${role}` : ''}`, side, maxVolts: 3.3,
    // 6 to 11 talk to the memory that holds the program: nothing may be connected there. 34 and up can only read.
    type: number >= 6 && number <= 11 ? 'nc' : number >= 34 ? 'input' : 'bidi',
    ...(role === 'SDA' ? { role: 'sda' } as const : role === 'SCL' ? { role: 'scl' } as const : {}),
  }
}

const mm = (v: number): number => v / 1.27
/** Both boards have their two rows one inch apart: on a breadboard, a single hole is left beside one of the rows. */
const ROWS = 20

/** The outline beyond the pins, in millimeters: towards the USB socket, towards the antenna, and on the sides. */
export const OUTLINE: Readonly<Record<Kind, { readonly usb: number; readonly antenna: number; readonly side: number }>> = {
  esp32_30: { usb: 9.9, antenna: 5.99, side: 1.465 }, // 51.45 x 28.33 mm
  esp32_38: { usb: 1.29, antenna: 7.29, side: 1.27 }, // 48.26 x 27.94 mm, and the antenna sticks out by 6 mm
}

/** Lying on its side, USB socket on the left: the left side of the board is then the top row. */
function board(kind: Kind, name: string, tile: BuiltPart['tile']): BuiltPart {
  const { left, right } = SIDES[kind]
  const first = -2 * Math.floor((left.length - 1) / 2)
  const row = (pins: readonly string[], y: number): Leg[] => [...pins].reverse().map((pin, i) => ({ pin, x: first + 2 * i, y }))
  const { usb, antenna, side } = OUTLINE[kind]
  return {
    symbol: moduleSymbol(kind, { name, pins: [...left.map((id) => pinOf(kind, id, 'left')), ...right.map((id) => pinOf(kind, id, 'right'))] }),
    tile,
    footprint: {
      legs: [...row(left, -ROWS), ...row(right, 0)], plugs: true,
      body: { x1: first - mm(usb), y1: -ROWS - mm(side), x2: first + 2 * (left.length - 1) + mm(antenna), y2: mm(side) },
    },
    // ESP32 datasheet, DC characteristics: 0.66 V lost at 40 mA with the strongest setting, so twice the resistance with the
    // usual one (GPIO_DRIVE_CAP_DEFAULT, about 20 mA). Pull-up and pull-down: 45 kΩ.
    gpio: { volts: 3.3, out: 33, pull: 45_000, pulldown: true, fixed: {}, max: 0.02 },
  }
}

const KEYWORDS = 'esp32 devkit devkitc doit nodemcu wroom esp-32 wifi bluetooth ble carte board microcontroleur microcontroller'

export const ESP32: readonly BuiltPart[] = [
  board('esp32_30', 'ESP32 DevKit (30 broches)', { label: 'ESP32 30 broches', value: 'ESP32', keywords: `${KEYWORDS} v1 30 pins` }),
  board('esp32_38', 'ESP32 DevKit (38 broches)', { label: 'ESP32 38 broches', value: 'ESP32', keywords: `${KEYWORDS} v4 38 pins` }),
]
export const ESP32_MODELS: readonly Model[] = [{ kind: 'esp32_30', label: '30 broches' }, { kind: 'esp32_38', label: '38 broches' }]
