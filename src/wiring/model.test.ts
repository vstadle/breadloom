import { describe, expect, it } from 'vitest'
import { pinsOf } from '../catalog/index.ts'
import { findIssues } from '../checks/issues.ts'
import { addPart, connect, mirrorSelection, rotateSelection, updateComponent } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { computeNets, pinKey } from '../core/nets.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { addBoard, addToWiring, withWiring } from './place.ts'
import { connectPoints } from './connect.ts'
import { legsOf } from './footprints.ts'
import { changeKind } from './model.ts'
import { contactsOf, wiringNets } from './nets.ts'
import { sameCircuit, syncViews } from './sync.ts'

const real = (doc: SchematicDoc, id: Id): boolean => !['gnd', 'supply'].includes(doc.components[id]!.kind)
/** Pins joined on the schematic, as "U1.SDA U2.SDA". Those joined to nothing are left out. */
const circuit = (doc: SchematicDoc): string[] => computeNets(doc).nets
  .map((n) => n.pins.filter((p) => real(doc, p.component)).map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).sort())
  .filter((pins) => pins.length > 1).map((pins) => pins.join(' ')).sort()
const legs = (doc: SchematicDoc, id: Id) => Object.fromEntries(legsOf(doc, doc.components[id]!, doc.wiring.parts[id]!).map((l) => [l.pin, `${l.pos.x},${l.pos.y}`]))
const looseEnds = (doc: SchematicDoc): number => {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  const wires = Object.values(doc.wiring.wires)
  return wires.flatMap((w) => [w.points[0]!, w.points.at(-1)!]).filter((p) =>
    !legsAtNode.has(nodeAt(p)) && wires.filter((w) => [w.points[0]!, w.points.at(-1)!].some((q) => nodeAt(q) === nodeAt(p))).length < 2).length
}
const example = () => {
  const doc = syncViews(null, plantGptNode(), 'schematic')
  return { doc, bmp: Object.values(doc.components).find((c) => c.kind === 'bmp280_6')!.id }
}

describe('the BMP280, sold with 4 or 6 pins', () => {
  it('is the 6-pin board in the example, with nothing to report', () => {
    const { doc, bmp } = example()
    expect(sameCircuit(doc)).toBe(true)
    expect(findIssues(doc)).toEqual([])
    const nets = computeNets(doc)
    for (const pin of ['CSB', 'SDO']) expect(nets.nets[nets.ofPin.get(pinKey(bmp, pin))!]!.pins).toHaveLength(1)
  })

  it('keeps its connections from 6 pins to 4 and back', () => {
    const { doc, bmp } = example()
    const four = changeKind(doc, bmp, 'bmp280')!
    expect(circuit(four)).toEqual(circuit(doc))
    expect(sameCircuit(four)).toBe(true)
    expect(looseEnds(four)).toBe(0)
    expect(computeNets(four).openWireEnds).toEqual([])
    const six = changeKind(four, bmp, 'bmp280_6')!
    expect(circuit(six)).toEqual(circuit(doc))
    expect(sameCircuit(six)).toBe(true)
    expect(computeNets(six).openWireEnds).toEqual([])
    expect(findIssues(six)).toEqual([])
    // Its ground symbol follows the pin: another one would be moved away when the change is made from the wiring view.
    const symbols = (d: SchematicDoc) => Object.values(d.components).filter((c) => !real(d, c.id))
    expect(symbols(four).map((c) => c.id)).toEqual(symbols(doc).map((c) => c.id))
    expect(symbols(six)).toEqual(symbols(doc))
    expect(syncViews(doc, four, 'wiring')).toEqual(four)
    expect(syncViews(four, six, 'schematic')).toEqual(six)
    expect(legs(six, bmp)).toEqual(legs(doc, bmp)) // the pins it always had never left their holes
    expect(six.wiring.wires).toEqual(doc.wiring.wires)
  })

  it('does so when it is turned or mirrored', () => {
    for (const mirror of [false, true]) {
      for (let turns = 0; turns < 4; turns++) {
        let doc = syncViews(null, plantGptNode(), 'schematic')
        const id = Object.values(doc.components).find((c) => c.kind === 'bmp280_6')!.id
        const before = doc
        if (mirror) doc = mirrorSelection(doc, new Set([id]))
        for (let i = 0; i < turns; i++) doc = rotateSelection(doc, new Set([id]))
        doc = syncViews(before, doc, 'schematic')
        for (const kind of ['bmp280', 'bmp280_6']) {
          const next = changeKind(doc, id, kind)!
          expect(circuit(next)).toEqual(circuit(doc))
          expect(sameCircuit(next)).toBe(true)
          doc = next
        }
      }
    }
  })
})

/** A connector wired to one resistor per pin. */
function connector(pins: number, wired = pins) {
  let doc = emptyDoc()
  const add = (kind: string, value: string, x: number, y: number): Id => {
    const added = addPart(doc, { kind, value, pos: { x, y } })
    doc = added.doc
    return added.id
  }
  const at = (id: Id, pin: string) => pinsOf(doc, doc.components[id]!).find((p) => p.def.id === pin)!.pos
  const j = add(`conn:${pins}`, '', 0, 0)
  const loads = Array.from({ length: wired }, (_, i) => add('resistor', '1k', 20, 8 * i - 12))
  loads.forEach((r, i) => { doc = connect(doc, at(j, String(i + 1)), at(r, '1')) })
  return { doc: syncViews(null, doc, 'schematic'), id: j }
}

