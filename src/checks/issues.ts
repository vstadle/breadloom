import { defOf, fold } from '../catalog/index.ts'
import { isGroundName, isSupplyName } from '../catalog/module.ts'
import { key } from '../core/geometry.ts'
import { computeNets, drawnNets, pinKey, tiedPins, UnionFind, type Net, type Netlist, type NetPin } from '../core/nets.ts'
import { fieldOf, partOf } from '../parts/index.ts'
import type { I2cAddress } from '../parts/part.ts'
import type { Component, Id, NetLabel, PinDef, Point, SchematicDoc, SymbolDef } from '../core/types.ts'
import { formatQuantity, parseQuantity } from '../core/units.ts'
import { MARGIN, zenerVolts } from '../simulation/models.ts'
import { contactsOf } from '../wiring/nets.ts'
import { leds, overvoltages } from './computed.ts'

/** error: breaks something or can't work. warning: probably a mistake. info: worth knowing. */
export type Level = 'error' | 'warning' | 'info'

export interface Issue {
  /** Stays the same as long as the problem does: this is what the schematic remembers once the issue is ignored. */
  readonly id: string
  readonly level: Level
  readonly title: string
  /** What happens, then what to do. */
  readonly detail: string
  /** Where to look. */
  readonly pins: readonly { readonly component: Id; readonly pin: string }[]
  /** Wires and labels concerned, in either view. */
  readonly items?: readonly Id[]
}

// ------------------------------------------------------------------------------------------------------- vocabulary

