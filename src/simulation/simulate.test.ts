import { describe, expect, it } from 'vitest'
import { circuit, withPi } from '../checks/testCircuit.ts'
import { addPart, connect, updateComponent } from '../core/commands.ts'
import { addModule } from '../core/doc.ts'
import { computeNets, pinKey } from '../core/nets.ts'
import type { PropValue, SchematicDoc } from '../core/types.ts'
import { sensorNode } from '../sensorNode.testing.ts'
import { ignoreIssue } from '../checks/issues.ts'
import { pinsOf } from '../catalog/index.ts'
import { pinsFromText } from '../catalog/module.ts'
import { warningId } from './bench.ts'
import { simulate } from './simulate.ts'

type Sheet = ReturnType<typeof circuit>
const set = (c: Sheet, ref: string, props: Record<string, PropValue>) => c.change((d) => updateComponent(d, c.ids[ref]!, { props }))
/** Reads the result with names: "D1.A". */
function measure(c: Sheet, ...pressed: string[]) {
  const doc = c.doc
  const result = simulate(doc, new Set(pressed.map((r) => c.ids[r]!)))
  const split = (pin: string) => [c.ids[pin.slice(0, pin.indexOf('.'))]!, pin.slice(pin.indexOf('.') + 1)] as const
  return {
    ...result,
    volts: (pin: string) => result.volts.get(computeNets(doc).ofPin.get(pinKey(...split(pin)))!),
    milliamps: (pin: string) => (result.amps.get(pinKey(...split(pin))) ?? 0) * 1000,
    light: (ref: string) => result.lights.get(c.ids[ref]!),
    texts: result.warnings.map((w) => w.text),
  }
}

/** 3V3 or 5V, a resistor, a red LED, the ground. */
function ledCircuit(supply: string, ohms: string) {
  const c = circuit()
  c.add('R1', 'resistor', ohms)
  c.add('D1', 'led', 'rouge')
  c.power(supply, 'R1.1')
  c.net('X', 'R1.2', 'D1.A')
  c.power('GND', 'D1.K')
  return c
}

describe('basic circuits', () => {
  it('divides a voltage', () => {
    const c = circuit()
    c.add('R1', 'resistor', '10k')
    c.add('R2', 'resistor', '20k')
    c.power('5V', 'R1.1')
    c.net('X', 'R1.2', 'R2.1')
    c.power('GND', 'R2.2')
    const m = measure(c)
    expect(m.problem).toBeNull()
    expect(m.volts('R1.2')).toBeCloseTo(3.3333, 3)
    expect(m.milliamps('R1.1')).toBeCloseTo(0.16667, 4)
    expect(m.milliamps('R1.2')).toBeCloseTo(-0.16667, 4)
  })
  it('follows a potentiometer', () => {
    const c = circuit()
    c.add('RV1', 'potentiometer', '10k')
    c.power('5V', 'RV1.1')
    c.power('GND', 'RV1.2')
    c.net('X', 'RV1.W')
    expect(measure(c).volts('RV1.W')).toBeCloseTo(2.5, 3)
    set(c, 'RV1', { position: 0.2 })
    expect(measure(c).volts('RV1.W')).toBeCloseTo(4, 3)
    set(c, 'RV1', { position: 1 })
    expect(measure(c).volts('RV1.W')).toBeCloseTo(0, 3)
    set(c, 'RV1', { position: 'n’importe quoi' })
    expect(measure(c).volts('RV1.W')).toBeCloseTo(2.5, 3)
  })
  it('lights a LED with the current a multimeter would show', () => {
    const m = measure(ledCircuit('5V', '220'))
    expect(m.milliamps('D1.A')).toBeGreaterThan(13)
    expect(m.milliamps('D1.A')).toBeLessThan(14.5)
    expect(m.volts('D1.A')).toBeCloseTo(2, 1)
    expect(m.light('D1')!.A).toBeGreaterThan(0.9)
    expect(m.warnings).toEqual([])
    expect(measure(ledCircuit('3V3', '10k')).light('D1')!.A).toBeLessThan(0.15)
  })
  it('warns when a part would suffer', () => {
    expect(measure(ledCircuit('5V', '47')).texts[0]).toMatch(/^D1 reçoit \d+(,\d)? mA/)
    expect(measure(ledCircuit('12V', '220')).texts.some((t) => t.startsWith('R1 chauffe'))).toBe(true)
  })
  it('leaves a LED mounted backwards dark', () => {
    const c = circuit()
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    c.power('5V', 'R1.1')
    c.net('X', 'R1.2', 'D1.K')
    c.power('GND', 'D1.A')
    expect(measure(c).light('D1')!.A).toBe(0)
  })
  it('works on a battery alone, without any ground symbol', () => {
    const c = circuit()
    c.add('BT1', 'battery', '9')
    c.add('S1', 'switch')
    c.add('R1', 'resistor', '470')
    c.add('D1', 'led', 'rouge')
    c.net('A', 'BT1.+', 'S1.1')
    c.net('B', 'S1.2', 'R1.1')
    c.net('C', 'R1.2', 'D1.A')
    c.net('D', 'D1.K', 'BT1.-')
    expect(measure(c).light('D1')!.A).toBe(0)
    set(c, 'S1', { closed: true })
    const m = measure(c)
    expect(m.volts('BT1.-')).toBe(0)
    expect(m.volts('BT1.+')).toBeCloseTo(9, 1)
    expect(m.milliamps('D1.A')).toBeCloseTo(15, 0)
    expect(m.milliamps('BT1.+')).toBeCloseTo(-m.milliamps('D1.A'), 6)
  })
})

