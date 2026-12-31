import { describe, expect, it } from 'vitest'
import { defOf, searchCatalog } from '../catalog/index.ts'
import { findIssues } from '../checks/issues.ts'
import { circuit } from '../checks/testCircuit.ts'
import { addPart, updateComponent } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { computeNets } from '../core/nets.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { explain } from '../simulation/explain.ts'
import { simulate } from '../simulation/simulate.ts'
import { holeAt } from '../wiring/boards.ts'
import { addBoard, addToWiring } from '../wiring/place.ts'
import { footprintOf, legsOf } from '../wiring/footprints.ts'
import { changeKind } from '../wiring/model.ts'
import { isPlugged, newContacts, selfShorts } from '../wiring/nets.ts'
import { sameCircuit, syncViews } from '../wiring/sync.ts'
import { printed } from './esp32.ts'

/** As printed on the boards, antenna up and USB socket down, from top to bottom. */
const PRINTED = {
  esp32_30: {
    left: 'EN VP VN D34 D35 D32 D33 D25 D26 D27 D14 D12 D13 GND VIN',
    right: 'D23 D22 TX0 RX0 D21 D19 D18 D5 TX2 RX2 D4 D2 D15 GND 3V3',
  },
  esp32_38: {
    left: '3V3 EN VP VN 34 35 32 33 25 26 27 14 12 GND 13 SD2 SD3 CMD 5V',
    right: 'GND 23 22 TX RX 21 GND 19 18 5 17 16 4 0 2 15 SD1 SD0 CLK',
  },
} as const
/** What Espressif says of the names that aren't a number. */
const NUMBERS: Record<string, number> = { VP: 36, VN: 39, TX: 1, RX: 3, TX0: 1, RX0: 3, TX2: 17, RX2: 16, CLK: 6, SD0: 7, SD1: 8, SD2: 9, SD3: 10, CMD: 11 }
const KINDS = ['esp32_30', 'esp32_38'] as const
const NONE = { customModules: [] }
const circuitOf = (doc: SchematicDoc): string[] => computeNets(doc).nets
  .map((n) => n.pins.filter((p) => !defOf(doc, doc.components[p.component]!.kind).netName).map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).sort().join(' '))
  .filter((t) => t.includes(' ')).sort()

describe.each(KINDS)('%s', (kind) => {
  const def = defOf(NONE, kind)
  const { legs, body } = footprintOf(NONE, kind)

  it('has the pins of the real board, on the right side and in the right order', () => {
    const side = (left: boolean) => def.pins.filter((p) => p.pos.x < 0 === left).sort((a, b) => a.pos.y - b.pos.y)
    for (const left of [true, false]) {
      const words = PRINTED[kind][left ? 'left' : 'right'].split(' ')
      expect(side(left).map((p) => printed(kind, p.id))).toEqual(words)
      for (const [i, p] of side(left).entries()) {
        const word = words[i]!, number = NUMBERS[word] ?? (/^D?\d+$/.test(word) ? Number(word.replace('D', '')) : null)
        if (number !== null) expect([p.id, p.name.split(' ')[0]]).toEqual([String(number), `GPIO${number}`])
      }
    }
  })

  it('says what each pin can do', () => {
    const type = (t: string) => def.pins.filter((p) => p.type === t).map((p) => p.id).sort()
    expect(type('input')).toEqual(['34', '35', '36', '39', 'EN'])
    expect(type('nc')).toEqual(kind === 'esp32_38' ? ['10', '11', '6', '7', '8', '9'] : [])
    expect([type('power_out'), type('power_in')]).toEqual([['3V3'], ['5V']])
    expect(def.pins.filter((p) => p.type === 'bidi' || p.type === 'input').every((p) => p.maxVolts === 3.3)).toBe(true)
    expect(def.pins.filter((p) => p.role).map((p) => `${p.id} ${p.role}`).sort()).toEqual(['21 sda', '22 scl'])
  })

  it('has its legs where the real one has, lying with the USB socket on the left', () => {
    expect(legs.map((l) => l.pin).sort()).toEqual(def.pins.map((p) => p.id).sort())
    const row = (y: number) => legs.filter((l) => l.y === y).sort((a, b) => a.x - b.x)
    const words = (y: number) => row(y).map((l) => printed(kind, l.pin)).join(' ')
    const backwards = (text: string) => text.split(' ').reverse().join(' ')
    expect([words(-20), words(0)]).toEqual([backwards(PRINTED[kind].left), backwards(PRINTED[kind].right)])
    for (const y of [-20, 0]) row(y).forEach((l, i, all) => { if (i) expect(l.x - all[i - 1]!.x).toBe(2) })
    const [w, h] = [(body.x2 - body.x1) * 1.27, (body.y2 - body.y1) * 1.27]
    expect(w).toBeCloseTo(kind === 'esp32_30' ? 51.45 : 48.26 + 6.04, 1)
    expect(h).toBeCloseTo(kind === 'esp32_30' ? 28.33 : 27.94, 1)
  })

  it('straddles the gap of a breadboard, without any contact', () => {
    const board = addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 })
    const chip = addPart(board.doc, { kind, value: 'ESP32', pos: { x: 0, y: 0 } })
    const doc = syncViews(board.doc, chip.doc, 'schematic')
    expect(isPlugged(doc, chip.id)).toBe(true)
    const holes = legsOf(doc, doc.components[chip.id]!, doc.wiring.parts[chip.id]!).map((l) => holeAt(doc.wiring, l.pos)?.strip)
    expect(new Set(holes).size).toBe(legs.length)
    expect(holes.every((s) => s && !/[+-]$/.test(s))).toBe(true)
    expect([selfShorts(board.doc, doc), newContacts(board.doc, doc)]).toEqual([[], []])
    // By hand, in rows i and a, which leaves row j free instead of row a.
    const { pos } = board.doc.wiring.boards[board.id]!
    const low = addToWiring(board.doc, { kind, value: 'ESP32' }, { x: pos.x + 24, y: pos.y + 22 })
    expect(legsOf(low.doc, low.doc.components[low.id]!, low.doc.wiring.parts[low.id]!).every((l) => holeAt(low.doc.wiring, l.pos))).toBe(true)
    expect(selfShorts(board.doc, low.doc)).toEqual([])
  })

  it('works with an I2C sensor on 21 and 22, powered by its 3V3', () => {
    const c = circuit()
    c.add('U1', kind, 'ESP32')
    c.add('U2', 'bmp280_6', 'BMP280')
    c.net('SDA', 'U1.21', 'U2.SDA')
    c.net('SCL', 'U1.22', 'U2.SCL')
    c.power('3V3', 'U1.3V3', 'U2.VCC')
    c.power('GND', 'U1.GND', 'U2.GND')
    expect(c.found()).toEqual([])
    const doc = syncViews(null, c.doc, 'schematic')
    expect(sameCircuit(doc)).toBe(true)
  })

  it('warns when 5 V reaches a pin', () => {
    for (const pin of ['4', '34']) {
      const c = circuit()
      c.add('U1', kind, 'ESP32')
      c.power('5V', `U1.${pin}`)
      c.power('GND', 'U1.GND')
      expect(findIssues(c.doc).filter((i) => i.level === 'error').map((i) => i.title)).toEqual([`5 V sur ${defOf(c.doc, kind).pins.find((p) => p.id === pin)!.name} de U1 (ESP32)`])
    }
  })

  it('lights a LED in the simulation, and says how', () => {
    const c = circuit()
    c.add('U1', kind, 'ESP32')
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    c.net('LED', 'U1.2', 'U1.34', 'R1.1')
    c.net('A', 'R1.2', 'D1.A')
    c.power('GND', 'D1.K', 'U1.GND')
    const id = c.ids.U1!
    const off = simulate(c.doc)
    expect(off.problem).toBeNull()
    expect(off.gpios.map((g) => g.name)).toEqual(['GPIO2']) // 34 can't command anything
    const { dark, drives } = explain(c.doc)
    expect(dark).toEqual([{ component: c.ids.D1!, color: 'A', reason: 'GPIO2 est en entrée : il ne commande rien.', actions: [{ type: 'gpio', component: id, pin: '2', state: 'high' }] }])
    expect(drives.get(`${id}/2`)).toEqual([{ component: c.ids.D1!, color: 'A', on: 'high' }])
    const on = simulate(updateComponent(c.doc, id, { props: { 'pin:2': 'high' } }))
    expect((on.amps.get(`${c.ids.R1!}/1`) ?? 0) * 1000).toBeCloseTo(5.4, 0)
    expect(on.warnings).toEqual([])
  })
})

