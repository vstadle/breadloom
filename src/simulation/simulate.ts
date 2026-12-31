import { absentGiver, apartGrounds, apartId, Circuit, feeds, isBoard, noSourceId, peak, sends, voltsOf } from '../checks/issues.ts'
import { isGroundName, isSupplyName } from '../catalog/module.ts'
import { pinKey, tiedPins, UnionFind, type Net } from '../core/nets.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { formatAmps, formatQuantity, parseQuantity } from '../core/units.ts'
import { BODY_DIODE, diodeModel, GPIO, isClosed, ledModel, limitOf, MARGIN, mosfetModel, NPN, pinState, RGB_MODELS, wiper, zenerVolts, type DiodeModel, type PinState } from './models.ts'
import { currentsOf, solve, type Element } from './solver.ts'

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

export interface Simulation {
  /** Why there is nothing to show. No value is given then, rather than a wrong one. */
  readonly problem: string | null
  /** Voltage of the nets of the schematic. A net that nothing holds at a voltage is absent. */
  readonly volts: ReadonlyMap<number, number>
  /** Current that enters a part by each of its pins, in amperes. Key: pinKey(component id, pin id). */
  readonly amps: ReadonlyMap<string, number>
  /** Brightness of the LEDs from 0 to 1, by color for the RGB ones. */
  readonly lights: ReadonlyMap<Id, Readonly<Record<string, number>>>
  readonly gpios: readonly GpioPin[]
  /** What would suffer in the real circuit. */
  readonly warnings: readonly Warning[]
  /** Parts in use that have no electrical model. */
  readonly skipped: readonly Id[]
}

const WIRE = 0.01 // resistance of an ideal supply, in ohms
const CONTACT = 0.05
const BATTERY = 0.1
const ZENER = 2
/** No circuit of this kind draws that much: something is shorted. */
const SHORT = 5
const LED_FULL = 0.015
const LED_MAX = 0.025

export const MODELLED: ReadonlySet<string> = new Set(['resistor', 'potentiometer', 'led', 'led_rgb_ca', 'led_rgb_cc', 'diode', 'npn', 'nmos', 'switch', 'button', 'battery'])

/** An element, the pin at each of its ends, and what it stands for. */
interface Placed {
  readonly el: Element
  readonly pins: readonly (string | null)[]
  readonly source?: string
}

/** What prevents the calculation, in words for the user. */
class Refusal extends Error {}

