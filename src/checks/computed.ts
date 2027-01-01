import { pinKey, type NetPin } from '../core/nets.ts'
import type { Component, Id } from '../core/types.ts'
import { formatAmps, formatQuantity, parseQuantity } from '../core/units.ts'
import { basicOf } from '../parts/basics.ts'
import { GPIO, isClosed, MARGIN, MODELLED } from '../simulation/models.ts'
import { solvePiece, type Piece, type PieceResult } from '../simulation/simulate.ts'
import { OverBudget, spend, within, type Budget } from '../simulation/solver.ts'
import { inVolts, isBoard, peak, sends, sent, type Circuit } from './circuit.ts'
import { list, overvoltage, type Issue } from './issue.ts'

/**
 * Alerts that take a calculation: what a pin or a LED really gets through buttons, resistors and potentiometers. The circuit
 * is cut into pieces between the nets whose voltage is known, and each one is solved with the settings that can do harm.
 */

// ----------------------------------------------------------------------------------------------------------- settings

/** Settings of a piece, and how to say them: "Quand S1 est fermé, ". */
interface Setting {
  readonly parts: readonly Component[]
  readonly pressed: ReadonlySet<Id>
  readonly when: string
}

const isContact = (c: Component): boolean => basicOf(c.kind)?.contact === true
const isPot = (c: Component): boolean => c.kind === 'potentiometer'

/** A part under a setting: only the contacts of `on` are closed, and the potentiometers are at `position` if there is one. */
function setTo(c: Component, on: readonly Component[], position: number | null): Component {
  if (isContact(c) && isClosed(c) !== on.includes(c)) return { ...c, props: { ...c.props, closed: on.includes(c) } }
  if (isPot(c) && position !== null) return { ...c, props: { ...c.props, position } }
  return c
}

function whenOf(on: readonly Component[], turned: readonly Component[]): string {
  const said: string[] = []
  if (on.length) {
    const state = on.length > 1 ? 'sont fermés' : on[0]!.kind === 'button' ? 'est appuyé' : 'est fermé'
    said.push(`${list(on.map((c) => c.ref))} ${state}`)
  }
  if (turned.length) said.push(`${list(turned.map((c) => c.ref))} ${turned.length > 1 ? 'sont tournés' : 'est tourné'} à fond`)
  return said.length ? `Quand ${said.join(' et ')}, ` : ''
}

function settingsOf(parts: readonly Component[]): Setting[] {
  const contacts = parts.filter(isContact)
  const pots = parts.filter(isPot)
  // As drawn first: the setting that is said is then the one that matters.
  const closed: (readonly Component[])[] = [[]]
  if (contacts.length <= 8) closed.push(...contacts.map((c) => [c]))
  if (contacts.length > 1) closed.push(contacts)
  const positions = pots.length ? [null, 0, 1] : [null]
  return positions.flatMap((position) => closed.map((on): Setting => ({
    parts: parts.map((c) => setTo(c, on, position)),
    pressed: new Set(on.map((c) => c.id)),
    when: whenOf(on, position === null ? [] : pots),
  })))
}

// ------------------------------------------------------------------------------------------------------------- blocks

interface Block {
  readonly parts: readonly Component[]
  /** Nets between its parts, whose voltage has to be computed. */
  readonly nets: readonly number[]
  readonly held: Piece['held']
  readonly settings: readonly Setting[]
}

/** Beyond, trying every contact would take too long at each change: a sheet of LEDs is looked at as drawn, then all closed. */
const MANY = 40

