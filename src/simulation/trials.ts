import { Circuit } from '../checks/circuit.ts'
import { pinKey, UnionFind } from '../core/nets.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import type { GpioPin } from './bench.ts'
import { isClosed } from './models.ts'
import { run, type Simulation } from './simulate.ts'

/**
 * The search among the settings: what can be changed around a LED, in which order, and how many circuits may be tried. What
 * is looked for, and what is made of the answers, is in explain.ts and diagnose.ts.
 */

/** One setting to change in the simulation. */
export type Action =
  | { readonly type: 'gpio'; readonly component: Id; readonly pin: string; readonly state: 'high' | 'low' }
  /** Holds a push button down, or closes a switch. */
  | { readonly type: 'close'; readonly component: Id }

/** A LED, or one color of a RGB one: 'A', 'R', 'G' or 'B', as in Simulation.lights. */
export interface Channel {
  readonly component: Id
  readonly color: string
}

/** The circuit with some settings changed. Only the settings: the drawing is the same. */
export function withActions(doc: SchematicDoc, pressed: ReadonlySet<Id>, actions: readonly Action[]): { doc: SchematicDoc; pressed: ReadonlySet<Id> } {
  const components = { ...doc.components }, held = new Set(pressed)
  const set = (c: Component, name: string, value: string | boolean) => { components[c.id] = { ...c, props: { ...c.props, [name]: value } } }
  for (const a of actions) {
    const c = components[a.component]
    if (!c) continue
    if (a.type === 'gpio') set(c, `pin:${a.pin}`, a.state)
    else if (c.kind === 'button') held.add(c.id)
    else set(c, 'closed', true)
  }
  return { doc: { ...doc, components }, pressed: held }
}

export const keyOf = (c: Channel): string => pinKey(c.component, c.color)
export const isLit = (sim: Simulation, { component, color }: Channel): boolean => (sim.lights.get(component)?.[color] ?? 0) > 0
/** Pins where the current enters and leaves. */
export const ledEnds = (c: Component, color: string): readonly [string, string] => (c.kind === 'led' ? ['A', 'K'] : c.kind === 'led_rgb_ca' ? ['COM', color] : [color, 'COM'])

/**
 * Pins of a part between which something can act: through it, or from the gate of a transistor. The colors of a LED are apart.
 * A battery counts too: behind an open switch, nothing holds either of its ends.
 */
export const PATHS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  resistor: [['1', '2']], potentiometer: [['1', 'W', '2']], led: [['A', 'K']], diode: [['A', 'K']], npn: [['C', 'B', 'E']], nmos: [['D', 'G', 'S']],
  switch: [['1', '2']], button: [['1', '2']], battery: [['+', '-']], led_rgb_ca: [['COM', 'R'], ['COM', 'G'], ['COM', 'B']], led_rgb_cc: [['COM', 'R'], ['COM', 'G'], ['COM', 'B']],
}

/** What is tried: settings, and sometimes a change of the drawing. */
interface Trial {
  readonly actions: readonly Action[]
  readonly edit?: (doc: SchematicDoc) => SchematicDoc
  /** Not to be mixed with the trials of other islands: a RGB LED belongs to one for each color. */
  readonly alone?: boolean
}
export interface Outcome {
  readonly sim: Simulation
  readonly x: Circuit
}
/** A search that asks for its trials one by one. It gets null once too many were made, and ends there. */
export type Study<T> = Generator<Trial, T, Outcome | null>

/** Simulations for one explanation: a quarter of a second at most, and the larger the circuit, the longer each one. */
const budgetFor = (parts: number): number => Math.min(160, Math.round(8000 / parts))

/** Part of the circuit where a setting can act, bounded by the supplies: nothing done in one island changes the others. */
export interface Island {
  readonly channels: readonly Channel[]
  readonly parts: readonly Component[]
  readonly gpios: readonly GpioPin[]
  /** Settings that can be changed. */
  readonly options: readonly Action[]
  /** The same, the closest to a LED first. */
  readonly near: (channel: Channel) => readonly Action[]
}

export class Lab {
  readonly doc: SchematicDoc
  readonly pressed: ReadonlySet<Id>
  readonly now: Outcome
  private left: number

  constructor(doc: SchematicDoc, pressed: ReadonlySet<Id>, sim: Simulation) {
    this.doc = doc
    this.pressed = pressed
    this.now = { sim, x: new Circuit(doc) }
    this.left = budgetFor(this.now.x.parts.length)
  }

  private make(trials: readonly Trial[]): Outcome {
    this.left--
    const edits = trials.flatMap((t) => t.edit ?? [])
    const drawn = edits.reduce((d, edit) => edit(d), this.doc)
    const set = withActions(drawn, this.pressed, trials.flatMap((t) => t.actions))
    const x = edits.length ? new Circuit(set.doc) : this.now.x
    return { sim: run(set.doc, set.pressed, x), x }
  }

  /** Leads the searches of all the islands together: each simulation holds one trial of every search. */
  lead(studies: readonly Study<void>[]): void {
    let running = studies.map((study) => ({ study, step: study.next() })).filter(({ step }) => !step.done)
    while (running.length) {
      const trials = running.map(({ step }) => step.value as Trial)
      let seen: (Outcome | null)[]
      if (this.left <= 0) seen = trials.map(() => null)
      else {
        const mixed = trials.filter((t) => !t.alone)
        const all = mixed.length ? this.make(mixed) : null
        // A short circuit in one island says nothing of the others.
        const apart = (t: Trial) => t.alone || (mixed.length > 1 && all?.sim.problem)
        seen = trials.map((t) => (!apart(t) ? all : this.left > 0 ? this.make([t]) : null))
      }
      running = running.map(({ study }, i) => ({ study, step: study.next(seen[i]!) })).filter(({ step }) => !step.done)
    }
  }
}

