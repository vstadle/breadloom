import type { Component, Id } from '../core/types.ts'
import { pinKey, type NetPin } from '../core/nets.ts'
import { formatAmps, formatQuantity, parseQuantity } from '../core/units.ts'
import { GPIO, isClosed, MARGIN } from '../simulation/models.ts'
import { MODELLED, solvePiece, type Piece, type PieceResult } from '../simulation/simulate.ts'
import { inVolts, isBoard, list, overvoltage, peak, sends, sent, type Circuit, type Issue } from './issues.ts'

/**
 * Alerts that take a calculation: what a pin or a LED really gets through buttons, resistors and potentiometers. The circuit
 * is cut into pieces between the nets whose voltage is known, and each one is solved with the settings that can do harm.
 */

/** Settings of a piece, and how to say them: "Quand S1 est fermé, ". */
interface Setting {
  readonly parts: readonly Component[]
  readonly pressed: ReadonlySet<Id>
  readonly when: string
}
interface Block {
  readonly parts: readonly Component[]
  /** Nets between its parts, whose voltage has to be computed. */
  readonly nets: readonly number[]
  readonly held: Piece['held']
  readonly settings: readonly Setting[]
}

const isContact = (c: Component): boolean => c.kind === 'button' || c.kind === 'switch'
/** Beyond, trying every contact would take too long at each change: a sheet of LEDs is looked at as drawn, then all closed. */
const MANY = 40

function settingsOf(parts: readonly Component[]): Setting[] {
  const contacts = parts.filter(isContact), pots = parts.filter((c) => c.kind === 'potentiometer')
  // As drawn first: the setting that is said is then the one that matters.
  const closed: (readonly Component[])[] = [[], ...(contacts.length <= 8 ? contacts.map((c) => [c]) : []), ...(contacts.length > 1 ? [contacts] : [])]
  const turned = pots.length ? [null, 0, 1] : [null]
  return turned.flatMap((position) => closed.map((on): Setting => {
    const said = [
      ...(on.length ? [`${list(on.map((c) => c.ref))} ${on.length > 1 ? 'sont fermés' : on[0]!.kind === 'button' ? 'est appuyé' : 'est fermé'}`] : []),
      ...(position === null ? [] : [`${list(pots.map((c) => c.ref))} ${pots.length > 1 ? 'sont tournés' : 'est tourné'} à fond`]),
    ]
    return {
      parts: parts.map((c) => (isContact(c) && isClosed(c) !== on.includes(c) ? { ...c, props: { ...c.props, closed: on.includes(c) } }
        : position !== null && c.kind === 'potentiometer' ? { ...c, props: { ...c.props, position } } : c)),
      pressed: new Set(on.map((c) => c.id)), when: said.length ? `Quand ${said.join(' et ')}, ` : '',
    }
  }))
}

function blocksOf(x: Circuit): Block[] {
  const blocks: Block[] = []
  const placed = new Set<Id>()
  const known = (net: number) => x.rails.has(net) || x.shorted.has(net)
  const models = new Map(x.parts.filter((c) => MODELLED.has(c.kind) && c.kind !== 'battery' && x.inUse(c.id)).map((c) => [c.id, c]))
  for (const first of models.values()) {
    if (placed.has(first.id)) continue
    placed.add(first.id)
    const parts = [first], nets = new Set<number>(), rails = new Set<number>()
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
    const held = [...rails].flatMap((net) => { const volts = x.rails.get(net)?.volts ?? null; return volts === null ? [] : [{ net, volts }] })
    const all = settingsOf(parts)
    blocks.push({ parts, nets: [...nets], held, settings: parts.length > MANY && all.length > 2 ? [all[0]!, all.at(-1)!] : all })
  }
  return blocks
}
const cache = new WeakMap<Circuit, readonly Block[]>()
function blocks(x: Circuit): readonly Block[] {
  let found = cache.get(x)
  if (!found) cache.set(x, (found = blocksOf(x)))
  return found
}

