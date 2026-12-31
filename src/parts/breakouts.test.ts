import { describe, expect, it } from 'vitest'
import { searchCatalog } from '../catalog/index.ts'
import { circuit, withPi } from '../checks/testCircuit.ts'
import { addPart } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { computeNets } from '../core/nets.ts'
import { simulate } from '../simulation/simulate.ts'
import { addBoard, addToWiring } from '../wiring/place.ts'
import { contactsOf, isPlugged, selfShorts } from '../wiring/nets.ts'
import { sameCircuit, syncViews } from '../wiring/sync.ts'
import { BREAKOUTS } from './breakouts.ts'

/** Names from left to right, the drawn side up, and the size of the board in millimeters. Checked against photos and datasheets. */
const BOARDS: Readonly<Record<string, { row: string; mm: readonly [number, number] }>> = {
  rc522: { row: 'SDA (SS), SCK, MOSI, MISO, IRQ, GND, RST, 3.3V', mm: [40, 59.5] },
  oled: { row: 'GND, VCC, SCL, SDA', mm: [27, 27] },
  oled_vcc: { row: 'VCC, GND, SCL, SDA', mm: [27, 27] },
  mq: { row: 'VCC, GND, DO, AO', mm: [21, 33] },
  servo: { row: 'GND, VCC, PWM', mm: [11.8, 46.7] }, // with its cable
}

describe('the small modules', () => {
  it('have their pins in the printed order, 2.54 mm apart, and their real size', () => {
    expect(BREAKOUTS.map((p) => p.symbol.kind)).toEqual(Object.keys(BOARDS))
    for (const { symbol, footprint: f } of BREAKOUTS) {
      const { row, mm } = BOARDS[symbol.kind]!
      expect(f.legs.map((l) => symbol.pins.find((p) => p.id === l.pin)!.name).join(', ')).toBe(row)
      expect(f.legs.map((l) => l.pin).sort()).toEqual(symbol.pins.map((p) => p.id).sort())
      expect(f.legs.every((l, i) => l.y === 0 && l.x === f.legs[0]!.x + 2 * i && l.x % 2 === 0)).toBe(true)
      expect((f.body.x2 - f.body.x1) * 1.27).toBeCloseTo(mm[0], 1)
      expect((f.body.y2 - f.body.y1) * 1.27).toBeCloseTo(mm[1], 1)
      for (const l of f.legs) expect(l.x > f.body.x1 && l.x < f.body.x2 && f.body.y1 < 0 && f.body.y2 > 0).toBe(true)
    }
  })

  it('go into a breadboard without joining their pins, but for the servo and its connector', () => {
    for (const { symbol } of BREAKOUTS) {
      const board = addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 })
      const { pos } = board.doc.wiring.boards[board.id]!
      const placed = addToWiring(board.doc, { kind: symbol.kind, value: '' }, { x: pos.x + 30, y: pos.y + 4 })
      expect(selfShorts(board.doc, placed.doc)).toEqual([])
      expect(isPlugged(placed.doc, placed.id)).toBe(symbol.kind !== 'servo')
      expect([...contactsOf(placed.doc).legsAtNode.values()].every((legs) => legs.length === 1)).toBe(true)
      // Placed by the application, from the schematic.
      const { doc } = addPart(emptyDoc(), { kind: symbol.kind, value: '', pos: { x: 0, y: 0 } })
      const both = syncViews(null, doc, 'schematic')
      expect([sameCircuit(both), selfShorts(emptyDoc(), both)]).toEqual([true, []])
    }
  })

  it('are found in French and in English', () => {
    const first = (query: string) => searchCatalog(query, [], 'wiring')[0]?.kind
    for (const [kind, words] of [['rc522', 'rfid rc522 mfrc522 badge nfc'], ['oled', 'oled ssd1306 écran afficheur display'], ['mq', 'mq-2 mq135 gaz gas fumée smoke alcool'], ['servo', 'servo sg90 servomoteur moteur']] as const) {
      for (const word of words.split(' ')) expect([word, first(word)]).toEqual([word, kind])
    }
    expect(searchCatalog('oled', [], 'wiring').map((h) => h.kind)).toEqual(['oled', 'oled_vcc'])
  })
})

/** The usual wiring of each one, on a board whose pins are given in the order SS SCK MOSI MISO RST, SDA SCL, DO, PWM. */
const PI = { ss: 'RPI1.24', sck: 'RPI1.23', mosi: 'RPI1.19', miso: 'RPI1.21', rst: 'RPI1.22', sda: 'RPI1.3', scl: 'RPI1.5', pwm: 'RPI1.12' }
function withUno() {
  const c = circuit()
  c.add('A1', 'uno')
  c.power('GND', 'A1.GND')
  c.power('5V', 'A1.5V')
  c.power('3V3', 'A1.3V3')
  return c
}
function reader(c: ReturnType<typeof circuit>, at: typeof PI, supply = '3V3') {
  c.add('U1', 'rc522', 'RC522')
  c.power(supply, 'U1.3.3V')
  c.power('GND', 'U1.GND')
  for (const [name, pin, to] of [['SS', 'SDA', at.ss], ['SCK', 'SCK', at.sck], ['MOSI', 'MOSI', at.mosi], ['MISO', 'MISO', at.miso], ['RST', 'RST', at.rst]] as const) c.net(name, `U1.${pin}`, to)
  return c
}
function screen(c: ReturnType<typeof circuit>, ref: string, kind: string, value: string, supply: string) {
  c.add(ref, kind, value)
  c.power(supply, `${ref}.VCC`)
  c.power('GND', `${ref}.GND`)
  c.net('SDA', `${ref}.SDA`)
  c.net('SCL', `${ref}.SCL`)
}