/** Supplies that hold their voltage, whatever is done around them. */
function boundsOf({ sim, x }: Outcome, open: readonly Component[]): (net: number) => boolean {
  const held = new Set<number>()
  for (const [net, { volts }] of x.rails) {
    const real = sim.volts.get(net)
    if (volts !== null && real !== undefined && Math.abs(real - volts) < 0.1 + 0.05 * Math.abs(volts)) held.add(net)
  }
  // An open contact between two of them, like a main switch, can still change one.
  for (const c of open) {
    const [a, b] = [x.net(c.id, '1').index, x.net(c.id, '2').index]
    if (a !== b && held.has(a) && held.has(b)) for (const n of [a, b]) held.delete(n)
  }
  return (net) => held.has(net)
}

export function islandsOf(lab: Lab): Island[] {
  const { doc, pressed, now } = lab
  const { sim, x } = now
  const parts = x.parts.filter((c) => PATHS[c.kind] && x.inUse(c.id)).map((c) => doc.components[c.id]!)
  const open = parts.filter((c) => (c.kind === 'button' ? !pressed.has(c.id) : c.kind === 'switch' && !isClosed(c)))
  const bound = boundsOf(now, open)
  const uf = new UnionFind()
  /** The nets that each part ties together, one list per path. */
  const paths = parts.flatMap((c) => PATHS[c.kind]!.map((pins) => ({ c, pins, nets: pins.map((p) => x.net(c.id, p).index).filter((n) => !bound(n)) })))
  for (const { nets } of paths) for (const n of nets) uf.union(String(nets[0]!), String(n))
  const found = new Map<string, { channels: Channel[]; parts: Set<Component>; gpios: GpioPin[]; nets: Set<number> }>()
  const at = (root: string) => {
    let island = found.get(root)
    if (!island) found.set(root, (island = { channels: [], parts: new Set(), gpios: [], nets: new Set() }))
    return island
  }
  for (const { c, pins, nets } of paths) {
    // Held by supplies on both sides: an island of its own, where nothing can be set.
    const island = at(nets.length ? uf.find(String(nets[0]!)) : `${c.id}/${pins.join()}`)
    island.parts.add(c)
    for (const n of nets) island.nets.add(n)
    if (sim.lights.has(c.id)) island.channels.push({ component: c.id, color: c.kind === 'led' ? 'A' : pins[1]! })
  }
  for (const g of sim.gpios) if (!bound(g.net)) at(uf.find(String(g.net))).gpios.push(g)

  return [...found.values()].filter((i) => i.channels.length).map((i) => {
    const contacts = open.filter((c) => i.parts.has(c) && x.net(c.id, '1') !== x.net(c.id, '2'))
    const options = [
      ...contacts.map((c) => ({ nets: [x.net(c.id, '1').index, x.net(c.id, '2').index], action: { type: 'close', component: c.id } as Action })),
      ...i.gpios.flatMap((g) => (['high', 'low'] as const).filter((s) => s !== g.state).map((state) => ({ nets: [g.net], action: { type: 'gpio', component: g.component, pin: g.pin, state } as Action }))),
    ]
    const inside = paths.filter(({ nets }) => nets.some((n) => i.nets.has(n)))
    /** The settings, the closest to this LED first, counting the parts in between. What feeds it seldom goes through another LED. */
    const near = ({ component, color }: Channel): Action[] => {
      const far = new Map(ledEnds(doc.components[component]!, color).map((p) => [x.net(component, p).index, 0]))
      for (let moved = true; moved;) {
        moved = false
        for (const { c, nets } of inside) {
          const d = Math.min(...nets.map((n) => far.get(n) ?? Infinity)) + (sim.lights.has(c.id) ? 4 : 1)
          for (const n of nets) if (d < (far.get(n) ?? Infinity)) { far.set(n, d); moved = true }
        }
      }
      return options.map(({ nets, action }) => ({ d: Math.min(...nets.map((n) => far.get(n) ?? Infinity)), action })).sort((a, b) => a.d - b.d).map((o) => o.action)
    }
    return { channels: i.channels, parts: [...i.parts], gpios: i.gpios, options: i.channels.length === 1 ? near(i.channels[0]!) : options.map((o) => o.action), near }
  })
}

const sameControl = (a: Action, b: Action): boolean => a.component === b.component && (a.type === 'close' || b.type === 'close' || a.pin === b.pin)

/** Sets of settings of a given size, the first options first. */
export function* sets(options: readonly Action[], size: number, from = 0): Generator<Action[]> {
  if (size === 0) yield []
  else for (let i = from; i < options.length; i++) {
    for (const rest of sets(options, size - 1, i + 1)) if (!rest.some((r) => sameControl(r, options[i]!))) yield [options[i]!, ...rest]
  }
}
type Pass = readonly [size: number, width: number]
export const SMALL = 12
/**
 * Sizes of the sets to try, and how many options enter them. A small island is searched to the end, the smallest sets first.
 * In a large one, each LED is looked at in turn with what is closest to it, before going further.
 */
export const roundsFor = (options: number): readonly (readonly Pass[])[] => (options <= SMALL ? [[[2, SMALL]], [[3, SMALL]]] : [[[2, 6], [3, 6]], [[2, 16]], [[3, 9]]])