const isOutput = (x: Circuit, p: NetPin): boolean => isBoard(x.def(p.component)) && (p.pin.type === 'bidi' || p.pin.type === 'output')
/** The GPIO of a piece, held at one of their two levels. */
const driven = (x: Circuit, nets: readonly number[], high: (net: number) => boolean): Piece['held'] => nets.flatMap((net) => {
  const p = x.nets.nets[net]!.pins.find((q) => isOutput(x, q) && q.pin.maxVolts !== undefined)
  return p ? [{ net, volts: high(net) ? p.pin.maxVolts! : 0, ohms: GPIO[x.doc.components[p.component]!.kind]?.out ?? 40 }] : []
})
/** Pull-up resistors soldered on the boards. */
const pullUps = (x: Circuit, nets: readonly number[]): Piece['held'] => nets.flatMap((net) => x.nets.nets[net]!.pins.flatMap((p) => {
  const model = GPIO[x.doc.components[p.component]!.kind], ohms = model?.fixed[p.pin.id]
  return ohms ? [{ net, volts: model!.volts, ohms }] : []
}))

/** What a pin takes while its voltage is computed, in ohms: about 3 µA for a signal, 10 mA for the supply of a module. */
const loadOf = (p: NetPin, max: number): number => (p.pin.type === 'power_in' ? max / 0.01 : 1e6)
/** So little that the voltage is the one of the drawing: a multimeter takes more. */
const NOTHING = 1e9

interface Target { readonly p: NetPin; readonly net: number; readonly max: number; readonly high: number }
interface Hit { readonly volts: number; readonly when: string }

