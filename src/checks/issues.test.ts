import { describe, expect, it } from 'vitest'
import { defOf, pinsOf } from '../catalog/index.ts'
import { pinsFromText } from '../catalog/module.ts'
import { addPart, connect, toggleNoConnect, updateComponent } from '../core/commands.ts'
import { addModule, emptyDoc } from '../core/doc.ts'
import type { ModulePin } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { syncViews } from '../wiring/sync.ts'
import { findIssues, ignoreIssue, restoreIssue } from './issues.ts'
import { voltsOf } from './circuit.ts'
import { circuit, withPi } from './testCircuit.ts'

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
    expect(led('rouge', '3V3').found()).toEqual(['error ledover'])
    expect(led('bleue', '5V').found()).toEqual(['error ledover'])
    expect(led('bleue', '3V3').found()).toEqual([])
    // A GPIO gives less than a supply.
    const c = withPi()
    c.add('D1', 'led', 'rouge')
    c.net('CMD', 'RPI1.11', 'D1.A')
    c.power('GND', 'D1.K')
    expect(c.found()).toEqual(['info led'])
    expect(c.issues()[0]!.detail).toBe('Trop de courant peut y passer et l’abîmer. Ajoute une résistance en série, par exemple 100 Ω.')
  })
  it('looks through a button, and stops at a resistor', () => {
    const c = withPi('3V3')
    c.add('D1', 'led', 'rouge')
    c.add('S1', 'button')
    c.power('3V3', 'S1.1')
    c.net('X', 'S1.2', 'D1.A')
    c.power('GND', 'D1.K')
    expect(c.found()).toEqual(['error ledover'])
    expect(c.issues()[0]!.detail).toMatch(/^Quand S1 est appuyé, 210 mA y passent, /)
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
  /** A battery, then what is given in a row, back to the battery. */
  const row = (volts: string, ...parts: [ref: string, kind: string, value: string][]) => {
    const c = circuit()
    c.add('BT1', 'battery', volts)
    for (const [ref, kind, value] of parts) c.add(ref, kind, value)
    const ends: Record<string, [string, string]> = { led: ['A', 'K'], resistor: ['1', '2'], potentiometer: ['1', 'W'] }
    const pins = ['BT1.+', ...parts.flatMap(([ref, kind]) => ends[kind]!.map((p) => `${ref}.${p}`)), 'BT1.-']
    for (let i = 0; i < pins.length; i += 2) c.net(`N${i}`, pins[i]!, pins[i + 1]!)
    return c
  }
  it('says how bad it is, and what resistor is right for this voltage', () => {
    const said = (volts: string, ...parts: Parameters<typeof row>[1][]) => row(volts, ...parts).issues().map((i) => `${i.level} ${i.title} | ${/par exemple (.*)\./.exec(i.detail)![1]}`)
    const red = ['D1', 'led', 'rouge'] as [string, string, string]
    expect(said('9', red)).toEqual(['error D1 n’a pas de résistance | 820 Ω'])
    expect(said('5', red)).toEqual(['error D1 n’a pas de résistance | 330 Ω'])
    expect(said('9', red, ['D2', 'led', 'rouge'])).toEqual(['error D1 et D2 n’ont pas de résistance | 560 Ω'])
    expect(said('9', ['R1', 'resistor', '220'], red)).toEqual(['warning D1 reçoit trop de courant | 820 Ω'])
    for (const ohms of ['330', '470', '1k']) expect(said('9', ['R1', 'resistor', ohms], red)).toEqual([])
    expect(said('3', red, ['D2', 'led', 'rouge'])).toEqual([]) // not enough to light them
  })
  it('gives one alert for a matrix, and does not mix up the LEDs of different rows', () => {
    const matrix = (ohms: string, size: number) => {
      const c = withPi('5V')
      for (let r = 0; r < size; r++) {
        c.add(`R${r}`, 'resistor', ohms)
        c.add(`S${r}`, 'switch')
        c.power('5V', `S${r}.1`)
        c.net(`L${r}`, `S${r}.2`, `R${r}.1`)
        c.add(`T${r}`, 'switch')
        c.net(`K${r}`, `T${r}.1`)
        c.power('GND', `T${r}.2`)
        for (let k = 0; k < size; k++) {
          c.add(`D${r}${k}`, 'led', 'rouge')
          c.net(`M${r}`, `R${r}.2`, `D${r}${k}.A`)
          c.net(`K${k}`, `D${r}${k}.K`)
        }
      }
      return c.issues().filter((i) => i.id.startsWith('led')).map((i) => i.title)
    }
    expect(matrix('220', 6)).toEqual([])
    expect(matrix('1', 6)).toHaveLength(1)
    expect(matrix('1', 6)[0]).toBe('36 LED reçoivent trop de courant')
    // Two rows on the same GPIO: each LED has its own mistake.
    const c = withPi('5V')
    for (const i of [0, 1]) {
      c.add(`S${i}`, 'switch')
      c.add(`D${i}`, 'led', 'rouge')
      c.power('5V', `S${i}.1`)
      c.net(`A${i}`, `S${i}.2`, `D${i}.A`)
      c.net('BAS', `D${i}.K`, 'RPI1.11')
    }
    expect(c.issues().filter((i) => i.id.startsWith('led')).map((i) => i.title)).toEqual(['D0 n’a pas de résistance', 'D1 n’a pas de résistance'])
  })
  it('gives an advice that works', () => {
    for (const volts of ['3', '4,5', '5', '9', '12', '24']) {
      for (const color of ['rouge', 'verte', 'bleue']) {
        const [issue] = row(volts, ['D1', 'led', color]).issues()
        if (!issue) continue
        expect(row(volts, ['R1', 'resistor', /par exemple ([\d,]+ k?)/.exec(issue.detail)![1]!], ['D1', 'led', color]).found()).toEqual([])
      }
    }
  })
  it('turns a potentiometer to its end', () => {
    const [issue] = row('9', ['RV1', 'potentiometer', '10k'], ['D1', 'led', 'rouge']).issues().filter((i) => i.id.startsWith('ledover'))
    expect(issue!.detail).toMatch(/^Quand RV1 est tourné à fond, /)
  })
  it('does not stay quiet after a stronger supply, because the first remark was ignored', () => {
    const c = withPi('3V3')
    c.add('D1', 'led', 'rouge')
    c.net('CMD', 'RPI1.11', 'D1.A')
    c.power('GND', 'D1.K')
    const [first] = c.issues()
    c.power('3V3', 'RPI1.11')
    expect(c.issues().map((i) => i.id)).not.toContain(first!.id)
  })
})

