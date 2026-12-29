import { describe, expect, it } from 'vitest'
import { pinsOf } from '../catalog/index.ts'
import { pinsFromText } from '../catalog/module.ts'
import { addModule, addPart, connect, emptyDoc, setLabel, toggleNoConnect, updateComponent } from '../core/commands.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { syncViews } from '../wiring/sync.ts'
import { findIssues, ignoreIssue, restoreIssue, voltsOf } from './issues.ts'

/** Circuits described by names: every pin of a group carries the same label, or goes to a power symbol. */
function circuit() {
  let doc: SchematicDoc = emptyDoc()
  let row = 0
  const ids: Record<string, Id> = {}
  const add = (ref: string, kind: string, value = '') => {
    const r = addPart(doc, { kind, value, pos: { x: 0, y: (row += 60) } })
    doc = updateComponent(r.doc, r.id, { ref })
    ids[ref] = r.id
  }
  const at = (pin: string): Point => {
    const ref = pin.slice(0, pin.indexOf('.')), name = pin.slice(ref.length + 1)
    const found = pinsOf(doc, doc.components[ids[ref]!]!).find((p) => p.def.id === name)
    if (!found) throw new Error(`No pin ${pin}`)
    return found.pos
  }
  const power = (name: string, ...pins: string[]) => {
    for (const pin of pins) doc = addPart(doc, { kind: name === 'GND' ? 'gnd' : 'supply', value: name === 'GND' ? '' : name, pos: at(pin) }).doc
  }
  const net = (name: string, ...pins: string[]) => { for (const pin of pins) doc = setLabel(doc, at(pin), name) }
  const change = (f: (d: SchematicDoc) => SchematicDoc) => { doc = f(doc) }
  /** Rules that spoke, with their level. */
  const found = () => findIssues(doc).map((i) => `${i.level} ${i.id.split(':')[0]}`)
  return { add, at, power, net, change, found, ids, issues: () => findIssues(doc), get doc() { return doc } }
}

/** A Raspberry Pi that powers the 3V3, 5V and GND symbols. */
function withPi(...supplies: ('3V3' | '5V')[]) {
  const c = circuit()
  c.add('RPI1', 'rpi')
  c.power('GND', 'RPI1.6')
  if (supplies.includes('3V3')) c.power('3V3', 'RPI1.1')
  if (supplies.includes('5V')) c.power('5V', 'RPI1.2')
  return c
}

it.each([['3V3', 3.3], ['+3V3', 3.3], ['5V', 5], ['+5.0V', 5], ['-12V', -12], ['3,3 V', null], ['VCC', null], ['5', null], ['D5', null]])('reads the voltage of %s', (name, volts) => {
  expect(voltsOf(name)).toBe(volts)
})

describe('the example', () => {
  it('has nothing to report, in both views', () => {
    expect(findIssues(syncViews(null, plantGptNode(), 'schematic'))).toEqual([])
  })
})

