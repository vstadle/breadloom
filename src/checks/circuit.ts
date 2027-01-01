import { defOf, isReal, netNameOf, pinsOf } from '../catalog/index.ts'
import { isGroundName, isSupplyName } from '../catalog/module.ts'
import { key } from '../core/geometry.ts'
import { computeNets, drawnNets, pinKey, tiedPins, UnionFind, type Net, type NetPin, type Netlist } from '../core/nets.ts'
import type { Component, Id, NetLabel, PinDef, Point, SchematicDoc, SymbolDef } from '../core/types.ts'
import { formatQuantity, parseQuantity } from '../core/units.ts'
import { basicOf } from '../parts/basics.ts'
import { MARGIN } from '../simulation/models.ts'

/** What the pins and the names of a schematic say about its voltages. The alerts and the simulation both start from it. */

export const inVolts = (v: number): string => formatQuantity(v, 'V').replace('-', '−')

/** "+3V3" -> 3.3, "-12V" -> -12, "VCC" -> null. The V is required: the pins of many parts are just numbered. */
export function voltsOf(name: string): number | null {
  if (/^vbus$/i.test(name.trim())) return 5 // the supply of a USB socket
  const m = /^([+\-−]?)(\d+(?:[.,]\d+)?V|\d+V\d+)$/i.exec(name.trim())
  const volts = m && parseQuantity(m[2]!.toUpperCase())
  return volts === null ? null : m![1] === '-' || m![1] === '−' ? -volts : volts
}

/** Batteries and regulators are never exact: 3 V and 3.3 V are the same supply, 3.3 V and 5 V are not. */
export const near = (a: number, b: number, share = 0.15): boolean => Math.abs(a - b) <= share * Math.max(Math.abs(a), Math.abs(b))

// ------------------------------------------------------------------------------------------------------------ circuit

/** A net held at a voltage. */
export interface Rail {
  /** Null when the name doesn't tell, like VCC. Zero for the ground. */
  readonly volts: number | null
  readonly name: string
}

/** What holds a net at a voltage: a pin, a power symbol or a label. */
export interface Source extends Rail {
  readonly pos: Point
  readonly pin?: NetPin
  readonly label?: Id
  /** Supply pin that may only receive: it is no proof that the net is powered. */
  readonly weak: boolean
}

const suppliesOf = (def: SymbolDef): Set<string> => new Set(def.pins.filter((p) => p.type === 'power_in').map((p) => p.name))

/** What a symbol is for, found once: it is asked for each pin of each net. */
const roles = new WeakMap<SymbolDef, 'board' | 'module' | 'other'>()
function roleOf(def: SymbolDef): 'board' | 'module' | 'other' {
  let role = roles.get(def)
  if (!role) {
    const gives = !def.netName && (def.pins.some((p) => p.type === 'power_out') || (def.pins.length >= 14 && suppliesOf(def).size > 1))
    roles.set(def, (role = gives ? 'board' : def.pins.some((p) => p.type === 'power_in') ? 'module' : 'other'))
  }
  return role
}

/**
 * Board that powers the others: a Raspberry Pi, an Arduino, an ESP32. The library doesn't tell the supplies a board
 * gives from those it takes, so a large part with several supplies counts as one.
 */
export const isBoard = (def: SymbolDef): boolean => roleOf(def) === 'board'

/** Part that has to be powered to work. */
export const isModule = (def: SymbolDef): boolean => roleOf(def) === 'module'

