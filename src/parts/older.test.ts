import { describe, expect, it } from 'vitest'
import { CATALOG, defOf, searchCatalog } from '../catalog/index.ts'
import { GPIO } from '../simulation/models.ts'
import { footprintOf } from '../wiring/footprints.ts'
import { partOf } from './index.ts'

/**
 * The boards that were there first. Saved schematics hold their kind, their value and the ids of their pins, and their wires
 * end where the pins and the legs are: what is written here must never change.
 */

type Place = readonly [pin: string, x: number, y: number]
/** Pins 2 units apart, from a first place. */
const across = (x: number, pins: string): Place[] => pins.split(' ').map((pin, i) => [pin, x + 2 * i, 0])
const down = (x: number, y: number, pins: string): Place[] => pins.split(' ').map((pin, i) => [pin, x, y + 2 * i])

const ODD = '1 3 5 7 9 11 13 15 17 19 21 23 25 27 29 31 33 35 37 39', EVEN = '2 4 6 8 10 12 14 16 18 20 22 24 26 28 30 32 34 36 38 40'

/** In the order of the tiles. `pins` is the order of the symbol, `legs` the place of each one on the real board. */
const BOARDS: Readonly<Record<string, { tile: readonly [label: string, value: string]; pins: string; legs: readonly Place[]; plugs: boolean; address?: object; gpio?: object }>> = {
  rpi: {
    tile: ['Raspberry Pi', 'Raspberry Pi 5'], plugs: false,
    pins: `${ODD} ${EVEN}`,
    legs: [...down(0, 0, ODD), ...down(2, 0, EVEN)],
    gpio: { volts: 3.3, out: 40, pull: 50_000, pulldown: true, fixed: { 3: 1800, 5: 1800 }, max: 0.016 },
  },
  uno: {
    tile: ['Arduino Uno', 'Arduino Uno'], plugs: false,
    pins: 'IOREF RESET 3V3 5V GND GND#2 VIN A0 A1 A2 A3 A4 A5 SCL SDA AREF GND#3 D13 D12 D11 D10 D9 D8 D7 D6 D5 D4 D3 D2 D1 D0',
    legs: [
      ...down(-18, -2, 'IOREF RESET 3V3 5V GND GND#2 VIN'), ...down(-18, 14, 'A0 A1 A2 A3 A4 A5'),
      ...down(20, -11, 'SCL SDA AREF GND#3 D13 D12 D11 D10 D9 D8'), ...down(20, 10, 'D7 D6 D5 D4 D3 D2 D1 D0'),
    ],
    gpio: { volts: 5, out: 25, pull: 35_000, pulldown: false, fixed: {}, max: 0.02, inject: 0.001 },
  },
  bmp280: {
    tile: ['BMP280 4 broches', 'BMP280'], plugs: true,
    pins: 'SCL SDA VCC GND', legs: across(-2, 'VCC GND SCL SDA'), address: { low: 0x76 },
  },
  bmp280_6: {
    tile: ['BMP280 6 broches', 'GY-BMP280'], plugs: true,
    pins: 'SCL SDA CSB SDO VCC GND', legs: across(-4, 'VCC GND SCL SDA CSB SDO'), address: { pin: 'SDO', low: 0x76, high: 0x77 },
  },
  ads1015: {
    tile: ['ADS1015', 'ADS1015'], plugs: true,
    pins: 'A0 A1 A2 A3 SCL SDA ADDR ALRT VDD GND', legs: across(-8, 'VDD GND SCL SDA ADDR ALRT A0 A1 A2 A3'),
    address: { pin: 'ADDR', low: 0x48, high: 0x49, sda: 0x4a, scl: 0x4b },
  },
  yl69: { tile: ['YL-69', 'YL-69'], plugs: true, pins: 'AO DO VCC GND', legs: across(-2, 'VCC GND DO AO') },
  bh1750: {
    tile: ['BH1750', 'BH1750'], plugs: true,
    pins: 'SCL SDA ADDR VCC GND', legs: across(-4, 'VCC GND SCL SDA ADDR'), address: { pin: 'ADDR', low: 0x23, high: 0x5c },
  },
}
const NONE = { customModules: [] }

describe.each(Object.entries(BOARDS))('%s', (kind, board) => {
  it('keeps the ids of its pins, in the same order', () => {
    expect(defOf(NONE, kind).pins.map((p) => p.id).join(' ')).toBe(board.pins)
  })
  it('keeps its legs at the same places', () => {
    const { legs, plugs } = footprintOf(NONE, kind)
    expect(legs.map((l) => [l.pin, l.x, l.y])).toEqual(board.legs)
    expect(plugs).toBe(board.plugs)
  })
  it('keeps its address and its GPIO', () => {
    expect([partOf(kind)?.address, GPIO[kind]]).toEqual([board.address, board.gpio])
  })
})

describe('the tiles of the older boards', () => {
  it('come first among the modules, with the same names and values', () => {
    const tiles = CATALOG.find((g) => g.name === 'Modules')!.items.slice(0, 7)
    expect(tiles.map((i) => [i.kind, i.label, i.value])).toEqual(Object.entries(BOARDS).map(([kind, { tile }]) => [kind, ...tile]))
  })
  it('are found by what they do', () => {
    for (const [word, kind] of [['rpi', 'rpi'], ['atmega', 'uno'], ['bme280', 'bmp280'], ['csb', 'bmp280_6'], ['adc', 'ads1015'], ['humidité sol', 'yl69'], ['lumière lux', 'bh1750']] as const) {
      expect([word, searchCatalog(word)[0]?.kind]).toEqual([word, kind])
    }
  })
})