describe('short circuits', () => {
  it('finds two supplies on the same net, and where', () => {
    const c = withPi('3V3')
    c.net('OUPS', 'RPI1.17', 'RPI1.39')
    expect(c.found()).toEqual(['error short'])
    expect(c.issues()[0]!.title).toBe('Court-circuit entre 3V3 et GND')
    expect(c.issues()[0]!.detail).toBe('La broche 3V3 de RPI1 touche la broche GND de RPI1. Enlève ce qui les relie avant de brancher.')
  })
  it('points at the piece of the net that holds the mistake', () => {
    const c = withPi('3V3')
    c.add('U1', 'bmp280')
    c.power('GND', 'U1.GND')
    c.power('3V3', 'U1.VCC')
    c.add('U2', 'bmp280')
    c.power('3V3', 'U2.VCC')
    c.power('3V3', 'U2.GND')
    const [issue] = c.issues()
    expect(issue!.id).toMatch(/^short:/)
    expect(issue!.pins.map((p) => p.component)).toContain(c.ids.U2)
  })
  it('finds 5 V against 3.3 V, but not two names of the same voltage', () => {
    const c = withPi('3V3', '5V')
    c.net('OUPS', 'RPI1.4', 'RPI1.17')
    expect(c.found()).toEqual(['error short'])
    const d = withPi('3V3')
    d.power('+3.3V', 'RPI1.17')
    expect(d.found()).toEqual([])
  })
  it('finds a button and a battery between two supplies', () => {
    const c = withPi('3V3')
    c.add('S1', 'button')
    c.power('3V3', 'S1.1')
    c.power('GND', 'S1.2')
    expect(c.found()).toEqual(['error press'])
    const d = circuit()
    d.add('BT1', 'battery', '9')
    d.net('X', 'BT1.+', 'BT1.-')
    expect(d.found()).toEqual(['error bridge'])
  })
  it('follows batteries in series and finds a wrong one in parallel', () => {
    const c = circuit()
    c.add('BT1', 'battery', '1,5')
    c.add('BT2', 'battery', '1,5')
    c.add('U1', 'uno')
    c.power('GND', 'BT1.-', 'U1.GND')
    c.net('MILIEU', 'BT1.+', 'BT2.-')
    c.net('PILES', 'BT2.+', 'U1.D2')
    expect(c.found()).toEqual([])
    c.change((d) => updateComponent(updateComponent(d, c.ids.BT1!, { value: '9' }), c.ids.BT2!, { value: '9' }))
    expect(c.issues().map((i) => i.title)).toEqual(['18 V sur D2 de U1'])
    const d = circuit()
    d.add('BT1', 'battery', '9')
    d.power('GND', 'BT1.-')
    d.power('5V', 'BT1.+')
    expect(d.found()).toEqual(['error battery'])
  })
  it('finds a part whose two legs are joined', () => {
    const c = circuit()
    c.add('R1', 'resistor', '220')
    c.net('X', 'R1.1', 'R1.2')
    expect(c.found()).toEqual(['warning bridge'])
  })
})

describe('voltages', () => {
  it('finds 5 V on a pin of the Raspberry Pi, not on one of the Arduino', () => {
    const c = withPi('5V')
    c.power('5V', 'RPI1.7')
    expect(c.issues().map((i) => i.title)).toEqual(['5 V sur GPIO4 de RPI1'])
    const d = circuit()
    d.add('U1', 'uno')
    d.power('GND', 'U1.GND')
    d.power('5V', 'U1.5V', 'U1.D2')
    expect(d.found()).toEqual([])
  })
  it('accepts a voltage divider', () => {
    const c = withPi('5V')
    c.add('R1', 'resistor', '10k')
    c.add('R2', 'resistor', '20k')
    c.power('5V', 'R1.1')
    c.net('MOITIE', 'R1.2', 'R2.1', 'RPI1.7')
    c.power('GND', 'R2.2')
    expect(c.found()).toEqual([])
  })
  it('warns when a module powered by 5 V talks to a 3.3 V board', () => {
    const c = withPi('5V')
    c.add('U1', 'yl69')
    c.power('5V', 'U1.VCC')
    c.power('GND', 'U1.GND')
    c.net('SOL', 'U1.DO', 'RPI1.11')
    expect(c.found()).toEqual(['warning level'])
    const d = withPi('3V3')
    d.add('U1', 'yl69')
    d.power('3V3', 'U1.VCC')
    d.power('GND', 'U1.GND')
    d.net('SOL', 'U1.DO', 'RPI1.11')
    expect(d.found()).toEqual([])
  })
  it('warns when a sensor sends more than the converter behind it is powered with', () => {
    const plant = (supply: '3V3' | '5V') => {
      const c = withPi('3V3', '5V')
      c.add('U1', 'yl69')
      c.add('U2', 'ads1015')
      c.power(supply, 'U1.VCC')
      c.power('3V3', 'U2.VDD')
      c.power('GND', 'U1.GND', 'U2.GND')
      c.net('SOL', 'U1.AO', 'U2.A0')
      return c
    }
    expect(plant('5V').issues().map((i) => i.title)).toEqual(['U1 peut envoyer 5 V à U2'])
    expect(plant('5V').issues()[0]!.detail).toBe('A0 supporte 3,3 V au maximum. Alimente U1 en 3,3 V s’il l’accepte, ou abaisse ce signal.')
    expect(plant('3V3').found()).toEqual([])
  })
  it('warns once for an Arduino on the bus of a Raspberry Pi', () => {
    const c = withPi()
    c.add('U1', 'uno')
    c.power('GND', 'U1.GND')
    c.net('SDA', 'RPI1.3', 'U1.A4')
    c.net('SCL', 'RPI1.5', 'U1.A5')
    expect(c.found()).toEqual(['warning level'])
  })
})

