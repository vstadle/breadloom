import { defOf, pinsOf } from '../catalog/index.ts'
import { isGroundName, isSupplyName } from '../catalog/module.ts'
import { isBoard, voltsOf } from '../checks/issues.ts'
import { key, onSegment } from '../core/geometry.ts'
import { pinKey, tiedPins, UnionFind } from '../core/nets.ts'
import type { Id, PinDef, Point, SchematicDoc } from '../core/types.ts'
import { isReal } from '../layers/layers.ts'
import { drawnLinks } from '../layers/seen.ts'
import { contactsOf } from '../wiring/nets.ts'
import { GPIO } from './models.ts'
import type { Simulation } from './simulate.ts'

/**
 * The current in each wire. The simulation gives the current at every pin; a wire has the one that Kirchhoff's law leaves
 * it: what enters a point leaves it. In a net drawn as a tree there is only one answer. Around a loop, for example two wires
 * from the same Raspberry Pi to the same rail, the current is shared as it is for real: the longer way gets less.
 */

/** Part of a wire between two places where current can come in or go out. */
export interface Stretch {
  readonly points: readonly Point[]
  /** In amperes, from the first point to the last. Negative the other way. */
  readonly amps: number
  /** When the current gets there after the switch is closed: 0 next to a supply, 1 at the end of the circuit. */
  readonly wake: number
}
export type Flow = ReadonlyMap<Id, readonly Stretch[]>

interface Edge {
  readonly wire: Id
  readonly points: readonly Point[]
  readonly a: string
  readonly b: string
  readonly length: number
  amps: number
}
interface Pin {
  readonly component: Id
  readonly def: PinDef
  readonly node: string
}
/** A view as points joined by wires. Places that are one and the same for the current are one node. */
interface Grid {
  readonly edges: readonly Edge[]
  readonly pins: readonly Pin[]
  /** Nodes that carry the name of a supply: whatever the circuit lacks comes from there. */
  readonly supplies: readonly string[]
}

const distance = (a: Point, b: Point): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
const lengthOf = (points: readonly Point[]): number => points.slice(1).reduce((sum, p, i) => sum + distance(points[i]!, p), 0)

/** Cuts a path at points that lie on it, both ends included. */
function cutAt(points: readonly Point[], at: readonly string[]): Point[][] {
  const wanted = new Map(at.map((k) => { const [x, y] = k.split(',').map(Number) as [number, number]; return [k, { x, y }] }))
  const pieces: Point[][] = [[points[0]!]]
  wanted.delete(key(points[0]!))
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!
    const here = [...wanted.values()].filter((p) => onSegment(p, a, b)).sort((p, q) => distance(a, p) - distance(a, q))
    for (const p of here) {
      wanted.delete(key(p))
      pieces.at(-1)!.push(p)
      pieces.push([p])
    }
    if (key(pieces.at(-1)![0]!) !== key(b)) pieces.at(-1)!.push(b)
  }
  return pieces.filter((p) => p.length > 1)
}

function drawnGrid(doc: SchematicDoc): Grid {
  const { nodesOf, index } = drawnLinks(doc)
  const uf = new UnionFind()
  const attached = new Map([...nodesOf].map(([id, nodes]) => [id, new Set(nodes)]))
  const pins: { component: Id; def: PinDef; at: string }[] = []
  const names = new Set<string>()
  const name = (text: string, p: Point) => {
    uf.union(`name ${text}`, key(p))
    names.add(text)
    for (const id of index.at(p)) attached.get(id)!.add(key(p))
  }
  for (const c of Object.values(doc.components)) {
    const def = defOf(doc, c.kind), placed = pinsOf(doc, c)
    if (!isReal(doc, c)) {
      name(def.netName === 'value' ? c.value : def.netName!, placed[0]!.pos)
      continue
    }
    for (const p of placed) pins.push({ component: c.id, def: p.def, at: key(p.pos) })
    for (const tie of tiedPins(def)) for (const id of tie) uf.union(`${c.id} ${tie[0]!}`, key(placed.find((p) => p.def.id === id)!.pos))
  }
  for (const l of Object.values(doc.labels)) name(l.name, l.pos)
  const edges = Object.values(doc.wires).flatMap((w) => cutAt(w.points, [...attached.get(w.id)!]).map((points): Edge =>
    ({ wire: w.id, points, a: uf.find(key(points[0]!)), b: uf.find(key(points.at(-1)!)), length: lengthOf(points), amps: 0 })))
  const supplies = [...names].filter((n) => isGroundName(n) || isSupplyName(n) || voltsOf(n) !== null).map((n) => uf.find(`name ${n}`))
  return { edges, supplies, pins: pins.map(({ component, def, at }) => ({ component, def, node: uf.find(at) })) }
}

