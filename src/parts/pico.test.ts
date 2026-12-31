import { describe, expect, it } from 'vitest'
import { defOf, searchCatalog } from '../catalog/index.ts'
import { circuit } from '../checks/testCircuit.ts'
import { updateComponent } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { computeNets, pinKey } from '../core/nets.ts'
import type { SchematicDoc } from '../core/types.ts'
import { explain } from '../simulation/explain.ts'
import { simulate } from '../simulation/simulate.ts'
import { addBoard, addToWiring, placePart } from '../wiring/place.ts'
import { footprintOf, legsOf } from '../wiring/footprints.ts'
import { contactsOf, isPlugged, newContacts, selfShorts } from '../wiring/nets.ts'
import { sameCircuit, syncViews } from '../wiring/sync.ts'

/** Figure 2 of the datasheet, pin 1 first. */
const PINOUT = [
  'GP0', 'GP1', 'GND', 'GP2', 'GP3', 'GP4', 'GP5', 'GND', 'GP6', 'GP7', 'GP8', 'GP9', 'GND', 'GP10', 'GP11', 'GP12', 'GP13', 'GND', 'GP14', 'GP15',
  'GP16', 'GP17', 'GND', 'GP18', 'GP19', 'GP20', 'GP21', 'GND', 'GP22', 'RUN', 'GP26', 'GP27', 'AGND', 'GP28', 'ADC_VREF', '3V3', '3V3_EN', 'GND', 'VSYS', 'VBUS',
]
const def = defOf(emptyDoc(), 'pico')
const pin = (number: number) => def.pins.find((p) => p.id === String(number))!

describe('the pins of the Raspberry Pi Pico', () => {
  it('are those of the datasheet', () => {
    expect(def.pins).toHaveLength(40)
    PINOUT.forEach((name, i) => {
      expect([pin(i + 1).number, pin(i + 1).name.split(' ')[0]]).toEqual([String(i + 1), name])
      const type = /GND/.test(name) ? 'ground' : /^GP/.test(name) ? 'bidi' : { '3V3': 'power_out', VBUS: 'power_out', VSYS: 'power_in' }[name] ?? 'input'
      expect([name, pin(i + 1).type]).toEqual([name, type])
      if (type === 'bidi') expect(pin(i + 1).maxVolts).toBe(3.3)
    })
    expect(def.pins.filter((p) => p.role).map((p) => [p.number, p.role])).toEqual([['6', 'sda'], ['7', 'scl']])
  })
  it('go down the left side and up the right one on the symbol', () => {
    const column = (dir: 0 | 2) => def.pins.filter((p) => p.dir === dir).sort((a, b) => a.pos.y - b.pos.y).map((p) => Number(p.number))
    expect(column(2)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
    expect(column(0)).toEqual(Array.from({ length: 20 }, (_, i) => 40 - i))
  })
  it('are 17.78 mm apart, 20 on each side, face to face', () => {
    const { legs, body, plugs } = footprintOf(emptyDoc(), 'pico')
    expect(plugs).toBe(true)
    expect(legs.map((l) => l.pin).sort()).toEqual(def.pins.map((p) => p.id).sort())
    const at = (n: number) => legs.find((l) => l.pin === String(n))!
    for (let n = 1; n <= 20; n++) expect([at(n).x - at(1).x, at(41 - n).x - at(n).x, at(n).y - at(41 - n).y]).toEqual([2 * (n - 1), 0, 14])
    expect([(body.x2 - body.x1) * 1.27, (body.y2 - body.y1) * 1.27].map((v) => Math.round(v * 100) / 100)).toEqual([51, 21])
  })
  it('come after the Raspberry Pi 5 when one looks for a Raspberry Pi', () => {
    expect(searchCatalog('raspberry pi').slice(0, 2).map((h) => h.kind)).toEqual(['rpi', 'pico'])
    for (const query of ['pico', 'rp2040', 'pico w']) expect(searchCatalog(query)[0]?.kind).toBe('pico')
  })
})

describe('the Pico on a breadboard', () => {
  /** The breadboard has its first hole at the origin. */
  const bench = () => {
    const { doc, id } = addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 })
    return { doc, origin: doc.wiring.boards[id]!.pos }
  }
  const holesOf = (doc: SchematicDoc, id: string) => legsOf(doc, doc.components[id]!, doc.wiring.parts[id]!).map((l) => contactsOf(doc).nodeAt(l.pos))
  it('sits across the gap without joining two pins', () => {
    const { doc, origin } = bench()
    // Pin 1 in rows e to a. The third place, c, is the one that leaves two free rows on each side.
    for (const y of [14, 16, 18, 20, 22]) {
      const placed = addToWiring(doc, { kind: 'pico', value: 'Pico' }, { x: origin.x + 22, y: origin.y + y })
      const strips = holesOf(placed.doc, placed.id)
      expect(strips.filter((s) => s.startsWith('@'))).toEqual([])
      expect(new Set(strips).size).toBe(40)
      expect([selfShorts(doc, placed.doc), newContacts(doc, placed.doc)]).toEqual([[], []])
    }
  })
  it('finds its place by itself', () => {
    const { doc } = bench()
    const added = addToWiring(doc, { kind: 'pico', value: 'Pico' }, { x: 200, y: 200 })
    const placed = placePart(added.doc, added.id)
    expect(isPlugged(placed, added.id)).toBe(true)
    expect(new Set(holesOf(placed, added.id)).size).toBe(40)
    expect(selfShorts(doc, placed)).toEqual([])
  })
  it('keeps both views alike with its wires', () => {
    const c = circuit()
    c.add('U1', 'pico', 'Pico')
    c.add('U2', 'bmp280_6')
    c.net('SDA', 'U1.6', 'U2.SDA')
    c.net('SCL', 'U1.7', 'U2.SCL')
    c.net('PLUS', 'U1.36', 'U2.VCC')
    c.net('MOINS', 'U1.38', 'U2.GND')
    const doc = syncViews(null, c.doc, 'schematic')
    expect(sameCircuit(doc)).toBe(true)
    expect(selfShorts(emptyDoc(), doc)).toEqual([])
  })
})