describe('what a pin really gets', () => {
  /** A supply, what stands between it and GPIO17 of the Raspberry Pi, and what goes from there to the ground. */
  const reach = (supply: string, between: readonly [kind: string, value: string], below?: readonly [kind: string, value: string]) => {
    const c = withPi('5V')
    c.add('X1', ...between)
    const [from, to] = between[0] === 'potentiometer' ? ['1', 'W'] : between[0] === 'diode' ? ['A', 'K'] : ['1', '2']
    c.power(supply, `X1.${from}`)
    c.net('ENTREE', `X1.${to}`, 'RPI1.11')
    if (between[0] === 'potentiometer') c.power('GND', 'X1.2')
    if (below) {
      c.add('X2', ...below)
      const [top, bottom] = below[0] === 'diode' ? ['K', 'A'] : ['1', '2']
      c.net('ENTREE', `X2.${top}`)
      c.power('GND', `X2.${bottom}`)
    }
    return c
  }
  const titles = (c: ReturnType<typeof circuit>) => c.issues().map((i) => `${i.level} ${i.title}`)
  it('finds 5 V through a button, a switch, a resistor, a diode or a potentiometer', () => {
    for (const kind of ['button', 'switch']) expect(titles(reach('5V', [kind, '']))).toEqual(['error 5 V sur GPIO17 de RPI1'])
    expect(titles(reach('5V', ['resistor', '10k']))).toEqual(['error 5 V sur GPIO17 de RPI1'])
    expect(titles(reach('5V', ['resistor', '10k'], ['button', '']))).toEqual(['error 5 V sur GPIO17 de RPI1']) // the button is released
    expect(titles(reach('5V', ['diode', '1N4007']))[0]).toMatch(/^error 4,\d+ V sur GPIO17 de RPI1$/)
    expect(titles(reach('5V', ['potentiometer', '10k']))).toEqual(['error 5 V sur GPIO17 de RPI1'])
    expect(reach('5V', ['button', '']).issues()[0]!.detail).toMatch(/^Quand X1 est appuyé, cette broche reçoit 5 V : elle supporte 3,3 V au maximum\. /)
    expect(reach('5V', ['potentiometer', '10k']).issues()[0]!.detail).toMatch(/^Quand X1 est tourné à fond, /)
  })
  it('computes a divider: right, or not enough', () => {
    expect(titles(reach('5V', ['resistor', '1k'], ['resistor', '10k']))).toEqual(['error 4,55 V sur GPIO17 de RPI1'])
    for (const [up, down] of [['1k', '2k'], ['10k', '20k'], ['1,8k', '3,3k'], ['2,2k', '3,3k']] as const) expect(titles(reach('5V', ['resistor', up], ['resistor', down]))).toEqual([])
    expect(titles(reach('12V', ['resistor', '1k'], ['resistor', '2k']))).toEqual(['error 8 V sur GPIO17 de RPI1'])
    expect(titles(reach('5V', ['resistor', '1k'], ['diode', 'BZX55C3V3']))).toEqual([]) // a Zener diode does it too
  })
  it('says nothing of 3.3 V, nor when a value is missing', () => {
    for (const kind of ['button', 'potentiometer'] as const) expect(titles(reach('3V3', [kind, '10k'])).filter((t) => t.includes('GPIO17'))).toEqual([])
    expect(titles(reach('5V', ['resistor', '']))).toEqual([])
  })
  it('counts on the protection of the Arduino behind a large resistor, up to the 1 mA of its datasheet', () => {
    const input = (volts: string, ohms: string) => {
      const c = circuit()
      c.add('U1', 'uno')
      c.add('R1', 'resistor', ohms)
      c.power('GND', 'U1.GND')
      c.power(volts, 'R1.1')
      c.net('ENTREE', 'R1.2', 'U1.D2')
      return titles(c)
    }
    expect(input('12V', '10k')).toEqual([])
    expect(input('12V', '4,7k')).toEqual(['error 12 V sur D2 de U1'])
  })
  it('follows a transistor that lets a supply through, or that is off', () => {
    const c = withPi('5V')
    c.add('R1', 'resistor', '10k')
    c.add('R2', 'resistor', '1k')
    c.add('Q1', 'npn', '2N2222')
    c.power('12V', 'R1.1')
    c.net('SORTIE', 'R1.2', 'Q1.C', 'RPI1.13')
    c.net('CMD', 'RPI1.11', 'R2.1')
    c.net('BASE', 'R2.2', 'Q1.B')
    c.power('GND', 'Q1.E')
    expect(titles(c)).toEqual(['error 12 V sur GPIO27 de RPI1'])
  })
  it('sees the output of a sensor through a resistor, and accepts it through a divider', () => {
    const c = withPi('5V')
    c.add('U1', 'yl69')
    c.add('R1', 'resistor', '1k')
    c.power('5V', 'U1.VCC')
    c.power('GND', 'U1.GND')
    c.net('SOL', 'U1.DO', 'R1.1')
    c.net('ENTREE', 'R1.2', 'RPI1.11')
    expect(titles(c)).toEqual(['warning U1 peut envoyer 5 V à RPI1'])
    c.add('R2', 'resistor', '2k')
    c.net('ENTREE', 'R2.1')
    c.power('GND', 'R2.2')
    expect(titles(c)).toEqual([])
  })
  it('looks at each pin on the same wire', () => {
    const c = circuit()
    c.add('U1', 'uno')
    c.add('S1', 'switch')
    c.power('GND', 'U1.GND')
    c.power('9V', 'S1.1')
    c.net('X', 'S1.2', 'U1.VIN', 'U1.D2')
    expect(titles(c)).toEqual(['error 9 V sur D2 de U1'])
  })
})

