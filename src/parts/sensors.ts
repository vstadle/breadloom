import { moduleSymbol } from '../catalog/module.ts'
import type { ModulePin } from '../core/types.ts'
import type { BuiltPart } from './part.ts'
import { boardOnRow, gnd, scl, sda, vcc } from './pins.ts'

const io = (name: string, side: ModulePin['side'] = 'right', type: ModulePin['type'] = 'bidi'): ModulePin => ({ name, side, type })

/** Usual breakout boards, their pins in the printed order. */
export const SENSORS: readonly BuiltPart[] = [
  {
    symbol: moduleSymbol('bmp280', { name: 'BMP280 (4 broches)', pins: [vcc(), gnd, scl, sda] }),
    tile: { label: 'BMP280 4 broches', value: 'BMP280', keywords: 'bme280 temperature pression humidite capteur i2c' },
    footprint: boardOnRow(['VCC', 'GND', 'SCL', 'SDA'], 11),
    address: { low: 0x76 },
  },
  {
    // No regulator on this one: the chip itself takes 3.6 V at most (Bosch BST-BMP280-DS001, table 2).
    symbol: moduleSymbol('bmp280_6', { name: 'BMP280 (6 broches)', pins: [vcc('VCC', 3.6), gnd, scl, sda, io('CSB', 'right', 'input'), io('SDO', 'right', 'input')] }),
    tile: { label: 'BMP280 6 broches', value: 'GY-BMP280', keywords: 'gy-bmp280 bme280 temperature pression humidite capteur i2c csb sdo' },
    footprint: boardOnRow(['VCC', 'GND', 'SCL', 'SDA', 'CSB', 'SDO'], 9.5),
    address: { pin: 'SDO', low: 0x76, high: 0x77 },
  },
  {
    symbol: moduleSymbol('ads1015', {
      name: 'ADS1015 / ADS1115',
      // 5.5 V at most (TI ADS1015 datasheet, section 7.3).
      // ALRT only pulls its wire down: several can share one, so it is not a plain output.
      pins: [vcc('VDD'), gnd, scl, sda, io('ADDR', 'right', 'input'), io('ALRT'),
        io('A0', 'left', 'input'), io('A1', 'left', 'input'), io('A2', 'left', 'input'), io('A3', 'left', 'input')],
    }),
    tile: { label: 'ADS1015', value: 'ADS1015', keywords: 'ads1115 adc convertisseur analogique i2c' },
    footprint: boardOnRow(['VDD', 'GND', 'SCL', 'SDA', 'ADDR', 'ALRT', 'A0', 'A1', 'A2', 'A3'], 13.5),
    address: { pin: 'ADDR', low: 0x48, high: 0x49, sda: 0x4a, scl: 0x4b },
  },
  {
    symbol: moduleSymbol('yl69', { name: 'YL-69 (humidité du sol)', pins: [vcc(), gnd, io('AO', 'right', 'output'), io('DO', 'right', 'output')] }),
    tile: { label: 'YL-69', value: 'YL-69', keywords: 'humidite sol sonde moisture fc-28 capteur' },
    // The amplifier board, its two wires and the probe.
    footprint: boardOnRow(['VCC', 'GND', 'DO', 'AO'], 52),
  },
  {
    symbol: moduleSymbol('bh1750', { name: 'BH1750 (lumière)', pins: [vcc(), gnd, scl, sda, io('ADDR', 'right', 'input')] }),
    tile: { label: 'BH1750', value: 'BH1750', keywords: 'lumiere lux gy-302 capteur i2c' },
    footprint: boardOnRow(['VCC', 'GND', 'SCL', 'SDA', 'ADDR'], 11),
    address: { pin: 'ADDR', low: 0x23, high: 0x5c },
  },
]
