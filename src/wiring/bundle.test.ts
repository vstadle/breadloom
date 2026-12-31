import { beforeEach, describe, expect, it } from 'vitest'
import { pinsOf } from '../catalog/index.ts'
import { addPart, connect } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { moveSegment, moveTogether } from '../core/slide.ts'
import { key } from '../core/geometry.ts'
import { computeNets, sameNets } from '../core/nets.ts'
import { checkRules } from '../core/rules.testing.ts'
import type { Id, Jumper, Point, SchematicDoc, Wire } from '../core/types.ts'
import { normalizeWires } from '../core/wires.ts'
import { groupSelection, nudge, ungroupSelection } from '../editor/actions.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { withGroups } from '../layers/groups.ts'
import { select, undo, useEditor } from '../store/editor.ts'
import { loadDoc, showSheet } from '../store/view.ts'
import { bendTogether } from './edit.ts'
import { wiringNets } from './nets.ts'
import { sameCircuit } from './sync.ts'

const p = (x: number, y: number): Point => ({ x, y })
const jumper = (id: string, ...points: Point[]): Jumper => ({ id, points, auto: true, color: 'red' })
const withJumpers = (...wires: Jumper[]): SchematicDoc => {
  const doc = emptyDoc()
  return { ...doc, wiring: { ...doc.wiring, wires: Object.fromEntries(wires.map((w) => [w.id, w])) } }
}
const straight = (wires: Iterable<Wire>): boolean => [...wires].every((w) => w.points.length >= 2 && w.points.every((q, i) => i === 0 || q.x === w.points[i - 1]!.x || q.y === w.points[i - 1]!.y))
const endsOf = (doc: SchematicDoc): Record<Id, string[]> => Object.fromEntries(Object.values(doc.wiring.wires).map((w) => [w.id, [key(w.points[0]!), key(w.points.at(-1)!)]]))
const state = useEditor.getState

describe('a bundle on the breadboard', () => {
  // Three wires side by side, each with a long vertical part. The second one also has a short one, nearer to the first.
  const doc = withJumpers(
    jumper('a', p(0, 0), p(10, 0), p(10, 40), p(30, 40)),
    jumper('b', p(0, 2), p(12, 2), p(12, 38), p(9, 38), p(9, 42), p(30, 42)),
    jumper('c', p(0, 4), p(30, 4)),
  )
  const xs = (d: SchematicDoc, id: Id) => d.wiring.wires[id]!.points.map((q) => q.x)

  it('slides what runs along the grabbed segment, by as much, and leaves the plugs alone', () => {
    const next = bendTogether(doc, ['a', 'b'], 'a', 1, 5)
    expect(xs(next, 'a')).toEqual([0, 15, 15, 30])
    expect(next.wiring.wires.b!.points.slice(1, 3)).toEqual([p(17, 2), p(17, 38)]) // still 2 further
    expect(endsOf(next)).toEqual(endsOf(doc))
    expect([next.wiring.wires.a!.auto, next.wiring.wires.c]).toEqual([false, doc.wiring.wires.c])
  })
  it('leaves a wire that has nothing parallel, and the wires that are not chosen', () => {
    const next = bendTogether(doc, ['a', 'c'], 'a', 1, 5)
    expect([next.wiring.wires.b, next.wiring.wires.c]).toEqual([doc.wiring.wires.b, doc.wiring.wires.c])
    expect(bendTogether(doc, ['a'], 'a', 1, 0)).toBe(doc)
  })
  it('gives a corner to a first or a last segment, which stays plugged', () => {
    const next = bendTogether(doc, ['a', 'b', 'c'], 'a', 0, -3)
    expect(next.wiring.wires.a!.points.slice(0, 3)).toEqual([p(0, 0), p(0, -3), p(10, -3)])
    expect(next.wiring.wires.c!.points).toEqual([p(0, 4), p(0, 1), p(30, 1), p(30, 4)])
    expect(endsOf(bendTogether(doc, ['a', 'b', 'c'], 'a', 2, 7))).toEqual(endsOf(doc))
  })
})

