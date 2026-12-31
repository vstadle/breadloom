import { isGroundName, isSupplyName } from '../catalog/module.ts'
import { absentGiver, feeds, isBoard, noSourceId, voltsOf, type Circuit } from '../checks/circuit.ts'
import { pinKey, tiedPins, type Net } from '../core/nets.ts'
import type { Component, Id } from '../core/types.ts'
import { parseQuantity } from '../core/units.ts'
import { BODY_DIODE, diodeModel, GPIO, isClosed, ledModel, MODELLED, mosfetModel, NPN, pinState, RGB_MODELS, wiper, zenerVolts, type DiodeModel, type PinState } from './models.ts'
import type { Element } from './solver.ts'

/** From the drawing to what the solver takes: the parts, the boards and the named supplies are put on a bench, one by one. */

/** GPIO that acts on something the simulation knows. */
export interface GpioPin {
  readonly component: Id
  readonly pin: string
  readonly name: string
  readonly net: number
  readonly state: PinState
  /** What the program would read. Null for an output, or when a part without a model decides. 'floating' when nothing does. */
  readonly reads: '0' | '1' | 'between' | 'floating' | null
}

export const WIRE = 0.01 // resistance of an ideal supply, in ohms
const CONTACT = 0.05
const BATTERY = 0.1
const ZENER = 2

/** An element, the pin at each of its ends, and what it stands for. */
export interface Placed {
  readonly el: Element
  readonly pins: readonly (string | null)[]
  readonly source?: string
  /** The part this source stands for, when none of its pins is at an end. */
  readonly giver?: Id
}

/** What prevents the calculation, in words for the user, and the parts it is about. */
export class Refusal extends Error {
  readonly parts: readonly Id[]
  constructor(problem: string, ...parts: Id[]) {
    super(problem)
    this.parts = parts
  }
}

export class Bench {
  readonly placed: Placed[] = []
  readonly x: Circuit
  /** Ohms added in a row with a LED, or with one color of it. Key: pinKey(component id, 'A', 'R', 'G' or 'B'). */
  private readonly series: ReadonlyMap<string, number>
  private readonly nodes = new Map<number, number>()
  size = 0

  constructor(x: Circuit, series: ReadonlyMap<string, number> = new Map()) {
    this.x = x
    this.series = series
  }

  inner(): number { return this.size++ }
  ofNet(net: Net): number {
    let node = this.nodes.get(net.index)
    if (node === undefined) this.nodes.set(net.index, (node = this.size++))
    return node
  }
  known(net: number): number | undefined { return this.nodes.get(net) }
  get nets(): Iterable<[number, number]> { return this.nodes }
  pin(id: Id, pin: string): number { return this.ofNet(this.x.net(id, pin)) }

  resistor(c: Component, a: string, b: string, ohms: number): void {
    this.placed.push({ el: { t: 'R', a: this.pin(c.id, a), b: this.pin(c.id, b), ohms: Math.max(ohms, 1e-3) }, pins: [pinKey(c.id, a), pinKey(c.id, b)] })
  }
  source(plus: number, minus: number, volts: number, ohms: number, source: string, pins: readonly (string | null)[] = [null, null], giver?: Id): void {
    if (plus !== minus) this.placed.push({ el: { t: 'V', plus, minus, volts, ohms }, pins, source, giver })
  }
  diode(c: Component, a: string, k: string, { is, n, rs }: DiodeModel): void {
    const middle = this.inner(), ohms = rs + (this.series.get(pinKey(c.id, a)) ?? this.series.get(pinKey(c.id, k)) ?? 0)
    this.placed.push({ el: { t: 'R', a: this.pin(c.id, a), b: middle, ohms }, pins: [pinKey(c.id, a), null] })
    this.placed.push({ el: { t: 'D', a: middle, k: this.pin(c.id, k), is, n }, pins: [null, pinKey(c.id, k)] })
  }
  /** The other way of a Zener diode: a diode and a source, in a row, that make its voltage at 5 mA. */
  zener(c: Component, volts: number): void {
    const middle = this.inner()
    this.placed.push({ el: { t: 'D', a: this.pin(c.id, 'K'), k: middle, ...BODY_DIODE }, pins: [pinKey(c.id, 'K'), null] })
    this.placed.push({ el: { t: 'V', plus: middle, minus: this.pin(c.id, 'A'), volts: volts - 0.58, ohms: ZENER }, pins: [null, pinKey(c.id, 'A')] })
  }
}

function quantity(c: Component, example: string): number {
  const value = parseQuantity(c.value)
  if (value === null) throw new Refusal(`${c.ref} n’a pas de valeur. Écris par exemple ${example}.`, c.id)
  return value
}