export const list = (words: readonly string[]): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} et ${words.at(-1)}`
const upper = (text: string): string => text[0]!.toUpperCase() + text.slice(1)
const quoted = (word: string): string => `«\u00a0${word}\u00a0»`
export const inVolts = (v: number): string => formatQuantity(v, 'V').replace('-', '−')

/** "+3V3" -> 3.3, "-12V" -> -12, "VCC" -> null. The V is required: the pins of many parts are just numbered. */
export function voltsOf(name: string): number | null {
  if (/^vbus$/i.test(name.trim())) return 5 // the supply of a USB socket
  const m = /^([+\-−]?)(\d+(?:[.,]\d+)?V|\d+V\d+)$/i.exec(name.trim())
  const volts = m && parseQuantity(m[2]!.toUpperCase())
  return volts === null ? null : m![1] === '-' || m![1] === '−' ? -volts : volts
}

/** Batteries and regulators are never exact: 3 V and 3.3 V are the same supply, 3.3 V and 5 V are not. */
const near = (a: number, b: number, share = 0.15): boolean => Math.abs(a - b) <= share * Math.max(Math.abs(a), Math.abs(b))

// ---------------------------------------------------------------------------------------------------------- circuit

/** A net held at a voltage. */
interface Rail {
  /** Null when the name doesn't tell, like VCC. Zero for the ground. */
  readonly volts: number | null
  readonly name: string
}

/** What holds a net at a voltage: a pin, a power symbol or a label. */
interface Source extends Rail {
  readonly pos: Point
  readonly pin?: NetPin
  readonly label?: Id
  /** Supply pin that may only receive: it is no proof that the net is powered. */
  readonly weak: boolean
}

const suppliesOf = (def: SymbolDef): Set<string> => new Set(def.pins.filter((p) => p.type === 'power_in').map((p) => p.name))

/**
 * Board that powers the others: a Raspberry Pi, an Arduino, an ESP32. The library doesn't tell the supplies a board
 * gives from those it takes, so a large part with several supplies counts as one.
 */
export const isBoard = (def: SymbolDef): boolean =>
  !def.netName && (def.pins.some((p) => p.type === 'power_out') || (def.pins.length >= 14 && suppliesOf(def).size > 1))
/** Part that has to be powered to work. */
export const isModule = (def: SymbolDef): boolean => !isBoard(def) && def.pins.some((p) => p.type === 'power_in')

function sourcesOf(doc: SchematicDoc, net: Net, labels: readonly NetLabel[]): Source[] {
  const found: Source[] = []
  const named = (name: string) => ({ name, volts: isGroundName(name) ? 0 : voltsOf(name) })
  for (const p of net.pins) {
    const c = doc.components[p.component]!
    const symbol = defOf(doc, c.kind).netName
    if (symbol) found.push({ ...named(symbol === 'value' ? c.value : symbol), pos: p.pos, pin: p, weak: false })
    else if (p.pin.type === 'ground') found.push({ name: p.pin.name, volts: 0, pos: p.pos, pin: p, weak: false })
    else if (p.pin.type === 'power_out' || p.pin.type === 'power_in') found.push({ ...named(p.pin.name), pos: p.pos, pin: p, weak: p.pin.type === 'power_in' })
  }
  for (const l of labels) if (isGroundName(l.name) || isSupplyName(l.name) || voltsOf(l.name) !== null) found.push({ ...named(l.name), pos: l.pos, label: l.id, weak: false })
  return found
}

function clash(a: Source, b: Source): boolean {
  if ((a.volts === 0) !== (b.volts === 0)) return true
  if (a.volts === null || b.volts === null || near(a.volts, b.volts)) return false
  // A supply pin gives its voltage by its name alone: only trust it against another pin of the same part.
  return a.weak || b.weak ? a.weak && b.weak && a.pin!.component === b.pin!.component : true
}

/** The two sources that clash, the closest to each other on the sheet: the faulty wire is most likely between them. */
function closestClash(sources: readonly Source[]): readonly [Source, Source] | null {
  let best: { pair: [Source, Source]; d: number } | null = null
  for (const [i, a] of sources.entries()) {
    for (const b of sources.slice(0, i)) {
      if (!clash(a, b)) continue
      const d = Math.abs(a.pos.x - b.pos.x) + Math.abs(a.pos.y - b.pos.y)
      if (!best || d < best.d) best = { pair: Math.abs(a.volts ?? 1) >= Math.abs(b.volts ?? 1) ? [a, b] : [b, a], d }
    }
  }
  return best && best.pair
}

/** The nets of a document with the voltages their pins and names announce. The simulation starts from it too. */
export class Circuit {
  readonly doc: SchematicDoc
  readonly nets: Netlist
  readonly parts: readonly Component[]
  readonly rails = new Map<number, Rail>()
  /** Nets where two supplies meet. Nothing else can be said about them. */
  readonly shorted = new Map<number, readonly [Source, Source]>()

  constructor(doc: SchematicDoc) {
    this.doc = doc
    this.nets = computeNets(doc)
    this.parts = Object.values(doc.components).filter((c) => !defOf(doc, c.kind).netName)
    const labels = labelsByNet(doc, this.nets)
    let drawn: Netlist | null = null
    for (const net of this.nets.nets) {
      const sources = sourcesOf(doc, net, labels.get(net.index) ?? [])
      const pair = closestClash(sources)
      if (pair) {
        drawn ??= drawnNets(doc)
        this.shorted.set(net.index, closestDrawnClash(doc, drawn, net) ?? pair)
        continue
      }
      const strong = sources.filter((s) => !s.weak)
      const boards = sources.filter((s) => s.weak && s.volts !== null && isBoard(this.def(s.pin!.component))).sort((a, b) => b.volts! - a.volts!)
      const rail = strong.find((s) => s.volts !== null) ?? strong[0] ?? boards[0]
      if (rail) this.rails.set(net.index, rail)
    }
    this.followBatteries()
  }

  def(id: Id): SymbolDef { return defOf(this.doc, this.doc.components[id]!.kind) }
  net(id: Id, pin: string): Net { return this.nets.nets[this.nets.ofPin.get(pinKey(id, pin))!]! }
  rail(id: Id, pin: string): Rail | undefined { return this.rails.get(this.net(id, pin).index) }

  /** "U2 (ADS1015)" for a module, "R1" for the rest. */
  name(id: Id): string {
    const c = this.doc.components[id]!
    const model = this.def(id).value.type === 'text' ? c.value.replace(/\s*\(.*$/, '').trim() : ''
    return model && model !== c.ref ? `${c.ref} (${model.length > 26 ? `${model.slice(0, 25).trim()}…` : model})` : c.ref
  }

  /** True when a pin leads to something else than the pins it is already joined to inside its part. */
  connected(id: Id, pin: PinDef): boolean {
    const net = this.net(id, pin.id)
    if (net.named) return true
    const ties = tiedPins(this.def(id)).find((t) => t.includes(pin.id))
    return net.pins.some((p) => p.component !== id || (p.pin.id !== pin.id && !ties?.includes(p.pin.id)))
  }

  /** Marked as unused by the user. */
  unused(id: Id, pin: PinDef): boolean {
    const at = this.net(id, pin.id).pins.find((p) => p.component === id && p.pin.id === pin.id)!.pos
    return Object.values(this.doc.noConnects).some((p) => p.x === at.x && p.y === at.y)
  }

  inUse(id: Id): boolean { return this.def(id).pins.some((p) => this.connected(id, p)) }

  /**
   * Carries the known voltages across the batteries. A battery that nothing else holds takes its reference through a button
   * or a switch, as if it was closed: cells in a row, with the switch between them. Failing that, its − is the reference.
   */
  private followBatteries(): void {
    const batteries = this.parts.filter((c) => c.kind === 'battery').map((c) => ({ volts: parseQuantity(c.value), plus: this.net(c.id, '+').index, minus: this.net(c.id, '-').index }))
      .filter((b) => b.volts && b.plus !== b.minus && !this.shorted.has(b.plus) && !this.shorted.has(b.minus))
    const contacts = this.parts.filter((c) => c.kind === 'button' || c.kind === 'switch').map((c) => [this.net(c.id, '1').index, this.net(c.id, '2').index] as const)
    const at = (net: number) => this.rails.get(net)?.volts ?? null
    const found = new Set<number>()
    const set = (net: number, volts: number) => { found.add(net); this.rails.set(net, { volts, name: this.rails.get(net)?.name ?? inVolts(volts) }) }
    /** Voltage of the first net behind a contact that has one. */
    const across = (net: number, accept: (other: number) => boolean = () => true) =>
      contacts.flatMap(([a, b]) => (a === net ? [b] : b === net ? [a] : [])).filter((n) => at(n) !== null && accept(n)).map(at)[0] ?? null
    for (;;) {
      const next = batteries.find((b) => (at(b.plus) === null) !== (at(b.minus) === null))
      if (next) {
        if (at(next.plus) === null) set(next.plus, at(next.minus)! + next.volts!)
        else set(next.minus, at(next.plus)! - next.volts!)
        continue
      }
      const lost = batteries.filter((b) => at(b.minus) === null)
      if (!lost.length) return
      const below = lost.find((b) => across(b.minus) !== null)
      // A + that a contact joins to a supply of another voltage is a mistake to report, not a reference.
      const other = (n: number) => found.has(n) || at(n) === 0
      const above = lost.find((b) => across(b.plus, other) !== null)
      if (below) set(below.minus, across(below.minus)!)
      else if (above) set(above.plus, across(above.plus, other)!)
      else set(lost[0]!.minus, 0)
    }
  }
}

function labelsByNet(doc: SchematicDoc, nets: Netlist): Map<number, NetLabel[]> {
  const found = new Map<number, NetLabel[]>()
  for (const l of Object.values(doc.labels)) {
    const n = nets.ofPoint.get(key(l.pos))!
    found.set(n, [...(found.get(n) ?? []), l])
  }
  return found
}

/** A supply net often spans the whole sheet through its name: looks for the piece of it where the mistake is drawn. */
function closestDrawnClash(doc: SchematicDoc, drawn: Netlist, net: Net): readonly [Source, Source] | null {
  const labels = labelsByNet(doc, drawn)
  const pieces = new Set([...net.pins.map((p) => drawn.ofPin.get(pinKey(p.component, p.pin.id))!), ...net.wires.map((w) => drawn.ofWire.get(w)!)])
  for (const n of pieces) {
    const pair = closestClash(sourcesOf(doc, drawn.nets[n]!, labels.get(n) ?? []))
    if (pair) return pair
  }
  return null
}

const refs = (pins: readonly NetPin[]): Issue['pins'] => pins.map((p) => ({ component: p.component, pin: p.pin.id }))

// ------------------------------------------------------------------------------------------------------------ rules

function* shorts(x: Circuit): Generator<Issue> {
  const isPin = (s: Source) => s.pin && !x.def(s.pin.component).netName
  const said = (s: Source) => (isPin(s) ? `la broche ${s.name} de ${x.name(s.pin!.component)}` : s.volts === 0 ? 'la masse' : `l’alimentation ${s.name}`)
  for (const [a, b] of x.shorted.values()) {
    const [one, two] = isPin(a) ? [a, b] : [b, a]
    yield {
      id: `short:${[a, b].map((s) => (s.pin ? pinKey(s.pin.component, s.pin.pin.id) : s.label)).join('|')}`, level: 'error',
      title: `Court-circuit entre ${a.name} et ${b.name}`,
      detail: `${upper(said(one!))} touche ${said(two!)}. Enlève ce qui les relie avant de brancher.`,
      pins: refs([a, b].flatMap((s) => s.pin ?? [])), items: [a, b].flatMap((s) => s.label ?? []),
    }
  }
  for (const c of x.parts) {
    const pins = x.def(c.id).pins
    if (pins.length !== 2 || !(c.kind in NEEDED)) continue
    const [p, q] = pins as [PinDef, PinDef]
    const at = { pins: [{ component: c.id, pin: p.id }, { component: c.id, pin: q.id }] }
    const net = x.net(c.id, p.id)
    if (net === x.net(c.id, q.id)) {
      if (x.shorted.has(net.index)) continue
      yield c.kind === 'battery'
        ? { id: `bridge:${c.id}`, level: 'error', title: `Court-circuit de ${c.ref}`, detail: 'Ses deux bornes sont reliées entre elles. Enlève le fil qui les joint avant de brancher.', ...at }
        : { id: `bridge:${c.id}`, level: 'warning', title: `${c.ref} ne sert à rien`, detail: 'Ses deux pattes sont reliées entre elles. Sur une breadboard, place-les dans deux colonnes différentes.', ...at }
      continue
    }
    const a = x.rail(c.id, p.id), b = x.rail(c.id, q.id)
    if (!a || !b) continue
    const apart = (a.volts === 0) !== (b.volts === 0) || (a.volts !== null && b.volts !== null && !near(a.volts, b.volts))
    if (c.kind === 'battery') {
      const volts = parseQuantity(c.value)
      // Closer than elsewhere: a lithium battery of 3.7 V reaches 4.2 V, too much for a supply of 3.3 V.
      if (volts && a.volts !== null && b.volts !== null && !near(a.volts - b.volts, volts, 0.1)) {
        yield { id: `battery:${c.id}`, level: 'error', title: `${c.ref} (${inVolts(volts)}) est reliée à du ${inVolts(a.volts - b.volts)}`, detail: 'Deux alimentations différentes se touchent. Vérifie la valeur de la pile et son sens.', ...at }
      }
    } else if (apart && (c.kind === 'button' || c.kind === 'switch')) {
      yield {
        id: `press:${c.id}`, level: 'error', title: `${c.ref} fait un court-circuit une fois fermé`,
        detail: `Il relie directement ${a.name} et ${b.name}. Relie plutôt un côté à une entrée, ou ajoute une résistance.`, ...at,
      }
    } else if (apart && c.kind === 'diode') {
      const back = zenerVolts(c.value)
      const forward = a.volts === null ? b.volts === 0 : b.volts !== null && a.volts > b.volts
      const beyond = a.volts !== null && b.volts !== null && typeof back === 'number' && b.volts - a.volts > back * 1.1
      if (forward || beyond) {
        yield {
          id: `press:${c.id}`, level: 'error', title: `${c.ref} fait un court-circuit`,
          detail: `Rien ne limite le courant qu’elle laisse passer entre ${a.name} et ${b.name}. ${forward ? 'Retourne-la, ou ajoute' : 'Ajoute'} une résistance.`, ...at,
        }
      }
    }
  }
  for (const c of x.parts) {
    const ends = { npn: ['C', 'E'], nmos: ['D', 'S'] }[c.kind]
    if (!ends) continue
    const [a, b] = ends.map((p) => x.rail(c.id, p))
    if (!a || !b || x.net(c.id, ends[0]!) === x.net(c.id, ends[1]!)) continue
    if ((a.volts === 0) === (b.volts === 0) && (a.volts === null || b.volts === null || near(a.volts, b.volts))) continue
    yield {
      id: `press:${c.id}`, level: 'error', title: `${c.ref} fait un court-circuit quand il conduit`,
      detail: `Il relie directement ${a.name} et ${b.name}. Mets ce qu’il commande entre l’alimentation et lui.`, pins: ends.map((pin) => ({ component: c.id, pin })),
    }
  }
}

/** Signal pins that send the supply voltage of their module. The library doesn't say which pins are outputs. */
const SENDS = /^(echo|out|do|dout|ao|aout|txd?|txo|miso|sdo|int|irq)$/i

/** Signal that a module gives. */
export const sends = (x: Circuit, { component, pin }: NetPin): boolean =>
  isModule(x.def(component)) && (pin.type === 'output' || (pin.type === 'bidi' && SENDS.test(pin.name)))

/** Highest voltage a pin can put on its net. */
export function sent(x: Circuit, p: NetPin): number | null {
  const def = x.def(p.component)
  if (isBoard(def)) return p.pin.type === 'bidi' || p.pin.type === 'output' ? p.pin.maxVolts ?? null : null
  return sends(x, p) || (isModule(def) && p.pin.type === 'bidi' && p.pin.role) ? supplyVolts(x, p.component) : null
}

const supplyVolts = (x: Circuit, id: Id): number | null =>
  Math.max(...x.def(id).pins.filter((p) => p.type === 'power_in').map((p) => x.rail(id, p.id)?.volts ?? 0)) || null

/** What a pin accepts: its highest voltage, and the one from which it really is too much. Null when it isn't known. */
export function peak(x: Circuit, id: Id, pin: PinDef): { readonly max: number; readonly high: number } | null {
  if (pin.type === 'power_in') {
    // A name says what the pin is made for: a supply of 12 V is often a battery of 12.6 V.
    const named = voltsOf(pin.name)
    if (pin.maxVolts !== undefined) return { max: pin.maxVolts, high: pin.maxVolts * 1.02 }
    return named === null || named <= 0 ? null : { max: named, high: Math.max(named + MARGIN, named * 1.1) }
  }
  // The inputs of a sensor never accept more than what powers it.
  const max = pin.maxVolts ?? (pin.type === 'input' && isModule(x.def(id)) ? supplyVolts(x, id) : null)
  return max === null ? null : { max, high: max + MARGIN }
}

/** Too much, or below the ground, on a pin. `when` says which setting does it: "Quand S1 est fermé, ". */
export function overvoltage(x: Circuit, { component, pin }: Pick<NetPin, 'component' | 'pin'>, volts: number, max: number, when = ''): Issue {
  const supply = pin.type === 'power_in', start = when ? `${when}cette broche` : 'Cette broche'
  const said = volts < 0 ? `${start} reçoit une tension négative, qui abîme le composant. Vérifie le sens de la pile.`
    : supply && pin.maxVolts === undefined ? `${start} reçoit ${inVolts(volts)} : elle est prévue pour ${inVolts(max)}. Relie-la à une alimentation de la bonne tension.`
      : supply ? `${start} reçoit ${inVolts(volts)} : elle supporte ${inVolts(max)} au maximum. Prends une alimentation plus faible, ou un régulateur.`
        : `${start} reçoit ${inVolts(volts)} : elle supporte ${inVolts(max)} au maximum. Pars d’une alimentation de ${inVolts(max)}, ou abaisse la tension avec deux résistances en diviseur.`
  return { id: `volts:${pinKey(component, pin.id)}`, level: 'error', title: `${inVolts(volts)} sur ${pin.name} de ${x.name(component)}`, detail: said, pins: [{ component, pin: pin.id }] }
}

function* voltages(x: Circuit): Generator<Issue> {
  const senders = new Map<string, { from: NetPin; to: NetPin[]; volts: number; max: number }>()
  for (const net of x.nets.nets) {
    if (x.shorted.has(net.index)) continue
    const volts = x.rails.get(net.index)?.volts ?? null
    for (const p of net.pins) {
      const range = peak(x, p.component, p.pin)
      if (!range) continue
      const { max, high } = range
      if (volts !== null && (volts > high || volts < -MARGIN)) {
        yield overvoltage(x, p, volts, max)
        continue
      }
      for (const q of net.pins) {
        const v = q.component === p.component ? null : sent(x, q)
        if (v === null || v <= high) continue
        const pair = `${q.component}|${p.component}`
        senders.set(pair, { from: q, volts: v, max, to: [...(senders.get(pair)?.to ?? []), p] })
      }
    }
  }
  for (const [pair, { from, to, volts, max }] of senders) {
    const board = isBoard(x.def(from.component))
    yield {
      id: `level:${pair}`, level: 'warning', title: `${x.name(from.component)} peut envoyer ${inVolts(volts)} à ${x.name(to[0]!.component)}`,
      detail: `${list([...new Set(to.map((p) => p.pin.name))])} ${to.length > 1 ? 'supportent' : 'supporte'} ${inVolts(max)} au maximum. ${board ? 'Ajoute un convertisseur de niveau entre les deux cartes.' : `Alimente ${x.name(from.component)} en ${inVolts(max)} s’il l’accepte, ou abaisse ce signal.`}`,
      pins: [...refs([from]), ...refs(to)],
    }
  }
}

const isTx = (p: NetPin): boolean => /(^|\s)TX[DO0-3]?$/i.test(p.pin.name)

function* outputs(x: Circuit): Generator<Issue> {
  for (const net of x.nets.nets) {
    if (x.shorted.has(net.index)) continue
    const out = net.pins.filter((p) => p.pin.type === 'output')
    const said = (p: NetPin) => `${p.pin.name} de ${x.name(p.component)}`
    const rail = x.rails.get(net.index)
    const id = (pins: readonly NetPin[]) => pins.slice(0, 2).map((p) => pinKey(p.component, p.pin.id)).join('|')
    if (out.length && rail) {
      yield { id: `outrail:${id(out)}`, level: 'error', title: `Sortie reliée directement à ${rail.name}`, detail: `${list(out.map(said))} décide de sa propre tension : les deux se battent. Relie cette sortie à une entrée.`, pins: refs(out) }
    } else if (out.length > 1) {
      yield { id: `outputs:${id(out)}`, level: 'error', title: 'Deux sorties reliées ensemble', detail: `${list(out.map(said))} : quand l’une est haute et l’autre basse, elles se court-circuitent. Donne à chacune sa propre entrée.`, pins: refs(out) }
    }
    const tx = net.pins.filter(isTx)
    if (new Set(tx.map((p) => p.component)).size > 1 && !net.pins.some((p) => /RX[DI0-3]?$/i.test(p.pin.name))) {
      yield { id: `tx:${id(tx)}`, level: 'warning', title: 'TX relié à TX', detail: `${list(tx.map(said))} parlent sur le même fil. Croise les deux fils : le TX de l’un va au RX de l’autre.`, pins: refs(tx) }
    }
    const givers = [...new Map(net.pins.filter((p) => p.pin.type === 'power_out' && !x.def(p.component).netName).map((p) => [p.component, p])).values()]
    if (givers.length > 1) {
      yield {
        id: `givers:${id(givers)}`, level: 'warning', title: `Deux cartes fournissent ${givers[0]!.pin.name}`,
        detail: `${list(givers.map((p) => x.name(p.component)))} : si chacune a sa propre alimentation, sépare ces deux broches et ne relie que les masses.`, pins: refs(givers),
      }
    }
  }
}

/** Address of the usual sensors, from where their address pin goes. Left free, it is held low on these boards. */
const ADDRESSES: Readonly<Record<string, I2cAddress>> = {
  bmp280: { low: 0x76 },
  bmp280_6: { pin: 'SDO', low: 0x76, high: 0x77 },
  ads1015: { pin: 'ADDR', low: 0x48, high: 0x49, sda: 0x4a, scl: 0x4b },
  bh1750: { pin: 'ADDR', low: 0x23, high: 0x5c },
  ...fieldOf('address'),
}
const ADDRESS_PIN = /^(ad?[0-2]|addr?|adr|sa0|sdo)$/i
const hex = (n: number): string => `0x${n.toString(16)}`

/** Address of a module. A text stands for an unknown address: two equal texts are two parts set up the same way. */
function addressOf(x: Circuit, c: Component, sda: Net, scl: Net): number | string {
  const def = x.def(c.id)
  const known = ADDRESSES[c.kind]
  const goes = (pin: string): 'low' | 'high' | 'sda' | 'scl' | 'free' | 'other' => {
    const net = x.net(c.id, pin)
    if (net === sda || net === scl) return net === sda ? 'sda' : 'scl'
    if (!x.connected(c.id, def.pins.find((p) => p.id === pin)!)) return 'free'
    const rail = x.rails.get(net.index)
    if (rail) return rail.volts === 0 ? 'low' : 'high'
    return def.pins.some((p) => p.type === 'power_in' && x.net(c.id, p.id) === net) ? 'high' : 'other'
  }
  const state = known?.pin ? goes(known.pin) : 'free'
  if (known && state !== 'free' && state !== 'other' && known[state] !== undefined) return known[state]
  const written = /\b0x([0-7][0-9a-f])\b/i.exec(c.value)
  if (written) return parseInt(written[1]!, 16)
  if (known && state === 'free') return known.low
  return `${c.kind}:${def.pins.filter((p) => ADDRESS_PIN.test(p.name)).map((p) => goes(p.id)).join()}${state === 'other' ? c.id : ''}`
}

function* buses(x: Circuit): Generator<Issue> {
  const netsWith = (id: Id, role: 'sda' | 'scl') => new Set(x.def(id).pins.filter((p) => p.role === role && x.connected(id, p)).map((p) => x.net(id, p.id)))
  const talkers = x.parts.map((c) => ({ c, board: isBoard(x.def(c.id)), sda: netsWith(c.id, 'sda'), scl: netsWith(c.id, 'scl') }))
    .filter((t) => t.sda.size || t.scl.size).sort((a, b) => Number(b.board) - Number(a.board))
  const rolePins = (net: Net, id?: Id) => net.pins.filter((p) => p.pin.role && (!id || p.component === id))

  const joined = new Set<Net>()
  for (const t of talkers) {
    for (const net of t.sda) {
      if (!t.scl.has(net) || joined.has(net)) continue
      joined.add(net)
      if (x.shorted.has(net.index)) continue
      yield { id: `i2cjoined:${t.c.id}`, level: 'error', title: 'SDA et SCL sont reliés ensemble', detail: `Sur ${x.name(t.c.id)}, les deux fils de l’I2C se touchent. Sépare-les.`, pins: refs(rolePins(net, t.c.id)) }
    }
  }
  const swapped = new Set<Id>()
  for (const [i, t] of talkers.entries()) {
    const wrong = (a: Set<Net>, b: Set<Net>) => [...a].filter((n) => b.has(n) && !joined.has(n) && !x.shorted.has(n.index))
    for (const other of talkers.slice(0, i)) {
      const nets = swapped.has(other.c.id) ? [] : [...wrong(t.sda, other.scl), ...wrong(t.scl, other.sda)]
      if (!nets.length) continue
      swapped.add(t.c.id)
      yield {
        id: `i2cswap:${t.c.id}|${other.c.id}`, level: 'error', title: `SDA et SCL inversés sur ${x.name(t.c.id)}`,
        detail: `Ils sont croisés avec ceux de ${x.name(other.c.id)}. Relie SDA à SDA, et SCL à SCL.`,
        pins: refs(nets.flatMap((n) => [...rolePins(n, t.c.id), ...rolePins(n, other.c.id)])),
      }
      break
    }
  }

  const byAddress = new Map<string, { c: Component; address: number | string }[]>()
  for (const t of talkers) {
    if (t.board || swapped.has(t.c.id)) continue
    const [sda] = t.sda, [scl] = t.scl
    if (!sda || !scl || joined.has(sda)) continue
    const address = addressOf(x, t.c, sda, scl)
    const at = `${sda.index}/${scl.index}/${address}`
    byAddress.set(at, [...(byAddress.get(at) ?? []), { c: t.c, address }])
  }
  for (const same of byAddress.values()) {
    if (same.length < 2) continue
    const { c, address } = same[0]!
    const known = ADDRESSES[c.kind]
    const supply = x.def(c.id).pins.find((p) => p.type === 'power_in')!.name
    const sure = typeof address === 'number'
    yield {
      id: `address:${same.map((s) => s.c.id).join('|').slice(0, 180)}`, level: sure ? 'error' : 'warning',
      title: sure ? `Même adresse I2C : ${hex(address)}` : 'Même adresse I2C, sans doute',
      detail: `${list(same.map((s) => x.name(s.c.id)))} répondent en même temps. ${known?.pin && address === known.low ? `Relie ${known.pin} de l’un d’eux à ${supply} : il passe en ${hex(known.high!)}.`
        : 'Change l’adresse de l’un d’eux si sa carte le permet, puis écris-la dans sa valeur, par exemple (0x77).'}`,
      pins: same.flatMap((s) => refs(rolePins(sdaNet(x, s.c.id), s.c.id))),
    }
  }
}
const sdaNet = (x: Circuit, id: Id): Net => x.net(id, x.def(id).pins.find((p) => p.role === 'sda' && x.connected(id, p))!.id)

/** Parts a supply can go through. */
const PASSES = new Set(['button', 'switch', 'diode', 'npn', 'nmos', 'battery'])
const LOADS = new Set(['resistor', 'potentiometer', 'capacitor', 'led', 'led_rgb_ca', 'led_rgb_cc'])

/** Whether a supply, or the ground, can reach a net through this pin. When in doubt, yes. */
export function feeds(x: Circuit, p: NetPin, ground: boolean): boolean {
  const { kind } = x.doc.components[p.component]!
  const def = x.def(p.component)
  if (def.netName || LOADS.has(kind)) return false
  if (PASSES.has(kind) || kind.startsWith('conn:') || !(isBoard(def) || isModule(def))) return true
  if (isBoard(def)) return p.pin.type !== 'input' && p.pin.type !== 'nc'
  return !ground && (p.pin.type === 'bidi' || p.pin.type === 'output')
}

interface Giver { readonly c: Component; readonly pin: PinDef }
export const noSourceId = ({ c, pin }: Giver): string => `nosource:${pinKey(c.id, pin.id)}`

/** A net that a name says is powered, while the board of the sheet that gives this voltage is not connected to it. */
export function absentGiver(x: Circuit, net: Net): Giver | null {
  const rail = x.rails.get(net.index)
  if (!rail || rail.volts === null) return null
  const volts = rail.volts
  if (net.pins.some((p) => !x.def(p.component).netName && feeds(x, p, volts === 0))) return null
  const gives = (c: Component, p: PinDef): boolean => {
    if (volts === 0) return c.kind === 'battery' ? p.id === '-' : p.type === 'ground'
    const given = c.kind === 'battery' ? (p.id === '+' ? parseQuantity(c.value) : null) : p.type === 'power_out' || p.type === 'power_in' ? voltsOf(p.name) : null
    return given !== null && near(given, volts, 0.05)
  }
  return x.parts.filter((c) => (c.kind === 'battery' || isBoard(x.def(c.id))) && x.inUse(c.id))
    .flatMap((c) => x.def(c.id).pins.filter((pin) => gives(c, pin)).slice(0, 1).map((pin) => ({ c, pin })))[0] ?? null
}

function* supplies(x: Circuit): Generator<Issue> {
  for (const c of x.parts) {
    const def = x.def(c.id)
    if (!isModule(def) || !x.inUse(c.id)) continue
    const missing = (type: 'power_in' | 'ground') => {
      const pins = def.pins.filter((p) => p.type === type)
      return pins.length && !pins.some((p) => x.connected(c.id, p) || x.unused(c.id, p)) ? pins[0]! : null
    }
    const pins = [missing('power_in'), missing('ground')].filter((p) => p !== null)
    if (pins.length) {
      yield {
        id: `power:${c.id}`, level: 'warning', title: `${x.name(c.id)} n’est pas alimenté`,
        detail: `${list(pins.map((p) => p.name))} ${pins.length > 1 ? 'ne sont reliés' : 'n’est relié'} à rien.`, pins: pins.map((p) => ({ component: c.id, pin: p.id })),
      }
    }
  }
  for (const net of x.nets.nets) {
    if (x.shorted.has(net.index)) continue
    const rail = net.named ? x.rails.get(net.index) : undefined
    const real = net.pins.filter((p) => !x.def(p.component).netName)
    if (rail && real.length) {
      const giver = absentGiver(x, net)
      if (!giver) continue
      const board = x.name(giver.c.id)
      yield {
        id: noSourceId(giver), level: 'warning', pins: [{ component: giver.c.id, pin: giver.pin.id }],
        ...(rail.volts === 0 ? { title: `La masse de ${board} n’est pas reliée`, detail: `Relie sa broche ${giver.pin.name} à la masse du circuit : elle doit être commune à tous.` }
          : { title: `Rien ne fournit le ${rail.name}`, detail: `La broche ${giver.pin.name} de ${board} n’y est pas reliée. Relie-la, ou ignore cette alerte si l’alimentation vient d’ailleurs.` }),
      }
      continue
    }
    if (rail) continue
    for (const type of ['power_in', 'ground'] as const) {
      const takers = real.filter((p) => p.pin.type === type && isModule(x.def(p.component)))
      const others = new Set(takers.map((p) => p.component))
      if (others.size < 2) continue // alone, it is reported as connected to nothing, or something else powers it
      const fed = real.some((p) => feeds(x, p, type === 'ground') && !others.has(p.component)) || real.some((p) => x.doc.components[p.component]!.kind === 'resistor')
      if (fed) continue
      yield {
        id: `nofeed:${pinKey(takers[0]!.component, takers[0]!.pin.id)}`, level: 'warning', title: 'Des modules sans alimentation',
        detail: `${list(takers.map((p) => `${p.pin.name} de ${x.name(p.component)}`))} ne sont reliés qu’entre eux.`, pins: refs(takers),
      }
    }
  }
}

interface Ground { readonly component: Id; readonly pin: string; readonly pos: Point }
/** Two circuits that nothing joins by their grounds, while one commands or feeds the other. */
export interface ApartGrounds { readonly a: Ground; readonly b: Ground }
/** Ends of a part that lead a current on. The base or the gate of a transistor only commands. */
const LEADS: Readonly<Record<string, readonly string[]>> = {
  resistor: ['1', '2'], potentiometer: ['1', 'W', '2'], led: ['A', 'K'], led_rgb_ca: ['COM', 'R', 'G', 'B'], led_rgb_cc: ['COM', 'R', 'G', 'B'],
  diode: ['A', 'K'], button: ['1', '2'], switch: ['1', '2'], battery: ['+', '-'], npn: ['C', 'E'], nmos: ['D', 'S'], capacitor: [],
}
/** The contacts of a relay are apart from the rest of its board. */
const RELAY = /^(com|no|nc)\d*$/i
export const apartId = ({ a, b }: ApartGrounds): string => `apart:${[a.component, b.component].sort().join('|')}`
const apartCache = new WeakMap<Circuit, readonly ApartGrounds[]>()

export function apartGrounds(x: Circuit): readonly ApartGrounds[] {
  let found = apartCache.get(x)
  if (!found) apartCache.set(x, (found = findApartGrounds(x)))
  return found
}
function findApartGrounds(x: Circuit): readonly ApartGrounds[] {
  const uf = new UnionFind()
  const at = (id: Id, pin: string) => String(x.net(id, pin).index)
  const join = (nets: readonly string[]) => { for (const n of nets) uf.union(nets[0]!, n) }
  const used = x.parts.filter((c) => x.inUse(c.id))
  const groundOf = (c: Component) => { const pins = x.def(c.id).pins.filter((p) => p.type === 'ground'); return pins.find((p) => x.connected(c.id, p)) ?? pins[0] }
  for (const c of used) {
    const def = x.def(c.id)
    if (LEADS[c.kind]) join(LEADS[c.kind]!.map((p) => at(c.id, p)))
    else if (isBoard(def)) join(def.pins.filter((p) => p.type === 'ground' || p.type === 'power_in' || p.type === 'power_out').map((p) => at(c.id, p.id)))
    else if (!groundOf(c)) join(def.pins.map((p) => at(c.id, p.id))) // unknown inside: when in doubt, it joins them
  }
  const grounds = x.nets.nets.filter((n) => n.names.some(isGroundName)).map((n) => String(n.index))
  join(grounds)
  /** What supplies each circuit. */
  const holders = new Map<string, Ground>()
  const holder = (c: Component, pin: string) => {
    const net = x.net(c.id, pin), root = uf.find(String(net.index))
    if (!holders.has(root)) holders.set(root, { component: c.id, pin, pos: net.pins.find((p) => p.component === c.id && p.pin.id === pin)!.pos })
  }
  for (const c of used) if (isBoard(x.def(c.id)) && groundOf(c)) holder(c, groundOf(c)!.id)
  for (const c of used) if (c.kind === 'battery') holder(c, '-')
  // A supply given by its name alone is measured from the named ground.
  for (const n of x.nets.nets) if (n.named && grounds.length && x.rails.get(n.index) && !holders.has(uf.find(String(n.index)))) join([grounds[0]!, String(n.index)])
  for (const [root, h] of [...holders]) if (!holders.has(uf.find(root))) holders.set(uf.find(root), h)

  const claims = new Map<string, { hard: Set<string>; soft: Set<string> }>()
  const claim = (net: string, ref: string, how: 'hard' | 'soft') => {
    const root = uf.find(net), all = claims.get(root) ?? { hard: new Set(), soft: new Set() }
    claims.set(root, all)
    all[how].add(uf.find(ref))
  }
  for (const c of used) {
    const def = x.def(c.id), control = { npn: ['B', 'E'], nmos: ['G', 'S'] }[c.kind]
    if (control) claim(at(c.id, control[0]!), at(c.id, control[1]!), 'hard')
    const ground = LEADS[c.kind] ? undefined : groundOf(c), board = isBoard(def)
    if (!ground || (!board && !x.connected(c.id, ground))) continue
    for (const p of def.pins) {
      const signal = p.type === 'bidi' || p.type === 'input' || p.type === 'output'
      if (!(signal || (p.type === 'power_in' && !board)) || !x.connected(c.id, p) || RELAY.test(p.name)) continue
      claim(at(c.id, p.id), at(c.id, ground.id), board || !signal ? 'hard' : 'soft')
    }
  }
  const pairs = new Map<string, ApartGrounds>()
  for (const [root, { hard, soft }] of claims) {
    if (!hard.size) continue
    const [a, ...others] = [...new Set([...hard, ...soft, root])].flatMap((r) => holders.get(r) ?? [])
    for (const b of others) {
      const [one, two] = x.doc.components[a!.component]!.kind === 'battery' ? [b, a!] : [a!, b]
      pairs.set([one.component, two.component].sort().join('|'), { a: one, b: two })
    }
  }
  return [...pairs.values()]
}

function* grounds(x: Circuit): Generator<Issue> {
  for (const pair of apartGrounds(x)) {
    const { a, b } = pair
    const said = (g: Ground) => (x.doc.components[g.component]!.kind === 'battery' ? `le − de ${x.name(g.component)}` : `un GND de ${x.name(g.component)}`)
    yield {
      id: apartId(pair), level: 'warning', title: `Les masses de ${x.name(a.component)} et ${x.name(b.component)} ne sont pas reliées`,
      detail: `Sans masse commune, l’un ne peut rien commander à l’autre. Relie ${said(a)} et ${said(b)}, ou ignore cette alerte s’ils le sont ailleurs.`, pins: [a, b].map(({ component, pin }) => ({ component, pin })),
    }
  }
}

/** Pins a part can't work without: at least one of each group. */
const NEEDED: Readonly<Record<string, readonly (readonly string[])[]>> = {
  resistor: [['1'], ['2']], capacitor: [['1'], ['2']], button: [['1'], ['2']], switch: [['1'], ['2']],
  led: [['A'], ['K']], diode: [['A'], ['K']], battery: [['+'], ['-']], npn: [['B'], ['C'], ['E']], nmos: [['G'], ['D'], ['S']],
  potentiometer: [['W'], ['1', '2']], led_rgb_ca: [['COM'], ['R', 'G', 'B']], led_rgb_cc: [['COM'], ['R', 'G', 'B']],
}

function* looseEnds(x: Circuit): Generator<Issue> {
  const { doc, nets } = x
  for (const c of x.parts) {
    const def = x.def(c.id)
    const roles = isModule(def) ? (['sda', 'scl'] as const).map((r) => def.pins.filter((p) => p.role === r).map((p) => p.id)).filter((g) => g.length) : []
    const groups = NEEDED[c.kind] ?? (roles.length === 2 ? roles : [])
    const pinOf = (id: string) => def.pins.find((p) => p.id === id)!
    const linked = (id: string) => x.connected(c.id, pinOf(id))
    if (!groups.some((g) => g.some(linked))) continue // just placed, not wired yet
    // A pin with a wire that leads nowhere is reported with its wire.
    const free = groups.filter((g) => !g.some((id) => linked(id) || x.unused(c.id, pinOf(id)) || x.net(c.id, id).wires.length)).map((g) => pinOf(g[0]!))
    if (!free.length) continue
    const names = free.map((p) => p.name).filter((n) => !/^\d$/.test(n))
    yield {
      id: `free:${c.id}`, level: 'warning', title: `${x.name(c.id)} : ${free.length > 1 ? 'des pattes' : 'une patte'} en l’air`,
      detail: `${names.length ? `${list(names)} ${names.length > 1 ? 'ne sont reliées' : 'n’est reliée'}` : 'Elle n’est reliée'} à rien.`, pins: free.map((p) => ({ component: c.id, pin: p.id })),
    }
  }

  const open = new Set(nets.openWireEnds.map(key))
  for (const w of Object.values(doc.wires)) {
    if (!open.has(key(w.points[0]!)) && !open.has(key(w.points.at(-1)!))) continue
    yield { id: `wire:${w.id}`, level: 'warning', title: 'Un fil ne mène nulle part', detail: 'Relie son bout libre à une broche, ou supprime-le.', pins: [], items: [w.id] }
  }
  const lone = new Map<string, { label: NetLabel; pins: readonly NetPin[] }[]>()
  for (const label of Object.values(doc.labels)) {
    const { pins } = nets.nets[nets.ofPoint.get(key(label.pos))!]!
    const inside = pins[0] && tiedPins(x.def(pins[0].component)).find((t) => t.includes(pins[0]!.pin.id))
    if (pins.some((p) => p.component !== pins[0]!.component || (p.pin.id !== pins[0]!.pin.id && !inside?.includes(p.pin.id)))) continue
    lone.set(fold(label.name), [...(lone.get(fold(label.name)) ?? []), { label, pins: pins.slice(0, 1) }])
  }
  for (const found of lone.values()) {
    const names = [...new Set(found.map((f) => f.label.name))].map(quoted)
    yield {
      id: `label:${found.slice(0, 4).map((f) => f.label.id).join('|')}`, level: 'warning',
      ...(names.length > 1 ? { title: `${list(names)} ne sont pas reliés`, detail: 'Pour relier deux fils, écris exactement le même nom, majuscules comprises.' }
        : { title: `${names[0]} ne mène nulle part`, detail: 'Aucune autre broche ne porte ce nom. Écris-le aussi sur l’autre fil à relier.' }),
      pins: found.flatMap((f) => refs(f.pins)), items: found.map((f) => f.label.id),
    }
  }

  const { nodeAt, legsAtNode } = contactsOf(doc)
  const jumpers = Object.values(doc.wiring.wires).map((w) => ({ w, ends: [nodeAt(w.points[0]!), nodeAt(w.points.at(-1)!)] }))
  const touching = new Map<string, number>()
  for (const { ends } of jumpers) for (const n of ends) touching.set(n, (touching.get(n) ?? 0) + 1)
  for (const { w, ends } of jumpers) {
    if (!ends.some((n) => touching.get(n) === 1 && !legsAtNode.has(n))) continue
    yield { id: `jumper:${w.id}`, level: 'warning', title: 'Un fil du câblage ne relie rien', detail: 'Rien d’autre n’est branché dans la même colonne que l’un de ses bouts. Vérifie le trou, ou supprime le fil.', pins: [], items: [w.id] }
  }
}

/** Pins of a board that are brought out but that it needs for itself, like those of the memory of an ESP32. */
function* reserved(x: Circuit): Generator<Issue> {
  for (const c of x.parts) {
    if (!partOf(c.kind)) continue // elsewhere, "NC" only says that the pin leads nowhere
    const used = x.def(c.id).pins.filter((p) => p.type === 'nc' && x.connected(c.id, p))
    if (used.length) {
      yield {
        id: `reserved:${c.id}`, level: 'error', title: `${list(used.map((p) => p.name))} de ${x.name(c.id)} : ne rien brancher`,
        detail: 'La carte s’en sert pour sa mémoire. Un fil à cet endroit l’empêche de démarrer : prends une autre broche.', pins: used.map((p) => ({ component: c.id, pin: p.id })),
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------- results

const cache = new WeakMap<SchematicDoc, readonly Issue[]>()
const RANK: Record<Level, number> = { error: 0, warning: 1, info: 2 }

/** Everything that looks wrong in the circuit, the most serious first, including what the user chose to ignore. */
export function findIssues(doc: SchematicDoc): readonly Issue[] {
  let issues = cache.get(doc)
  if (!issues) {
    const x = new Circuit(doc)
    issues = [shorts, voltages, overvoltages, outputs, buses, supplies, grounds, looseEnds, leds, reserved].flatMap((rule) => [...rule(x)]).sort((a, b) => RANK[a.level] - RANK[b.level])
    cache.set(doc, issues)
  }
  return issues
}

export const ignoreIssue = (doc: SchematicDoc, id: string): SchematicDoc =>
  doc.ignoredIssues.includes(id) ? doc : { ...doc, ignoredIssues: [...doc.ignoredIssues, id] }
export const restoreIssue = (doc: SchematicDoc, id: string): SchematicDoc =>
  ({ ...doc, ignoredIssues: doc.ignoredIssues.filter((i) => i !== id) })