describe('a circuit around the Pico', () => {
  const withPico = () => {
    const c = circuit()
    c.add('U1', 'pico', 'Pico')
    return c
  }
  it('raises no alert when it is right', () => {
    expect(withPico().found()).toEqual([])
    const c = withPico()
    c.add('U2', 'bmp280_6')
    c.power('3V3', 'U1.36', 'U2.VCC')
    c.power('GND', 'U1.38', 'U2.GND')
    c.net('SDA', 'U1.6', 'U2.SDA')
    c.net('SCL', 'U1.7', 'U2.SCL')
    expect(c.found()).toEqual([])
  })
  it('feeds a 5 V part from the USB socket', () => {
    const c = withPico()
    c.add('U2', 'yl69')
    c.net('PLUS', 'U1.40', 'U2.VCC')
    c.net('MOINS', 'U1.23', 'U2.GND')
    expect(c.found()).toEqual([])
    c.power('5V', 'U1.40')
    expect(c.found()).toEqual([])
  })
  it('takes 5 V on VSYS, not on a GPIO, nor 9 V anywhere', () => {
    const at = (volts: string, target: string) => {
      const c = withPico()
      c.power(volts, target)
      c.power('GND', 'U1.38')
      return c.found()
    }
    expect(at('5V', 'U1.39')).toEqual([])
    expect(at('5V', 'U1.20')).toEqual(['error volts'])
    expect(at('5V', 'U1.30')).toContain('error volts')
    expect(at('9V', 'U1.39')).toEqual(['error volts'])
    expect(at('5V', 'U1.36')).toEqual(['error short'])
  })
  it('tells SDA and SCL when they are swapped', () => {
    const c = withPico()
    c.add('U2', 'bmp280_6')
    c.power('3V3', 'U1.36', 'U2.VCC')
    c.power('GND', 'U1.38', 'U2.GND')
    c.net('A', 'U1.6', 'U2.SCL')
    c.net('B', 'U1.7', 'U2.SDA')
    expect(c.found()).toEqual(['error i2cswap'])
  })
  it('joins all its grounds, the analog one included', () => {
    const c = withPico()
    const { ofPin } = computeNets(c.doc)
    const nets = [3, 8, 13, 18, 23, 28, 33, 38].map((n) => ofPin.get(pinKey(c.ids.U1!, String(n))))
    expect(new Set(nets).size).toBe(1)
    expect(nets[0]).toBeDefined()
  })
  it('lights a LED with GP15, and says how', () => {
    const c = withPico()
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    c.net('X', 'U1.20', 'R1.1')
    c.net('Y', 'R1.2', 'D1.A')
    c.net('Z', 'D1.K', 'U1.18')
    const led = c.ids.D1!, off = explain(c.doc)
    expect(off.dark).toEqual([{ component: led, color: 'A', reason: 'GP15 est en entrée : il ne commande rien.', actions: [{ type: 'gpio', component: c.ids.U1!, pin: '20', state: 'high' }] }])
    expect(off.drives.get(pinKey(c.ids.U1!, '20'))).toEqual([{ component: led, color: 'A', on: 'high' }])
    c.change((d) => updateComponent(d, c.ids.U1!, { props: { 'pin:20': 'high' } }))
    const on = simulate(c.doc)
    expect([on.problem, on.warnings, on.skipped]).toEqual([null, [], []])
    expect((on.amps.get(pinKey(led, 'A')) ?? 0) * 1000).toBeCloseTo(5.2, 0) // (3.3 - 1.9) V through 220 + 40 Ω
    expect(explain(c.doc).dark).toEqual([])
  })
  it('gives 3.3 V on its 3V3 pin', () => {
    const c = withPico()
    c.add('R1', 'resistor', '1k')
    c.net('PLUS', 'U1.36', 'R1.1')
    c.net('MOINS', 'U1.38', 'R1.2')
    expect(simulate(c.doc).volts.get(computeNets(c.doc).ofPin.get(pinKey(c.ids.R1!, '1'))!)).toBeCloseTo(3.3, 2)
  })
})
