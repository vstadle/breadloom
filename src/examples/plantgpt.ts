import { pinsOf } from '../catalog/index.ts'
import { addPart, connect, setLabel, updateComponent } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import type { Id, Point, Rot, SchematicDoc } from '../core/types.ts'
import { addLayer } from '../layers/layers.ts'

/**
 * Sensor node of the Plant-GPT project, as built. The repo doesn't say which 3V3 and GND pins of the Pi are used: power
 * goes through symbols. The BMP280 is the 6-pin board. Its CSB and SDO pins stay free: the board itself holds CSB high,
 * which chooses I2C, and SDO low, which gives the address 0x76.
 */
export function plantGptNode(): SchematicDoc {
  let doc: SchematicDoc = emptyDoc('Nœud Plant-GPT')
  const part = (kind: string, value: string, x: number, y: number, rot: Rot = 0): Id => {
    const r = addPart(doc, { kind, value, pos: { x, y }, rot })
    doc = r.doc
    return r.id
  }
  const at = (id: Id, pin: string): Point => {
    const p = pinsOf(doc, doc.components[id]!).find((q) => q.def.id === pin)
    if (!p) throw new Error(`No pin ${pin} on ${doc.components[id]!.ref}`)
    return p.pos
  }
  const wire = (a: Id, pinA: string, b: Id, pinB: string) => { doc = connect(doc, at(a, pinA), at(b, pinB)) }
  /** Puts a power symbol two units away from a pin, along its direction, and wires it. */
  const power = (kind: 'gnd' | 'supply', id: Id, pin: string, dx = 0, dy = kind === 'gnd' ? 2 : -2) => {
    const p = at(id, pin)
    const symbol = part(kind, kind === 'supply' ? '3V3' : '', p.x + dx, p.y + dy)
    wire(id, pin, symbol, '1')
  }
  const label = (id: Id, pin: string, name: string) => { doc = setLabel(doc, at(id, pin), name) }

  const pi = part('rpi', 'Raspberry Pi 5', 0, 0)
  const air = part('bmp280_6', 'BMP280 (0x76)', -44, -34)
  const adc = part('ads1015', 'ADS1015 (0x48)', -44, -6)
  const soil = part('yl69', 'YL-69', -74, -6)
  const led = part('led_rgb_ca', '', -44, 24)
  const r1 = part('resistor', '220', -62, 22)

  wire(adc, 'SDA', pi, '3')
  wire(adc, 'SCL', pi, '5')
  wire(air, 'SDA', adc, 'SDA')
  wire(air, 'SCL', adc, 'SCL')
  wire(soil, 'AO', adc, 'A0')
  label(soil, 'DO', 'SOL_DO')
  label(pi, '11', 'SOL_DO')
  wire(r1, '2', led, 'R')
  label(r1, '1', 'LED_R')
  label(led, 'G', 'LED_V')
  label(led, 'B', 'LED_B')
  label(pi, '13', 'LED_R')
  label(pi, '15', 'LED_V')
  label(pi, '16', 'LED_B')

  for (const [id, pin] of [[air, 'VCC'], [adc, 'VDD'], [soil, 'VCC']] as const) power('supply', id, pin)
  for (const [id, pin] of [[air, 'GND'], [adc, 'GND'], [soil, 'GND']] as const) power('gnd', id, pin)
  power('gnd', adc, 'ADDR', 2, 4)
  power('supply', led, 'COM', 4, -2)
  power('supply', pi, '1', -4, -2)
  power('gnd', pi, '39', -4, 2)
  for (const [name, parts] of [['Humidité du sol', [soil, adc]], ['BMP280', [air]], ['LED', [led, r1]]] as const) doc = addLayer(doc, parts, name).doc
  return updateComponent(doc, pi, { ref: 'RPI1' })
}