function sourcesOf(doc: SchematicDoc, net: Net, labels: readonly NetLabel[]): Source[] {
  const found: Source[] = []
  const named = (name: string) => ({ name, volts: isGroundName(name) ? 0 : voltsOf(name) })
  for (const p of net.pins) {
    const c = doc.components[p.component]!
    const name = netNameOf(doc, c)
    if (name !== undefined) found.push({ ...named(name), pos: p.pos, pin: p, weak: false })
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

/** The highest voltage first. */
const inOrder = (a: Source, b: Source): readonly [Source, Source] => (Math.abs(a.volts ?? 1) >= Math.abs(b.volts ?? 1) ? [a, b] : [b, a])

/** Sources of a net that are compared two by two. A sheet drawn by hand has far fewer. */
const MANY = 300

/** The two sources that clash, the closest to each other on the sheet: the faulty wire is most likely between them. */
function closestClash(sources: readonly Source[]): readonly [Source, Source] | null {
  if (sources.length > MANY) return anyClash(sources)
  let best: readonly [Source, Source] | null = null, least = Infinity
  for (const [i, a] of sources.entries()) {
    for (let j = 0; j < i; j++) {
      const b = sources[j]!
      if (!clash(a, b)) continue
      const d = Math.abs(a.pos.x - b.pos.x) + Math.abs(a.pos.y - b.pos.y)
      if (d < least) { best = inOrder(a, b); least = d }
    }
  }
  return best
}

/** Two sources that clash, if there are any, without comparing them all: the lowest and the highest voltages clash if any two do. */
function anyClash(sources: readonly Source[]): readonly [Source, Source] | null {
  const ground = sources.find((s) => s.volts === 0), supply = sources.find((s) => s.volts !== 0)
  if (ground && supply) return inOrder(supply, ground)
  /** Supply pins only clash with those of the same part: see clash. */
  const groups = new Map<Id | undefined, { low: Source; high: Source }>()
  for (const s of sources) {
    if (!s.volts) continue
    const of = s.weak ? s.pin!.component : undefined, group = groups.get(of)
    if (!group) groups.set(of, { low: s, high: s })
    else if (s.volts < group.low.volts!) group.low = s
    else if (s.volts > group.high.volts!) group.high = s
  }
  for (const { low, high } of groups.values()) if (clash(low, high)) return inOrder(high, low)
  return null
}

/** The nets of a document with the voltages their pins and names announce. The simulation starts from it too. */
export class Circuit {
  readonly doc: SchematicDoc
  readonly nets: Netlist
  readonly parts: readonly Component[]
  readonly rails = new Map<number, Rail>()
  /** Nets where two supplies meet. Nothing else can be said about them. */
  readonly shorted = new Map<number, readonly [Source, Source]>()
  /** Set when there was too much to look at: some alerts are missing. */
  isPartial = false
  // Found once each, when they are first asked for: a net with a thousand pins asks for them a thousand times.
  private readonly defs = new Map<string, SymbolDef>()
  private readonly names = new Map<Id, string>()
  private readonly linked = new Map<Id, ReadonlySet<string>>()
  private readonly supplies = new Map<Id, number | null>()
  private crossed: ReadonlySet<string> | null = null

  constructor(doc: SchematicDoc) {
    this.doc = doc
    this.nets = computeNets(doc)
    this.parts = Object.values(doc.components).filter((c) => isReal(doc, c))
    const labels = labelsByNet(doc, this.nets)
    let drawn: { nets: Netlist; labels: Map<number, NetLabel[]> } | null = null
    for (const net of this.nets.nets) {
      const sources = sourcesOf(doc, net, labels.get(net.index) ?? [])
      const pair = closestClash(sources)
      if (pair) {
        if (!drawn) {
          const nets = drawnNets(doc)
          drawn = { nets, labels: labelsByNet(doc, nets) }
        }
        this.shorted.set(net.index, closestDrawnClash(doc, drawn.nets, drawn.labels, net) ?? pair)
        continue
      }
      const strong = sources.filter((s) => !s.weak)
      const boards = sources.filter((s) => s.weak && s.volts !== null && isBoard(this.def(s.pin!.component))).sort((a, b) => b.volts! - a.volts!)
      const rail = strong.find((s) => s.volts !== null) ?? strong[0] ?? boards[0]
      if (rail) this.rails.set(net.index, rail)
    }
    this.followBatteries()
  }

  def(id: Id): SymbolDef {
    const { kind } = this.doc.components[id]!
    let def = this.defs.get(kind)
    if (!def) this.defs.set(kind, (def = defOf(this.doc, kind)))
    return def
  }
  net(id: Id, pin: string): Net { return this.nets.nets[this.nets.ofPin.get(pinKey(id, pin))!]! }
  rail(id: Id, pin: string): Rail | undefined { return this.rails.get(this.net(id, pin).index) }

  /** "U2 (ADS1015)" for a module, "R1" for the rest. */
  name(id: Id): string {
    let name = this.names.get(id)
    if (name === undefined) {
      const c = this.doc.components[id]!
      const model = this.def(id).value.type === 'text' ? c.value.replace(/\s*\(.*$/, '').trim() : ''
      name = model && model !== c.ref ? `${c.ref} (${model.length > 26 ? `${model.slice(0, 25).trim()}…` : model})` : c.ref
      this.names.set(id, name)
    }
    return name
  }

  /** True when a pin leads to something else than the pins it is already joined to inside its part. */
  connected(id: Id, pin: PinDef): boolean { return this.linksOf(id).has(pin.id) }

  /** The connected pins of a part. */
  private linksOf(id: Id): ReadonlySet<string> {
    let linked = this.linked.get(id)
    if (!linked) {
      const { pins } = this.def(id)
      /** How many pins of the part are on each net. Those joined inside it are always together. */
      const own = new Map<Net, number>()
      for (const p of pins) own.set(this.net(id, p.id), (own.get(this.net(id, p.id)) ?? 0) + 1)
      const led = new Set([...own.keys()].filter((net) => net.named || net.pins.some((p) => p.component !== id)))
      const joined = new Map(tiedPins(this.def(id)).flatMap((t) => t.map((p) => [p, t.length] as const)))
      linked = new Set(pins.filter((p) => led.has(this.net(id, p.id)) || own.get(this.net(id, p.id))! > (joined.get(p.id) ?? 1)).map((p) => p.id))
      this.linked.set(id, linked)
    }
    return linked
  }

  /** Marked as unused by the user. */
  unused(id: Id, pin: PinDef): boolean {
    this.crossed ??= new Set(Object.values(this.doc.noConnects).map(key))
    return this.crossed.has(key(pinsOf(this.doc, this.doc.components[id]!).find((p) => p.def.id === pin.id)!.pos))
  }

  inUse(id: Id): boolean { return this.linksOf(id).size > 0 }

  /** Highest voltage among the supplies of a module. Null when none is known. */
  supplyVolts(id: Id): number | null {
    let volts = this.supplies.get(id)
    if (volts === undefined) {
      volts = Math.max(...this.def(id).pins.filter((p) => p.type === 'power_in').map((p) => this.rail(id, p.id)?.volts ?? 0)) || null
      this.supplies.set(id, volts)
    }
    return volts
  }

  /**
   * Carries the known voltages across the batteries. A battery that nothing else holds takes its reference through a button
   * or a switch, as if it was closed: cells in a row, with the switch between them. Failing that, its − is the reference.
   */
  private followBatteries(): void {
    const batteries = this.parts.filter((c) => c.kind === 'battery').map((c) => ({ volts: parseQuantity(c.value), plus: this.net(c.id, '+').index, minus: this.net(c.id, '-').index }))
      .filter((b) => b.volts && b.plus !== b.minus && !this.shorted.has(b.plus) && !this.shorted.has(b.minus))
    /** The nets behind the contacts of each net, in the order of the parts. */
    const behind = new Map<number, number[]>()
    const join = (net: number, other: number) => { const all = behind.get(net); if (all) all.push(other); else behind.set(net, [other]) }
    for (const c of this.parts) {
      if (!basicOf(c.kind)?.contact) continue
      const [a, b] = [this.net(c.id, '1').index, this.net(c.id, '2').index]
      join(a, b)
      if (a !== b) join(b, a)
    }
    const at = (net: number) => this.rails.get(net)?.volts ?? null
    const found = new Set<number>()
    const set = (net: number, volts: number) => { found.add(net); this.rails.set(net, { volts, name: this.rails.get(net)?.name ?? inVolts(volts) }) }
    /** Voltage of the first net behind a contact that has one. */
    const across = (net: number, accept: (other: number) => boolean = () => true) => {
      const other = behind.get(net)?.find((n) => at(n) !== null && accept(n))
      return other === undefined ? null : at(other)
    }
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
    const n = nets.ofPoint.get(key(l.pos))!, here = found.get(n)
    if (here) here.push(l)
    else found.set(n, [l])
  }
  return found
}

/** A supply net often spans the whole sheet through its name: looks for the piece of it where the mistake is drawn. */
function closestDrawnClash(doc: SchematicDoc, drawn: Netlist, labels: ReadonlyMap<number, readonly NetLabel[]>, net: Net): readonly [Source, Source] | null {
  const pieces = new Set([...net.pins.map((p) => drawn.ofPin.get(pinKey(p.component, p.pin.id))!), ...net.wires.map((w) => drawn.ofWire.get(w)!)])
  for (const n of pieces) {
    const pair = closestClash(sourcesOf(doc, drawn.nets[n]!, labels.get(n) ?? []))
    if (pair) return pair
  }
  return null
}

// ----------------------------------------------------------------------------------------------------- what a pin gives

/** Signal pins that send the supply voltage of their module. The library doesn't say which pins are outputs. */
const SENDS = /^(echo|out|do|dout|ao|aout|txd?|txo|miso|sdo|int|irq)$/i

/** Signal that a module gives. */
export const sends = (x: Circuit, { component, pin }: NetPin): boolean =>
  isModule(x.def(component)) && (pin.type === 'output' || (pin.type === 'bidi' && SENDS.test(pin.name)))

/** Highest voltage a pin can put on its net. */
export function sent(x: Circuit, p: NetPin): number | null {
  const def = x.def(p.component)
  if (isBoard(def)) return p.pin.type === 'bidi' || p.pin.type === 'output' ? p.pin.maxVolts ?? null : null
  return sends(x, p) || (isModule(def) && p.pin.type === 'bidi' && p.pin.role) ? x.supplyVolts(p.component) : null
}

/** What a pin accepts: its highest voltage, and the one from which it really is too much. Null when it isn't known. */
export function peak(x: Circuit, id: Id, pin: PinDef): { readonly max: number; readonly high: number } | null {
  if (pin.type === 'power_in') {
    // A name says what the pin is made for: a supply of 12 V is often a battery of 12.6 V.
    const named = voltsOf(pin.name)
    if (pin.maxVolts !== undefined) return { max: pin.maxVolts, high: pin.maxVolts * 1.02 }
    return named === null || named <= 0 ? null : { max: named, high: Math.max(named + MARGIN, named * 1.1) }
  }
  // The inputs of a sensor never accept more than what powers it.
  const max = pin.maxVolts ?? (pin.type === 'input' && isModule(x.def(id)) ? x.supplyVolts(id) : null)
  return max === null ? null : { max, high: max + MARGIN }
}

// ------------------------------------------------------------------------------------------ where a supply comes from

/** Whether a supply, or the ground, can reach a net through this pin. When in doubt, yes. */
export function feeds(x: Circuit, p: NetPin, ground: boolean): boolean {
  const { kind } = x.doc.components[p.component]!
  const def = x.def(p.component), basic = basicOf(kind)
  if (def.netName) return false
  if (basic) return basic.passes
  if (kind.startsWith('conn:') || !(isBoard(def) || isModule(def))) return true
  if (isBoard(def)) return p.pin.type !== 'input' && p.pin.type !== 'nc'
  return !ground && (p.pin.type === 'bidi' || p.pin.type === 'output')
}

export interface Giver { readonly c: Component; readonly pin: PinDef }

export const noSourceId = ({ c, pin }: Giver): string => `nosource:${pinKey(c.id, pin.id)}`

const giversCache = new WeakMap<Circuit, ReadonlyMap<number, Giver>>()

/** The first pin that gives each voltage, among the boards and the batteries in use. Zero for the ground. */
function giversOf(x: Circuit): ReadonlyMap<number, Giver> {
  let givers = giversCache.get(x)
  if (!givers) {
    const found = new Map<number, Giver>()
    for (const c of x.parts) {
      const isBattery = c.kind === 'battery'
      if (!(isBattery || isBoard(x.def(c.id))) || !x.inUse(c.id)) continue
      for (const pin of x.def(c.id).pins) {
        const isGround = isBattery ? pin.id === '-' : pin.type === 'ground'
        const given = isBattery ? parseQuantity(c.value) : pin.type === 'power_out' || pin.type === 'power_in' ? voltsOf(pin.name) : null
        const volts = isGround ? 0 : given || null
        if (volts !== null && !found.has(volts)) found.set(volts, { c, pin })
      }
    }
    giversCache.set(x, (givers = found))
  }
  return givers
}

/** A net that a name says is powered, while the board of the sheet that gives this voltage is not connected to it. */
export function absentGiver(x: Circuit, net: Net): Giver | null {
  const rail = x.rails.get(net.index)
  if (!rail || rail.volts === null) return null
  const volts = rail.volts
  if (net.pins.some((p) => !x.def(p.component).netName && feeds(x, p, volts === 0))) return null
  if (volts === 0) return giversOf(x).get(0) ?? null
  for (const [given, giver] of giversOf(x)) if (given !== 0 && near(given, volts, 0.05)) return giver
  return null
}

// ------------------------------------------------------------------------------------------------------------ grounds

export interface Ground { readonly component: Id; readonly pin: string; readonly pos: Point }

/** Two circuits that nothing joins by their grounds, while one commands or feeds the other. */
export interface ApartGrounds { readonly a: Ground; readonly b: Ground }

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
    const def = x.def(c.id), basic = basicOf(c.kind)
    if (basic) join(basic.leads.map((p) => at(c.id, p)))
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
    const def = x.def(c.id), basic = basicOf(c.kind)
    if (basic?.command) claim(at(c.id, basic.command[0]), at(c.id, basic.command[1]), 'hard')
    const ground = basic ? undefined : groundOf(c), board = isBoard(def)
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
