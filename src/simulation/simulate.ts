import { isGroundName } from '../catalog/module.ts'
import { apartGrounds, apartId, Circuit, peak, sends } from '../checks/circuit.ts'
import { pinKey, UnionFind } from '../core/nets.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { formatAmps, formatQuantity, parseQuantity } from '../core/units.ts'
import { basicOf } from '../parts/basics.ts'
import { Bench, place, placeBoard, placeNames, Refusal, WIRE, type GpioPin, type Placed, type Warning } from './bench.ts'
import { GPIO, limitOf, MARGIN, MODELLED } from './models.ts'
import { currentsOf, solve } from './solver.ts'

export interface Simulation {
  /** Why there is nothing to show. No value is given then, rather than a wrong one. */
  readonly problem: string | null
  /** The parts this problem is about. */
  readonly blamed: readonly Id[]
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

/** No circuit of this kind draws that much: something is shorted. */
const SHORT = 5
const LED_FULL = 0.015
const LED_MAX = 0.025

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

const NOTHING = { blamed: [], volts: new Map(), amps: new Map(), lights: new Map(), gpios: [], warnings: [], skipped: [] } as const

/** With the circuit `x` of the same drawing under other settings, the nets needn't be found again: see explain.ts. Not kept. */
export function run(doc: SchematicDoc, pressed: ReadonlySet<Id>, x = new Circuit(doc)): Simulation {
  const used = x.parts.filter((c) => x.inUse(c.id)).map((c) => doc.components[c.id]!)
  const skipped: Id[] = []
  let gpios: Omit<GpioPin, 'reads'>[] = []
  const refuse = (problem: string, blamed: readonly Id[] = []): Simulation => ({ ...NOTHING, problem, blamed, skipped, gpios: gpios.map((g) => ({ ...g, reads: null })) })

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
      else warnings.push({ component: other.component, cause: 'ground', other: a.component, text: `Les masses de ${x.name(a.component)} et ${x.name(other.component)} ne sont pas reliées : l’un ne peut rien commander à l’autre. Relie-les.` })
    }
    const looped = used.find((c) => c.kind === 'battery' && x.net(c.id, '+') === x.net(c.id, '-'))
    if (looped) throw new Refusal(`Les deux bornes de ${looped.ref} sont reliées entre elles. Corrige-le d’abord.`, looped.id)
    if (!used.some((c) => MODELLED.has(c.kind) && c.kind !== 'battery')) throw new Refusal('Il n’y a encore rien à simuler. Relie par exemple une LED, une résistance et une alimentation.')
    // A supply that is there but not wired is reported with the results: more useful than "no supply".
    if (!b.placed.some((p) => p.source !== undefined) && !gpios.length && !warnings.length) throw new Refusal('Il manque une alimentation : une pile, un symbole comme 5V, ou une carte.')
  } catch (e) {
    if (e instanceof Refusal) return refuse(e.message, e.parts)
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
  for (const { el, pins, source, giver } of placed) {
    const currents = currentsOf(el, v)
    if (source !== undefined && Math.abs(currents[0]!) > SHORT) {
      const owner = pins[0]?.slice(0, pins[0].indexOf('/')), blamed = owner ?? giver
      return refuse(`Court-circuit : ${owner ? x.name(owner) : source} devrait fournir ${formatAmps(currents[0]!)}. Vérifie ce qui relie le + à la masse : un bouton ou un interrupteur fermé, un potentiomètre à fond, une diode.`, blamed ? [blamed] : [])
    }
    pins.forEach((p, i) => { if (p) amps.set(p, (amps.get(p) ?? 0) + currents[i]!) })
  }
  const volts = new Map<number, number>()
  for (const [net, node] of b.nets) if (held(node) && Math.abs(v[node]! - leaky[node]!) < 0.02 + 0.01 * Math.abs(v[node]!)) volts.set(net, v[node]!)

  const lights = new Map<Id, Record<string, number>>()
  const current = (id: Id, pin: string) => amps.get(pinKey(id, pin)) ?? 0
  for (const c of used) {
    const light = basicOf(c.kind)?.light
    if (light) {
      const { colors, anodes } = light
      const through = colors.map((p) => (anodes.includes(p) ? 1 : -1) * current(c.id, p))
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
  return { problem: null, blamed: [], volts, amps, lights, gpios: gpios as GpioPin[], warnings, skipped }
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