describe('the supply of a part', () => {
  const powered = (kind: string, plus: string, volts: string, reversed = false) => {
    const c = circuit()
    c.add('BT1', 'battery', volts)
    c.add('U1', kind)
    c.net('PLUS', reversed ? 'BT1.-' : 'BT1.+', `U1.${plus}`)
    c.net('MOINS', reversed ? 'BT1.+' : 'BT1.-', kind === 'pico' ? 'U1.38' : 'U1.GND')
    return c.issues().map((i) => `${i.level} ${i.title}`)
  }
  it('finds a battery the wrong way round', () => {
    expect(powered('bmp280', 'VCC', '4,5', true)).toEqual(['error −4,5 V sur VCC de U1'])
    expect(powered('uno', 'VIN', '9', true)).toEqual(['error −9 V sur VIN de U1'])
    expect(powered('uno', 'D2', '9', true)).toEqual(['error −9 V sur D2 de U1'])
  })
  it('knows how much each part takes', () => {
    for (const [kind, pin, right, wrong] of [
      ['bmp280', 'VCC', '5', '9'], ['bmp280_6', 'VCC', '3', '3,7'], ['ads1015', 'VDD', '4,5', '6'], ['bh1750', 'VCC', '5', '9'], ['yl69', 'VCC', '5', '9'],
      ['servo', 'VCC', '6', '9'], ['mq', 'VCC', '5', '6'], ['oled', 'VCC', '5', '9'], ['rc522', '3.3V', '3', '3,7'],
      ['uno', 'VIN', '9', '24'], ['esp32_30', '5V', '9', '24'], ['esp32_30', '3V3', '3', '3,7'], ['esp32_38', '3V3', '3', '3,7'], ['pico', '39', '4,5', '9'],
    ] as const) {
      expect([kind, pin, powered(kind, pin, right)]).toEqual([kind, pin, []])
      expect([kind, pin, powered(kind, pin, wrong).map((t) => t.split(' ')[0])]).toEqual([kind, pin, ['error']])
    }
  })
  it('finds it behind a main switch too', () => {
    const c = circuit()
    c.add('BT1', 'battery', '9')
    c.add('S1', 'switch')
    c.add('U1', 'servo')
    c.net('A', 'BT1.+', 'S1.1')
    c.net('B', 'S1.2', 'U1.VCC')
    c.power('GND', 'BT1.-', 'U1.GND')
    expect(c.issues().map((i) => i.title)).toEqual(['9 V sur VCC de U1'])
  })
  it('accepts cells in a row with the switch between them', () => {
    const c = circuit()
    for (const ref of ['BT1', 'BT2']) c.add(ref, 'battery', '1,5')
    c.add('S1', 'switch')
    c.add('R1', 'resistor', '100')
    c.add('D1', 'led', 'rouge')
    c.net('A', 'BT1.+', 'S1.1')
    c.net('B', 'S1.2', 'BT2.-')
    c.net('C', 'BT2.+', 'R1.1')
    c.net('D', 'R1.2', 'D1.A')
    c.net('E', 'D1.K', 'BT1.-')
    expect(c.found()).toEqual([])
    c.change((d) => updateComponent(updateComponent(d, c.ids.BT1!, { value: '9' }), c.ids.BT2!, { value: '9' }))
    expect(c.issues()[0]!.title).toBe('D1 reçoit trop de courant') // 18 V, not 9
    // Still a mistake: the switch joins the two ends of the same battery.
    c.net('B', 'BT1.-')
    expect(c.found()).toContain('error press')
  })
})