export function* overvoltages(x: Circuit): Generator<Issue> {
  for (const { nets, held, settings, parts } of blocks(x)) {
    const targets = nets.flatMap((net) => x.nets.nets[net]!.pins.flatMap((p): Target[] => { const range = peak(x, p.component, p.pin); return range ? [{ p, net, ...range }] : [] }))
    if (!targets.length) continue
    const fixed = [...held, ...pullUps(x, nets)]
    // The outputs of a module or of another board, further away: next to the pin, the rule on levels says it.
    const outputs = nets.flatMap((net) => {
      const from = x.nets.nets[net]!.pins.filter((p) => sends(x, p) || isOutput(x, p)).map((p) => ({ p, volts: sent(x, p) ?? 0 })).sort((a, b) => b.volts - a.volts)[0]
      return from ? [{ net, volts: from.volts, ohms: 40, from: from.p }] : []
    })
    // A transistor can let a supply through once a GPIO opens it, or once another one closes it.
    const gates = new Set(parts.flatMap((c) => (c.kind === 'npn' ? [x.net(c.id, 'B').index] : c.kind === 'nmos' ? [x.net(c.id, 'G').index] : [])))
    const behind = parts.filter((c) => c.kind === 'resistor').flatMap((c) => { const [a, b] = [x.net(c.id, '1').index, x.net(c.id, '2').index]; return gates.has(a) ? [b] : gates.has(b) ? [a] : [] })
    const commands = nets.filter((n) => gates.has(n) || behind.includes(n))
    const drives = [[], ...(gates.size ? [driven(x, commands, () => true), driven(x, commands, () => false)] : [])]
    const worse = ({ high }: Target, volts: number) => volts > high || volts < -MARGIN

    /** The first setting that harms each pin, with something more held at a voltage. */
    const search = (wanted: readonly Target[], more: Piece['held'] = []): Map<Target, Hit> => {
      const hits = new Map<Target, Hit>()
      const left = new Set(wanted.filter((t) => [...fixed, ...more].some((h) => worse(t, h.volts))))
      const loads = new Map<number, number>()
      for (const { p, net, max } of left) loads.set(net, Math.min(loads.get(net) ?? Infinity, loadOf(p, max)))
      for (const { parts: set, pressed, when } of left.size ? settings : []) {
        for (const drive of drives) {
          const base = { parts: set, pressed, held: [...fixed, ...drive, ...more] }
          const seen = left.size ? solvePiece(x, { ...base, loads }) : null
          for (const t of seen ? left : []) {
            const volts = seen!.volts(t.net)
            if (drive.some((d) => d.net === t.net) || !worse(t, volts)) continue
            const inject = GPIO[x.doc.components[t.p.component]!.kind]?.inject
            if (inject && volts > 0 && t.p.pin.type === 'bidi') { // held where its protection starts to conduct, what does it take?
              const clamp = t.max + 0.5, at = solvePiece(x, { ...base, held: [...base.held, { net: t.net, volts: clamp, ohms: 1 }] })?.volts(t.net)
              if (at !== undefined && at - clamp <= inject) continue
            }
            const bare = t.p.pin.type === 'power_in' ? volts : solvePiece(x, { ...base, loads: new Map([[t.net, NOTHING]]) })?.volts(t.net) ?? volts
            hits.set(t, { volts: bare, when })
            left.delete(t)
          }
        }
      }
      return hits
    }
    const said = new Set<string>() // two pins of a board on the same track are one
    const once = ({ p, net }: Target) => { const k = `${p.component}/${net}`, fresh = !said.has(k); said.add(k); return fresh }
    for (const [t, { volts, when }] of search(targets)) if (once(t)) yield overvoltage(x, t.p, volts, t.max, when)
    for (const o of outputs) {
      const others = targets.filter((t) => t.net !== o.net && t.p.component !== o.from.component && !said.has(`${t.p.component}/${t.net}`) && worse(t, o.volts))
      if (!others.length) continue
      for (const [t, { volts }] of search(others, [o])) {
        if (!once(t)) continue
        yield {
          id: `level:${o.from.component}|${pinKey(t.p.component, t.p.pin.id)}`, level: 'warning', title: `${x.name(o.from.component)} peut envoyer ${inVolts(volts)} à ${x.name(t.p.component)}`,
          detail: `${t.p.pin.name} supporte ${inVolts(t.max)} au maximum, et ce qui les sépare ne baisse pas assez la tension. Ajoute une résistance entre ${t.p.pin.name} et la masse, pour faire un diviseur.`,
          pins: [o.from, t.p].map((q) => ({ component: q.component, pin: q.pin.id })),
        }
      }
    }
  }
}

/** Current from which a usual LED suffers: the absolute maximum of the 5 mm ones (Kingbright WP7113). */
const LED_LIMIT = 0.03
/** Bright enough, and a resistor of a quarter of a watt then goes up to 25 V. */
const LED_GOOD = 0.01
const E12 = [10, 12, 15, 18, 22, 27, 33, 39, 47, 56, 68, 82]
const RESISTORS = [1, 10, 100, 1000].flatMap((scale) => E12.map((v) => v * scale))
/** The usual resistor just above, one percent being nothing. */
const usual = (ohms: number): number => RESISTORS.find((r) => r >= ohms * 0.99) ?? RESISTORS.at(-1)!