/** Adds a part to the bench. Returns false when it has no model. */
export function place(b: Bench, c: Component, pressed: ReadonlySet<Id>): boolean {
  switch (c.kind) {
    case 'resistor': b.resistor(c, '1', '2', quantity(c, '220')); return true
    case 'potentiometer': {
      const ohms = quantity(c, '10k')
      b.resistor(c, '1', 'W', ohms * wiper(c))
      b.resistor(c, 'W', '2', ohms * (1 - wiper(c)))
      return true
    }
    case 'led': b.diode(c, 'A', 'K', ledModel(c.value)); return true
    case 'led_rgb_ca': for (const p of ['R', 'G', 'B'] as const) b.diode(c, 'COM', p, RGB_MODELS[p]); return true
    case 'led_rgb_cc': for (const p of ['R', 'G', 'B'] as const) b.diode(c, p, 'COM', RGB_MODELS[p]); return true
    case 'diode': {
      const volts = zenerVolts(c.value)
      if (volts === 'unknown') throw new Refusal(`La tension de la diode Zener ${c.ref} est inconnue. Ajoute-la à sa valeur, par exemple ${c.value} 5V1.`, c.id)
      b.diode(c, 'A', 'K', diodeModel(c.value))
      if (volts) b.zener(c, volts)
      return true
    }
    case 'npn':
      b.placed.push({ el: { t: 'Q', c: b.pin(c.id, 'C'), b: b.pin(c.id, 'B'), e: b.pin(c.id, 'E'), ...NPN }, pins: [pinKey(c.id, 'C'), pinKey(c.id, 'B'), pinKey(c.id, 'E')] })
      return true
    case 'nmos':
      b.placed.push({ el: { t: 'M', d: b.pin(c.id, 'D'), g: b.pin(c.id, 'G'), s: b.pin(c.id, 'S'), ...mosfetModel(c.value) }, pins: [pinKey(c.id, 'D'), pinKey(c.id, 'G'), pinKey(c.id, 'S')] })
      b.placed.push({ el: { t: 'D', a: b.pin(c.id, 'S'), k: b.pin(c.id, 'D'), ...BODY_DIODE }, pins: [pinKey(c.id, 'S'), pinKey(c.id, 'D')] })
      return true
    case 'switch': case 'button':
      if (c.kind === 'button' ? pressed.has(c.id) : isClosed(c)) b.resistor(c, '1', '2', CONTACT)
      return true
    case 'battery':
      b.source(b.pin(c.id, '+'), b.pin(c.id, '-'), quantity(c, '9'), BATTERY, c.ref, [pinKey(c.id, '+'), pinKey(c.id, '-')])
      return true
    default:
      // In steady state, no current flows through a capacitor. A connector is only a way out of the sheet.
      return c.kind === 'capacitor' || c.kind.startsWith('conn:')
  }
}

/** Supplies and GPIO of a Raspberry Pi or an Arduino, seen from its own ground: without a shared ground nothing flows. */
export function placeBoard(b: Bench, c: Component): Omit<GpioPin, 'reads'>[] {
  const { x } = b
  const def = x.def(c.id)
  const model = GPIO[c.kind]!
  const ground = b.pin(c.id, def.pins.find((p) => p.type === 'ground')!.id)
  const done = new Set<number>()
  const gpios: Omit<GpioPin, 'reads'>[] = []
  for (const p of def.pins) {
    if (!x.connected(c.id, p)) continue
    const net = x.net(c.id, p.id)
    if (p.type === 'power_out') {
      if (!done.has(net.index)) b.source(b.ofNet(net), ground, voltsOf(p.name) ?? model.volts, WIRE, `${p.name} de ${x.name(c.id)}`, [pinKey(c.id, p.id), null])
      done.add(net.index)
      continue
    }
    if (p.type !== 'bidi' || p.maxVolts === undefined) continue
    const pullUp = model.fixed[p.id]
    if (pullUp) b.source(b.ofNet(net), ground, model.volts, pullUp, p.name)
    // Two pins on the same track are one GPIO. The last one carries its usual name: A4 rather than SDA.
    const id = tiedPins(def).find((t) => t.includes(p.id))?.at(-1) ?? p.id
    if (gpios.some((g) => g.pin === id) || !net.pins.some((q) => MODELLED.has(x.doc.components[q.component]!.kind))) continue
    const state = pinState(c, id)
    gpios.push({ component: c.id, pin: id, name: def.pins.find((q) => q.id === id)!.name, net: net.index, state })
    const key = pinKey(c.id, id)
    if (state === 'high' || state === 'low') b.source(b.ofNet(net), ground, state === 'high' ? model.volts : 0, model.out, key, [key, null])
    else if (state !== 'input') b.source(b.ofNet(net), ground, state === 'pullup' ? model.volts : 0, model.pull, key, [key, null])
  }
  return gpios
}