function wiredGrid(doc: SchematicDoc): Grid {
  const { legsAtNode, nodeAt, inner } = contactsOf(doc)
  const uf = new UnionFind()
  for (const [a, b] of inner) uf.union(a, b)
  const pins = new Map<string, Pin>() // a pin with two legs, like on a push button, is met twice
  for (const [node, legs] of legsAtNode) {
    for (const l of legs) pins.set(pinKey(l.component, l.pin), { component: l.component, def: defOf(doc, doc.components[l.component]!.kind).pins.find((p) => p.id === l.pin)!, node: uf.find(node) })
  }
  const edges = Object.values(doc.wiring.wires).map((w): Edge =>
    ({ wire: w.id, points: w.points, a: uf.find(nodeAt(w.points[0]!)), b: uf.find(nodeAt(w.points.at(-1)!)), length: lengthOf(w.points), amps: 0 }))
  return { edges, supplies: [], pins: [...pins.values()] }
}

/** Shares what comes in at the nodes between the wires. `into` is the current that each node gives to them, zero in all. */
function share(edges: readonly Edge[], into: Map<string, number>): void {
  const at = new Map<string, Set<Edge>>()
  const touch = (node: string, e: Edge) => at.set(node, (at.get(node) ?? new Set()).add(e))
  for (const e of edges) if (e.a !== e.b) { touch(e.a, e); touch(e.b, e) } // both ends at one place: nothing pushes there
  // From the ends of the branches: the only wire of a node takes all it has.
  const ends = [...at].filter(([, wires]) => wires.size === 1).map(([node]) => node)
  for (const node of ends) { // grows while it is read
    const [e] = at.get(node)!
    if (!e) continue
    const other = e.a === node ? e.b : e.a, given = into.get(node) ?? 0
    e.amps = e.a === node ? given : -given
    into.set(other, (into.get(other) ?? 0) + given)
    at.get(node)!.delete(e)
    at.get(other)!.delete(e)
    if (at.get(other)!.size === 1) ends.push(other)
  }
  // What is left are loops: the voltages that balance every node, for wires that resist by their length.
  const nodes = [...at].filter(([, wires]) => wires.size).map(([node]) => node)
  const place = new Map(nodes.map((n, i) => [n, i]))
  const m = nodes.map((n) => [...nodes.map(() => 0), into.get(n) ?? 0])
  const left = new Set(nodes.flatMap((n) => [...at.get(n)!]))
  for (const e of left) {
    const a = place.get(e.a)!, b = place.get(e.b)!, g = 1 / Math.max(e.length, 0.5)
    m[a]![a]! += g; m[b]![b]! += g; m[a]![b]! -= g; m[b]![a]! -= g
  }
  const v = nodes.map(() => 0), solved: number[] = []
  nodes.forEach((_, i) => {
    const pivot = m[i]![i]!
    if (pivot < 1e-12) return // the last node of a loop: the others are measured from it
    solved.push(i)
    for (let r = i + 1; r < nodes.length; r++) {
      const f = m[r]![i]! / pivot
      if (f) for (let c = i; c <= nodes.length; c++) m[r]![c]! -= f * m[i]![c]!
    }
  })
  for (const i of solved.reverse()) {
    let sum = m[i]![nodes.length]!
    for (let c = i + 1; c < nodes.length; c++) sum -= m[i]![c]! * v[c]!
    v[i] = sum / m[i]![i]!
  }
  for (const e of left) e.amps = (v[place.get(e.a)!]! - v[place.get(e.b)!]!) / Math.max(e.length, 0.5)
}

