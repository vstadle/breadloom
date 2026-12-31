import { describe, expect, it } from 'vitest'
import { duplicate } from '../editor/actions.ts'
import { addLayer } from '../layers/layers.ts'
import { dropEmptyGroups, groupWires } from '../layers/groups.ts'
import { emptyDoc } from '../core/doc.ts'
import { checkRules } from '../core/rules.testing.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { select, useEditor } from '../store/editor.ts'
import { loadDoc, showSheet } from '../store/view.ts'
import { boardRect } from './boards.ts'
import { copyInWiring, deleteFromWiring, recolor } from './edit.ts'
import { addBoard, addToWiring } from './place.ts'
import { connectPoints } from './connect.ts'
import { footprintOf, legsOf } from './footprints.ts'
import { contactsOf, isPlugged, newContacts, wiringNets } from './nets.ts'
import { sameCircuit, syncViews } from './sync.ts'

/** A breadboard with parts, by the column of their first leg and their row: 14 to 22 for e to a, 28 and 30 for the rails. */
function bench(...parts: [string, number, number][]) {
  const board = addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 })
  const { pos } = board.doc.wiring.boards[board.id]!
  const hole = (column: number, y: number): Point => ({ x: pos.x + 2 * (column - 1), y: pos.y + y })
  let { doc } = board
  const ids = parts.map(([kind, column, y]) => {
    const added = addToWiring(doc, { kind, value: '' }, hole(column - footprintOf(doc, kind).legs[0]!.x / 2, y))
    doc = added.doc
    return added.id
  })
  return { doc: syncViews(emptyDoc(), doc, 'wiring'), board: board.id, ids, hole }
}
const wire = (doc: SchematicDoc, from: Point, to: Point) => syncViews(doc, connectPoints(doc, from, to), 'wiring')
/** What is joined, as "R1.2 D1.A", among some parts. Written with the names of the models when `models` tells which part is a copy of which. */
const joined = (doc: SchematicDoc, ids: readonly Id[], models = ids): string[] => [...wiringNets(doc).pinsOf.values()]
  .map((legs) => [...new Set(legs.filter((l) => ids.includes(l.component)).map((l) => `${models.indexOf(models[ids.indexOf(l.component)]!)}.${l.pin}`))].sort().join(' '))
  .filter((t) => t.includes(' ')).sort()

/** Copies, as the editor does, then checks what must always hold. */
function copy(source: SchematicDoc, ids: readonly Id[], target: SchematicDoc, by: Point) {
  const made = copyInWiring(source, new Set(ids), target, by)
  const doc = dropEmptyGroups(syncViews(target, made.doc, 'wiring'))
  const models = Object.keys(source.wiring.parts).filter((id) => ids.includes(id))
  const copies = made.ids.filter((id) => doc.wiring.parts[id])
  expect(copies).toHaveLength(models.length)
  expect(sameCircuit(doc)).toBe(true)
  checkRules(doc)
  expect(joined(doc, Object.keys(target.wiring.parts))).toEqual(joined(target, Object.keys(target.wiring.parts)))
  const { nodeAt, legsAtNode } = contactsOf(doc)
  for (const w of Object.values(doc.wiring.wires)) for (const p of [w.points[0]!, w.points.at(-1)!]) expect(legsAtNode.has(nodeAt(p)) || !nodeAt(p).startsWith('@')).toBe(true)
  // Nothing joins a copy to what was there.
  for (const legs of wiringNets(doc).pinsOf.values()) expect(new Set(legs.map((l) => Boolean(target.components[l.component]))).size).toBe(1)
  expect(newContacts(target, doc)).toEqual([])
  return { doc, copies, models, jumpers: made.ids.flatMap((id) => doc.wiring.wires[id] ?? []) }
}
const AWAY = { x: 100, y: 100 }