describe('GPIO', () => {
  it('lights the LED of the sensor node when its pins are low, without any warning', () => {
    let doc: SchematicDoc = sensorNode()
    const pi = Object.values(doc.components).find((c) => c.kind === 'rpi')!.id
    const led = Object.values(doc.components).find((c) => c.kind === 'led_rgb_ca')!.id
    expect(simulate(doc).gpios.map((g) => g.name)).toEqual(['GPIO27', 'GPIO22', 'GPIO23'])
    expect(simulate(doc).lights.get(led)).toEqual({ R: 0, G: 0, B: 0 })
    const pins = (state: string) => updateComponent(doc, pi, { props: { 'pin:13': state, 'pin:15': state, 'pin:16': state } })
    expect(simulate(pins('high')).lights.get(led)).toEqual({ R: 0, G: 0, B: 0 })
    doc = pins('low')
    const m = simulate(doc)
    expect(m.problem).toBeNull()
    expect(m.warnings).toEqual([])
    for (const color of ['R', 'G', 'B']) expect(m.lights.get(led)![color]).toBeGreaterThan(0.4)
    expect(m.amps.get(pinKey(pi, '13'))! * 1000).toBeCloseTo(5.2, 0) // enters the Raspberry Pi
    expect(m.skipped.map((id) => doc.components[id]!.kind).sort()).toEqual(['ads1015', 'bmp280_6', 'yl69'])
  })
  it('reads a button with and without a pull-up', () => {
    const c = withPi()
    c.add('S1', 'button')
    c.net('BOUTON', 'S1.1', 'RPI1.7')
    c.power('GND', 'S1.2')
    expect(measure(c).gpios.map((g) => g.reads)).toEqual(['floating'])
    expect(measure(c, 'S1').gpios.map((g) => g.reads)).toEqual(['0'])
    set(c, 'RPI1', { 'pin:7': 'pullup' })
    expect(measure(c).gpios.map((g) => g.reads)).toEqual(['1'])
    expect(measure(c, 'S1').gpios.map((g) => g.reads)).toEqual(['0'])
  })
  it('knows the pull-ups soldered on the I2C pins of the Raspberry Pi', () => {
    const c = withPi()
    c.add('S1', 'button')
    c.net('BOUTON', 'S1.1', 'RPI1.3')
    c.power('GND', 'S1.2')
    expect(measure(c).gpios.map((g) => g.reads)).toEqual(['1'])
    expect(measure(c, 'S1').milliamps('S1.1')).toBeCloseTo(3.3 / 1.8, 2)
  })
  it('protests when a pin gives too much', () => {
    const c = withPi()
    c.add('R1', 'resistor', '47')
    c.net('X', 'RPI1.11', 'R1.1')
    c.power('GND', 'R1.2')
    set(c, 'RPI1', { 'pin:11': 'high' })
    expect(measure(c).texts).toEqual(['GPIO17 fournit 37,9 mA, pour 16 mA au maximum. Augmente la résistance, ou passe par un transistor.'])
  })
  it('counts the shared pins of the Arduino once', () => {
    const c = circuit()
    c.add('U1', 'uno')
    c.add('R1', 'resistor', '1k')
    c.power('GND', 'U1.GND', 'R1.2')
    c.net('X', 'U1.A4', 'U1.SDA', 'R1.1')
    set(c, 'U1', { 'pin:A4': 'high' })
    const m = measure(c)
    expect(m.gpios.map((g) => g.name)).toEqual(['A4'])
    expect(m.volts('R1.1')).toBeCloseTo(5 * (1000 / 1025), 3)
  })
})