function solve(doc: SchematicDoc, sim: Simulation, { edges, pins, supplies }: Grid): Flow {
  const uf = new UnionFind()
  for (const e of edges) uf.union(e.a, e.b)
  const kindOf = (p: Pin) => doc.components[p.component]!.kind
  const board = (p: Pin) => kindOf(p) in GPIO || isBoard(defOf(doc, kindOf(p)))
  /** Current that enters each pin, completed below: what a board takes back by its ground isn't in the simulation. */
  const enters = new Map(pins.map((p) => [p, sim.amps.get(pinKey(p.component, p.def.id)) ?? 0]))
  const given = new Map<string, number>()
  const nets = new Map<string, Pin[]>()
  for (const p of pins) nets.set(uf.find(p.node), [...(nets.get(uf.find(p.node)) ?? []), p])
  const dead = new Set<string>()

  /** Balances a net: whatever its parts take that nobody gives comes from its supply. */
  const balance = (net: string, list: readonly Pin[]) => {
    const missing = list.reduce((sum, p) => sum + enters.get(p)!, 0)
    if (missing === 0) return
    const known = (p: Pin) => sim.amps.has(pinKey(p.component, p.def.id))
    const boards = list.filter(board)
    const giver = boards.find((p) => p.def.type === 'ground') ?? boards.find((p) => p.def.type === 'power_out' && !known(p))
    const named = giver ? undefined : supplies.find((n) => uf.find(n) === net)
    // Then an odd supply pin, or the pull-up resistor of a GPIO. A rounding error goes to the largest current.
    const last = boards.find((p) => p.def.type === 'power_in') ?? boards[0] ?? [...list].sort((a, b) => Math.abs(enters.get(b)!) - Math.abs(enters.get(a)!))[0]!
    if (named !== undefined) given.set(named, (given.get(named) ?? 0) + missing)
    else if (giver || boards.length || Math.abs(missing) < 1e-6 + 0.001 * Math.abs(enters.get(last)!)) enters.set(giver ?? last, enters.get(giver ?? last)! - missing)
    else dead.add(net) // the breadboard view has no supply of its own: nothing would flow there
  }
  const isGround = (list: readonly Pin[]) => list.some((p) => p.def.type === 'ground' && board(p))
  for (const [net, list] of nets) if (!isGround(list)) balance(net, list)
  // What a board gives by its other pins comes back by its ground.
  for (const c of new Set(pins.filter(board).map((p) => p.component))) {
    const own = pins.filter((p) => p.component === c), ground = own.find((p) => p.def.type === 'ground')
    if (ground) enters.set(ground, -own.reduce((sum, p) => (p === ground ? sum : sum + enters.get(p)!), 0))
  }
  for (const [net, list] of nets) if (isGround(list)) balance(net, list)

  const into = new Map(given)
  for (const [p, amps] of enters) if (!dead.has(uf.find(p.node))) into.set(p.node, (into.get(p.node) ?? 0) - amps)
  share(edges, new Map(into))

  // The way of the current, from the supplies on: along the wires, then through the parts.
  const reached = new Map<string, number>()
  const from = (e: Edge) => (e.amps > 0 ? e.a : e.b)
  const leaving = new Map<string, Edge[]>()
  for (const e of edges) if (e.amps) leaving.set(from(e), [...(leaving.get(from(e)) ?? []), e])
  const source = (p: Pin) => kindOf(p) === 'battery' || board(p)
  const inside = new Map<string, Pin[]>()
  for (const p of pins) if (!source(p) && enters.get(p)! > 0) inside.set(p.node, [...(inside.get(p.node) ?? []), p])
  const todo: string[] = []
  const arrive = (node: string, time: number) => {
    if (time >= (reached.get(node) ?? Infinity) - 1e-9) return
    reached.set(node, time)
    todo.push(node)
  }
  for (const [node, amps] of given) if (amps > 0) arrive(node, 0)
  for (const p of pins) if (source(p) && enters.get(p)! < 0) arrive(p.node, 0)
  for (const node of todo) { // grows while it is read
    const time = reached.get(node)!
    for (const e of leaving.get(node) ?? []) arrive(e.a === node ? e.b : e.a, time + e.length)
    for (const p of inside.get(node) ?? []) for (const q of pins) if (q.component === p.component && enters.get(q)! < 0) arrive(q.node, time + 6)
  }
  const end = Math.max(1, ...edges.map((e) => (e.amps ? (reached.get(from(e)) ?? 0) + e.length : 0)))

  const flow = new Map<Id, Stretch[]>()
  for (const e of edges) flow.set(e.wire, [...(flow.get(e.wire) ?? []), { points: e.points, amps: e.amps, wake: (reached.get(from(e)) ?? 0) / end }])
  return flow
}

const NOTHING: Flow = new Map()
const cache = new WeakMap<Simulation, { readonly doc: SchematicDoc; readonly wiring: boolean; readonly flow: Flow }>()

/** Current in the wires of a view, by wire. Empty when the simulation has no result. */
export function flowOf(doc: SchematicDoc, sim: Simulation, wiring: boolean): Flow {
  if (sim.problem || !sim.amps.size) return NOTHING
  const known = cache.get(sim)
  if (known?.doc === doc && known.wiring === wiring) return known.flow
  const flow = solve(doc, sim, (wiring ? wiredGrid : drawnGrid)(doc))
  cache.set(sim, { doc, wiring, flow })
  return flow
}
