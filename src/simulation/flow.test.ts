import { describe, expect, it } from 'vitest'
import { defOf, pinsOf } from '../catalog/index.ts'
import { addPart, connect, updateComponent } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { key } from '../core/geometry.ts'
import { pinKey, tiedPins, UnionFind } from '../core/nets.ts'
import type { Id, PropValue, Point, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { LEAST, paceOf } from '../motion/current.ts'
import { addBoard } from '../wiring/place.ts'
import { connectPoints } from '../wiring/connect.ts'
import { legsOf } from '../wiring/footprints.ts'
import { contactsOf } from '../wiring/nets.ts'
import { sameCircuit, syncViews } from '../wiring/sync.ts'
import { flowOf } from './flow.ts'
import { simulate, type Simulation } from './simulate.ts'
import { lightOf } from './SimulationLayer.tsx'

/** A circuit with real wires on both views: parts placed apart, then pins joined two by two. "BT1.+", "GND". */
function build(parts: Record<string, readonly [kind: string, value?: string, props?: Record<string, PropValue>]>, links: readonly (readonly [string, string])[]) {
  let doc = emptyDoc()
  const ids: Record<string, Id> = {}
  Object.entries(parts).forEach(([ref, [kind, value = '', props]], i) => {
    const r = addPart(doc, { kind, value, pos: { x: (i % 4) * 40, y: Math.floor(i / 4) * 50 } })
    doc = updateComponent(r.doc, r.id, { ref, ...(props && { props }) })
    ids[ref] = r.id
  })
  const at = (pin: string): Point => {
    const [ref, name = '1'] = pin.split('.') as [string, string?]
    return pinsOf(doc, doc.components[ids[ref]!]!).find((p) => p.def.id === name)!.pos
  }
  for (const [a, b] of links) {
    const next = connect(doc, at(a), at(b))
    if (next === doc) throw new Error(`No way from ${a} to ${b}`)
    doc = next
  }
  doc = syncViews(null, doc, 'schematic')
  expect(sameCircuit(doc)).toBe(true)
  return { doc, ids }
}

/**
 * What the wires of a view bring to each place, against what the parts take there: the difference must be zero. Places
 * joined by a name or inside a part count as one. Returns the worst difference, boards and supplies being balanced as a whole.
 */
function worst(doc: SchematicDoc, sim: Simulation, wiring: boolean): number {
  const uf = new UnionFind()
  const { nodeAt, inner } = contactsOf(doc)
  const node = (p: Point) => (wiring ? nodeAt(p) : key(p))
  const open = new Set<string>() // supplies: what they give isn't in the simulation
  const takes = new Map<string, number>()
  if (wiring) for (const [a, b] of inner) uf.union(a, b)
  for (const c of Object.values(doc.components)) {
    const def = defOf(doc, c.kind)
    const places = wiring ? (doc.wiring.parts[c.id] ? legsOf(doc, c, doc.wiring.parts[c.id]!).map((l) => ({ pin: l.pin, pos: l.pos })) : []) : pinsOf(doc, c).map((p) => ({ pin: p.def.id, pos: p.pos }))
    if (def.netName && !wiring) uf.union(`name ${def.netName === 'value' ? c.value : def.netName}`, key(places[0]!.pos))
    if (def.netName) { if (!wiring) open.add(key(places[0]!.pos)); continue }
    for (const tie of tiedPins(def)) for (const id of tie) uf.union(`${c.id}/${tie[0]}`, node(places.find((p) => p.pin === id)!.pos))
    const seen = new Set<string>()
    for (const { pin, pos } of places) {
      if (c.kind === 'rpi' || c.kind === 'uno') { if (!sim.amps.has(pinKey(c.id, pin))) open.add(node(pos)) }
      if (seen.has(pin)) continue // the second leg of a push button
      seen.add(pin)
      takes.set(node(pos), (takes.get(node(pos)) ?? 0) + (sim.amps.get(pinKey(c.id, pin)) ?? 0))
    }
  }
  if (!wiring) for (const l of Object.values(doc.labels)) uf.union(`name ${l.name}`, key(l.pos))
  const left = new Map<string, number>()
  const count = (at: string, amps: number) => left.set(uf.find(at), (left.get(uf.find(at)) ?? 0) + amps)
  for (const [at, amps] of takes) count(at, -amps)
  for (const list of flowOf(doc, sim, wiring).values()) for (const s of list) { count(node(s.points[0]!), -s.amps); count(node(s.points.at(-1)!), s.amps) }
  const free = new Set([...open].map((n) => uf.find(n)))
  return Math.max(0, ...[...left].filter(([n]) => !free.has(n)).map(([, v]) => Math.abs(v)))
}
const amps = (sim: Simulation, id: Id, pin: string): number => sim.amps.get(pinKey(id, pin)) ?? 0
/** Currents that run in a view, the largest first, in milliamperes. */
const currents = (doc: SchematicDoc, sim: Simulation, wiring: boolean): number[] =>
  [...flowOf(doc, sim, wiring).values()].flat().map((s) => Math.abs(s.amps) * 1000).filter((a) => a > 1e-6).sort((a, b) => b - a)

function check(doc: SchematicDoc, pressed: ReadonlySet<Id> = new Set()): Simulation {
  const sim = simulate(doc, pressed)
  expect(sim.problem).toBeNull()
  for (const wiring of [false, true]) expect(worst(doc, sim, wiring)).toBeLessThan(1e-9)
  return sim
}

const LOOP = { BT1: ['battery', '9'], R1: ['resistor', '470'], D1: ['led', 'verte'] } as const

it('runs faster and denser as the current grows, decade after decade', () => {
  const paces = [LEAST, 5e-5, 5e-4, 5e-3, 0.1, 1].map(paceOf)
  for (let i = 1; i < paces.length; i++) {
    expect(paces[i]!.speed).toBeGreaterThan(paces[i - 1]!.speed)
    expect(paces[i]!.gap).toBeLessThanOrEqual(paces[i - 1]!.gap)
  }
  expect(paceOf(-0.005)).toEqual(paceOf(0.005))
  // Never more than half the space between two charges from one image to the next: they would seem to go backwards.
  for (const { speed, gap } of paces) expect(speed / 30).toBeLessThan(gap / 2)
})

describe('the current in the wires', () => {
  it('is the same all around a loop, from + to −', () => {
    const { doc, ids } = build(LOOP, [['BT1.+', 'R1.1'], ['R1.2', 'D1.A'], ['D1.K', 'BT1.-']])
    const sim = check(doc), through = amps(sim, ids.D1!, 'A')
    expect(through).toBeGreaterThan(0.01)
    for (const wiring of [false, true]) {
      const all = [...flowOf(doc, sim, wiring).values()].flat()
      expect(all.length).toBeGreaterThanOrEqual(3)
      for (const s of all) expect(Math.abs(s.amps)).toBeCloseTo(through, 6)
    }
    // It leaves the +: the wire there runs away from it, whichever way it was drawn.
    const plus = pinsOf(doc, doc.components[ids.BT1!]!).find((p) => p.def.id === '+')!.pos
    const first = [...flowOf(doc, sim, false).values()].flat().find((s) => [s.points[0]!, s.points.at(-1)!].some((p) => key(p) === key(plus)))!
    expect(first.amps > 0).toBe(key(first.points[0]!) === key(plus))
    expect(first.wake).toBe(0)
  })

  it('is shared between branches, and adds up where they meet', () => {
    const { doc, ids } = build({ BT1: ['battery', '9'], R1: ['resistor', '1k'], R2: ['resistor', '2k'], R3: ['resistor', '4k'] },
      [['BT1.+', 'R1.1'], ['R1.1', 'R2.1'], ['R2.1', 'R3.1'], ['BT1.-', 'R1.2'], ['R1.2', 'R2.2'], ['R2.2', 'R3.2']])
    const sim = check(doc)
    const [a, b, c] = ['R1', 'R2', 'R3'].map((r) => amps(sim, ids[r]!, '1') * 1000) as [number, number, number]
    expect(currents(doc, sim, false)[0]).toBeCloseTo(a + b + c, 3)
    expect(currents(doc, sim, true)[0]).toBeCloseTo(a + b + c, 3)
    for (const part of [a, b, c]) expect(a + b + c).toBeGreaterThan(part)
  })

  it('goes through the example color by color, in both views', () => {
    const doc = syncViews(null, plantGptNode(), 'schematic')
    const pi = Object.values(doc.components).find((c) => c.kind === 'rpi')!, led = Object.values(doc.components).find((c) => c.ref === 'D1')!
    const lit = (props: Record<string, PropValue>) => {
      const set = updateComponent(doc, pi.id, { props })
      return { set, sim: check(set) }
    }
    const { set, sim } = lit({ 'pin:13': 'low', 'pin:15': 'high', 'pin:16': 'high' })
    const red = -amps(sim, led.id, 'R') * 1000
    expect(red).toBeGreaterThan(5)
    // The Raspberry Pi gives it by its 3V3 and takes it back by GPIO27: only these wires are on the way.
    for (const wiring of [false, true]) for (const a of currents(set, sim, wiring)) expect(a).toBeCloseTo(red, 3)
    expect(currents(set, sim, true)).toHaveLength(4)
    const all = lit({ 'pin:13': 'low', 'pin:15': 'low', 'pin:16': 'low' })
    expect(currents(all.set, all.sim, true)[0]).toBeCloseTo(amps(all.sim, led.id, 'COM') * 1000, 3)
    const none = lit({})
    expect(currents(none.set, none.sim, true)).toEqual([])
  })

  it('leaves a rail for each part it feeds, and comes back to the ground of the board', () => {
    const { doc, ids } = build({ RPI1: ['rpi'], R1: ['resistor', '330'], R2: ['resistor', '470'], R3: ['resistor', '1k'] },
      [['RPI1.1', 'R1.1'], ['R1.1', 'R2.1'], ['R2.1', 'R3.1'], ['RPI1.6', 'R1.2'], ['R1.2', 'R2.2'], ['R2.2', 'R3.2']])
    const sim = check(doc)
    const total = ['R1', 'R2', 'R3'].reduce((s, r) => s + amps(sim, ids[r]!, '1') * 1000, 0)
    for (const wiring of [false, true]) {
      const c = doc.components[ids.RPI1!]!
      const places = wiring ? legsOf(doc, c, doc.wiring.parts[c.id]!) : pinsOf(doc, c).map((p) => ({ pin: p.def.id, pos: p.pos }))
      /** What the board gives by the pins of one name: the breadboard may be wired to another ground than the schematic. */
      const gives = (name: string) => {
        const at = new Set(defOf(doc, 'rpi').pins.filter((p) => p.name === name).map((p) => key(places.find((l) => l.pin === p.id)!.pos)))
        return [...flowOf(doc, sim, wiring).values()].flat().reduce((sum, w) => sum + (at.has(key(w.points[0]!)) ? w.amps : 0) - (at.has(key(w.points.at(-1)!)) ? w.amps : 0), 0) * 1000
      }
      expect(gives('3V3')).toBeCloseTo(total, 3)
      expect(gives('GND')).toBeCloseTo(-total, 3)
    }
  })

  it('is small in the base of a transistor and large in its collector', () => {
    const { doc, ids } = build({ BT1: ['battery', '9'], RB: ['resistor', '47k'], RC: ['resistor', '220'], Q1: ['npn', '2N2222'] },
      [['BT1.+', 'RC.1'], ['BT1.+', 'RB.1'], ['RB.2', 'Q1.B'], ['RC.2', 'Q1.C'], ['Q1.E', 'BT1.-']])
    const sim = check(doc)
    const base = amps(sim, ids.Q1!, 'B') * 1000, collector = amps(sim, ids.Q1!, 'C') * 1000
    expect(collector).toBeGreaterThan(50 * base)
    for (const wiring of [false, true]) {
      const all = currents(doc, sim, wiring)
      expect(all.some((a) => Math.abs(a - base) < 1e-4)).toBe(true)
      expect(all.some((a) => Math.abs(a - collector) < 1e-3)).toBe(true)
    }
  })

  it('takes both ways around a loop of wires, more by the shorter one', () => {
    const made = build(LOOP, [['BT1.+', 'R1.1'], ['R1.2', 'D1.A'], ['D1.K', 'BT1.-']])
    // On a breadboard: from the + to a strip directly, and by another strip.
    let doc = addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 }).doc
    doc = { ...made.doc, wiring: { ...made.doc.wiring, boards: Object.keys(made.doc.wiring.boards).length ? made.doc.wiring.boards : doc.wiring.boards } }
    const board = Object.values(doc.wiring.boards)[0]!
    const free = { x: board.pos.x + 56, y: board.pos.y + 2 }
    const [plus, resistor] = ['BT1', 'R1'].map((r) => legsOf(doc, doc.components[made.ids[r]!]!, doc.wiring.parts[made.ids[r]!]!)[0]!.pos) as [Point, Point]
    doc = connectPoints(connectPoints(doc, plus, free), { ...free, y: free.y + 2 }, resistor)
    // The detour is only possible if the strip isn't joined already.
    const sim = simulate(doc), flow = flowOf(doc, sim, true)
    const through = amps(sim, made.ids.R1!, '1')
    const strip = contactsOf(doc).nodeAt(free)
    const detour = Object.values(doc.wiring.wires).filter((w) => [w.points[0]!, w.points.at(-1)!].some((p) => contactsOf(doc).nodeAt(p) === strip)).map((w) => Math.abs(flow.get(w.id)![0]!.amps))
    expect(detour).toHaveLength(2)
    expect(detour[0]).toBeCloseTo(detour[1]!, 9)
    expect(detour[0]).toBeGreaterThan(0)
    expect(detour[0]).toBeLessThan(through)
    expect(worst(doc, sim, true)).toBeLessThan(1e-9)
  })

  it('is nothing for a battery alone, an open circuit or a refused calculation', () => {
    const alone = build({ BT1: ['battery', '9'], R1: ['resistor', '1k'] }, [['BT1.+', 'R1.1']])
    const sim = simulate(alone.doc)
    for (const wiring of [false, true]) expect(currents(alone.doc, sim, wiring)).toEqual([])
    const button = build({ ...LOOP, S1: ['button'] }, [['BT1.+', 'S1.1'], ['S1.2', 'R1.1'], ['R1.2', 'D1.A'], ['D1.K', 'BT1.-']])
    expect(currents(button.doc, check(button.doc), true)).toEqual([])
    const pressed = check(button.doc, new Set([button.ids.S1!]))
    expect(currents(button.doc, pressed, true).length).toBeGreaterThanOrEqual(3)
    const short = build({ BT1: ['battery', '9'], S1: ['switch', '', { closed: true }] }, [['BT1.+', 'S1.1'], ['S1.2', 'BT1.-']])
    expect(simulate(short.doc).problem).not.toBeNull()
    expect(flowOf(short.doc, simulate(short.doc), false).size).toBe(0)
  })

  it('reaches the end of the circuit last', () => {
    const { doc } = build({ ...LOOP, R2: ['resistor', '100'] }, [['BT1.+', 'R1.1'], ['R1.2', 'R2.1'], ['R2.2', 'D1.A'], ['D1.K', 'BT1.-']])
    const times = [...flowOf(doc, check(doc), false).values()].flat().map((s) => s.wake).sort((a, b) => a - b)
    expect(times[0]).toBe(0)
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1]!)
    expect(times.at(-1)).toBeLessThan(1)
  })
})

it('a LED of an unknown color shines red, even when JavaScript knows the word', () => {
  const led = Object.values(build({ D1: ['led', 'constructor'] }, []).doc.components)[0]!
  expect(lightOf(led, { A: 1 })).toEqual(lightOf({ ...led, value: 'rouge' }, { A: 1 }))
})