describe('outputs', () => {
  it('finds two outputs together and an output on a supply', () => {
    const c = withPi('3V3')
    c.add('U1', 'yl69')
    c.power('3V3', 'U1.VCC')
    c.power('GND', 'U1.GND')
    c.net('SOL', 'U1.AO', 'U1.DO')
    expect(c.found()).toEqual(['error outputs'])
    c.net('GND', 'U1.AO', 'U1.DO')
    expect(c.found()).toEqual(['error outrail'])
  })
  it('lets the alerts of two converters share a wire', () => {
    const c = withPi('3V3')
    for (const [ref, address] of [['U1', 'GND'], ['U2', '3V3']] as const) {
      c.add(ref, 'ads1015')
      c.power('3V3', `${ref}.VDD`)
      c.power('GND', `${ref}.GND`)
      c.power(address, `${ref}.ADDR`)
    }
    c.net('SDA', 'RPI1.3', 'U1.SDA', 'U2.SDA')
    c.net('SCL', 'RPI1.5', 'U1.SCL', 'U2.SCL')
    c.net('ALERTE', 'RPI1.7', 'U1.ALRT', 'U2.ALRT')
    expect(c.found()).toEqual([])
  })
  it('finds TX on TX and two boards on one supply', () => {
    const c = withPi()
    c.add('RPI2', 'rpi')
    c.power('GND', 'RPI2.6')
    c.net('SERIE', 'RPI1.8', 'RPI2.8')
    expect(c.found()).toEqual(['warning tx'])
    const d = withPi()
    d.add('RPI2', 'rpi')
    d.power('GND', 'RPI2.6')
    d.net('SERIE', 'RPI1.8', 'RPI2.10')
    expect(d.found()).toEqual([])
    d.net('3V3', 'RPI1.1', 'RPI2.1')
    expect(d.found()).toEqual(['warning givers'])
  })
})

describe('I2C', () => {
  const bus = (...sensors: [ref: string, kind: string, value?: string][]) => {
    const c = withPi('3V3')
    for (const [ref, kind, value] of sensors) {
      c.add(ref, kind, value)
      c.power('3V3', `${ref}.${kind === 'ads1015' ? 'VDD' : 'VCC'}`)
      c.power('GND', `${ref}.GND`)
    }
    c.net('SDA', 'RPI1.3', ...sensors.map(([ref]) => `${ref}.SDA`))
    c.net('SCL', 'RPI1.5', ...sensors.map(([ref]) => `${ref}.SCL`))
    return c
  }
  it('finds two sensors at the same address', () => {
    expect(bus(['U1', 'bmp280'], ['U2', 'bmp280']).issues().map((i) => i.title)).toEqual(['Même adresse I2C : 0x76'])
    expect(bus(['U1', 'bmp280', 'BMP280 (0x76)'], ['U2', 'bmp280', 'BMP280 (0x77)']).found()).toEqual([])
    expect(bus(['U1', 'bmp280'], ['U2', 'ads1015'], ['U3', 'bh1750']).found()).toEqual([])
  })
  it('reads the address from the wiring before the text', () => {
    const c = bus(['U1', 'ads1015', 'ADS1015 (0x48)'], ['U2', 'ads1015', 'ADS1015 (0x48)'])
    c.power('GND', 'U1.ADDR')
    expect(c.found()).toEqual(['error address'])
    expect(c.issues()[0]!.detail).toContain('Relie ADDR de l’un d’eux à VDD : il passe en 0x49.')
    c.power('3V3', 'U2.ADDR')
    expect(c.found()).toEqual([])
  })
  it('finds SDA and SCL swapped on the sensor, not on the others', () => {
    const c = withPi('3V3')
    for (const [ref, kind] of [['U1', 'bmp280'], ['U2', 'bh1750']] as const) {
      c.add(ref, kind)
      c.power('3V3', `${ref}.VCC`)
      c.power('GND', `${ref}.GND`)
    }
    c.net('SDA', 'RPI1.3', 'U1.SCL', 'U2.SDA')
    c.net('SCL', 'RPI1.5', 'U1.SDA', 'U2.SCL')
    expect(c.issues().map((i) => i.title)).toEqual(['SDA et SCL inversés sur U1'])
  })
  it('finds SDA joined to SCL, and a bus with one wire missing', () => {
    const c = bus(['U1', 'bmp280'])
    c.net('SDA', 'RPI1.5', 'U1.SCL')
    expect(c.found()).toEqual(['error i2cjoined'])
    const d = withPi('3V3')
    d.add('U1', 'bmp280')
    d.power('3V3', 'U1.VCC')
    d.power('GND', 'U1.GND')
    d.net('SDA', 'RPI1.3', 'U1.SDA')
    expect(d.issues().map((i) => i.detail)).toEqual(['SCL n’est reliée à rien.'])
  })
})