describe('shared grounds', () => {
  /** A Raspberry Pi that commands a load on a battery of its own. */
  const load = (kind: 'npn' | 'nmos', joined: boolean) => {
    const c = withPi()
    const [gate, drain, source] = kind === 'npn' ? ['B', 'C', 'E'] : ['G', 'D', 'S']
    c.add('BT1', 'battery', '12')
    c.add('Q1', kind)
    c.add('R1', 'resistor', '1k')
    c.add('R2', 'resistor', '1k')
    c.net('PLUS', 'BT1.+', 'R1.1')
    c.net('BAS', 'R1.2', `Q1.${drain}`)
    c.net('CMD', 'RPI1.11', 'R2.1')
    c.net('GRILLE', 'R2.2', `Q1.${gate}`)
    if (joined) c.power('GND', 'BT1.-', `Q1.${source}`)
    else c.net('MOINS', 'BT1.-', `Q1.${source}`)
    return c
  }
  it('asks to join them when one circuit commands the other', () => {
    for (const kind of ['npn', 'nmos'] as const) {
      expect(load(kind, false).issues().map((i) => `${i.level} ${i.title}`)).toEqual(['warning Les masses de RPI1 et BT1 ne sont pas reliées'])
      expect(load(kind, true).found()).toEqual([])
    }
    expect(load('npn', false).issues()[0]!.detail).toBe('Sans masse commune, l’un ne peut rien commander à l’autre. Relie un GND de RPI1 et le − de BT1, ou ignore cette alerte s’ils le sont ailleurs.')
  })
  it('sees a servo fed by a battery, and two boards that talk', () => {
    const servo = (ground: string) => {
      const c = withPi()
      c.add('BT1', 'battery', '6')
      c.add('M1', 'servo')
      c.net('PLUS', 'BT1.+', 'M1.VCC')
      if (ground === 'GND') c.power('GND', 'BT1.-', 'M1.GND')
      else c.net(ground, 'BT1.-', 'M1.GND')
      c.net('PWM', 'RPI1.12', 'M1.PWM')
      return c.found()
    }
    expect(servo('MOINS')).toEqual(['warning apart'])
    expect(servo('GND')).toEqual([])
    const c = circuit()
    c.add('U1', 'pico')
    c.add('U2', 'esp32_30')
    c.net('SERIE', 'U1.1', 'U2.3')
    expect(c.found()).toEqual(['warning apart'])
    c.power('GND', 'U1.38', 'U2.GND')
    expect(c.found()).toEqual([])
  })
  it('leaves alone two circuits that have nothing to do with each other, a relay between them, and a switch on the −', () => {
    const c = withPi('5V')
    c.change((d) => {
      const made = addModule(d, { name: 'Relais', pins: pinsFromText('VCC, GND, IN, COM, NO') })
      return addPart(made.doc, { kind: made.kind, value: 'Relais', pos: { x: 200, y: 0 } }).doc
    })
    c.ids.K1 = Object.values(c.doc.components).find((p) => p.kind.startsWith('mod:'))!.id
    c.add('BT1', 'battery', '9')
    c.add('R1', 'resistor', '470')
    c.add('D1', 'led', 'rouge')
    c.power('5V', 'K1.VCC')
    c.power('GND', 'K1.GND')
    c.net('CMD', 'RPI1.11', 'K1.IN')
    c.net('A', 'BT1.+', 'K1.COM')
    c.net('B', 'K1.NO', 'R1.1')
    c.net('C', 'R1.2', 'D1.A')
    c.net('D', 'D1.K', 'BT1.-')
    expect(c.found()).toEqual([])
    const low = withPi()
    low.add('BT1', 'battery', '6')
    low.add('S1', 'switch')
    low.add('M1', 'servo')
    low.net('PLUS', 'BT1.+', 'M1.VCC')
    low.net('MOINS', 'BT1.-', 'S1.1')
    low.power('GND', 'S1.2', 'M1.GND')
    low.net('PWM', 'RPI1.12', 'M1.PWM')
    expect(low.found()).toEqual([])
  })
})