describe('copies of plugged parts, without their breadboard', () => {
  /** A resistor and a LED joined by a purple jumper. */
  const pair = () => {
    const { doc, ids, hole } = bench(['resistor', 3, 18], ['led', 15, 18])
    const linked = wire(doc, hole(7, 20), hole(15, 20))
    return { ids, doc: recolor(linked, new Set(Object.keys(linked.wiring.wires)), 'purple') }
  }
  it('are joined by a wire of their own, here or in another schematic', () => {
    const { doc, ids } = pair()
    expect(joined(doc, ids)).toEqual(['0.2 1.A'])
    for (const target of [doc, emptyDoc(), deleteFromWiring(doc, new Set(ids))]) { // the last one: cut, then paste
      const { doc: next, copies, models, jumpers } = copy(doc, ids, target, AWAY)
      expect(joined(next, copies, models)).toEqual(['0.2 1.A'])
      expect(jumpers.map((w) => w.color)).toEqual(['purple'])
    }
  })
  it('are joined too when they shared a strip, or the rail of a supply', () => {
    const shared = bench(['resistor', 3, 18], ['led', 7, 20])
    expect(joined(shared.doc, shared.ids)).toEqual(['0.2 1.A'])
    const first = copy(shared.doc, shared.ids, shared.doc, AWAY)
    expect([joined(first.doc, first.copies, first.models), first.jumpers.length]).toEqual([['0.2 1.A'], 1])

    const { doc, ids, hole } = bench(['led', 3, 18], ['led', 9, 18], ['led', 15, 18])
    const rail = [4, 10, 16].reduce((d, column) => wire(d, hole(column, 20), hole(column, 30)), doc)
    const three = copy(rail, ids, rail, AWAY)
    expect([joined(three.doc, three.copies, three.models), three.jumpers.length]).toEqual([['0.K 1.K 2.K'], 2])
    expect(three.copies.some((id) => isPlugged(three.doc, id))).toBe(false)
  })
  it('are not joined by a part that stays behind', () => {
    const { doc, ids, hole } = bench(['resistor', 3, 18], ['resistor', 15, 18])
    const pi = addToWiring(doc, { kind: 'rpi', value: '' }, { x: -80, y: 0 })
    let next = syncViews(doc, pi.doc, 'wiring')
    for (const [pin, column] of [['6', 3], ['9', 15]] as const) next = wire(next, legsOf(next, next.components[pi.id]!, next.wiring.parts[pi.id]!).find((l) => l.pin === pin)!.pos, hole(column, 20))
    expect(joined(next, ids)).toEqual(['0.1 1.1']) // through the ground of the Raspberry Pi
    expect(copy(next, ids, next, AWAY).jumpers).toEqual([])
  })
  it('keep the group and the layer of the wires', () => {
    const { doc, ids, hole } = bench(['conn:4', 3, 18], ['conn:4', 15, 18])
    const linked = [1, 2, 3].reduce((d, n) => wire(d, hole(2 + n, 20), hole(14 + n, 20)), doc)
    const grouped = groupWires(linked, Object.keys(linked.wiring.wires), 'Bus')!
    const { doc: layered, id: layer } = addLayer(grouped.doc, [grouped.id], 'Signaux')
    for (const target of [layered, emptyDoc()]) {
      const { doc: next, jumpers } = copy(layered, ids, target, AWAY)
      expect(jumpers).toHaveLength(3)
      const group = next.groups.find((g) => g.id === jumpers[0]!.group)!
      expect(new Set(jumpers.map((w) => w.group))).toEqual(new Set([group.id]))
      expect([group.id === grouped.id, group.name, group.layer]).toEqual([false, 'Bus', target === layered ? layer : undefined])
    }
  })
})

describe('copies on a breadboard', () => {
  it('stay where they are put when nothing is there', () => {
    const { doc, ids } = bench(['resistor', 3, 18], ['led', 7, 20])
    const { doc: next, copies } = copy(doc, ids, doc, { x: 20, y: 0 })
    expect(copies.map((id, i) => next.wiring.parts[id]!.pos.x - next.wiring.parts[ids[i]!]!.pos.x)).toEqual([20, 20])
    expect(copies.every((id) => isPlugged(next, id))).toBe(true)
  })
  it('go to the nearest free place rather than in the strips of others', () => {
    const { doc, ids, hole } = bench(['resistor', 3, 18], ['led', 15, 18])
    const linked = wire(doc, hole(7, 20), hole(15, 20))
    for (const by of [{ x: 0, y: 4 }, { x: 0, y: 0 }, { x: 4, y: 2 }, { x: 24, y: 0 }]) {
      const { doc: next, copies, models } = copy(linked, ids, linked, by)
      expect(joined(next, copies, models)).toEqual(['0.2 1.A'])
      const [a, b] = copies.map((id, i) => ({ x: next.wiring.parts[id]!.pos.x - doc.wiring.parts[ids[i]!]!.pos.x, y: next.wiring.parts[id]!.pos.y - doc.wiring.parts[ids[i]!]!.pos.y }))
      expect(a).toEqual(b) // together
      expect(Math.hypot(a!.x - by.x, a!.y - by.y)).toBeLessThan(40)
    }
  })
  it('find a place when everything is copied, breadboards included', () => {
    const doc = syncViews(null, plantGptNode(), 'schematic')
    const all = [...Object.keys(doc.wiring.parts), ...Object.keys(doc.wiring.boards)]
    const old = Object.values(doc.wiring.wires)
    for (const by of [{ x: 0, y: 0 }, { x: 10, y: 6 }, { x: 0, y: 200 }]) {
      const { doc: next, copies, models, jumpers } = copy(doc, all, doc, by)
      expect(joined(next, copies, models)).toEqual(joined(doc, models))
      expect(jumpers).toHaveLength(old.length)
    }
  })
  it('go below everything when there is no gap around', () => {
    let doc = emptyDoc()
    for (let i = 0; i < 25; i++) doc = addBoard(doc, 'bb400', { x: 70 * (i % 5), y: 50 * Math.floor(i / 5) }).doc
    const middle = Object.values(doc.wiring.boards)[12]!
    const led = addToWiring(doc, { kind: 'led', value: '' }, middle.pos)
    doc = syncViews(doc, led.doc, 'wiring')
    const { doc: next, copies } = copy(doc, [middle.id, led.id], doc, { x: 0, y: 0 })
    expect(next.wiring.parts[copies[0]!]!.pos.y).toBeGreaterThan(Math.max(...Object.values(doc.wiring.boards).map((b) => boardRect(b).y2)))
    expect(isPlugged(next, copies[0]!)).toBe(true)
  })
  it('are made with Ctrl + D without a word', () => {
    const { doc, ids } = bench(['resistor', 3, 18], ['led', 7, 20])
    loadDoc(doc)
    showSheet('wiring')
    select(ids)
    duplicate()
    const { doc: next, info, notice, selection } = useEditor.getState()
    expect([info, notice]).toEqual([null, null])
    expect([...selection].filter((id) => next.wiring.parts[id])).toHaveLength(2)
    expect(joined(next, Object.keys(next.wiring.parts))).toEqual(['0.2 1.A', '2.2 3.A'])
  })
})