export interface Warning {
  readonly component: Id
  readonly text: string
  /** What suffers. With the two below, it tells whether two warnings are the same with other figures: see warningId. */
  readonly cause: 'supply' | 'ground' | 'light' | 'heat' | 'load' | 'part' | 'volts'
  /** The pin, or the color of the LED. */
  readonly pin?: string
  /** What it should be joined to: the name of a net, or the part that has the other ground. */
  readonly other?: string
}
/** One simulation never gives the same one twice. */
export const warningId = ({ component, cause, pin = '', other = '' }: Warning): string => [component, cause, pin, other].join('/')
export const sameWarning = (a: Warning, b: Warning): boolean => warningId(a) === warningId(b)

/**
 * Supplies known by their name only: symbols, labels, and the supply pins of boards without a model, like an ESP32.
 * Returns the ones that lead to nothing.
 */
export function placeNames(b: Bench): Warning[] {
  const { x } = b
  const missing: Warning[] = []
  const touched = (net: Net) => net.pins.some((p) => MODELLED.has(x.doc.components[p.component]!.kind))
  const batteries = x.parts.filter((c) => c.kind === 'battery' && x.inUse(c.id)).map((c) => parseQuantity(c.value))
  const grounds = x.nets.nets.filter((n) => x.rails.get(n.index)?.volts === 0)
  const ground = grounds.find((n) => n.names.some(isGroundName)) ?? grounds.find((n) => n.pins.some((p) => p.pin.type === 'ground'))
  for (const net of x.nets.nets) {
    if (!touched(net)) continue
    const giver = net.named ? absentGiver(x, net) : null
    const elsewhere = giver !== null && x.doc.ignoredIssues.includes(noSourceId(giver)) // the user knows better
    if (giver && !elsewhere) {
      missing.push({ component: giver.c.id, cause: 'supply', other: net.name, text: `${giver.pin.name} de ${x.name(giver.c.id)} n’est pas relié à ${net.name} : le courant ne passe pas.` })
      continue
    }
    if (x.rails.get(net.index)?.volts === 0) {
      if (giver) b.source(b.ofNet(net), b.pin(giver.c.id, giver.pin.id), 0, WIRE, net.name)
      continue
    }
    const kindOf = (id: Id) => x.doc.components[id]!.kind
    if (net.pins.some((p) => kindOf(p.component) === 'battery' || (p.pin.type === 'power_out' && GPIO[kindOf(p.component)]))) continue // already placed
    const volts = net.names.map(voltsOf).find((v) => v !== null)
    if (volts === undefined || volts === null) {
      const outs = net.pins.filter((p) => !x.def(p.component).netName && (p.pin.type === 'power_out' || (p.pin.type === 'power_in' && isBoard(x.def(p.component)))))
      const out = outs.find((p) => voltsOf(p.pin.name) !== null) ?? outs.find((p) => p.pin.type === 'power_out')
      if (out) {
        const given = voltsOf(out.pin.name)
        const returns = x.def(out.component).pins.filter((p) => p.type === 'ground')
        const back = returns.find((p) => x.connected(out.component, p)) ?? returns[0]
        if (given !== null && back) b.source(b.ofNet(net), b.pin(out.component, back.id), given, WIRE, `${out.pin.name} de ${x.name(out.component)}`, undefined, out.component)
        else missing.push({ component: out.component, cause: 'supply', pin: out.pin.id, text: `La tension de ${out.pin.name} (${x.name(out.component)}) est inconnue : elle n’est pas simulée. Nomme ce fil, par exemple 5V.` })
        continue
      }
      const symbol = net.pins.some((p) => x.def(p.component).netName)
      if ((symbol || net.names.some(isSupplyName)) && !net.pins.some((p) => feeds(x, p, false))) throw new Refusal(`La tension de ${net.name} est inconnue. Donne-lui un nom comme 5V ou 3V3.`)
      continue
    }
    if (!elsewhere && batteries.some((v) => v !== null && Math.abs(v - volts) < 0.05 * Math.abs(volts))) continue // it comes from the battery, if it is wired
    if (!ground) throw new Refusal('Il manque une masse. Ajoute le symbole GND là où le courant doit revenir.')
    b.source(b.ofNet(net), b.ofNet(ground), volts, WIRE, net.name)
  }
  return missing
}