describe('transistors and diodes', () => {
  it('finds one straight across a supply', () => {
    for (const [kind, plus, minus] of [['npn', 'C', 'E'], ['nmos', 'D', 'S'], ['diode', 'A', 'K']] as const) {
      const c = withPi('5V')
      c.add('X1', kind, kind === 'diode' ? '1N4148' : '')
      c.power('5V', `X1.${plus}`)
      c.power('GND', `X1.${minus}`)
      expect(c.found().filter((f) => f.startsWith('error'))).toEqual(['error press'])
    }
  })
  it('accepts a diode the other way, and a Zener diode under its voltage', () => {
    const across = (value: string, supply: string) => {
      const c = circuit()
      c.add('D1', 'diode', value)
      c.power(supply, 'D1.K')
      c.power('GND', 'D1.A')
      return c.found()
    }
    expect(across('1N4007', '12V')).toEqual([])
    expect(across('BZX55C5V1', '5V')).toEqual([])
    expect(across('BZX55C5V1', '12V')).toEqual(['error press'])
  })
})

describe('circuits that are right', () => {
  it('have nothing to report', () => {
    // A relay without its board: transistor, diode against the voltage of the coil, button with its pull-down.
    const c = withPi('3V3', '5V')
    c.add('J1', 'conn:2')
    c.add('Q1', 'npn', '2N2222')
    c.add('R1', 'resistor', '1k')
    c.add('D1', 'diode', '1N4007')
    c.add('S1', 'button')
    c.add('R2', 'resistor', '10k')
    c.power('5V', 'J1.1', 'D1.K')
    c.net('BOBINE', 'J1.2', 'D1.A', 'Q1.C')
    c.net('CMD', 'RPI1.11', 'R1.1')
    c.net('BASE', 'R1.2', 'Q1.B')
    c.power('GND', 'Q1.E', 'R2.2')
    c.power('3V3', 'S1.1')
    c.net('BOUTON', 'S1.2', 'R2.1', 'RPI1.13')
    expect(c.found()).toEqual([])
    // A level shifter: a MOSFET and two pull-ups between 3.3 and 5 V.
    const shift = withPi('3V3', '5V')
    shift.add('U1', 'uno')
    shift.add('Q1', 'nmos', 'BSS138')
    shift.add('R1', 'resistor', '10k')
    shift.add('R2', 'resistor', '10k')
    shift.power('GND', 'U1.GND')
    shift.power('3V3', 'Q1.G', 'R1.1')
    shift.power('5V', 'R2.1')
    shift.net('BAS', 'R1.2', 'Q1.S', 'RPI1.11')
    shift.net('HAUT', 'R2.2', 'Q1.D', 'U1.D3')
    expect(shift.found()).toEqual([])
    // A LED with a common anode on 5 V, and an Arduino fed by a battery through a diode.
    const rgb = withPi('5V')
    rgb.add('D1', 'led_rgb_ca')
    rgb.power('5V', 'D1.COM')
    for (const [i, color] of ['R', 'G', 'B'].entries()) {
      rgb.add(`R${i}`, 'resistor', '220')
      rgb.net(`A${i}`, `D1.${color}`, `R${i}.1`)
      rgb.net(`B${i}`, `R${i}.2`, `RPI1.${[11, 13, 15][i]}`)
    }
    expect(rgb.found()).toEqual([])
    const fed = circuit()
    fed.add('BT1', 'battery', '9')
    fed.add('D1', 'diode', '1N4007')
    fed.add('S1', 'switch')
    fed.add('U1', 'uno')
    fed.net('A', 'BT1.+', 'D1.A')
    fed.net('B', 'D1.K', 'S1.1')
    fed.net('C', 'S1.2', 'U1.VIN')
    fed.power('GND', 'BT1.-', 'U1.GND')
    expect(fed.found()).toEqual([])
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
  it('compares the addresses of two modules that have no supply pin', () => {
    const c = circuit()
    c.change((d) => {
      const made = addModule(d, { name: 'Capteur', pins: pinsFromText('SDA, SCL') })
      return [0, 1].reduce((e) => addPart(e, { kind: made.kind, value: 'Capteur', pos: { x: 0, y: 0 } }).doc, made.doc) // one on the other: joined
    })
    expect(c.found()).toEqual(['warning address'])
  })
})

describe('a file made to freeze the page', () => {
  /** Modules of 200 pins, all joined, one on the other: how many times their pins are looked at. */
  const looks = (copies: number): number => {
    const signals = Array.from({ length: 198 }, (_, i): ModulePin => ({ id: `s${i}`, name: `S${i}`, side: 'left', type: 'bidi', role: 'sda', maxVolts: 3 }))
    const pins: ModulePin[] = [{ id: 'v', name: '5V', side: 'top', type: 'power_in' }, { id: 'g', name: 'GND', side: 'bottom', type: 'ground' }, ...signals]
    const made = addModule(emptyDoc(), { name: 'Bus', pins, ties: [signals.map((p) => p.id!)] })
    let doc = made.doc, count = 0
    for (let i = 0; i < copies; i++) doc = addPart(doc, { kind: made.kind, value: '', pos: { x: 0, y: 0 } }).doc
    for (const pin of defOf(doc, made.kind).pins) {
      const { type } = pin
      Object.defineProperty(pin, 'type', { get: () => { count++; return type } })
    }
    findIssues(doc)
    return count
  }
  it('looks at each pin a few times, however many there are on the net', () => {
    const once = looks(2)
    expect(looks(8)).toBeLessThan(5 * once) // four times the pins, sixteen times the pairs
  })

  /** Transistors, LEDs and the like, thrown between a few nets: it takes very long to settle, or never does. */
  const tangle = (parts: number) => {
    let seed = 1
    const below = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n)
    const kinds = [['npn', '2N2222'], ['nmos', 'IRLZ44N'], ['led', 'rouge'], ['diode', '1N4148'], ['resistor', '1k'], ['potentiometer', '10k'], ['button', '']] as const
    const c = circuit()
    for (let i = 0; i < parts; i++) {
      const [kind, value] = kinds[below(kinds.length)]!
      c.add(`X${i}`, kind, value)
      for (const { def } of pinsOf(c.doc, c.doc.components[c.ids[`X${i}`]!]!)) c.net(['GND', '12V'][below(20)] ?? `N${below(parts * 0.3)}`, `X${i}.${def.id}`)
    }
    return c
  }
  it('stops calculating at some point, says so once, and always stops at the same one', () => {
    const c = tangle(150), issues = c.issues()
    const said = issues.filter((i) => i.id.startsWith('partial'))
    expect(said).toMatchObject([{ level: 'info', title: 'Circuit trop complexe pour tout calculer' }])
    expect(said[0]!.detail).toMatch(/^Les contrôles des tensions et des courants sont incomplets/)
    expect(findIssues(structuredClone(c.doc))).toEqual(issues)
    expect(issues.length).toBeGreaterThan(1) // what needs no calculation is still there
  })
  it('says nothing of the kind on a busy sheet that is drawn for good', () => {
    expect(tangle(20).found()).not.toContain('info partial')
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