describe('alerts about the small modules', () => {
  it('say nothing of the usual wiring on a Raspberry Pi', () => {
    expect(reader(withPi('3V3'), PI).found()).toEqual([])
    for (const kind of ['oled', 'oled_vcc']) {
      const c = withPi('3V3')
      screen(c, 'U1', kind, 'SSD1306', '3V3')
      c.net('SDA', PI.sda)
      c.net('SCL', PI.scl)
      expect(c.found()).toEqual([])
    }
    const c = withPi('5V')
    c.add('M1', 'servo', 'SG90')
    c.power('5V', 'M1.VCC')
    c.power('GND', 'M1.GND')
    c.net('PWM', 'M1.PWM', PI.pwm)
    expect(c.found()).toEqual([])
  })

  it('say nothing of the usual wiring on an Arduino Uno', () => {
    const c = withUno()
    screen(c, 'U1', 'oled', 'SSD1306', '5V')
    c.net('SDA', 'A1.SDA')
    c.net('SCL', 'A1.SCL')
    c.add('U2', 'mq', 'MQ-2')
    c.power('5V', 'U2.VCC')
    c.power('GND', 'U2.GND')
    c.net('GAZ', 'U2.AO', 'A1.A0')
    c.net('SEUIL', 'U2.DO', 'A1.D7')
    c.add('M1', 'servo', 'SG90')
    c.power('5V', 'M1.VCC')
    c.power('GND', 'M1.GND')
    c.net('PWM', 'M1.PWM', 'A1.D9')
    expect(c.found()).toEqual([])
  })

  it('stop the reader from being fed or driven with 5 V', () => {
    const fed = reader(withPi('3V3', '5V'), PI, '5V').issues()
    expect(fed.map((i) => [i.level, i.title])).toContainEqual(['error', '5 V sur 3.3V de U1 (RC522)'])
    // Its inputs take no more than its supply: an Uno needs a level shifter, which many tutorials leave out.
    const uno = reader(withUno(), { ...PI, ss: 'A1.D10', sck: 'A1.D13', mosi: 'A1.D11', miso: 'A1.D12', rst: 'A1.D9' }).issues()
    expect(uno.map((i) => [i.level, i.title])).toEqual([['warning', 'A1 peut envoyer 5 V à U1 (RC522)']])
    expect(uno[0]!.detail).toContain('SCK, MOSI, SDA (SS) et RST supportent 3,3 V au maximum')
  })

  it('warn that a gas sensor sends 5 V, but not to an Arduino', () => {
    const c = withPi('5V')
    c.add('U1', 'mq', 'MQ-2')
    c.power('5V', 'U1.VCC')
    c.power('GND', 'U1.GND')
    c.net('SEUIL', 'U1.DO', 'RPI1.11')
    expect(c.issues().map((i) => [i.level, i.title])).toEqual([['warning', 'U1 (MQ-2) peut envoyer 5 V à RPI1']])
  })

  it('see two screens at the same address, unless one was changed', () => {
    const two = (value: string) => {
      const c = withPi('3V3')
      screen(c, 'U1', 'oled', 'SSD1306', '3V3')
      screen(c, 'U2', 'oled_vcc', value, '3V3')
      c.net('SDA', PI.sda)
      c.net('SCL', PI.scl)
      return c.issues().map((i) => i.title)
    }
    expect(two('SSD1306')).toEqual(['Même adresse I2C : 0x3c'])
    expect(two('SSD1306 (0x3D)')).toEqual([])
  })

  it('see a module that isn’t powered', () => {
    for (const [kind, pin, supply] of [['rc522', 'SDA', '3.3V'], ['oled', 'SDA', 'VCC'], ['mq', 'AO', 'VCC'], ['servo', 'PWM', 'VCC']] as const) {
      const c = withPi()
      c.add('U1', kind)
      c.net('X', `U1.${pin}`, 'RPI1.11')
      expect(c.issues().find((i) => i.id.startsWith('power:'))?.detail).toBe(`${supply} et GND ne sont reliés à rien.`)
    }
  })

  it('never take the reader for an I2C device, nor two of them on one bus for a mistake', () => {
    const c = reader(withPi('3V3'), PI)
    expect(BREAKOUTS[0]!.symbol.pins.some((p) => p.role)).toBe(false)
    screen(c, 'U3', 'oled', 'SSD1306', '3V3')
    c.net('SDA', PI.sda)
    c.net('SCL', PI.scl)
    c.add('U2', 'rc522', 'RC522')
    c.power('3V3', 'U2.3.3V')
    c.power('GND', 'U2.GND')
    for (const pin of ['SCK', 'MOSI', 'MISO', 'RST']) c.net(pin, `U2.${pin}`)
    c.net('SS2', 'U2.SDA', 'RPI1.26')
    expect(c.found()).toEqual([])
    expect(computeNets(c.doc).nets.find((n) => n.name === 'MISO')!.pins).toHaveLength(3)
  })

  it('are left out of the simulation, without stopping it', () => {
    const c = withPi('5V')
    c.add('M1', 'servo', 'SG90')
    c.power('5V', 'M1.VCC')
    c.power('GND', 'M1.GND')
    c.net('PWM', 'M1.PWM', PI.pwm)
    c.add('R1', 'resistor', '1k')
    c.power('5V', 'R1.1')
    c.power('GND', 'R1.2')
    const { problem, skipped } = simulate(c.doc)
    expect([problem, skipped]).toEqual([null, [c.ids.M1]])
  })
})