function blocksOf(x: Circuit): Block[] {
  const found: Block[] = []
  const placed = new Set<Id>()
  const known = (net: number) => x.rails.has(net) || x.shorted.has(net)
  const models = new Map(x.parts.filter((c) => MODELLED.has(c.kind) && c.kind !== 'battery' && x.inUse(c.id)).map((c) => [c.id, c]))
  for (const first of models.values()) {
    if (placed.has(first.id)) continue
    placed.add(first.id)
    // From part to part, through every net whose voltage isn't known.
    const parts = [first]
    const nets = new Set<number>(), rails = new Set<number>()
    for (const c of parts) { // grows while it is read
      for (const pin of x.def(c.id).pins) {
        const net = x.net(c.id, pin.id)
        if (known(net.index)) { rails.add(net.index); continue }
        if (nets.has(net.index)) continue
        nets.add(net.index)
        for (const p of net.pins) {
          const next = models.get(p.component)
          if (!next || placed.has(next.id)) continue
          placed.add(next.id)
          parts.push(next)
        }
      }
    }
    const held = [...rails].flatMap((net) => {
      const volts = x.rails.get(net)?.volts ?? null
      return volts === null ? [] : [{ net, volts }]
    })
    const all = settingsOf(parts)
    const settings = parts.length > MANY && all.length > 2 ? [all[0]!, all.at(-1)!] : all
    found.push({ parts, nets: [...nets], held, settings })
  }
  return found
}

/**
 * What all these calculations may take, in operations of the solver: less than a second, and forty times what the heaviest
 * circuit of the tests takes. A circuit of many transistors that never settles would otherwise freeze the page at each change.
 */
const ENOUGH = 200_000_000

interface Work { readonly blocks: readonly Block[]; readonly budget: Budget }
const cache = new WeakMap<Circuit, Work>()
function workOf(x: Circuit): Work {
  let work = cache.get(x)
  if (!work) cache.set(x, (work = { blocks: blocksOf(x), budget: { left: ENOUGH } }))
  return work
}

/** Applies a rule to each block, until the budget is used up. Of the block under way then, nothing is said: it was only half looked at. */
function* inBlocks(x: Circuit, rule: (block: Block) => Iterable<Issue>): Generator<Issue> {
  const { blocks, budget } = workOf(x)
  for (const block of blocks) {
    try {
      yield* within(budget, () => [...rule(block)])
    } catch (e) {
      if (!(e instanceof OverBudget)) throw e
      x.isPartial = true
      return
    }
  }
}

const gpioOf = (x: Circuit, p: NetPin) => GPIO[x.doc.components[p.component]!.kind]
const isOutput = (x: Circuit, p: NetPin): boolean => isBoard(x.def(p.component)) && (p.pin.type === 'bidi' || p.pin.type === 'output')

/** The GPIO of a piece, held at one of their two levels. */
const driven = (x: Circuit, nets: readonly number[], high: (net: number) => boolean): Piece['held'] => nets.flatMap((net) => {
  const p = x.nets.nets[net]!.pins.find((q) => isOutput(x, q) && q.pin.maxVolts !== undefined)
  return p ? [{ net, volts: high(net) ? p.pin.maxVolts! : 0, ohms: gpioOf(x, p)?.out ?? 40 }] : []
})

/** Pull-up resistors soldered on the boards. */
const pullUps = (x: Circuit, nets: readonly number[]): Piece['held'] => nets.flatMap((net) => x.nets.nets[net]!.pins.flatMap((p) => {
  const model = gpioOf(x, p)
  const ohms = model?.fixed[p.pin.id]
  return ohms ? [{ net, volts: model!.volts, ohms }] : []
}))

// ------------------------------------------------------------------------------------------------------- overvoltages

/** What a pin takes while its voltage is computed, in ohms: about 3 µA for a signal, 10 mA for the supply of a module. */
const loadOf = (p: NetPin, max: number): number => (p.pin.type === 'power_in' ? max / 0.01 : 1e6)
/** So little that the voltage is the one of the drawing: a multimeter takes more. */
const NOTHING = 1e9

/** A pin that bears only so much: see peak. */
interface Target {
  readonly p: NetPin
  readonly net: number
  readonly max: number
  readonly high: number
  /** Two pins of a board on the same track are one. */
  readonly track: string
}
interface Hit { readonly volts: number; readonly when: string }

const harms = ({ high }: Pick<Target, 'high'>, volts: number): boolean => volts > high || volts < -MARGIN

const targetsOf = (x: Circuit, nets: readonly number[]): Target[] => nets.flatMap((net) => x.nets.nets[net]!.pins.flatMap((p): Target[] => {
  const range = peak(x, p.component, p.pin)
  return range ? [{ p, net, ...range, track: `${p.component}/${net}` }] : []
}))