describe('supplies', () => {
  it('finds a module without power, once it is wired', () => {
    const c = withPi('3V3')
    c.add('U1', 'yl69')
    expect(c.found()).toEqual([])
    c.net('SOL', 'U1.DO', 'RPI1.11')
    expect(c.issues().map((i) => i.detail)).toEqual(['VCC et GND ne sont reliés à rien.'])
    c.power('3V3', 'U1.VCC')
    expect(c.issues().map((i) => i.detail)).toEqual(['GND n’est relié à rien.'])
    c.power('GND', 'U1.GND')
    expect(c.found()).toEqual([])
  })
  it('accepts a module powered by a GPIO, a battery or a connector', () => {
    const c = withPi()
    c.add('U1', 'yl69')
    c.net('ALIM', 'U1.VCC', 'RPI1.13')
    c.net('SOL', 'U1.DO', 'RPI1.11')
    c.power('GND', 'U1.GND')
    expect(c.found()).toEqual([])
    const d = circuit()
    d.add('J1', 'conn:2')
    d.add('U1', 'yl69')
    d.net('PLUS', 'J1.1', 'U1.VCC')
    d.net('MOINS', 'J1.2', 'U1.GND')
    expect(d.found()).toEqual([])
  })
  it('finds a supply name that the board does not feed', () => {
    const c = withPi()
    c.add('U1', 'yl69')
    c.power('3V3', 'U1.VCC')
    c.power('GND', 'U1.GND')
    c.net('SOL', 'U1.DO', 'RPI1.11')
    expect(c.issues().map((i) => i.title)).toEqual(['Rien ne fournit le 3V3'])
    // Without any board on the sheet, the symbol is the supply.
    const d = circuit()
    d.add('U1', 'yl69')
    d.power('3V3', 'U1.VCC')
    d.power('GND', 'U1.GND')
    expect(d.found()).toEqual([])
  })
  it('finds a ground that is not shared', () => {
    const c = circuit()
    c.add('RPI1', 'rpi')
    c.power('3V3', 'RPI1.1')
    c.add('U1', 'yl69')
    c.power('3V3', 'U1.VCC')
    c.power('GND', 'U1.GND')
    expect(c.issues().map((i) => i.title)).toEqual(['La masse de RPI1 n’est pas reliée'])
  })
  it('finds modules that only power each other', () => {
    const c = withPi()
    c.add('U1', 'bmp280', 'A')
    c.add('U2', 'bh1750', 'B')
    c.net('ALIM', 'U1.VCC', 'U2.VCC')
    c.power('GND', 'U1.GND', 'U2.GND')
    expect(c.found()).toEqual(['warning nofeed'])
  })
})