describe('transistors', () => {
  const driver = (kind: 'npn' | 'nmos', value: string) => {
    const c = withPi('5V')
    c.add('Q1', kind, value)
    c.add('R1', 'resistor', '150')
    c.add('R2', 'resistor', '1k')
    c.add('D1', 'led', 'rouge')
    const [gate, drain, source] = kind === 'npn' ? ['B', 'C', 'E'] : ['G', 'D', 'S']
    c.power('5V', 'R1.1')
    c.net('A', 'R1.2', 'D1.A')
    c.net('K', 'D1.K', `Q1.${drain}`)
    c.net('CMD', 'RPI1.11', 'R2.1')
    c.net('BASE', 'R2.2', `Q1.${gate}`)
    c.power('GND', `Q1.${source}`)
    return c
  }
  it.each([['npn', '2N2222'], ['nmos', '2N7000'], ['nmos', 'IRLZ44N']] as const)('switches a LED with a %s %s', (kind, value) => {
    const c = driver(kind, value)
    set(c, 'RPI1', { 'pin:11': 'low' })
    expect(measure(c).light('D1')!.A).toBe(0)
    set(c, 'RPI1', { 'pin:11': 'high' })
    const m = measure(c)
    expect(m.milliamps('D1.A')).toBeGreaterThan(15)
    expect(m.volts('Q1.' + (kind === 'npn' ? 'C' : 'D'))).toBeLessThan(0.3)
  })
  it('shows that a power MOSFET does not open at 3.3 V', () => {
    const c = driver('nmos', 'IRF520')
    set(c, 'RPI1', { 'pin:11': 'high' })
    expect(measure(c).light('D1')!.A).toBe(0)
  })
  it('says nothing of the voltage behind an open transistor', () => {
    const c = driver('nmos', '2N7000')
    set(c, 'RPI1', { 'pin:11': 'low' })
    expect(measure(c).volts('Q1.D')).toBeUndefined()
    expect(measure(c).volts('Q1.G')).toBeCloseTo(0, 3)
  })
})

describe('refusals', () => {
  const problem = (c: Sheet, ...pressed: string[]) => {
    const m = simulate(c.doc, new Set(pressed.map((r) => c.ids[r]!)))
    expect(m.volts.size + m.amps.size + m.lights.size).toBe(0)
    return m.problem
  }
  it('asks for a ground', () => {
    const c = circuit()
    c.add('R1', 'resistor', '1k')
    c.add('R2', 'resistor', '1k')
    c.power('5V', 'R1.1')
    c.net('X', 'R1.2', 'R2.1')
    expect(problem(c)).toMatch(/^Il manque une masse/)
  })
  it('asks for a supply, a value, a voltage, or something to simulate', () => {
    expect(problem(circuit())).toMatch(/^Il n’y a encore rien/)
    const c = circuit()
    c.add('R1', 'resistor', '')
    c.add('D1', 'led', 'rouge')
    c.net('X', 'R1.2', 'D1.A')
    expect(problem(c)).toMatch(/^R1 n’a pas de valeur/)
    c.change((d) => updateComponent(d, c.ids.R1!, { value: '220' }))
    expect(problem(c)).toMatch(/^Il manque une alimentation/)
    c.power('VCC', 'R1.1')
    c.power('GND', 'D1.K')
    expect(problem(c)).toMatch(/^La tension de VCC est inconnue/)
  })
  it('stops at a short circuit, drawn or made by a button', () => {
    const c = withPi('3V3')
    c.add('R1', 'resistor', '1k')
    c.power('3V3', 'R1.1')
    c.power('GND', 'R1.2')
    c.add('S1', 'button')
    c.power('3V3', 'S1.1')
    c.power('GND', 'S1.2')
    expect(measure(c).problem).toBeNull()
    expect(problem(c, 'S1')).toMatch(/^Court-circuit : /)
    c.net('OUPS', 'RPI1.17', 'RPI1.39')
    expect(problem(c)).toMatch(/^Court-circuit entre 3V3 et GND/)
  })
  it('says which part it is about, whatever its name', () => {
    const blamed = (c: Sheet, ...pressed: string[]) => simulate(c.doc, new Set(pressed.map((r) => c.ids[r]!))).blamed.map((id) => c.doc.components[id]!.ref)
    const c = circuit()
    c.add('LED rouge', 'resistor', '')
    c.add('par', 'button') // a word of the sentence
    c.add('BT1', 'battery', '9')
    c.net('+', 'BT1.+', 'LED rouge.1', 'par.1')
    c.net('-', 'BT1.-', 'LED rouge.2', 'par.2')
    expect(blamed(c)).toEqual(['LED rouge'])
    c.change((d) => updateComponent(d, c.ids['LED rouge']!, { value: '1k' }))
    expect(blamed(c)).toEqual([])
    expect(blamed(c, 'par')).toEqual(['BT1'])
  })
})

