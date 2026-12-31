import { describe, expect, it } from 'vitest'
import { circuit, withPi } from '../checks/testCircuit.ts'
import { updateComponent } from '../core/commands.ts'
import { pinKey } from '../core/nets.ts'
import type { Id, PropValue, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { sameWarning } from './bench.ts'
import { explain } from './explain.ts'
import { isClosed } from './models.ts'
import { simulate, type Simulation } from './simulate.ts'
import { withActions, type Action } from './trials.ts'

type Sheet = ReturnType<typeof circuit>
const set = (c: Sheet, ref: string, props: Record<string, PropValue>) => c.change((d) => updateComponent(d, c.ids[ref]!, { props }))
/** Warnings that settings bring: the same one with other figures isn't new. */
const added = (now: Simulation, then: Simulation) => then.warnings.filter((w) => !now.warnings.some((known) => sameWarning(known, w)))

/** The advice in short: "D1.R: GPIO27=low | reason". Checks on the way that every advice with settings really lights its LED. */
function advice(doc: SchematicDoc, pressed: ReadonlySet<Id> = new Set()): string[] {
  const now = simulate(doc, pressed)
  return explain(doc, pressed).dark.map(({ component, color, reason, actions }) => {
    expect(now.lights.get(component)![color]).toBe(0)
    expect(reason).toMatch(/^[A-ZÀ-Ý3].*[.]$/)
    expect(reason).not.toMatch(/undefined|null|NaN|'/)
    if (actions.length) {
      const then = withActions(doc, pressed, actions), sim = simulate(then.doc, then.pressed)
      expect(sim.problem).toBeNull()
      expect(sim.lights.get(component)![color]).toBeGreaterThan(0)
      expect(added(now, sim).length > 0).toBe(reason.includes('Mais '))
    }
    const name = (a: Action) => (a.type === 'close' ? doc.components[a.component]!.ref : `${now.gpios.find((g) => g.component === a.component && g.pin === a.pin)!.name}=${a.state}`)
    return `${doc.components[component]!.ref}.${color}: ${actions.map(name).join(' + ') || '-'} | ${reason}`
  })
}
const of = (c: Sheet, ...pressed: string[]) => advice(c.doc, new Set(pressed.map((r) => c.ids[r]!)))
/** What a GPIO lights: "D1.R low". */
const drives = (c: Sheet, pin: string, ...pressed: string[]) =>
  (explain(c.doc, new Set(pressed.map((r) => c.ids[r]!))).drives.get(pinKey(c.ids[pin.slice(0, pin.indexOf('.'))]!, pin.slice(pin.indexOf('.') + 1))) ?? [])
    .map((d) => `${c.doc.components[d.component]!.ref}.${d.color} ${d.on}`)

/** A resistor and a LED in a row, from one place to another. */
function row(c: Sheet, from: string, to: string, ohms = '220', color = 'rouge') {
  c.add('R1', 'resistor', ohms)
  c.add('D1', 'led', color)
  const tie = (at: string, pin: string) => (at.includes('.') ? c.net(`N_${pin}`, at, pin) : c.power(at, pin))
  tie(from, 'R1.1')
  c.net('MILIEU', 'R1.2', 'D1.A')
  tie(to, 'D1.K')
  return c
}

describe('one setting away', () => {
  it('knows that the RGB LED of the example lights on Bas', () => {
    let doc = plantGptNode()
    const pi = Object.values(doc.components).find((c) => c.kind === 'rpi')!.id
    expect(advice(doc)).toEqual(['27', '22', '23'].map((n, i) => `D1.${'RGB'[i]}: GPIO${n}=low | GPIO${n} est en entrée : il ne commande rien.`))
    doc = updateComponent(doc, pi, { props: { 'pin:13': 'high', 'pin:15': 'low', 'pin:16': 'pulldown' } })
    expect(advice(doc)).toEqual(['D1.R: GPIO27=low | GPIO27 est sur Haut.', 'D1.B: GPIO23=low | GPIO23 est en entrée : il ne commande rien.'])
    const { drives } = explain(doc)
    expect([...drives].map(([k, list]) => [k.split('/')[1], list.map((d) => `${d.color} ${d.on}`)])).toEqual([['13', ['R low']], ['15', ['G low']], ['16', ['B low']]])
  })
  it('knows that one with a common cathode lights on Haut', () => {
    const c = withPi()
    c.add('D1', 'led_rgb_cc')
    c.power('GND', 'D1.COM')
    for (const [i, color] of ['R', 'G', 'B'].entries()) {
      c.add(`R${i}`, 'resistor', '220')
      c.net(`A${i}`, `RPI1.${[13, 15, 16][i]}`, `R${i}.1`)
      c.net(`B${i}`, `R${i}.2`, `D1.${color}`)
    }
    set(c, 'RPI1', { 'pin:13': 'low', 'pin:15': 'high' })
    expect(of(c)).toEqual(['D1.R: GPIO27=high | GPIO27 est sur Bas.', 'D1.B: GPIO23=high | GPIO23 est en entrée : il ne commande rien.'])
    expect(drives(c, 'RPI1.15')).toEqual(['D1.G high'])
  })
  it('handles a LED to the ground, to 3V3, and behind a pull-up', () => {
    const down = row(withPi(), 'RPI1.11', 'GND'), up = row(withPi('3V3'), '3V3', 'RPI1.11')
    expect(of(down)).toEqual(['D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien.'])
    set(down, 'RPI1', { 'pin:11': 'pullup' })
    expect(of(down)).toEqual(['D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien.'])
    set(up, 'RPI1', { 'pin:11': 'high' })
    expect(of(up)).toEqual(['D1.A: GPIO17=low | GPIO17 est sur Haut.'])
    expect([drives(down, 'RPI1.11'), drives(up, 'RPI1.11')]).toEqual([['D1.A high'], ['D1.A low']])
  })
  it('sees through a transistor, whichever way it turns the command', () => {
    for (const [kind, value] of [['npn', '2N2222'], ['nmos', '2N7000']] as const) {
      const c = driver(kind, value)
      expect(of(c)).toEqual(['D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien.'])
      expect(drives(c, 'RPI1.11')).toEqual(['D1.A high'])
    }
    // Across the LED, the transistor turns it off: Haut takes the current away.
    const c = row(withPi('5V'), '5V', 'GND')
    c.add('Q1', 'npn', '2N2222')
    c.add('R2', 'resistor', '1k')
    c.net('MILIEU', 'Q1.C')
    c.power('GND', 'Q1.E')
    c.net('CMD', 'RPI1.11', 'R2.1')
    c.net('BASE', 'R2.2', 'Q1.B')
    set(c, 'RPI1', { 'pin:11': 'high' })
    expect(of(c)).toEqual(['D1.A: GPIO17=low | GPIO17 est sur Haut.'])
    expect(drives(c, 'RPI1.11')).toEqual(['D1.A low'])
  })
  it('asks for the button or the switch, any of two in parallel', () => {
    const c = circuit()
    c.add('BT1', 'battery', '9')
    c.add('S1', 'button')
    c.net('PLUS', 'BT1.+', 'S1.1')
    row(c, 'S1.2', 'BT1.-', '470')
    expect(of(c)).toEqual(['D1.A: S1 | S1 n’est pas appuyé.'])
    expect(of(c, 'S1')).toEqual([])
    c.add('S2', 'switch')
    c.net('PLUS', 'S2.1')
    c.net('N_R1.1', 'S2.2')
    expect(of(c)[0]).toMatch(/^D1.A: S[12] \| /)
    set(c, 'S2', { closed: true })
    expect(of(c)).toEqual([])
  })
  it('finds a main switch between the battery and a named supply', () => {
    const c = circuit()
    c.add('BT1', 'battery', '9')
    c.add('S1', 'switch')
    c.net('BRUT', 'BT1.+', 'S1.1')
    c.power('9V', 'S1.2')
    c.power('GND', 'BT1.-')
    row(c, '9V', 'GND', '470')
    expect(of(c)).toEqual(['D1.A: S1 | S1 est ouvert.'])
    const low = circuit()
    low.add('BT1', 'battery', '9')
    low.add('S1', 'switch')
    low.power('9V', 'BT1.+')
    low.net('RETOUR', 'BT1.-', 'S1.1')
    low.power('GND', 'S1.2')
    row(low, '9V', 'GND', '470')
    expect(of(low)).toEqual(['D1.A: S1 | S1 est ouvert.'])
  })
  it('says nothing of what is lit, of an empty sheet, nor of a simulation that was refused', () => {
    expect(of(row(withPi('3V3'), '3V3', 'GND'))).toEqual([])
    for (const c of [circuit(), row(circuit(), '5V', 'VCC')]) expect(explain(c.doc)).toEqual({ dark: [], drives: new Map() })
  })
  it('gives the same answer again without looking for it', () => {
    const { doc } = row(withPi(), 'RPI1.11', 'GND'), pressed = new Set<Id>()
    expect(explain(doc, pressed)).toBe(explain(doc, pressed))
  })
})

/** 5V, a resistor, a LED and a transistor that a GPIO opens. */
function driver(kind: 'npn' | 'nmos', value: string) {
  const [base, load, back] = kind === 'npn' ? ['B', 'C', 'E'] : ['G', 'D', 'S']
  const c = withPi('5V')
  c.add('Q1', kind, value)
  c.add('R2', 'resistor', '1k')
  row(c, '5V', `Q1.${load}`)
  c.net('CMD', 'RPI1.11', 'R2.1')
  c.net('BASE', 'R2.2', `Q1.${base}`)
  c.power('GND', `Q1.${back}`)
  return c
}

describe('several settings away', () => {
  it('asks for a GPIO and a button, and tells what the GPIO will light', () => {
    const c = withPi()
    c.add('S1', 'button')
    c.net('CMD', 'RPI1.11', 'S1.1')
    row(c, 'S1.2', 'GND')
    expect(of(c)).toEqual(['D1.A: S1 + GPIO17=high | S1 n’est pas appuyé. GPIO17 est en entrée : il ne commande rien.'])
    expect(drives(c, 'RPI1.11')).toEqual(['D1.A high'])
    set(c, 'RPI1', { 'pin:11': 'high' })
    expect(of(c)).toEqual(['D1.A: S1 | S1 n’est pas appuyé.'])
    expect(drives(c, 'RPI1.11')).toEqual(['D1.A high'])
    set(c, 'RPI1', { 'pin:11': 'low' })
    expect(of(c, 'S1')).toEqual(['D1.A: GPIO17=high | GPIO17 est sur Bas.'])
  })
  it('asks for two contacts in a row, and for the switch that feeds a transistor', () => {
    const c = circuit()
    c.add('BT1', 'battery', '9')
    for (const ref of ['S1', 'S2']) c.add(ref, 'switch')
    c.net('PLUS', 'BT1.+', 'S1.1')
    c.net('ENTRE', 'S1.2', 'S2.1')
    row(c, 'S2.2', 'BT1.-', '470')
    expect(of(c)[0]).toMatch(/^D1.A: S[12] \+ S[12] \| S[12] et S[12] sont ouverts\.$/)
    const d = driver('npn', '2N2222')
    d.add('S1', 'switch')
    d.add('D2', 'led', 'verte')
    d.add('R3', 'resistor', '330')
    d.power('5V', 'S1.1')
    d.net('SORTIE', 'S1.2', 'R3.1')
    d.net('A2', 'R3.2', 'D2.A')
    d.net('N_D1.K', 'D2.K')
    const [first, second] = of(d)
    expect(first).toBe('D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien.')
    expect(second).toMatch(/^D2.A: (S1 \+ GPIO17=high|GPIO17=high \+ S1) \| /)
    expect(drives(d, 'RPI1.11')).toEqual(['D1.A high', 'D2.A high'])
  })
  it('sets the GPIO at both ends, also with a button between them', () => {
    const c = row(withPi(), 'RPI1.11', 'RPI1.13')
    expect(of(c)[0]).toMatch(/^D1.A: (GPIO17=high \+ GPIO27=low|GPIO27=low \+ GPIO17=high) \| /)
    set(c, 'RPI1', { 'pin:11': 'high', 'pin:13': 'high' })
    expect(of(c)).toEqual(['D1.A: GPIO27=low | GPIO27 est sur Haut.'])
    expect([drives(c, 'RPI1.11'), drives(c, 'RPI1.13')]).toEqual([['D1.A high'], ['D1.A low']])
    const s = withPi()
    s.add('S1', 'button')
    s.net('CMD', 'RPI1.11', 'S1.1')
    row(s, 'S1.2', 'RPI1.13')
    expect(explain(s.doc).dark[0]!.actions).toHaveLength(3)
    of(s)
  })
  it('goes beyond three when contacts follow each other', () => {
    const c = withPi()
    const refs = ['S1', 'S2', 'S3']
    for (const ref of refs) c.add(ref, 'switch')
    c.net('CMD', 'RPI1.11', 'S1.1')
    c.net('A', 'S1.2', 'S2.1')
    c.net('B', 'S2.2', 'S3.1')
    row(c, 'S3.2', 'RPI1.13')
    expect(explain(c.doc).dark[0]!.actions).toHaveLength(5)
    of(c)
  })
  it('drives the common pin of a RGB LED and one of its colors', () => {
    const c = withPi()
    c.add('D1', 'led_rgb_ca')
    c.net('COM', 'RPI1.11', 'D1.COM')
    for (const [i, color] of ['R', 'G', 'B'].entries()) {
      c.add(`R${i}`, 'resistor', '220')
      c.net(`A${i}`, `RPI1.${[13, 15, 16][i]}`, `R${i}.1`)
      c.net(`B${i}`, `R${i}.2`, `D1.${color}`)
    }
    const all = of(c)
    expect(all).toHaveLength(3)
    for (const [i, n] of [27, 22, 23].entries()) expect(all[i]).toMatch(new RegExp(`(GPIO17=high \\+ GPIO${n}=low|GPIO${n}=low \\+ GPIO17=high) \\|`))
    expect(drives(c, 'RPI1.11')).toEqual(['D1.R high', 'D1.G high', 'D1.B high'])
  })
})

describe('on a large sheet', () => {
  it('finds three settings for each of ten LEDs, and names the board when there are two', () => {
    const c = withPi()
    c.add('RPI2', 'rpi')
    c.power('GND', 'RPI2.6')
    const free = [7, 11, 13, 15, 29, 31, 33, 35, 37, 12]
    for (const [i, pin] of free.entries()) {
      c.add(`S${i}`, 'switch')
      c.add(`R${i}`, 'resistor', '220')
      c.add(`D${i}`, 'led', 'rouge')
      c.net(`A${i}`, `RPI1.${pin}`, `S${i}.1`)
      c.net(`B${i}`, `S${i}.2`, `R${i}.1`)
      c.net(`C${i}`, `R${i}.2`, `D${i}.A`)
      c.net(`K${i}`, `D${i}.K`, `RPI2.${pin}`)
    }
    const all = of(c)
    expect(all).toHaveLength(10)
    expect(all[1]).toMatch(/S1 est ouvert\./)
    expect(all[1]).toMatch(/RPI[12] GPIO17 et RPI[12] GPIO17 sont en entrée : ils ne commandent rien\./)
    for (const { actions } of explain(c.doc).dark) expect(actions).toHaveLength(3)
  })
  it('gives up on a large matrix rather than block, without a wrong advice', () => {
    const c = withPi('3V3')
    const pins = [7, 11, 13, 15, 29, 31, 33, 35, 37, 12, 16, 18]
    for (let r = 0; r < 6; r++) {
      c.add(`R${r}`, 'resistor', '220')
      c.add(`S${r}`, 'switch')
      c.net(`L${r}`, `RPI1.${pins[r]}`, `R${r}.1`)
      c.net(`M${r}`, `R${r}.2`, `S${r}.1`)
      c.net(`Z${r}`, `S${r}.2`)
      for (let k = 0; k < 6; k++) {
        c.add(`D${r}${k}`, 'led', 'rouge')
        c.net(`Z${r}`, `D${r}${k}.A`)
        c.net(`K${k}`, `D${r}${k}.K`, ...(r === 0 ? [`RPI1.${pins[6 + k]}`] : []))
      }
    }
    const all = of(c)
    expect(all).toHaveLength(36)
    expect(all[0]).toContain('S0 est ouvert.')
    expect(all.at(-1)).toBe('D55.A: - | Ce circuit demande trop d’essais pour trouver ce qui l’allume.')
  })
})

describe('advice that would do harm', () => {
  it('says when lighting it would overload something', () => {
    const c = withPi()
    c.add('D1', 'led', 'rouge')
    c.net('CMD', 'RPI1.11', 'D1.A')
    c.power('GND', 'D1.K')
    expect(of(c)).toEqual(['D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien. Mais D1 recevrait trop de courant : il lui faut une résistance plus forte.'])
    const g = row(withPi(), 'RPI1.11', 'GND', '33')
    expect(of(g)).toEqual(['D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien. Mais GPIO17 serait trop chargé : il faut une résistance plus forte.'])
  })
  it('prefers another way without overload, even with one more setting', () => {
    const c = withPi('5V')
    // S1 feeds the LED straight from 5 V. S2 and GPIO17 do it through a resistor.
    c.add('S1', 'switch')
    c.add('S2', 'switch')
    c.add('R1', 'resistor', '330')
    c.add('R2', 'resistor', '15')
    c.add('D1', 'led', 'rouge')
    c.power('5V', 'S1.1')
    c.net('FORT', 'S1.2', 'R2.1')
    c.net('CMD', 'RPI1.11', 'S2.1')
    c.net('DOUX', 'S2.2', 'R1.1')
    c.net('ANODE', 'R1.2', 'R2.2', 'D1.A')
    c.power('GND', 'D1.K')
    expect(explain(c.doc).dark[0]!.actions).toHaveLength(2)
    expect(of(c)[0]).not.toContain('Mais')
  })
  it('says when it would put 5 V on a pin that takes 3.3 V', () => {
    const c = circuit()
    c.add('U1', 'esp32_38')
    c.power('GND', 'U1.GND')
    c.power('5V', 'U1.5V')
    c.add('S1', 'button')
    c.power('5V', 'S1.1')
    c.net('N_R1.1', 'S1.2', 'U1.34') // a pin that can only read
    row(c, 'S1.2', 'GND', '1k')
    expect(of(c)).toEqual(['D1.A: S1 | S1 n’est pas appuyé. Mais GPIO34 de U1 recevrait une tension trop forte.'])
  })
  it('does not blame the setting for a resistor that was already too hot', () => {
    const c = circuit()
    c.add('R1', 'resistor', '100')
    c.add('R2', 'resistor', '47')
    c.add('D1', 'led', 'rouge')
    c.add('D2', 'led', 'rouge')
    c.add('S1', 'switch')
    c.power('12V', 'R1.1')
    c.net('X', 'R1.2', 'D1.A', 'S1.1')
    c.net('Y', 'S1.2', 'R2.1')
    c.net('Z', 'R2.2', 'D2.A')
    c.power('GND', 'D1.K', 'D2.K')
    expect(of(c)).toEqual(['D2.A: S1 | S1 est ouvert.'])
  })
  it('never closes a contact that makes a short circuit', () => {
    const c = row(withPi('3V3'), 'RPI1.11', 'GND')
    c.add('S1', 'switch')
    c.power('3V3', 'S1.1')
    c.power('GND', 'S1.2')
    expect(of(c)).toEqual(['D1.A: GPIO17=high | GPIO17 est en entrée : il ne commande rien.'])
  })
})

describe('when the circuit itself is wrong', () => {
  const reason = (c: Sheet, ...pressed: string[]) => {
    const [first] = explain(c.doc, new Set(pressed.map((r) => c.ids[r]!))).dark
    of(c, ...pressed)
    expect(first!.actions).toEqual([])
    return first!.reason
  }
  it('names the pin that leads nowhere', () => {
    const c = withPi()
    c.add('D1', 'led', 'rouge')
    c.net('CMD', 'RPI1.11', 'D1.A')
    expect(reason(c)).toBe('Sa broche K n’est reliée à rien.')
    c.net('SEUL', 'D1.K')
    expect(reason(c)).toBe('Le nom SEUL n’est écrit que sur sa broche K : il ne la relie à rien.')
    const rgb = withPi()
    rgb.add('D1', 'led_rgb_ca')
    rgb.net('CMD', 'RPI1.11', 'D1.R')
    expect(reason(rgb)).toBe('Sa broche A n’est reliée à rien.')
  })
  it('names the supply that the board does not give', () => {
    const c = row(circuit(), '3V3', 'GND')
    c.add('RPI1', 'rpi')
    c.power('GND', 'RPI1.6')
    expect(reason(c)).toBe('3V3 de RPI1 n’est pas relié à 3V3.')
    const g = circuit()
    g.add('RPI1', 'rpi')
    row(g, 'RPI1.11', 'GND')
    expect(reason(g)).toBe('GND de RPI1 n’est pas relié à GND.')
  })
  it('sees both pins on the same wire', () => {
    const c = withPi()
    c.add('D1', 'led', 'rouge')
    c.net('CMD', 'RPI1.11', 'D1.A', 'D1.K')
    expect(reason(c)).toBe('Ses broches A et K sont sur le même fil.')
  })
  it('sees a LED mounted the wrong way round', () => {
    const c = withPi()
    c.add('R1', 'resistor', '220')
    c.add('D1', 'led', 'rouge')
    c.net('CMD', 'RPI1.11', 'R1.1')
    c.net('X', 'R1.2', 'D1.K')
    c.power('GND', 'D1.A')
    expect(reason(c)).toBe('Elle est montée à l’envers : A doit être du côté du +, et K du côté de la masse.')
  })
  it('sees a common anode wired like a common cathode, and the other way round', () => {
    for (const [kind, supply, text] of [['led_rgb_ca', 'GND', 'anode commune : sa broche A doit aller au +, pas à la masse.'], ['led_rgb_cc', '3V3', 'cathode commune : sa broche K doit aller à la masse, pas au +.']] as const) {
      const c = withPi('3V3')
      c.add('R1', 'resistor', '220')
      c.add('D1', kind)
      c.power(supply, 'D1.COM')
      c.net('CMD', 'RPI1.11', 'R1.1')
      c.net('X', 'R1.2', 'D1.R')
      expect(reason(c)).toBe(`C’est une LED à ${text}`)
    }
  })
  it('names the resistor that is too large, and the potentiometer to turn', () => {
    expect(reason(row(withPi(), 'RPI1.11', 'GND', '1M'))).toBe('R1 (1 MΩ) freine trop le courant : prends une valeur plus petite.')
    const two = withPi()
    two.add('R2', 'resistor', '1M')
    row(two, 'R2.2', 'GND', '1M')
    two.net('CMD', 'RPI1.11', 'R2.1')
    expect(reason(two)).toMatch(/^R[12] et R[12] freinent trop le courant : prends des valeurs plus petites\.$/)
    const c = circuit()
    c.add('BT1', 'battery', '5')
    c.add('RV1', 'potentiometer', '10k')
    c.net('PLUS', 'BT1.+', 'RV1.1')
    row(c, 'RV1.W', 'BT1.-', '1k')
    set(c, 'RV1', { position: 1 })
    c.net('N_D1.K', 'RV1.2')
    expect(reason(c)).toBe('RV1 laisse passer trop peu de courant : tourne-le.')
    c.change((d) => updateComponent(d, c.ids.RV1!, { value: '1M' }))
    expect(reason(c)).toBe('RV1 (1 MΩ) freine trop le courant : prends une valeur plus petite.')
  })
  it('gives the voltage when there is too little of it', () => {
    const c = circuit()
    c.add('BT1', 'battery', '1,5')
    row(c, 'BT1.+', 'BT1.-', '100', 'bleue')
    expect(reason(c)).toBe('D1 ne reçoit que 1,5 V : trop peu pour une LED bleue.')
  })
  it('knows that some MOSFET stay closed with a GPIO', () => {
    expect(reason(driver('nmos', 'IRF520'))).toBe('Q1 (IRF520) ne s’ouvre pas assez avec cette tension. Il en faut un prévu pour les GPIO, comme l’IRLZ44N.')
  })
  it('says what takes the current away', () => {
    const c = row(withPi('5V'), '5V', 'GND')
    c.add('S1', 'button')
    c.net('MILIEU', 'S1.1')
    c.power('GND', 'S1.2')
    expect(of(c)).toEqual([])
    expect(reason(c, 'S1')).toBe('S1 est appuyé : c’est ce qui empêche D1 de s’allumer.')
    const p = row(withPi('5V'), '5V', 'GND', '1k', 'bleue')
    p.add('D2', 'led', 'rouge')
    p.net('MILIEU', 'D2.A')
    p.power('GND', 'D2.K')
    expect(reason(p)).toBe('D2 est branché en parallèle et prend tout le courant.')
    const rgb = withPi('3V3')
    rgb.add('R1', 'resistor', '220')
    rgb.add('D1', 'led_rgb_cc')
    rgb.power('3V3', 'R1.1')
    rgb.net('X', 'R1.2', 'D1.R', 'D1.G', 'D1.B')
    rgb.power('GND', 'D1.COM')
    expect(of(rgb)).toEqual(['D1.G: - | Sur le même fil, le rouge prend tout le courant.', 'D1.B: - | Sur le même fil, le rouge prend tout le courant.'])
  })
  it('says when the grounds are not joined', () => {
    const c = withPi()
    c.add('BT1', 'battery', '9')
    c.add('Q1', 'nmos', 'IRLZ44N')
    row(c, 'BT1.+', 'Q1.D', '1k')
    c.net('MOINS', 'BT1.-', 'Q1.S')
    c.net('CMD', 'Q1.G', 'RPI1.11')
    expect(reason(c)).toBe('Les masses de RPI1 et BT1 ne sont pas reliées.')
  })
  it('takes a RGB LED away for one color without losing the others', () => {
    const c = withPi('3V3')
    c.add('D1', 'led', 'rouge')
    c.add('D2', 'led_rgb_cc')
    c.add('R1', 'resistor', '220')
    c.add('R2', 'resistor', '220')
    c.power('3V3', 'D1.K', 'D2.COM')
    c.net('N', 'D1.A', 'D2.R', 'R1.1')
    c.power('GND', 'R1.2')
    c.net('B', 'D2.B', 'R2.1')
    c.net('H', 'R2.2', 'RPI1.11')
    expect(of(c)).toHaveLength(4)
  })
  it('says which side leads nowhere', () => {
    const back = withPi('5V')
    back.add('R9', 'resistor', '1k')
    row(back, '5V', 'R9.1')
    back.net('PERDU', 'R9.2')
    expect(reason(back)).toBe('Rien ne relie sa broche K à la masse.')
    const feed = withPi('5V')
    feed.add('R9', 'resistor', '1k')
    row(feed, 'R9.2', 'GND')
    feed.net('PERDU', 'R9.1')
    expect(reason(feed)).toBe('Rien n’amène de courant à sa broche A.')
    const both = withPi('5V')
    for (const r of ['R8', 'R9']) both.add(r, 'resistor', '1k')
    row(both, 'R8.1', 'R9.1')
    expect(reason(both)).toBe('Elle n’est reliée ni au + ni à la masse.')
  })
  it('stays honest when it does not know', () => {
    const c = row(withPi('3V3'), '3V3', '3V3')
    expect(reason(c)).toMatch(/^(Le courant n’y passe pas|Rien ne relie sa broche K)/)
  })
})

describe('on random circuits', () => {
  const PINS: Readonly<Record<string, readonly string[]>> = {
    resistor: ['1', '2'], led: ['A', 'K'], button: ['1', '2'], switch: ['1', '2'], npn: ['C', 'B', 'E'], nmos: ['D', 'G', 'S'], diode: ['A', 'K'],
    led_rgb_ca: ['COM', 'R', 'G', 'B'], led_rgb_cc: ['COM', 'R', 'G', 'B'], potentiometer: ['1', 'W', '2'], battery: ['+', '-'], capacitor: ['1', '2'], 'conn:2': ['1', '2'],
    yl69: ['VCC', 'GND', 'AO', 'DO'], bmp280_6: ['VCC', 'GND', 'SDA', 'SCL'], servo: ['VCC', 'GND', 'PWM'],
    rpi: ['1', '2', '6', '3', '11', '13'], uno: ['5V', '3V3', 'GND', 'VIN', 'A4', 'D2'], esp32_30: ['5V', '3V3', 'GND', '21', '4', '34'], pico: ['39', '40', '36', '38', '1', '4'],
  }
  const VALUES: Readonly<Record<string, readonly string[]>> = {
    resistor: ['220', '1k', '47', '100k', ''], led: ['rouge', 'bleue', 'constructor', ''], npn: ['2N2222', 'BC547'], nmos: ['2N7000', 'IRLZ44N', 'IRF520'],
    diode: ['1N4148', '1N5819', 'BZX55C5V1', 'Zener'], potentiometer: ['10k', ''], battery: ['9', '1.5', ''],
  }
  it('never throws, whatever is on the sheet, and says it in whole words', { timeout: 60_000 }, () => {
    let seed = 2 // the seeds 2 and 3 used to throw
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const nets = ['N1', 'N2', 'N3', 'N4', 'N5'], LEDS = ['led', 'led_rgb_ca', 'led_rgb_cc'], BOARDS = ['rpi', 'uno', 'esp32_30', 'pico']
    for (let n = 0; n < 250; n++) {
      const c = circuit()
      const kinds = [...Array.from({ length: Math.floor(next() * 3) }, () => pick(BOARDS)), ...Array.from({ length: 2 }, () => pick(LEDS)), ...Array.from({ length: 2 + Math.floor(next() * 6) }, () => pick(Object.keys(PINS).filter((k) => !BOARDS.includes(k))))]
      for (const [i, kind] of kinds.entries()) {
        c.add(`X${i}`, kind, pick(VALUES[kind] ?? ['']))
        for (const pin of PINS[kind]!) {
          const spot = pick([...nets, ...nets, '3V3', '5V', 'GND', 'GND', 'GND', '9V', ''])
          if (/V|GND/.test(spot)) c.power(spot, `X${i}.${pin}`)
          else if (spot) c.net(spot, `X${i}.${pin}`)
        }
        if (kind === 'switch' && next() < 0.5) set(c, `X${i}`, { closed: true })
      }
      const pressed = new Set(Object.values(c.doc.components).filter((p) => p.kind === 'button' && next() < 0.5).map((p) => p.id))
      const sim = simulate(c.doc, pressed)
      const texts = [...c.issues().flatMap((i) => [i.title, i.detail]), sim.problem ?? '', ...sim.warnings.map((w) => w.text), ...explain(c.doc, pressed).dark.map((a) => a.reason)]
      for (const text of texts) expect(text).not.toMatch(/undefined|\bnull\b|NaN|Infinity/)
    }
  })
  /** Every set of one or two settings of the whole sheet, tried one by one. */
  function lightable(doc: SchematicDoc, channel: { component: Id; color: string }): number {
    const sim = simulate(doc)
    const options: Action[] = [
      ...sim.gpios.flatMap((g) => (['high', 'low'] as const).filter((s) => s !== g.state).map((state): Action => ({ type: 'gpio', component: g.component, pin: g.pin, state }))),
      ...Object.values(doc.components).filter((c) => c.kind === 'button' || (c.kind === 'switch' && !isClosed(c))).map((c): Action => ({ type: 'close', component: c.id })),
    ]
    const works = (actions: Action[]) => {
      const then = withActions(doc, new Set(), actions), s = simulate(then.doc, then.pressed)
      return (s.lights.get(channel.component)?.[channel.color] ?? 0) > 0 && !added(sim, s).length
    }
    if (options.some((o) => works([o]))) return 1
    return options.some((a, i) => options.slice(i + 1).some((b) => !(a.type === 'gpio' && b.type === 'gpio' && a.component === b.component && a.pin === b.pin) && works([a, b]))) ? 2 : 3
  }
  function random(seed: number): Sheet {
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const c = withPi('3V3', '5V')
    const spots = ['3V3', '5V', 'GND', 'GND', 'RPI1.11', 'RPI1.13', 'RPI1.15', 'N1', 'N2', 'N3', 'N4']
    const parts = { resistor: ['1', '2'], led: ['A', 'K'], button: ['1', '2'], switch: ['1', '2'], npn: ['C', 'B', 'E'], nmos: ['D', 'G', 'S'], diode: ['A', 'K'], led_rgb_ca: ['COM', 'R', 'G', 'B'], potentiometer: ['1', 'W', '2'] } as const
    const values: Record<string, readonly string[]> = { resistor: ['220', '1k', '330', '100k'], led: ['rouge', 'bleue'], npn: ['2N2222'], nmos: ['2N7000', 'IRF520'], diode: ['1N4148'], potentiometer: ['10k'] }
    const kinds = ['led', 'led', 'resistor', 'resistor', 'resistor', ...Object.keys(parts)] as (keyof typeof parts)[]
    for (let i = 0; i < 8; i++) {
      const kind = i < 2 ? 'led' : i < 5 ? 'resistor' : pick(kinds)
      c.add(`X${i}`, kind, pick(values[kind] ?? ['']))
      for (const pin of parts[kind]) {
        const spot = pick(spots), at = `X${i}.${pin}`
        if (/^(3V3|5V|GND)$/.test(spot)) c.power(spot, at)
        else c.net(spot.replace('.', '_'), at, ...(spot.includes('.') ? [spot] : []))
      }
    }
    return c
  }
  it('gives advice that works, no longer than needed, and none only when there is none', () => {
    let given = 0, none = 0
    // The last ones have a RGB LED whose colors must not be mixed up while its wiring is questioned.
    for (const seed of [...Array.from({ length: 60 }, (_, i) => i + 1), 63, 84, 298]) {
      const { doc } = random(seed)
      of({ doc } as Sheet)
      for (const { actions, reason, ...channel } of explain(doc).dark) {
        if (reason.includes('Mais ') || /broche|même fil/.test(reason) && !actions.length) continue
        const least = lightable(doc, channel)
        expect([seed, reason, Math.min(actions.length || 3, 3)]).toEqual([seed, reason, least])
        if (actions.length) given++
        else none++
      }
    }
    expect(given).toBeGreaterThan(15)
    expect(none).toBeGreaterThan(5)
  })
})