class Bench {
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
  source(plus: number, minus: number, volts: number, ohms: number, source: string, pins: readonly (string | null)[] = [null, null]): void {
    if (plus !== minus) this.placed.push({ el: { t: 'V', plus, minus, volts, ohms }, pins, source })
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
  if (value === null) throw new Refusal(`${c.ref} n’a pas de valeur. Écris par exemple ${example}.`)
  return value
}

/** Adds a part to the bench. Returns false when it has no model. */
function place(b: Bench, c: Component, pressed: ReadonlySet<Id>): boolean {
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
      if (volts === 'unknown') throw new Refusal(`La tension de la diode Zener ${c.ref} est inconnue. Ajoute-la à sa valeur, par exemple ${c.value} 5V1.`)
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
function placeBoard(b: Bench, c: Component): Omit<GpioPin, 'reads'>[] {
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
  /** What suffers. With the pin, or the color of the LED, it tells whether two warnings are the same with other figures. */
  readonly cause: 'supply' | 'ground' | 'light' | 'heat' | 'load' | 'part' | 'volts'
  readonly pin?: string
}
export const sameWarning = (a: Warning, b: Warning): boolean => a.component === b.component && a.cause === b.cause && a.pin === b.pin

/**
 * Supplies known by their name only: symbols, labels, and the supply pins of boards without a model, like an ESP32.
 * Returns the ones that lead to nothing.
 */
function placeNames(b: Bench): Warning[] {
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
      missing.push({ component: giver.c.id, cause: 'supply', text: `${giver.pin.name} de ${x.name(giver.c.id)} n’est pas relié à ${net.name} : le courant ne passe pas.` })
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
        if (given !== null && back) b.source(b.ofNet(net), b.pin(out.component, back.id), given, WIRE, `${out.pin.name} de ${x.name(out.component)}`)
        else missing.push({ component: out.component, cause: 'supply', text: `La tension de ${out.pin.name} (${x.name(out.component)}) est inconnue : elle n’est pas simulée. Nomme ce fil, par exemple 5V.` })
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

/** Nodes at 0 V: the named grounds, otherwise the ground of a board or the − of a battery in each separate circuit. */
function references(b: Bench): { ground: Set<number>; held: (node: number) => boolean; apart: (a: number, b: number) => boolean } {
  const { x } = b
  const uf = new UnionFind()
  const root = (node: number) => uf.find(String(node))
  for (const { el } of b.placed) {
    if (el.t === 'R') uf.union(String(el.a), String(el.b))
    else if (el.t === 'V') uf.union(String(el.plus), String(el.minus))
    else if (el.t === 'D') uf.union(String(el.a), String(el.k))
    else if (el.t === 'Q') { uf.union(String(el.c), String(el.e)); uf.union(String(el.b), String(el.e)) }
    else uf.union(String(el.d), String(el.s)) // no current enters a gate: it holds nothing
  }
  const ground = new Set<number>()
  const served = new Set<string>(), common = new Set<string>()
  const candidates = [
    ...x.nets.nets.filter((n) => n.names.some(isGroundName)).map((n) => b.known(n.index)),
    null, // from here on, one per circuit
    ...x.nets.nets.filter((n) => n.pins.some((p) => p.pin.type === 'ground')).map((n) => b.known(n.index)),
    ...x.parts.filter((c) => c.kind === 'battery').map((c) => b.known(x.net(c.id, '-').index)),
  ]
  let named = true
  for (const node of candidates) {
    if (node === null) named = false
    else if (node !== undefined && (named || !served.has(root(node)))) {
      ground.add(node)
      served.add(root(node))
      if (named) common.add(root(node))
    }
  }
  const held = (node: number) => served.has(root(node))
  /** True when nothing joins the grounds of two circuits: the voltage between them could be anything. */
  const apart = (a: number, c: number) => held(a) && held(c) && root(a) !== root(c) && !(common.has(root(a)) && common.has(root(c)))
  return { ground, held, apart }
}

const NOTHING = { volts: new Map(), amps: new Map(), lights: new Map(), gpios: [], warnings: [], skipped: [] } as const

/** With the circuit `x` of the same drawing under other settings, the nets needn't be found again: see explain.ts. Not kept. */
export function run(doc: SchematicDoc, pressed: ReadonlySet<Id>, x = new Circuit(doc)): Simulation {
  const used = x.parts.filter((c) => x.inUse(c.id)).map((c) => doc.components[c.id]!)
  const skipped: Id[] = []
  let gpios: Omit<GpioPin, 'reads'>[] = []
  const refuse = (problem: string): Simulation => ({ ...NOTHING, problem, skipped, gpios: gpios.map((g) => ({ ...g, reads: null })) })

  const warnings: Warning[] = []
  const b = new Bench(x)
  try {
    for (const c of used) if (GPIO[c.kind]) gpios.push(...placeBoard(b, c))
    const shorted = [...x.shorted.values()][0]
    if (shorted) throw new Refusal(`Court-circuit entre ${shorted[0].name} et ${shorted[1].name}. Corrige-le d’abord : l’alerte montre où.`)
    for (const c of used) if (!GPIO[c.kind] && !place(b, c, pressed)) skipped.push(c.id)
    warnings.push(...placeNames(b))
    for (const pair of apartGrounds(x)) {
      const { a, b: other } = pair
      if (doc.ignoredIssues.includes(apartId(pair))) b.source(b.pin(a.component, a.pin), b.pin(other.component, other.pin), 0, WIRE, 'GND') // joined elsewhere
      else warnings.push({ component: other.component, cause: 'ground', text: `Les masses de ${x.name(a.component)} et ${x.name(other.component)} ne sont pas reliées : l’un ne peut rien commander à l’autre. Relie-les.` })
    }
    const looped = used.find((c) => c.kind === 'battery' && x.net(c.id, '+') === x.net(c.id, '-'))
    if (looped) throw new Refusal(`Les deux bornes de ${looped.ref} sont reliées entre elles. Corrige-le d’abord.`)
    if (!used.some((c) => MODELLED.has(c.kind) && c.kind !== 'battery')) throw new Refusal('Il n’y a encore rien à simuler. Relie par exemple une LED, une résistance et une alimentation.')
    // A supply that is there but not wired is reported with the results: more useful than "no supply".
    if (!b.placed.some((p) => p.source !== undefined) && !gpios.length && !warnings.length) throw new Refusal('Il manque une alimentation : une pile, un symbole comme 5V, ou une carte.')
  } catch (e) {
    if (e instanceof Refusal) return refuse(e.message)
    throw e
  }

  const { ground, held, apart } = references(b)
  // A gate commanded from a circuit with another ground commands nothing.
  const placed = b.placed.map((p): Placed => (p.el.t === 'M' && apart(p.el.g, p.el.s) ? { ...p, el: { ...p.el, g: p.el.s } } : p))
  const elements = placed.map((p) => p.el)
  const v = solve(b.size, ground, elements)
  // The same with a stronger leak: a voltage that follows the leak is held by nothing, like behind an open transistor.
  const leaky = v && solve(b.size, ground, elements, 1e-9)
  if (!v || !leaky) return refuse('Le calcul n’a pas abouti pour ce circuit. Aucune valeur n’est affichée.')

  const amps = new Map<string, number>()
  for (const { el, pins, source } of placed) {
    const currents = currentsOf(el, v)
    if (source !== undefined && Math.abs(currents[0]!) > SHORT) return refuse(`Court-circuit : ${pins[0] ? x.name(pins[0].slice(0, pins[0].indexOf('/'))) : source} devrait fournir ${formatAmps(currents[0]!)}. Vérifie ce qui relie le + à la masse : un bouton ou un interrupteur fermé, un potentiomètre à fond, une diode.`)
    pins.forEach((p, i) => { if (p) amps.set(p, (amps.get(p) ?? 0) + currents[i]!) })
  }
  const volts = new Map<number, number>()
  for (const [net, node] of b.nets) if (held(node) && Math.abs(v[node]! - leaky[node]!) < 0.02 + 0.01 * Math.abs(v[node]!)) volts.set(net, v[node]!)

  const lights = new Map<Id, Record<string, number>>()
  const current = (id: Id, pin: string) => amps.get(pinKey(id, pin)) ?? 0
  for (const c of used) {
    const colors = c.kind === 'led' ? ['A'] : c.kind.startsWith('led_rgb') ? ['R', 'G', 'B'] : []
    if (colors.length) {
      const through = colors.map((p) => (c.kind === 'led_rgb_ca' ? -1 : 1) * current(c.id, p))
      // The eye sees half the current as much more than half the light.
      lights.set(c.id, Object.fromEntries(colors.map((p, i) => [p, through[i]! < 5e-5 ? 0 : Math.min(1, Math.sqrt(through[i]! / LED_FULL))])))
      colors.forEach((p, i) => {
        if (through[i]! > LED_MAX) warnings.push({ component: c.id, cause: 'light', pin: p, text: `${c.ref} reçoit ${formatAmps(through[i]!)}${colors.length > 1 ? ` sur ${p}` : ''}, pour 20 mA conseillés. Augmente la résistance.` })
      })
    }
    if (c.kind === 'resistor') {
      const watts = current(c.id, '1') ** 2 * (parseQuantity(c.value) ?? 0)
      if (watts > 0.25) warnings.push({ component: c.id, cause: 'heat', text: `${c.ref} chauffe : ${formatQuantity(watts, 'W')}, pour 0,25 W dans un modèle courant.` })
    }
    if (c.kind === 'diode' || c.kind === 'npn' || c.kind === 'nmos') {
      const limit = limitOf(c.kind, c.value), [i, watts] = strainOf(x, c, volts, current)
      const over = i > limit.amps ? `laisse passer ${formatAmps(i)}, pour ${formatAmps(limit.amps)} au maximum` : watts > limit.watts ? `chauffe : ${formatQuantity(watts, 'W')}, pour ${formatQuantity(limit.watts, 'W')} sans radiateur` : null
      if (over) warnings.push({ component: c.id, cause: 'part', text: `${c.ref} ${over}. Réduis le courant, ou prends un modèle plus fort.` })
    }
    // What a pin gets, measured from the ground of its own part.
    const zero = x.def(c.id).pins.find((p) => p.type === 'ground')
    for (const p of zero ? x.def(c.id).pins : []) {
      const node = b.known(x.net(c.id, p.id).index), low = b.known(x.net(c.id, zero!.id).index), at = volts.get(x.net(c.id, p.id).index), range = peak(x, c.id, p)
      if (at === undefined || !range || (node !== undefined && low !== undefined && apart(node, low))) continue
      const got = at - (low === undefined ? 0 : v[low]!)
      if (got <= range.high && got >= -MARGIN) continue
      warnings.push({ component: c.id, cause: 'volts', pin: p.id, text: `${p.name} de ${x.name(c.id)} reçoit ${formatQuantity(got, 'V').replace('-', '−')} : ${got < 0 ? 'pas de tension négative ici' : `c’est ${formatQuantity(range.max, 'V')} au maximum`}.` })
    }
  }
  const read = (g: Omit<GpioPin, 'reads'>): GpioPin => {
    if (g.state === 'high' || g.state === 'low') return { ...g, reads: null }
    const board = doc.components[g.component]!
    if (x.nets.nets[g.net]!.pins.some((p) => skipped.includes(p.component) && sends(x, p))) return { ...g, reads: null }
    const low = x.net(board.id, x.def(board.id).pins.find((p) => p.type === 'ground')!.id).index
    const at = volts.get(g.net), zero = volts.get(low)
    if (at === undefined || zero === undefined || apart(b.known(g.net)!, b.known(low)!)) return { ...g, reads: 'floating' }
    const share = (at - zero) / GPIO[board.kind]!.volts
    return { ...g, reads: share >= 0.7 ? '1' : share <= 0.3 ? '0' : 'between' }
  }
  for (const g of gpios) {
    const { max } = GPIO[doc.components[g.component]!.kind]!
    const i = current(g.component, g.pin)
    if (Math.abs(i) > max) warnings.push({ component: g.component, cause: 'load', pin: g.pin, text: `${g.name} ${i < 0 ? 'fournit' : 'absorbe'} ${formatAmps(i)}, pour ${formatAmps(max)} au maximum. Augmente la résistance, ou passe par un transistor.` })
  }
  gpios = gpios.map(read)
  return { problem: null, volts, amps, lights, gpios: gpios as GpioPin[], warnings, skipped }
}

/** Main current of a diode or a transistor, and the power it turns into heat. */
function strainOf(x: Circuit, c: Component, volts: ReadonlyMap<number, number>, current: (id: Id, pin: string) => number): [amps: number, watts: number] {
  const ends = x.def(c.id).pins.map((p) => ({ amps: current(c.id, p.id), volts: volts.get(x.net(c.id, p.id).index) ?? 0 }))
  return [Math.max(...ends.map((e) => Math.abs(e.amps))), ends.reduce((sum, e) => sum + e.amps * e.volts, 0)]
}

/** A piece of a circuit, on its own between nets held at a voltage. The alerts are computed from it: see checks/computed.ts. */
export interface Piece {
  /** With the settings to try. */
  readonly parts: readonly Component[]
  readonly pressed: ReadonlySet<Id>
  readonly held: readonly { readonly net: number; readonly volts: number; readonly ohms?: number }[]
  /** What some pins take, in ohms to the ground. */
  readonly loads?: ReadonlyMap<number, number>
  readonly series?: ReadonlyMap<string, number>
}
export interface PieceResult {
  readonly volts: (net: number) => number
  readonly amps: (component: Id, pin: string) => number
}

/** Null when a value is missing, or when nothing was found: no alert then, rather than a wrong one. */
export function solvePiece(x: Circuit, { parts, pressed, held, loads, series }: Piece): PieceResult | null {
  const b = new Bench(x, series), ground = b.inner()
  try {
    for (const c of parts) place(b, c, pressed)
  } catch (e) {
    if (e instanceof Refusal) return null
    throw e
  }
  for (const h of held) b.source(b.ofNet(x.nets.nets[h.net]!), ground, h.volts, h.ohms ?? WIRE, '')
  for (const [net, ohms] of loads ?? []) b.placed.push({ el: { t: 'R', a: b.ofNet(x.nets.nets[net]!), b: ground, ohms }, pins: [null, null] })
  const v = solve(b.size, new Set([ground]), b.placed.map((p) => p.el))
  if (!v) return null
  const amps = new Map<string, number>()
  for (const { el, pins } of b.placed) {
    const currents = currentsOf(el, v)
    pins.forEach((p, i) => { if (p) amps.set(p, (amps.get(p) ?? 0) + currents[i]!) })
  }
  return { volts: (net) => v[b.known(net) ?? ground]!, amps: (component, pin) => amps.get(pinKey(component, pin)) ?? 0 }
}

const cache = new WeakMap<SchematicDoc, { pressed: ReadonlySet<Id>; result: Simulation }>()

/** Voltages and currents once everything is settled, with the given push buttons held down. */
export function simulate(doc: SchematicDoc, pressed: ReadonlySet<Id> = new Set()): Simulation {
  const known = cache.get(doc)
  if (known?.pressed === pressed) return known.result
  const result = run(doc, pressed)
  cache.set(doc, { pressed, result })
  return result
}