/** The strongest output on each net, of a module or of a board. */
const outputsOf = (x: Circuit, nets: readonly number[]) => nets.flatMap((net) => {
  const outputs = x.nets.nets[net]!.pins.filter((p) => sends(x, p) || isOutput(x, p)).map((p) => ({ p, volts: sent(x, p) ?? 0 }))
  const strongest = outputs.sort((a, b) => b.volts - a.volts)[0]
  return strongest ? [{ net, volts: strongest.volts, ohms: 40, from: strongest.p }] : []
})

/** A transistor can let a supply through once a GPIO opens it, or once another one closes it: what to try, nothing first. */
function gateDrives(x: Circuit, { parts, nets }: Block): Piece['held'][] {
  const gates = new Set(parts.flatMap((c) => {
    const command = basicOf(c.kind)?.command
    return command ? [x.net(c.id, command[0]).index] : []
  }))
  if (!gates.size) return [[]]
  // Most often, the GPIO is on the other side of a resistor.
  const behind = new Set(parts.filter((c) => c.kind === 'resistor').flatMap((c) => {
    const a = x.net(c.id, '1').index, b = x.net(c.id, '2').index
    return gates.has(a) ? [b] : gates.has(b) ? [a] : []
  }))
  const commands = nets.filter((n) => gates.has(n) || behind.has(n))
  const high = driven(x, commands, () => true)
  return high.length ? [[], high, driven(x, commands, () => false)] : [[]] // without a GPIO, the three are the same
}

/** Looks in a block for the first setting that harms each pin, with something more held at a voltage. */
function searchIn(x: Circuit, block: Block): (wanted: readonly Target[], more?: Piece['held']) => Map<Target, Hit> {
  const fixed = [...block.held, ...pullUps(x, block.nets)]
  const drives = gateDrives(x, block)

  /** Whether the protection of a GPIO is enough: held where it starts to conduct, what does the pin take? */
  const isProtected = ({ p, net, max }: Target, volts: number, piece: Piece): boolean => {
    const inject = gpioOf(x, p)?.inject
    if (!inject || volts <= 0 || p.pin.type !== 'bidi') return false
    const clamp = max + 0.5
    const at = solvePiece(x, { ...piece, held: [...piece.held, { net, volts: clamp, ohms: 1 }] })?.volts(net)
    return at !== undefined && at - clamp <= inject // through 1 Ω, volts are amperes
  }
  /** The voltage to announce: for a signal, the one that is there before the pin takes anything. */
  const announced = ({ p, net }: Target, volts: number, piece: Piece): number =>
    p.pin.type === 'power_in' ? volts : solvePiece(x, { ...piece, loads: new Map([[net, NOTHING]]) })?.volts(net) ?? volts

  return (wanted, more = []) => {
    const hits = new Map<Target, Hit>()
    // Only a voltage that is too much by itself can harm: the others need no calculation.
    const volts = [...new Set([...fixed, ...more].map((h) => h.volts))]
    const left = new Set(wanted.filter((t) => volts.some((v) => harms(t, v))))
    const loads = new Map<number, number>()
    for (const { p, net, max } of left) loads.set(net, Math.min(loads.get(net) ?? Infinity, loadOf(p, max)))
    for (const { parts, pressed, when } of block.settings) {
      for (const drive of drives) {
        if (!left.size) return hits
        const piece: Piece = { parts, pressed, held: [...fixed, ...drive, ...more] }
        const solved = solvePiece(x, { ...piece, loads })
        if (!solved) continue
        spend(left.size)
        const ruled = new Set(drive.map((d) => d.net))
        for (const t of left) {
          const volts = solved.volts(t.net)
          if (ruled.has(t.net) || !harms(t, volts) || isProtected(t, volts, piece)) continue
          hits.set(t, { volts: announced(t, volts, piece), when })
          left.delete(t)
        }
      }
    }
    return hits
  }
}