describe('a connector', () => {
  it('moved its wires to the next pin when only its kind was changed', () => {
    const { doc, id } = connector(4)
    expect(circuit(updateComponent(doc, id, { kind: 'conn:6' }))).not.toEqual(circuit(doc))
  })

  it('keeps each wire on its pin when it gets longer or shorter', () => {
    const { doc, id } = connector(4)
    const six = changeKind(doc, id, 'conn:6')!
    expect(circuit(doc)).toEqual(['J1.1 R1.1', 'J1.2 R2.1', 'J1.3 R3.1', 'J1.4 R4.1'])
    expect(circuit(six)).toEqual(circuit(doc))
    expect(sameCircuit(six)).toBe(true)
    const two = changeKind(six, id, 'conn:2')!
    expect(circuit(two)).toEqual(['J1.1 R1.1', 'J1.2 R2.1'])
    expect(sameCircuit(two)).toBe(true)
    expect(looseEnds(two)).toBe(0)
    expect(computeNets(two).openWireEnds).toEqual([])
  })

  it('does so past 20 pins, where they go on two rows', () => {
    const { doc, id } = connector(20, 3)
    const long = changeKind(doc, id, 'conn:24')!
    expect(circuit(long)).toEqual(circuit(doc))
    expect(sameCircuit(long)).toBe(true)
    const short = changeKind(long, id, 'conn:20')!
    expect(circuit(short)).toEqual(circuit(doc))
    expect(sameCircuit(short)).toBe(true)
  })

  it('refuses a number of pins that doesn’t exist', () => {
    const { doc, id } = connector(4)
    for (const kind of ['conn:NaN', 'conn:0', 'conn:2.5', 'conn:400']) expect(changeKind(doc, id, kind)).toBeNull()
    expect(changeKind(doc, id, 'conn:4')).toBe(doc)
  })
})

describe('on a crowded breadboard', () => {
  /** Every column holds something around a 4-pin BMP280, but for `gap` free ones on its right. */
  const crowded = (gap: number) => {
    const board = addBoard(emptyDoc(), 'bb170', { x: 0, y: 0 })
    const { pos } = board.doc.wiring.boards[board.id]!
    const bmp = addToWiring(board.doc, { kind: 'bmp280', value: '' }, pos)
    let doc = bmp.doc
    const first = legsOf(doc, doc.components[bmp.id]!, doc.wiring.parts[bmp.id]!)[0]!.pos
    doc = withWiring(doc, { parts: { ...doc.wiring.parts, [bmp.id]: { rot: 0, pos: { x: pos.x + 12 + pos.x - first.x, y: pos.y } } } })
    // One pin in each other column: its strip is no longer free.
    const column = (x: number) => { doc = addToWiring(doc, { kind: 'conn:1', value: '' }, { x: pos.x + 2 * x, y: pos.y + 2 }).doc }
    for (let x = 0; x < 6; x++) column(x)
    for (let x = 10 + gap; x < 17; x++) column(x)
    return { doc: syncViews(emptyDoc(), doc, 'wiring'), id: bmp.id }
  }
  it('takes the free columns next to it', () => {
    const { doc, id } = crowded(2)
    const next = changeKind(doc, id, 'bmp280_6')!
    expect(next.wiring.parts[id]).toBeDefined()
    expect(legs(next, id)).toMatchObject(legs(doc, id))
    expect(circuit(next)).toEqual([])
  })
  it('gives up when there are none', () => {
    const { doc, id } = crowded(1)
    expect(changeKind(doc, id, 'bmp280_6')).toBeNull()
  })
  it('slides with its wires when the room is on the other side', () => {
    const board = addBoard(emptyDoc(), 'bb170', { x: 0, y: 0 })
    const { pos } = board.doc.wiring.boards[board.id]!
    const bmp = addToWiring(board.doc, { kind: 'bmp280', value: '' }, { x: pos.x + 18, y: pos.y })
    const r = addToWiring(bmp.doc, { kind: 'resistor', value: '1k' }, { x: pos.x + 28, y: pos.y + 2 })
    const leg = (doc: SchematicDoc, id: Id, pin: string) => legsOf(doc, doc.components[id]!, doc.wiring.parts[id]!).find((l) => l.pin === pin)!.pos
    const wired = connectPoints(r.doc, leg(r.doc, bmp.id, 'VCC'), leg(r.doc, r.id, '2'))
    const doc = syncViews(emptyDoc(), wired, 'wiring')
    const next = changeKind(doc, bmp.id, 'bmp280_6')!
    expect(legs(next, bmp.id).VCC).not.toBe(legs(doc, bmp.id).VCC)
    expect(circuit(next)).toEqual(circuit(doc))
    expect(circuit(next)).toEqual(['R1.2 U1.VCC'])
    expect(wiringNets(next).ofPin.size).toBe(wiringNets(doc).ofPin.size + 2)
  })
})