describe('loose ends', () => {
  it('finds a leg connected to nothing, once the part is wired', () => {
    const c = withPi()
    c.add('R1', 'resistor', '220')
    expect(c.found()).toEqual([])
    c.net('X', 'R1.1', 'RPI1.11')
    expect(c.found()).toEqual(['warning free'])
    c.change((d) => toggleNoConnect(d, c.at('R1.2')))
    expect(c.found()).toEqual([])
  })
  it('accepts a potentiometer used as a variable resistor and a RGB LED with one color', () => {
    const c = withPi('3V3')
    c.add('RV1', 'potentiometer', '10k')
    c.add('D1', 'led_rgb_ca')
    c.power('3V3', 'D1.COM')
    c.net('ROUGE', 'D1.R', 'RV1.1')
    c.net('GPIO', 'RV1.W', 'RPI1.11')
    expect(c.found()).toEqual([])
  })
  it('finds a wire and a name that lead nowhere', () => {
    const c = withPi()
    c.net('LED_R', 'RPI1.11')
    expect(c.issues().map((i) => i.title)).toEqual(['«\u00a0LED_R\u00a0» ne mène nulle part'])
    c.net('led-r', 'RPI1.13') // the same name for the reader, not for the circuit
    expect(c.issues().map((i) => i.title)).toEqual(['«\u00a0LED_R\u00a0» et «\u00a0led-r\u00a0» ne sont pas reliés'])
    const d = withPi()
    const from = d.at('RPI1.11')
    d.change((doc) => connect(doc, from, { x: from.x - 10, y: from.y }))
    expect(d.found()).toEqual(['warning wire'])
  })
  it('finds a wire of the breadboard plugged next to the right column', () => {
    const c = withPi()
    c.add('R1', 'resistor', '220')
    c.net('X', 'R1.1', 'RPI1.11')
    c.power('GND', 'R1.2')
    const doc = syncViews(null, c.doc, 'schematic')
    expect(findIssues(doc)).toEqual([])
    const [id, w] = Object.entries(doc.wiring.wires)[0]!
    const wires = { ...doc.wiring.wires, extra: { ...w, id: 'extra', points: [w.points[0]!, { x: 500, y: 500 }] } }
    expect(id).not.toBe('extra')
    expect(findIssues({ ...doc, wiring: { ...doc.wiring, wires } }).map((i) => i.id)).toEqual(['jumper:extra'])
  })
})

describe('LEDs', () => {
  const led = (value: string, supply: '3V3' | '5V') => {
    const c = withPi(supply)
    c.add('D1', 'led', value)
    c.power(supply, 'D1.A')
    c.power('GND', 'D1.K')
    return c
  }
  it('mentions a LED without resistor, except when 3.3 V leaves nothing to limit', () => {
    expect(led('rouge', '3V3').found()).toEqual(['info led'])
    expect(led('bleue', '5V').found()).toEqual(['info led'])
    expect(led('bleue', '3V3').found()).toEqual([])
  })
  it('looks through a button, and stops at a resistor', () => {
    const c = withPi('3V3')
    c.add('D1', 'led', 'rouge')
    c.add('S1', 'button')
    c.power('3V3', 'S1.1')
    c.net('X', 'S1.2', 'D1.A')
    c.power('GND', 'D1.K')
    expect(c.found()).toEqual(['info led'])
    const d = withPi()
    d.add('D1', 'led', 'rouge')
    d.add('R1', 'resistor', '220')
    d.net('GPIO', 'RPI1.11', 'D1.A')
    d.net('X', 'D1.K', 'R1.1')
    d.power('GND', 'R1.2')
    expect(d.found()).toEqual([])
  })
  it('names the colors concerned', () => {
    const c = withPi('5V')
    c.add('D1', 'led_rgb_ca')
    c.power('5V', 'D1.COM')
    c.add('R1', 'resistor', '220')
    c.net('R', 'D1.R', 'R1.1')
    c.power('GND', 'R1.2', 'D1.G', 'D1.B')
    expect(c.issues().map((i) => i.title)).toEqual(['D1 n’a pas de résistance sur G et B'])
  })
})

describe('modules typed by hand', () => {
  it('compares the pins with their own names', () => {
    const c = withPi('5V')
    c.change((d) => {
      const made = addModule(d, { name: 'Capteur', pins: pinsFromText('3.3V, GND, OUT') })
      return addPart(made.doc, { kind: made.kind, value: 'Capteur', pos: { x: 100, y: 0 } }).doc
    })
    c.ids.U1 = Object.values(c.doc.components).find((p) => p.kind.startsWith('mod:'))!.id
    c.power('GND', 'U1.GND')
    c.power('5V', 'U1.3.3V')
    expect(c.issues().map((i) => i.title)).toEqual(['5 V sur 3.3V de U1 (Capteur)'])
  })
})

it('remembers what the user ignores', () => {
  const c = circuit()
  c.add('R1', 'resistor', '220')
  c.net('X', 'R1.1', 'R1.2')
  const [issue] = c.issues()
  const ignored = ignoreIssue(c.doc, issue!.id)
  expect(ignored.ignoredIssues).toEqual([issue!.id])
  expect(findIssues(ignored).map((i) => i.id)).toEqual([issue!.id]) // same name after any other change
  expect(restoreIssue(ignored, issue!.id).ignoredIssues).toEqual([])
})