describe('missing connections', () => {
  it('lets nothing flow without a shared ground, and says so', () => {
    const c = circuit()
    c.add('RPI1', 'rpi')
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    c.net('X', 'RPI1.11', 'R1.1')
    c.net('Y', 'R1.2', 'D1.A')
    c.power('GND', 'D1.K')
    set(c, 'RPI1', { 'pin:11': 'high' })
    const m = measure(c)
    expect(m.light('D1')!.A).toBe(0)
    expect(m.texts).toEqual(['GND de RPI1 n’est pas relié à GND : le courant ne passe pas.'])
  })
  it('tells apart two supplies of the same board', () => {
    const c = circuit()
    c.add('RPI1', 'rpi')
    c.add('R1', 'resistor', '220')
    c.net('X', 'RPI1.11', 'R1.1')
    c.power('3V3', 'R1.2')
    c.add('R2', 'resistor', '220')
    c.net('X', 'R2.1')
    c.power('5V', 'R2.2')
    const { warnings } = simulate(c.doc)
    expect(warnings.map((w) => w.text)).toEqual(['3V3 de RPI1 n’est pas relié à 3V3 : le courant ne passe pas.', '5V de RPI1 n’est pas relié à 5V : le courant ne passe pas.'])
    expect(new Set(warnings.map(warningId)).size).toBe(2)
  })
  it('does not invent a supply that a board should give, unless the user says it comes from elsewhere', () => {
    const c = ledCircuit('3V3', '220')
    c.add('RPI1', 'rpi')
    c.power('GND', 'RPI1.6')
    const m = measure(c)
    expect(m.light('D1')!.A).toBe(0)
    expect(m.texts).toEqual(['3V3 de RPI1 n’est pas relié à 3V3 : le courant ne passe pas.'])
    c.change((d) => ignoreIssue(d, c.issues()[0]!.id))
    expect(measure(c).light('D1')!.A).toBeGreaterThan(0.4)
  })
  it('gives no voltage to a net that nothing holds', () => {
    const c = ledCircuit('5V', '220')
    c.add('R9', 'resistor', '1k')
    c.add('R8', 'resistor', '1k')
    c.net('PERDU', 'R9.1', 'R8.1')
    expect(measure(c).volts('R9.1')).toBeUndefined()
    expect(measure(c).volts('D1.A')).toBeGreaterThan(1.5)
  })
  /** A module made by the user, with the names of its pins. */
  const module = (c: Sheet, name: string, pins: string) => {
    c.change((d) => {
      const made = addModule(d, { name, pins: pinsFromText(pins) })
      return addPart(made.doc, { kind: made.kind, value: name, pos: { x: 100, y: 0 } }).doc
    })
    c.ids.U1 = Object.values(c.doc.components).find((p) => p.kind.startsWith('mod:'))!.id
  }
  it('takes the supply of a board without a model from the name of its pin', () => {
    const c = circuit()
    module(c, 'ESP32', '3V3, GND, VIN, EN, IO1, IO2, IO3, IO4, IO5, IO6, IO7, IO8, IO9, IO10, IO11, IO12')
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    const pin = (name: string) => pinsOf(c.doc, c.doc.components[c.ids.U1!]!).find((p) => p.def.name === name)!.pos
    c.change((d) => connect(d, pin('3V3'), c.at('R1.1')))
    c.net('X', 'R1.2', 'D1.A')
    c.change((d) => connect(d, pin('GND'), c.at('D1.K')))
    const m = measure(c)
    expect(m.problem).toBeNull()
    expect(m.light('D1')!.A).toBeGreaterThan(0.4)
    expect(m.volts('R1.1')).toBeCloseTo(3.3, 2)
    expect(m.skipped).toEqual([c.ids.U1])
  })
  it('lists the parts without a model', () => {
    const c = ledCircuit('5V', '220')
    module(c, 'Relais', 'VCC, GND, IN')
    expect(measure(c).skipped).toEqual([])
    c.power('5V', 'U1.VCC')
    expect(measure(c).skipped).toEqual([c.ids.U1])
  })
  it('takes the supply of a board without a model through a name that gives no voltage', () => {
    for (const name of ['ALIM', 'VCC']) {
      const c = circuit()
      c.add('U1', 'esp32_38')
      c.add('R1', 'resistor', '220')
      c.add('D1', 'led', 'rouge')
      c.power('GND', 'U1.GND', 'D1.K')
      if (name === 'VCC') c.power(name, 'U1.5V', 'R1.1')
      else c.net(name, 'U1.5V', 'R1.1')
      c.net('X', 'R1.2', 'D1.A')
      const m = measure(c)
      expect([m.problem, m.texts]).toEqual([null, []])
      expect(m.volts('R1.1')).toBeCloseTo(5, 2)
    }
  })
  it('trusts the user who says that a supply or a ground is joined elsewhere', () => {
    const c = ledCircuit('9V', '1k')
    c.add('BT1', 'battery', '9')
    c.add('S1', 'switch')
    c.net('PLUS', 'BT1.+', 'S1.1')
    c.power('GND', 'BT1.-')
    expect(measure(c).texts).toEqual(['+ de BT1 n’est pas relié à 9V : le courant ne passe pas.'])
    c.change((d) => ignoreIssue(d, c.issues().find((i) => i.title === 'Rien ne fournit le 9V')!.id))
    expect(measure(c).texts).toEqual([])
    expect(measure(c).milliamps('D1.A')).toBeCloseTo(7, 0)
    const g = circuit()
    g.add('RPI1', 'rpi')
    g.add('R1', 'resistor', '220')
    g.add('D1', 'led', 'rouge')
    g.net('X', 'RPI1.11', 'R1.1')
    g.net('Y', 'R1.2', 'D1.A')
    g.power('GND', 'D1.K')
    set(g, 'RPI1', { 'pin:11': 'high' })
    expect(measure(g).light('D1')!.A).toBe(0)
    g.change((d) => ignoreIssue(d, g.issues()[0]!.id))
    expect(measure(g).light('D1')!.A).toBeGreaterThan(0.4)
  })
  it('does not let a circuit command another one without a shared ground', () => {
    const c = withPi()
    c.add('BT1', 'battery', '12')
    c.add('Q1', 'nmos', 'IRLZ44N')
    c.add('R1', 'resistor', '1k')
    c.net('PLUS', 'BT1.+', 'R1.1')
    c.net('BAS', 'R1.2', 'Q1.D')
    c.net('MOINS', 'Q1.S', 'BT1.-')
    c.net('CMD', 'Q1.G', 'RPI1.11')
    set(c, 'RPI1', { 'pin:11': 'high' })
    expect(measure(c).milliamps('R1.1')).toBeCloseTo(0, 6)
    expect(measure(c).texts).toEqual(['Les masses de RPI1 et BT1 ne sont pas reliées : l’un ne peut rien commander à l’autre. Relie-les.'])
    const elsewhere = simulate(ignoreIssue(c.doc, c.issues()[0]!.id))
    expect([elsewhere.warnings, Math.round(elsewhere.amps.get(pinKey(c.ids.R1!, '1'))! * 1000)]).toEqual([[], 12])
    c.power('GND', 'BT1.-')
    expect(measure(c).milliamps('R1.1')).toBeCloseTo(12, 0)
    expect(measure(c).texts).toEqual([])
  })
  it('reads nothing on a pin from a circuit without a shared ground, or from the output of a sensor', () => {
    const c = withPi()
    c.add('BT1', 'battery', '3')
    c.add('RV1', 'potentiometer', '10k')
    c.net('PLUS', 'BT1.+', 'RV1.1')
    c.net('MOINS', 'BT1.-', 'RV1.2')
    c.net('W', 'RV1.W', 'RPI1.11')
    expect(measure(c).gpios.map((g) => g.reads)).toEqual(['floating'])
    const d = withPi('3V3')
    d.add('U1', 'yl69')
    d.add('R1', 'resistor', '10k')
    d.power('3V3', 'U1.VCC', 'R1.1')
    d.power('GND', 'U1.GND')
    d.net('SOL', 'U1.DO', 'R1.2', 'RPI1.11')
    expect(measure(d).gpios.map((g) => g.reads)).toEqual([null])
  })
})

