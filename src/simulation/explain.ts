import { pinsOf } from '../catalog/index.ts'
import { absentGiver, apartGrounds, Circuit, noSourceId } from '../checks/issues.ts'
import { same } from '../core/geometry.ts'
import { pinKey, UnionFind, type Net } from '../core/nets.ts'
import type { Component, Id, Point, Rot, SchematicDoc } from '../core/types.ts'
import { formatQuantity, formatVolts, parseQuantity } from '../core/units.ts'
import { isClosed, PIN_STATES, wiper } from './models.ts'
import { run, sameWarning, simulate, type GpioPin, type Simulation } from './simulate.ts'

/**
 * Why a LED is off, and what lights it. Found by trying: each setting is changed in a copy of the circuit, which is
 * simulated again. The advice then holds for any circuit, with a transistor or a button on the way, without a rule for each.
 * When no setting helps, the drawing itself is changed the same way: the LED reversed, a resistor made smaller…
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

export interface Advice extends Channel {
  /** Why it is off, in one sentence or two: "GPIO27 est sur Haut." */
  readonly reason: string
  /** Settings that light it, to change together. Empty when no setting does: the circuit itself must change. */
  readonly actions: readonly Action[]
}

/** A color that a GPIO switches, the other settings of its advice being applied. */
export interface Drive extends Channel {
  readonly on: 'high' | 'low'
}