export const overvoltages = (x: Circuit): Generator<Issue> => inBlocks(x, function* (block) {
  const targets = targetsOf(x, block.nets)
  if (!targets.length) return
  const search = searchIn(x, block)
  const said = new Set<string>()

  // First what the supplies do.
  for (const [t, { volts, when }] of search(targets)) {
    if (said.has(t.track)) continue
    said.add(t.track)
    yield overvoltage(x, t.p, volts, t.max, when)
  }
  // Then the outputs of a module or of another board, further away: next to the pin, the rule on levels says it.
  for (const output of outputsOf(x, block.nets)) {
    const { from } = output
    spend(targets.length)
    const others = targets.filter((t) => harms(t, output.volts) && t.net !== output.net && t.p.component !== from.component && !said.has(t.track))
    if (!others.length) continue
    for (const [t, { volts }] of search(others, [output])) {
      if (said.has(t.track)) continue
      said.add(t.track)
      const { component, pin } = t.p
      yield {
        id: `level:${from.component}|${pinKey(component, pin.id)}`, level: 'warning', title: `${x.name(from.component)} peut envoyer ${inVolts(volts)} à ${x.name(component)}`,
        detail: `${pin.name} supporte ${inVolts(t.max)} au maximum, et ce qui les sépare ne baisse pas assez la tension. Ajoute une résistance entre ${pin.name} et la masse, pour faire un diviseur.`,
        pins: [from, t.p].map((q) => ({ component: q.component, pin: q.pin.id })),
      }
    }
  }
})

// --------------------------------------------------------------------------------------------------------------- LEDs

/** Current from which a usual LED suffers: the absolute maximum of the 5 mm ones (Kingbright WP7113). */
const LED_LIMIT = 0.03
/** Bright enough, and a resistor of a quarter of a watt then goes up to 25 V. */
const LED_GOOD = 0.01
const E12 = [10, 12, 15, 18, 22, 27, 33, 39, 47, 56, 68, 82]
const RESISTORS = [1, 10, 100, 1000].flatMap((scale) => E12.map((v) => v * scale))
/** The usual resistor just above, one percent being nothing. */
const usual = (ohms: number): number => RESISTORS.find((r) => r >= ohms * 0.99) ?? RESISTORS.at(-1)!

/** One color of a LED, by its pin. */
interface Lamp { readonly c: Component; readonly color: string }
/** The most a lamp gets, and the setting that does it. */
interface Worst { readonly amps: number; readonly piece: Piece; readonly when: string }

const lampKey = ({ c, color }: Lamp): string => pinKey(c.id, color)
const ampsOf = (solved: PieceResult, { c, color }: Lamp): number => Math.abs(solved.amps(c.id, color))

function worstIn(x: Circuit, { parts, nets, held, settings }: Block, lamps: readonly Lamp[]): Map<string, Worst> {
  // The GPIO: Haut on the side of the anodes only, all Haut, all Bas. Often the same, then tried once.
  const sides = sidesOf(x, parts)
  const levels = [(n: number) => sides.has(n), () => true, () => false].map((high) => driven(x, nets, high))
  const drives = [...new Map(levels.map((d) => [JSON.stringify(d), d])).values()]
  const fixed = [...held, ...pullUps(x, nets)]
  const worst = new Map<string, Worst>()
  for (const { parts: set, pressed, when } of settings) {
    for (const drive of drives) {
      const piece: Piece = { parts: set, pressed, held: [...fixed, ...drive] }
      const solved = solvePiece(x, piece)
      if (!solved) continue
      for (const lamp of lamps) {
        const key = lampKey(lamp), amps = ampsOf(solved, lamp)
        // Hardly more is the same: the first setting found is kept.
        if (amps > (worst.get(key)?.amps ?? 0) * 1.01 + 1e-6) worst.set(key, { amps, piece, when })
      }
    }
  }
  return worst
}

/** The resistor to add in a row with a lamp. `volts` is what bareIn says of it. */
function resistorFor(x: Circuit, lamp: Lamp, worst: Worst | undefined, volts: number | null): number {
  // Upside down, or its supply isn't known: 2 V for the LED, the rest for the resistor.
  if (!worst || worst.amps < LED_GOOD) return usual(Math.max(1, (volts ?? 5) - 2) / LED_GOOD)
  // Found by trying, whatever is around.
  const isEnough = (ohms: number) => {
    const solved = solvePiece(x, { ...worst.piece, series: new Map([[lampKey(lamp), ohms]]) })
    return solved !== null && ampsOf(solved, lamp) <= LED_GOOD
  }
  let low = 0, high = RESISTORS.length - 1
  while (low < high) {
    const half = (low + high) >> 1
    if (isEnough(RESISTORS[half]!)) high = half
    else low = half + 1
  }
  return RESISTORS[high]!
}