describe('both boards', () => {
  it('give the same id to the same signal', () => {
    const pinsOf = (kind: string) => new Map(defOf(NONE, kind).pins.map((p) => [p.id, p]))
    const short = pinsOf('esp32_30'), long = pinsOf('esp32_38')
    for (const [id, p] of short) {
      expect(long.get(id)?.type).toBe(p.type)
      if (id !== '5V') expect(long.get(id)!.name).toBe(p.name)
    }
    expect([...long.keys()].filter((id) => !short.has(id)).sort()).toEqual(['0', '10', '11', '6', '7', '8', '9', 'GND#3'])
  })

  it('can take the place of each other with their wires', () => {
    const c = circuit()
    c.add('U1', 'esp32_30', 'ESP32')
    c.add('U2', 'bmp280_6', 'BMP280')
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    c.net('SDA', 'U1.21', 'U2.SDA')
    c.net('SCL', 'U1.22', 'U2.SCL')
    c.net('LED', 'U1.2', 'R1.1')
    c.net('A', 'R1.2', 'D1.A')
    c.power('3V3', 'U1.3V3', 'U2.VCC')
    c.power('GND', 'U1.GND', 'U2.GND', 'D1.K')
    const doc = syncViews(null, c.doc, 'schematic'), id: Id = c.ids.U1!
    const long = changeKind(doc, id, 'esp32_38')!
    // The ground pins are one: the longer board has a third.
    const plain = (d: SchematicDoc) => circuitOf(d).map((t) => t.replace(/ ?U1\.GND#\d/g, '').trim()).sort()
    expect(long.components[id]!.kind).toBe('esp32_38')
    expect(plain(long)).toEqual(plain(doc))
    expect(sameCircuit(long)).toBe(true)
    const back = changeKind(long, id, 'esp32_30')!
    expect(plain(back)).toEqual(plain(doc))
    expect(sameCircuit(back)).toBe(true)
  })

  it('are both offered by the search', () => {
    for (const query of ['esp32', 'esp32 devkit', 'nodemcu', 'wroom']) expect(searchCatalog(query).slice(0, 2).map((h) => h.kind).sort()).toEqual([...KINDS])
  })
})

it('warns when a wire goes to a pin that the memory of the board uses', () => {
  const c = circuit()
  c.add('U1', 'esp32_38', 'ESP32')
  c.add('D1', 'led', 'rouge')
  c.add('R1', 'resistor', '220')
  const flash = defOf(c.doc, 'esp32_38').pins.find((p) => p.type === 'nc')!
  c.net('X', `U1.${flash.id}`, 'R1.1')
  c.net('Y', 'R1.2', 'D1.A')
  c.power('GND', 'D1.K', 'U1.GND')
  expect(findIssues(c.doc).map((i) => i.id).filter((i) => i.startsWith('reserved:'))).toHaveLength(1)
})