export interface Explanation {
  /** One per channel that is off. */
  readonly dark: readonly Advice[]
  /** What each GPIO lights. Key: pinKey(component id, pin id). */
  readonly drives: ReadonlyMap<string, readonly Drive[]>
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

const keyOf = (c: Channel): string => pinKey(c.component, c.color)
const isLit = (sim: Simulation, { component, color }: Channel): boolean => (sim.lights.get(component)?.[color] ?? 0) > 0
/** Pins where the current enters and leaves. */
const endsOf = (c: Component, color: string): readonly [string, string] => (c.kind === 'led' ? ['A', 'K'] : c.kind === 'led_rgb_ca' ? ['COM', color] : [color, 'COM'])

/**
 * Pins of a part between which something can act: through it, or from the gate of a transistor. The colors of a LED are apart.
 * A battery counts too: behind an open switch, nothing holds either of its ends.
 */
const PATHS: Readonly<Record<string, readonly (readonly string[])[]>> = {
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
interface Outcome {
  readonly sim: Simulation
  readonly x: Circuit
}
/** A search that asks for its trials one by one. It gets null once too many were made, and ends there. */
type Study<T> = Generator<Trial, T, Outcome | null>

/** Simulations for one explanation: a quarter of a second at most, and the larger the circuit, the longer each one. */
const budgetFor = (parts: number): number => Math.min(160, Math.round(8000 / parts))

/** Part of the circuit where a setting can act, bounded by the supplies: nothing done in one island changes the others. */
interface Island {
  readonly channels: readonly Channel[]
  readonly parts: readonly Component[]
  readonly gpios: readonly GpioPin[]
  /** Settings that can be changed. */
  readonly options: readonly Action[]
  /** The same, the closest to a LED first. */
  readonly near: (channel: Channel) => readonly Action[]
}

class Lab {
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

function islandsOf(lab: Lab): Island[] {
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
      const far = new Map(endsOf(doc.components[component]!, color).map((p) => [x.net(component, p).index, 0]))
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
function* sets(options: readonly Action[], size: number, from = 0): Generator<Action[]> {
  if (size === 0) yield []
  else for (let i = from; i < options.length; i++) {
    for (const rest of sets(options, size - 1, i + 1)) if (!rest.some((r) => sameControl(r, options[i]!))) yield [options[i]!, ...rest]
  }
}
type Pass = readonly [size: number, width: number]
const SMALL = 12
/**
 * Sizes of the sets to try, and how many options enter them. A small island is searched to the end, the smallest sets first.
 * In a large one, each LED is looked at in turn with what is closest to it, before going further.
 */
const roundsFor = (options: number): readonly (readonly Pass[])[] => (options <= SMALL ? [[[2, SMALL]], [[3, SMALL]]] : [[[2, 6], [3, 6]], [[2, 16]], [[3, 9]]])

/** What a set of settings costs, when it lights a LED but overloads something. */
function priceOf(lab: Lab, island: Island, sim: Simulation): string | null {
  const { x } = lab.now
  for (const w of sim.warnings) {
    if (lab.now.sim.warnings.some((known) => sameWarning(known, w))) continue
    const c = lab.doc.components[w.component]!, mine = island.parts.some((p) => p.id === c.id)
    if (w.cause === 'light' && island.channels.some((l) => l.component === c.id && l.color === w.pin)) return `Mais ${c.ref} recevrait trop de courant : il lui faut une résistance plus forte.`
    if (w.cause === 'heat' && mine) return `Mais ${c.ref} chaufferait trop.`
    if (w.cause === 'part' && mine) return `Mais ${c.ref} serait trop chargé.`
    const g = w.cause === 'load' && island.gpios.find((p) => p.component === c.id && p.pin === w.pin)
    if (g) return `Mais ${g.name} serait trop chargé : il faut une résistance plus forte.`
    if (w.cause !== 'volts') continue
    const net = x.net(c.id, w.pin!)
    if (island.parts.some((p) => net.pins.some((q) => q.component === p.id))) return `Mais ${pinName(x, c.id, w.pin!)} de ${x.name(c.id)} recevrait une tension trop forte.`
  }
  return null
}

/** Why these settings keep the LED off, in words. Those in the same case share a sentence. */
function reasonOf(doc: SchematicDoc, sim: Simulation, actions: readonly Action[]): string {
  const boards = new Set(sim.gpios.map((g) => g.component)).size
  const cases = new Map<string, { names: string[]; one: string; many: string }>()
  for (const a of actions) {
    const c = doc.components[a.component]!
    let name = c.ref
    let [one, many] = c.kind === 'button' ? ['n’est pas appuyé.', 'ne sont pas appuyés.'] : ['est ouvert.', 'sont ouverts.']
    if (a.type === 'gpio') {
      const g = sim.gpios.find((p) => p.component === a.component && p.pin === a.pin)!
      name = boards > 1 ? `${c.ref} ${g.name}` : g.name
      const word = PIN_STATES[g.state]
      ;[one, many] = g.state === 'high' || g.state === 'low' ? [`est sur ${word}.`, `sont sur ${word}.`] : ['est en entrée : il ne commande rien.', 'sont en entrée : ils ne commandent rien.']
    }
    const same = cases.get(one)
    if (same) same.names.push(name)
    else cases.set(one, { names: [name], one, many })
  }
  return [...cases.values()].map(({ names, one, many }) => `${inWords(names)} ${names.length > 1 ? many : one}`).join(' ')
}
const inWords = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names.at(-1)}` : names[0]!)

const pinName = (x: Circuit, id: Id, pin: string): string => x.def(id).pins.find((p) => p.id === pin)!.name

/** A mistake that shows on the drawing alone. */
function flawOf(x: Circuit, { component: id, color }: Channel): string | null {
  const ends = endsOf(x.doc.components[id]!, color)
  for (const pin of ends[0] === 'COM' ? ends : [...ends].reverse()) {
    const net = x.net(id, pin)
    if (x.rails.has(net.index) || net.pins.some((p) => p.component !== id)) continue
    const alone = net.pins.length === 1
    if (alone && net.named) return `Le nom ${net.name} n’est écrit que sur sa broche ${pinName(x, id, pin)} : il ne la relie à rien.`
    if (alone) return `Sa broche ${pinName(x, id, pin)} n’est reliée à rien.`
  }
  const [a, b] = ends.map((p) => x.net(id, p))
  return a === b ? `Ses broches ${ends.map((p) => pinName(x, id, p)).join(' et ')} sont sur le même fil.` : null
}

interface Found {
  readonly actions: readonly Action[]
  readonly price: string | null
}

/** Looks for what lights the LEDs of an island, and says why the others stay off. */
function* investigate(lab: Lab, island: Island, dark: Map<string, Advice>, drives: Map<string, Drive[]>): Study<void> {
  const { doc, now } = lab
  const { channels, gpios, options } = island
  const off = channels.filter((c) => !isLit(now.sim, c))
  const flaws = new Map(off.map((c) => [keyOf(c), flawOf(now.x, c)]))
  const wanted = off.filter((c) => !flaws.get(keyOf(c)))
  const found = new Map<string, Found>()
  /** Highest voltage seen across each LED, and the settings that gave it. */
  const best = new Map<string, { volts: number; actions: readonly Action[] }>()
  const missing = () => wanted.filter((c) => found.get(keyOf(c))?.price !== null)
  const note = (actions: readonly Action[], { sim, x }: Outcome) => {
    for (const c of missing()) {
      const k = keyOf(c)
      if (isLit(sim, c)) {
        const price = priceOf(lab, island, sim)
        if (!found.has(k) || !price) found.set(k, { actions, price })
        continue
      }
      const [plus, minus] = endsOf(doc.components[c.component]!, c.color).map((p) => sim.volts.get(x.net(c.component, p).index))
      if (plus !== undefined && minus !== undefined && plus - minus > (best.get(k)?.volts ?? 0)) best.set(k, { volts: plus - minus, actions })
    }
  }
  const drive = (g: GpioPin, channel: Channel, on: 'high' | 'low') => {
    const k = pinKey(g.component, g.pin), list = drives.get(k) ?? []
    if (!list.some((d) => keyOf(d) === keyOf(channel))) drives.set(k, [...list, { ...channel, on }])
  }

  note([], now)
  // One setting at a time. The same trials tell what each GPIO switches.
  const seenWith = new Map<Action, Outcome>()
  let complete = true
  for (const option of options) {
    if (option.type === 'close' && !missing().length) continue
    const seen: Outcome | null = yield { actions: [option] }
    if (!seen) { complete = false; break }
    seenWith.set(option, seen)
    note([option], seen)
  }
  for (const g of gpios) {
    const [high, low] = (['high', 'low'] as const).map((s) => (g.state === s ? now : [...seenWith].find(([a]) => a.type === 'gpio' && a.component === g.component && a.pin === g.pin && a.state === s)?.[1]))
    if (high && low) for (const c of channels) if (isLit(high.sim, c) !== isLit(low.sim, c)) drive(g, c, isLit(high.sim, c) ? 'high' : 'low')
  }

  // Then two and three together.
  if (options.length > SMALL) complete = false
  const tried = new Set<string>()
  for (const round of roundsFor(options.length)) {
    for (const c of wanted) {
      const near = island.near(c)
      for (const actions of round.flatMap(([size, width]) => [...sets(near.slice(0, width), size)])) {
        if (!missing().includes(c)) break
        const name = actions.map((a) => JSON.stringify(a)).sort().join()
        if (tried.has(name)) continue
        tried.add(name)
        const seen: Outcome | null = yield { actions }
        if (!seen) { complete = false; break }
        note(actions, seen)
      }
    }
  }
  // More than three: every contact closed, then without those that change nothing.
  const contacts = options.filter((o) => o.type === 'close')
  if (new Set(options.map((o) => (o.type === 'close' ? o.component : pinKey(o.component, o.pin)))).size > 3) {
    complete = false
    for (const size of [0, 1, 2]) {
      for (const set of contacts.length > 1 ? sets(options.filter((o) => o.type === 'gpio').slice(0, 8), size) : []) {
        if (contacts.length + set.length < 4 || !missing().length) continue
        let actions: readonly Action[] = [...contacts, ...set]
        let seen: Outcome | null = yield { actions }
        if (!seen) break
        const c = missing().find((m) => isLit(seen!.sim, m))
        if (!c) continue
        for (const a of actions) {
          const less = actions.filter((b) => b !== a)
          const without: Outcome | null = yield { actions: less }
          if (without && isLit(without.sim, c)) [actions, seen] = [less, without]
        }
        note(actions, seen)
      }
    }
  }

  for (const c of off) {
    const k = keyOf(c), flaw = flaws.get(k), way = found.get(k)
    if (flaw) dark.set(k, { ...c, reason: flaw, actions: [] })
    else if (way) dark.set(k, { ...c, reason: [reasonOf(doc, now.sim, way.actions), ...(way.price ? [way.price] : [])].join(' '), actions: way.actions })
    else dark.set(k, { ...c, reason: yield* diagnose(lab, island, c, best.get(k), complete), actions: [] })
  }

  // A GPIO also switches a LED that waits for another setting, like a button to press.
  for (const c of wanted) {
    const way = found.get(keyOf(c))
    if (!way) continue
    for (const g of gpios.slice(0, 8)) {
      const set = way.actions.find((a) => a.type === 'gpio' && a.component === g.component && a.pin === g.pin)
      const state = set?.type === 'gpio' ? set.state : g.state
      if ((state !== 'high' && state !== 'low') || drives.get(pinKey(g.component, g.pin))?.some((d) => keyOf(d) === keyOf(c))) continue
      const other: Action = { type: 'gpio', component: g.component, pin: g.pin, state: state === 'high' ? 'low' : 'high' }
      const seen: Outcome | null = yield { actions: [...way.actions.filter((a) => a !== set), other] }
      if (!seen) return
      if (!isLit(seen.sim, c)) drive(g, c, state)
    }
  }
}

const change = (c: Component, patch: Partial<Component>) => (doc: SchematicDoc): SchematicDoc => ({ ...doc, components: { ...doc.components, [c.id]: { ...c, ...patch } } })
const drop = (c: Component) => (doc: SchematicDoc): SchematicDoc => ({ ...doc, components: Object.fromEntries(Object.entries(doc.components).filter(([id]) => id !== c.id)) })
/** Joins two points, by writing the same name on both. */
const join = (name: string, a: Point, b: Point) => (doc: SchematicDoc): SchematicDoc =>
  ({ ...doc, labels: { ...doc.labels, ...Object.fromEntries([a, b].map((pos, i) => [`${name}/${i}`, { id: `${name}/${i}`, name, pos, dir: 0 as const }])) } })

/** The same LED the other way round, its pins at the same places. For a RGB one, the one with the other common pin. */
function reversed(doc: SchematicDoc, c: Component): Component | null {
  const other: Component = c.kind === 'led' ? { ...c, rot: ((c.rot + 180) % 360) as Rot } : { ...c, kind: c.kind === 'led_rgb_ca' ? 'led_rgb_cc' : 'led_rgb_ca' }
  const now = pinsOf(doc, other)
  const fits = pinsOf(doc, c).every((p) => now.some((q) => q.def.id === (c.kind !== 'led' ? p.def.id : p.def.id === 'A' ? 'K' : 'A') && same(p.pos, q.pos)))
  return fits ? other : null
}

const COLOR: Readonly<Record<string, string>> = { R: 'le rouge', G: 'le vert', B: 'le bleu' }

/** What is wrong in the circuit when no setting lights a LED. Each cause is tried: put right, does it light? */
function* diagnose(lab: Lab, island: Island, channel: Channel, best: { volts: number; actions: readonly Action[] } | undefined, complete: boolean): Study<string> {
  const { doc, pressed, now } = lab
  const { x } = now
  const c = doc.components[channel.component]!
  const ends = endsOf(c, channel.color)
  const [plus, minus] = ends.map((p) => x.net(c.id, p)) as [Net, Net]
  const near = island.near(channel).slice(0, 10)
  const ways: (readonly Action[])[] = [best?.actions ?? [], [], ...near.map((o) => [o])]
  for (const pair of sets(near.slice(0, 5), 2)) ways.push(pair)
  let stopped = false
  /** Does it light once this is put right, with one of the settings that make sense? Alone when the change reaches beyond the island. */
  function* lights(edit: (doc: SchematicDoc) => SchematicDoc, alone = false): Study<boolean> {
    for (const [i, actions] of ways.entries()) {
      if (i === 1 && !ways[0]!.length) continue
      const seen: Outcome | null = yield { actions, edit, alone }
      if (!seen) { stopped = true; return false }
      if (isLit(seen.sim, channel)) return true
    }
    return false
  }
  const parts = island.parts.filter((p) => p.id !== c.id)
  const shared = c.kind !== 'led' // each color has its island

  for (const net of x.nets.nets) {
    // A supply symbol that the board in use should feed, but doesn't.
    const absent = net.named ? absentGiver(x, net) : null
    const giver = absent && !doc.ignoredIssues.includes(noSourceId(absent)) ? absent : null
    const from = giver && x.net(giver.c.id, giver.pin.id).pins.find((p) => p.component === giver.c.id && p.pin.id === giver.pin.id)!.pos
    if (giver && (yield* lights(join(`source ${net.name}`, from!, net.pins[0]!.pos), true))) return `${giver.pin.name} de ${x.name(giver.c.id)} n’est pas relié à ${net.name}.`
  }
  for (const { a, b } of apartGrounds(x)) {
    if (yield* lights(join('masses', a.pos, b.pos), true)) return `Les masses de ${x.name(a.component)} et ${x.name(b.component)} ne sont pas reliées.`
  }
  for (const s of parts.filter((p) => (p.kind === 'button' ? pressed.has(p.id) : p.kind === 'switch' && isClosed(p)))) {
    if (yield* lights(drop(s))) return `${s.ref} est ${s.kind === 'button' ? 'appuyé' : 'fermé'} : c’est ce qui empêche ${c.ref} de s’allumer.`
  }
  for (const p of parts.filter((q) => q.kind === 'potentiometer')) {
    for (const position of [0.1, 0.5, 0.9]) {
      if (Math.abs(position - wiper(p)) > 0.05 && (yield* lights(change(p, { props: { ...p.props, position } })))) return `${p.ref} laisse passer trop peu de courant : tourne-le.`
    }
  }
  // Something across it takes the current: another color, a LED that needs less voltage, a resistor.
  for (const color of Object.keys(now.sim.lights.get(c.id) ?? {})) {
    if (color === channel.color || endsOf(c, color).some((p, i) => x.net(c.id, p) !== [plus, minus][i])) continue
    for (const actions of ways) {
      const seen: Outcome | null = yield { actions }
      if (!seen) break
      if (isLit(seen.sim, { component: c.id, color })) return `Sur le même fil, ${COLOR[color]} prend tout le courant.`
    }
  }
  for (const p of parts.filter((q) => PATHS[q.kind]!.some((pins) => [plus, minus].every((n) => pins.some((pin) => x.net(q.id, pin) === n))))) {
    // The island of another color of a RGB LED still needs it.
    if (yield* lights(drop(p), p.kind.startsWith('led_rgb'))) return `${p.ref} est branché en parallèle et prend tout le courant.`
  }
  const other = reversed(doc, c)
  if (other && (yield* lights(change(other, {}), shared))) {
    if (c.kind === 'led') return 'Elle est montée à l’envers : A doit être du côté du +, et K du côté de la masse.'
    return c.kind === 'led_rgb_ca' ? `C’est une LED à anode commune : sa broche ${pinName(x, c.id, 'COM')} doit aller au +, pas à la masse.` : `C’est une LED à cathode commune : sa broche ${pinName(x, c.id, 'COM')} doit aller à la masse, pas au +.`
  }
  const strong = parts.filter((p) => (p.kind === 'resistor' || p.kind === 'potentiometer') && (parseQuantity(p.value) ?? 0) > 1000).sort((a, b) => parseQuantity(b.value)! - parseQuantity(a.value)!)
  const weaker = (r: Component) => change(r, { value: '220', ...(r.kind === 'potentiometer' && { props: { ...r.props, position: 0.5 } }) })
  for (const r of strong.slice(0, 5)) {
    if (yield* lights(weaker(r))) return `${r.ref} (${formatQuantity(parseQuantity(r.value)!, 'Ω')}) freine trop le courant : prends une valeur plus petite.`
  }
  if (strong.length > 1 && (yield* lights((d) => strong.reduce((e, r) => weaker(r)(e), d)))) return `${inWords(strong.map((r) => r.ref))} freinent trop le courant : prends des valeurs plus petites.`
  for (const q of parts.filter((p) => p.kind === 'nmos')) {
    if (yield* lights(change(q, { value: 'IRLZ44N' }))) return `${q.ref} (${q.value}) ne s’ouvre pas assez avec cette tension. Il en faut un prévu pour les GPIO, comme l’IRLZ44N.`
  }
  // No resistor is to blame, and the voltage is known on both sides: there is just not enough of it.
  if (!stopped && best && best.volts > 0.3) return `${c.ref} ne reçoit que ${formatVolts(best.volts)} : trop peu pour ${c.kind === 'led' ? `une LED ${c.value || 'rouge'}` : COLOR[channel.color]}.`

  // Which side leads nowhere? Join it to the supply it lacks.
  const rail = (up: boolean): Point | undefined => {
    const list = [...x.rails].filter(([n, r]) => r.volts !== null && now.sim.volts.has(n) && (up ? r.volts > 1 : r.volts === 0)).sort((a, b) => b[1].volts! - a[1].volts!)
    return list[0] && x.nets.nets[list[0][0]]!.pins[0]?.pos
  }
  const [source, ground] = [rail(true), rail(false)]
  const place = (net: Net, pin: string): Point => net.pins.find((p) => p.component === c.id && p.pin.id === pin)!.pos
  const back = ground && join(`retour ${keyOf(channel)}`, place(minus, ends[1]), ground), feed = source && join(`arrivée ${keyOf(channel)}`, place(plus, ends[0]), source)
  if (back && (yield* lights(back, shared))) return `Rien ne relie sa broche ${pinName(x, c.id, ends[1])} à la masse.`
  if (feed && (yield* lights(feed, shared))) return `Rien n’amène de courant à sa broche ${pinName(x, c.id, ends[0])}.`
  if (back && feed && (yield* lights((d) => feed(back(d)), shared))) return 'Elle n’est reliée ni au + ni à la masse.'
  if (stopped) return 'Ce circuit demande trop d’essais pour trouver ce qui l’allume.'
  return complete ? 'Le courant n’y passe pas, et aucun réglage n’y change rien : c’est le circuit qu’il faut revoir.' : 'Aucun des réglages essayés ne l’allume.'
}

const NOTHING: Explanation = { dark: [], drives: new Map() }

function explore(doc: SchematicDoc, pressed: ReadonlySet<Id>, sim: Simulation): Explanation {
  if (sim.problem || !sim.lights.size) return NOTHING
  const lab = new Lab(doc, pressed, sim)
  const dark = new Map<string, Advice>(), drives = new Map<string, Drive[]>()
  lab.lead(islandsOf(lab).map((island) => investigate(lab, island, dark, drives)))
  const order = [...sim.lights].flatMap(([component, levels]) => Object.keys(levels).map((color) => keyOf({ component, color })))
  return {
    dark: order.flatMap((k) => dark.get(k) ?? []),
    drives: new Map([...drives].map(([k, list]) => [k, list.sort((a, b) => order.indexOf(keyOf(a)) - order.indexOf(keyOf(b)))])),
  }
}

const cache = new WeakMap<SchematicDoc, { readonly pressed: ReadonlySet<Id>; readonly result: Explanation }>()

export function explain(doc: SchematicDoc, pressed: ReadonlySet<Id> = new Set()): Explanation {
  const known = cache.get(doc)
  if (known?.pressed === pressed) return known.result
  const result = explore(doc, pressed, simulate(doc, pressed))
  cache.set(doc, { pressed, result })
  return result
}