export function* leds(x: Circuit): Generator<Issue> {
  const said = new Set<Id>()
  for (const block of blocks(x)) {
    const { parts, nets, held, settings } = block
    const colors = parts.flatMap((c) => (c.kind === 'led' ? ['A'] : c.kind.startsWith('led_rgb') ? ['R', 'G', 'B'] : []).map((color) => ({ c, color })))
    if (!colors.length) continue
    const bareOf = bareIn(x, block)
    const sides = sidesOf(x, parts)
    const drives = [...new Map([(n: number) => sides.has(n), () => true, () => false].map((high) => driven(x, nets, high)).map((d) => [JSON.stringify(d), d])).values()]
    const amps = (r: PieceResult, { c, color }: (typeof colors)[number]) => Math.abs(r.amps(c.id, color))
    const worst = new Map<string, { amps: number; piece: Piece; when: string }>()
    for (const { parts: set, pressed, when } of settings) {
      for (const drive of drives) {
        const piece: Piece = { parts: set, pressed, held: [...held, ...pullUps(x, nets), ...drive] }
        const r = solvePiece(x, piece)
        if (r) for (const l of colors) {
          const k = pinKey(l.c.id, l.color), i = amps(r, l)
          if (i > (worst.get(k)?.amps ?? 0) * 1.01 + 1e-6) worst.set(k, { amps: i, piece, when })
        }
      }
    }
    const peakOf = (c: Component) => Math.max(...colors.filter((l) => l.c === c).map((l) => worst.get(pinKey(c.id, l.color))?.amps ?? 0))
    const order = [...new Set(colors.map((l) => l.c))]
    // A matrix gets one alert, not one for each of its LEDs: the same mistake is behind them all.
    const crowd = order.filter((c) => peakOf(c) > LED_LIMIT).sort((a, b) => peakOf(b) - peakOf(a))
    if (crowd.length > 4) order.unshift(crowd[0]!)
    for (const c of new Set(order)) {
      if (said.has(c.id)) continue
      const mine = colors.filter((l) => l.c === c), at = (l: (typeof colors)[number]) => worst.get(pinKey(c.id, l.color))
      const over = mine.filter((l) => (at(l)?.amps ?? 0) > LED_LIMIT), bare = mine.filter((l) => bareOf(l.c, l.color) !== null)
      const wrong = over.length ? over : bare
      if (!wrong.length) continue
      const top = [...wrong].sort((a, b) => (at(b)?.amps ?? 0) - (at(a)?.amps ?? 0))[0]!, most = at(top)
      // Found by trying, whatever is around: the resistor to add in a row with it.
      const k = pinKey(c.id, top.color)
      const enough = (ohms: number) => { const r = solvePiece(x, { ...most!.piece, series: new Map([[k, ohms]]) }); return r !== null && amps(r, top) <= LED_GOOD }
      let [low, high] = [0, RESISTORS.length - 1]
      while (most && low < high) { const half = (low + high) >> 1; if (enough(RESISTORS[half]!)) high = half; else low = half + 1 }
      let added = RESISTORS[high]!
      if (!most || most.amps < LED_GOOD) added = usual(Math.max(1, (bareOf(c, top.color) ?? 5) - 2) / LED_GOOD) // upside down, or its supply isn't known
      // Those in the same row are right with the same resistor.
      const [before, after] = most && over.length ? [solvePiece(x, most.piece), solvePiece(x, { ...most.piece, series: new Map([[k, added]]) })] : []
      const eased = before && after ? colors.filter((l) => l.c !== c && !said.has(l.c.id) && amps(before, l) > LED_LIMIT && amps(after, l) <= LED_LIMIT).map((l) => l.c) : []
      const row = c === crowd[0] && crowd.length > 4 ? crowd.slice(1) : [...new Set(eased)]
      for (const o of [c, ...row]) said.add(o.id)
      // The only resistor around is in the same row: a larger one takes its place.
      const [own, second] = parts.filter((p) => p.kind === 'resistor' || p.kind === 'potentiometer'), now = own && parseQuantity(own.value)
      const alone = own?.kind === 'resistor' && !second && most !== undefined && Math.abs(Math.abs(before?.amps(own.id, '1') ?? 0) - most.amps) < 0.01 * most.amps
      const names = row.length > 3 ? `${row.length + 1} LED` : list([c, ...row].map((o) => o.ref)), many = row.length > 0
      const on = mine.length > 1 ? ` sur ${list(wrong.map((l) => l.color))}` : ''
      const advice = alone && now ? `Prends une résistance plus forte que ${own.ref}, par exemple ${formatQuantity(usual(now + added), 'Ω')}.` : `Ajoute une résistance en série, par exemple ${formatQuantity(added, 'Ω')}.`
      const pins = [...wrong.map((l) => ({ component: c.id, pin: l.color })), { component: c.id, pin: c.kind === 'led' ? 'K' : 'COM' }, ...row.flatMap((o) => x.def(o.id).pins.map((p) => ({ component: o.id, pin: p.id })))]
      const title = own && over.some((l) => !bare.includes(l)) ? `${names} ${many ? 'reçoivent' : 'reçoit'} trop de courant${on}` : `${names} ${many ? 'n’ont' : 'n’a'} pas de résistance${on}`
      if (over.length) {
        const burnt = most!.amps > 2 * LED_LIMIT, flows = formatAmps(Number(most!.amps.toPrecision(2)))
        yield {
          // Not the id of the simple remark: ignoring that one must not hide this one, once the supply is stronger.
          id: `ledover:${c.id}`, level: burnt ? 'error' : 'warning', title, pins,
          detail: `${most!.when || 'À cette tension, '}${flows} y ${flows.startsWith('1 ') || flows.startsWith('1,') ? 'passe' : 'passent'}, pour 20 mA conseillés : ${burnt ? 'de quoi brûler aussitôt' : 'de quoi s’abîmer vite'}. ${advice}`,
        }
      } else yield { id: `led:${c.id}`, level: 'info', title: `${c.ref} n’a pas de résistance${on}`, detail: `Trop de courant peut y passer et l’abîmer. ${advice}`, pins }
    }
  }
}