export const leds = (x: Circuit): Generator<Issue> => inBlocks(x, function* (block) {
  const said = new Set<Id>()
  const { parts } = block
  const lamps = parts.flatMap((c) => (basicOf(c.kind)?.light?.colors ?? []).map((color): Lamp => ({ c, color })))
  if (!lamps.length) return
  const bareOf = bareIn(x, block)
  const worst = worstIn(x, block, lamps)
  const mostOf = (l: Lamp) => worst.get(lampKey(l))?.amps ?? 0

  // A matrix gets one alert, not one for each of its LEDs: the same mistake is behind them all. Its worst LED comes first.
  const order = [...new Set(lamps.map((l) => l.c))]
  const peaks = new Map(order.map((c) => [c, Math.max(...lamps.filter((l) => l.c === c).map(mostOf))]))
  const crowd = order.filter((c) => peaks.get(c)! > LED_LIMIT).sort((a, b) => peaks.get(b)! - peaks.get(a)!)
  const isMatrix = crowd.length > 4
  if (isMatrix) order.unshift(crowd[0]!)

  for (const c of new Set(order)) {
    if (said.has(c.id)) continue
    // Its colors that get too much, or else those that nothing limits.
    const mine = lamps.filter((l) => l.c === c)
    const over = mine.filter((l) => mostOf(l) > LED_LIMIT)
    const bare = mine.filter((l) => bareOf(l.c, l.color) !== null)
    const wrong = over.length ? over : bare
    if (!wrong.length) continue
    const top = [...wrong].sort((a, b) => mostOf(b) - mostOf(a))[0]!
    const most = worst.get(lampKey(top))
    const added = resistorFor(x, top, most, bareOf(c, top.color))

    // Those in the same row are right with the same resistor.
    const before = most && over.length ? solvePiece(x, most.piece) : null
    const after = most && over.length ? solvePiece(x, { ...most.piece, series: new Map([[lampKey(top), added]]) }) : null
    const eased = before && after ? lamps.filter((l) => l.c !== c && !said.has(l.c.id) && ampsOf(before, l) > LED_LIMIT && ampsOf(after, l) <= LED_LIMIT) : []
    const row = isMatrix && c === crowd[0] ? crowd.slice(1) : [...new Set(eased.map((l) => l.c))]
    for (const o of [c, ...row]) said.add(o.id)

    // The only resistor around is in the same row: a larger one takes its place.
    const [own, second] = parts.filter((p) => p.kind === 'resistor' || p.kind === 'potentiometer')
    const now = own && parseQuantity(own.value)
    const isAlone = own?.kind === 'resistor' && !second && most !== undefined && Math.abs(Math.abs(before?.amps(own.id, '1') ?? 0) - most.amps) < 0.01 * most.amps
    const advice = isAlone && now ? `Prends une résistance plus forte que ${own.ref}, par exemple ${formatQuantity(usual(now + added), 'Ω')}.`
      : `Ajoute une résistance en série, par exemple ${formatQuantity(added, 'Ω')}.`

    const on = mine.length > 1 ? ` sur ${list(wrong.map((l) => l.color))}` : ''
    const pins = [
      ...wrong.map((l) => ({ component: c.id, pin: l.color })), { component: c.id, pin: basicOf(c.kind)!.light!.common },
      ...row.flatMap((o) => x.def(o.id).pins.map((p) => ({ component: o.id, pin: p.id }))),
    ]
    if (!over.length) {
      yield { id: `led:${c.id}`, level: 'info', title: `${c.ref} n’a pas de résistance${on}`, detail: `Trop de courant peut y passer et l’abîmer. ${advice}`, pins }
      continue
    }
    const names = row.length > 3 ? `${row.length + 1} LED` : list([c, ...row].map((o) => o.ref))
    const isMany = row.length > 0
    const title = own && over.some((l) => !bare.includes(l)) ? `${names} ${isMany ? 'reçoivent' : 'reçoit'} trop de courant${on}` : `${names} ${isMany ? 'n’ont' : 'n’a'} pas de résistance${on}`
    const isBurnt = most!.amps > 2 * LED_LIMIT
    const flows = formatAmps(Number(most!.amps.toPrecision(2)))
    const pass = flows.startsWith('1 ') || flows.startsWith('1,') ? 'passe' : 'passent'
    yield {
      // Not the id of the simple remark: ignoring that one must not hide this one, once the supply is stronger.
      id: `ledover:${c.id}`, level: isBurnt ? 'error' : 'warning', title, pins,
      detail: `${most!.when || 'À cette tension, '}${flows} y ${pass}, pour 20 mA conseillés : ${isBurnt ? 'de quoi brûler aussitôt' : 'de quoi s’abîmer vite'}. ${advice}`,
    }
  }
})