describe('a bundle on the schematic', () => {
  /** Two connectors joined by three wires, bent in the middle. */
  function bus(): { doc: SchematicDoc; wires: Id[] } {
    const left = addPart(emptyDoc(), { kind: 'conn:4', value: '', pos: p(0, 0) })
    const right = addPart(left.doc, { kind: 'conn:4', value: '', pos: p(60, 30), mirror: true })
    const at = (id: Id, pin: string) => pinsOf(right.doc, right.doc.components[id]!).find((q) => q.def.id === pin)!.pos
    const wires = Object.fromEntries(['1', '2', '3'].map((pin, i): [Id, Wire] => {
      const a = at(left.id, pin), b = at(right.id, pin), x = 30 - 2 * i
      return [`w${pin}`, { id: `w${pin}`, auto: true, points: [a, p(x, a.y), p(x, b.y), b] }]
    }))
    const doc = normalizeWires({ ...right.doc, wires })
    expect(Object.keys(doc.wires)).toEqual(['w1', 'w2', 'w3'])
    return { doc, wires: Object.keys(doc.wires) }
  }
  it('keeps its spacing and its connections', () => {
    const { doc, wires } = bus()
    const next = normalizeWires(moveTogether(doc, wires, 'w1', 1, 6))
    expect(wires.map((id) => next.wires[id]!.points[1]!.x)).toEqual([36, 34, 32])
    expect(sameNets(doc, next)).toBe(true)
    expect(computeNets(next).openWireEnds).toEqual([])
    expect(moveTogether(doc, ['w1'], 'w1', 1, 6)).toEqual(moveSegment(doc, 'w1', 1, 6))
  })
  it('stays in one piece when a wire of the bundle carries away a junction of another', () => {
    const { doc } = bus()
    const c = addPart(doc, { kind: 'resistor', value: '1k', pos: p(46, 10) })
    const start = pinsOf(c.doc, c.doc.components[c.id]!)[0]!.pos
    const joined = connect(c.doc, start, p(30, 12))
    const ids = Object.keys(joined.wires)
    for (const id of ids) {
      const { points } = joined.wires[id]!
      for (let s = 0; s + 1 < points.length; s++) {
        for (const by of [-3, 2, 7]) {
          const raw = moveTogether(joined, ids, id, s, by)
          expect(straight(Object.values(raw.wires))).toBe(true)
          const next = normalizeWires(raw)
          if (sameNets(joined, next)) expect(computeNets(next).openWireEnds).toEqual([])
        }
      }
    }
    // Along the three bends, which hold the junction, nothing gets in the way.
    const bend = ids.find((id) => joined.wires[id]!.points.some((q, i, all) => i > 0 && q.x === 30 && all[i - 1]!.x === 30))!
    const segment = joined.wires[bend]!.points.findIndex((q, i, all) => q.x === 30 && all[i + 1]?.x === 30)
    const next = normalizeWires(moveTogether(joined, ids, bend, segment, 3))
    expect(sameNets(joined, next)).toBe(true)
    expect(computeNets(next).openWireEnds).toEqual([])
  })
})