/** Nets on the side of an anode. A GPIO there lights the LED on Haut. */
function sidesOf(x: Circuit, parts: readonly Component[]): Set<number> {
  const isLed = (c: Component) => c.kind.startsWith('led')
  const seen = new Set(parts.filter(isLed).flatMap((c) => (c.kind === 'led_rgb_cc' ? ['R', 'G', 'B'] : [c.kind === 'led' ? 'A' : 'COM']).map((p) => x.net(c.id, p).index)))
  for (const n of seen) {
    for (const c of parts) {
      if (isLed(c)) continue
      const nets = x.def(c.id).pins.map((p) => x.net(c.id, p.id).index)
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
    const ends = { button: ['1', '2'], switch: ['1', '2'], npn: ['C', 'E'], nmos: ['D', 'S'] }[c.kind]
    if (!ends) continue
    const [a, b] = ends.map((p) => x.net(c.id, p).index) as [number, number]
    across.set(a, [...(across.get(a) ?? []), b])
    across.set(b, [...(across.get(b) ?? []), a])
  }
  /** Voltages that reach a net without any resistor on the way. Null when one of them is unknown. */
  const reaching = (from: number): (number | null)[] => {
    const seen = new Set([from])
    for (const n of seen) if (n === from || !x.rails.has(n)) for (const next of across.get(n) ?? []) seen.add(next)
    return [...seen].flatMap((n) => {
      const rail = x.rails.get(n)
      if (rail) return [rail.volts]
      return x.nets.nets[n]!.pins.filter((p) => isOutput(x, p)).map((p) => p.pin.maxVolts ?? null)
    })
  }
  return (c, color) => {
    const [a, b] = [x.net(c.id, color).index, x.net(c.id, c.kind === 'led' ? 'K' : 'COM').index]
    if (a === b || x.shorted.has(a) || x.shorted.has(b)) return null
    const one = reaching(a), two = reaching(b), all = [...one, ...two]
    if (!one.length || !two.length || all.every((v) => v === 0)) return null
    // Blue, white and the green of RGB LEDs need about 3 V themselves: at 3.3 V, next to nothing is left to limit.
    const hungry = ['G', 'B'].includes(color) || ['bleue', 'blanche'].includes(c.value)
    if (hungry && all.every((v) => v !== null && v <= 3.4)) return null
    const volts = all.filter((v) => v !== null)
    return volts.length < all.length ? 5 : Math.max(0, ...volts) - Math.min(0, ...volts)
  }
}