/** Nets on the side of an anode. A GPIO there lights the LED on Haut. */
function sidesOf(x: Circuit, parts: readonly Component[]): Set<number> {
  const seen = new Set(parts.flatMap((c) => (basicOf(c.kind)?.light?.anodes ?? []).map((p) => x.net(c.id, p).index)))
  // From there, through every part but the LEDs, up to the supplies.
  const others = parts.filter((c) => !basicOf(c.kind)?.light).map((c) => x.def(c.id).pins.map((p) => x.net(c.id, p.id).index))
  for (const n of seen) { // grows while it is read
    for (const nets of others) {
      if (nets.includes(n)) for (const other of nets) if (!x.rails.has(other)) seen.add(other)
    }
  }
  return seen
}

/** The voltage across a LED that has no resistor at all, whatever it takes to light it. Null when there is one, or nothing to fear. */
function bareIn(x: Circuit, { parts }: Block): (c: Component, color: string) => number | null {
  // Current also goes through a pressed button or a transistor.
  const across = new Map<number, number[]>()
  for (const c of parts) {
    const basic = basicOf(c.kind)
    if (!basic?.contact && !basic?.command) continue
    const [a, b] = basic.leads.map((p) => x.net(c.id, p).index) as [number, number]
    across.set(a, [...(across.get(a) ?? []), b])
    across.set(b, [...(across.get(b) ?? []), a])
  }
  const found = new Map<number, readonly (number | null)[]>()
  /** Voltages that reach a net without any resistor on the way, each of them once. Null when one of them is unknown. */
  const reaching = (from: number): readonly (number | null)[] => {
    let volts = found.get(from)
    if (!volts) found.set(from, (volts = [...new Set(search(from))]))
    return volts
  }
  const search = (from: number): (number | null)[] => {
    const seen = new Set([from])
    for (const n of seen) { // grows while it is read
      if (n === from || !x.rails.has(n)) for (const next of across.get(n) ?? []) seen.add(next)
    }
    return [...seen].flatMap((n) => {
      const rail = x.rails.get(n)
      if (rail) return [rail.volts]
      return x.nets.nets[n]!.pins.filter((p) => isOutput(x, p)).map((p) => p.pin.maxVolts ?? null)
    })
  }
  return (c, color) => {
    const a = x.net(c.id, color).index, b = x.net(c.id, basicOf(c.kind)!.light!.common).index
    if (a === b || x.shorted.has(a) || x.shorted.has(b)) return null
    const one = reaching(a), two = reaching(b)
    const all = [...one, ...two]
    if (!one.length || !two.length || all.every((v) => v === 0)) return null
    // Blue, white and the green of RGB LEDs need about 3 V themselves: at 3.3 V, next to nothing is left to limit.
    const hungry = ['G', 'B'].includes(color) || ['bleue', 'blanche'].includes(c.value)
    if (hungry && all.every((v) => v !== null && v <= 3.4)) return null
    const volts = all.filter((v) => v !== null)
    // One of them is unknown: 5 V, the usual supply.
    return volts.length < all.length ? 5 : Math.max(0, ...volts) - Math.min(0, ...volts)
  }
}
