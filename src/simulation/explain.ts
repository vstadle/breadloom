import { pinKey } from '../core/nets.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { sameWarning, type GpioPin } from './bench.ts'
import { diagnose, flawOf } from './diagnose.ts'
import { simulate, type Simulation } from './simulate.ts'
import { isLit, islandsOf, keyOf, Lab, ledEnds, roundsFor, sets, SMALL, type Action, type Channel, type Island, type Outcome, type Study } from './trials.ts'
import { pinName, reasonOf } from './words.ts'

/**
 * Why a LED is off, and what lights it. Found by trying: each setting is changed in a copy of the circuit, which is
 * simulated again. The advice then holds for any circuit, with a transistor or a button on the way, without a rule for each.
 * When no setting helps, the drawing itself is changed the same way: the LED reversed, a resistor made smaller…
 */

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
      const [plus, minus] = ledEnds(doc.components[c.component]!, c.color).map((p) => sim.volts.get(x.net(c.component, p).index))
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