describe('the arrows and the groups', () => {
  beforeEach(() => loadDoc(plantGptNode()))
  const jumpers = () => state().doc.wiring.wires
  /** Wires of the breadboard that have a vertical part in their middle. */
  const bent = () => Object.values(jumpers()).filter((w) => w.points.length > 3).slice(0, 3).map((w) => w.id)

  it('slide the wires there and back to the same shape, in both views', () => {
    for (const sheet of ['wiring', 'schematic'] as const) {
      showSheet(sheet)
      const start = state().doc
      const all = Object.keys(sheet === 'wiring' ? start.wiring.wires : start.wires)
      for (const ids of [all.slice(0, 1), all.slice(0, 3), all]) {
        select(ids)
        for (const [x, y] of [[1, 0], [0, 1]] as const) {
          for (const n of [1, 1, 5]) nudge(n * x, n * y)
          expect(sameNets(start, state().doc) && sameCircuit(state().doc)).toBe(true)
          expect(state().doc.components).toEqual(start.components)
          for (let i = 0; i < 60 && (sheet === 'wiring' ? state().doc.wiring.wires : state().doc.wires) !== (sheet === 'wiring' ? start.wiring.wires : start.wires); i++) nudge(-x, -y)
          expect([state().doc.wires, state().doc.wiring]).toEqual([start.wires, start.wiring])
        }
      }
    }
  })
  it('say so when a straight wire can only go the other way', () => {
    showSheet('wiring')
    const id = Object.keys(jumpers())[0]!
    const { doc } = state()
    useEditor.setState({ doc: { ...doc, wiring: { ...doc.wiring, wires: { [id]: { ...jumpers()[id]!, points: [p(0, 0), p(20, 0)] } } } } })
    select([id])
    const before = state().doc
    nudge(1, 0)
    expect(state().doc).toBe(before)
    expect(state().info).toContain('ce fil est droit')
    nudge(0, 1)
    expect(jumpers()[id]!.points).toEqual([p(0, 0), p(0, 1), p(20, 1), p(20, 0)])
    nudge(0, -1)
    expect(jumpers()[id]!.points).toEqual([p(0, 0), p(20, 0)])
  })
  it('group and ungroup what is selected', () => {
    showSheet('wiring')
    const ids = bent()
    select(ids.slice(0, 1))
    groupSelection()
    expect([state().doc.groups, state().info?.includes('au moins deux fils')]).toEqual([[], true])
    select(ids)
    groupSelection()
    expect(state().doc.groups).toHaveLength(1)
    expect([...withGroups(state().doc, [ids[1]!])].sort()).toEqual([...ids].sort())
    expect(state().selection).toEqual(new Set(ids))
    nudge(0, 1)
    expect(ids.every((id) => jumpers()[id]!.group === state().doc.groups[0]!.id)).toBe(true)
    ungroupSelection()
    expect(state().doc.groups).toEqual([])
    undo()
    expect(state().doc.groups).toHaveLength(1)
  })
})

it('keeps the circuit whatever bundle is moved, on the example', () => {
  loadDoc(plantGptNode())
  const { doc } = state()
  let seed = 7
  const random = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n }
  const net = (d: SchematicDoc, id: Id) => wiringNets(d).ofWire.get(id)
  let refused = 0
  for (let i = 0; i < 250; i++) {
    const pick = (all: Id[]) => all.filter(() => random(3) === 0)
    const jumpers = Object.keys(doc.wiring.wires), one = jumpers[random(jumpers.length)]!
    const wired = bendTogether(doc, [one, ...pick(jumpers)], one, random(doc.wiring.wires[one]!.points.length - 1), random(41) - 20)
    expect(Object.keys(wired.wiring.wires).sort()).toEqual([...jumpers].sort())
    expect(straight(Object.values(wired.wiring.wires))).toBe(true)
    expect(endsOf(wired)).toEqual(endsOf(doc))
    expect(net(wired, one)).toBe(net(doc, one))
    expect(sameCircuit(wired)).toBe(true)
    checkRules(wired, `bundle ${i} on the breadboard`)

    const wires = Object.keys(doc.wires), other = wires[random(wires.length)]!
    const raw = moveTogether(doc, [other, ...pick(wires)], other, random(doc.wires[other]!.points.length - 1), random(41) - 20)
    expect(straight(Object.values(raw.wires))).toBe(true)
    const drawn = normalizeWires(raw)
    checkRules(drawn, `bundle ${i} on the schematic`)
    if (!sameNets(doc, drawn)) refused++
    else expect(computeNets(drawn).openWireEnds).toEqual([])
  }
  expect(refused).toBeLessThan(200) // the guard of the sheet refuses these places
})