describe('what suffers', () => {
  it('says when a pin gets too much, or a negative voltage', () => {
    const c = withPi('5V')
    c.add('S1', 'button')
    c.power('5V', 'S1.1')
    c.net('X', 'S1.2', 'RPI1.11')
    expect(measure(c).texts).toEqual([])
    expect(measure(c, 'S1').texts).toEqual(['GPIO17 de RPI1 reçoit 5 V : c’est 3,3 V au maximum.'])
    const d = circuit()
    d.add('U1', 'uno')
    d.add('BT1', 'battery', '9')
    d.add('R1', 'resistor', '1k')
    d.power('GND', 'U1.GND', 'BT1.+')
    d.net('MOINS', 'BT1.-', 'R1.1')
    d.net('X', 'R1.2', 'U1.D2')
    expect(measure(d).texts).toEqual(['D2 de U1 reçoit −9 V : pas de tension négative ici.'])
  })
  it('says when a transistor or a diode carries too much', () => {
    const c = withPi('5V')
    c.add('Q1', 'npn', '2N2222')
    c.add('R1', 'resistor', '1k')
    c.power('5V', 'Q1.C')
    c.power('GND', 'Q1.E')
    c.net('CMD', 'RPI1.11', 'R1.1')
    c.net('BASE', 'R1.2', 'Q1.B')
    set(c, 'RPI1', { 'pin:11': 'high' })
    expect(measure(c).texts).toEqual([expect.stringMatching(/^Q1 chauffe : 2,\d+ W, pour 625 mW sans radiateur\. /)])
    const d = withPi('3V3')
    d.add('D1', 'diode', '1N4148')
    d.power('3V3', 'D1.A')
    d.power('GND', 'D1.K')
    expect(measure(d).texts).toEqual([expect.stringMatching(/^D1 laisse passer 4,\d+ A, pour 300 mA au maximum\. /)])
  })
  it('knows Zener diodes by their name, and refuses to guess', () => {
    const c = circuit()
    c.add('R1', 'resistor', '1k')
    c.add('D1', 'diode', 'BZX55C5V1')
    c.power('12V', 'R1.1')
    c.net('X', 'R1.2', 'D1.K')
    c.power('GND', 'D1.A')
    for (const [value, volts] of [['BZX55C5V1', 5.1], ['1N4733A', 5.1], ['Zener 3,3V', 3.3], ['BZX85C10', 10], ['1N5338B 5V1', 5.1]] as const) {
      c.change((d) => updateComponent(d, c.ids.D1!, { value }))
      expect(Math.abs(measure(c).volts('D1.K')! - volts), value).toBeLessThan(0.1)
    }
    c.change((d) => updateComponent(d, c.ids.D1!, { value: '1N5338B' }))
    expect(measure(c).problem).toBe('La tension de la diode Zener D1 est inconnue. Ajoute-la à sa valeur, par exemple 1N5338B 5V1.')
  })
  it('takes a LED of an unknown color for a red one, even when JavaScript knows the word', () => {
    const c = ledCircuit('5V', '220'), red = measure(c).milliamps('D1.A')
    c.change((d) => updateComponent(d, c.ids.D1!, { value: 'constructor' }))
    expect(measure(c).milliamps('D1.A')).toBe(red)
  })
})
