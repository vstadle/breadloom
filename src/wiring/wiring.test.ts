import { describe, expect, it } from 'vitest'
import { pinsOf } from '../catalog/index.ts'
import { addPart, connect, crosses, deleteSelection, emptyDoc, setLabel } from '../core/commands.ts'
import { contains } from '../core/geometry.ts'
import { computeNets } from '../core/nets.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { BOARDS } from './boards.ts'
import { addBoard, addToWiring, connectPoints, deleteFromWiring, moveInWiring, newContacts, rotateInWiring, selfShorts, setFront } from './edit.ts'
import { coverRect, legsOf, partRect } from './footprints.ts'
import { isFront, wiringNets } from './nets.ts'
import { capacitorCode, resistorBands } from './codes.ts'
import { parseDoc } from '../store/schema.ts'
import { sameCircuit, syncSchematic, syncWiring } from './sync.ts'

const wire = (doc: SchematicDoc, a: Id, pinA: string, b: Id, pinB: string): SchematicDoc => {
  const at = (id: Id, pin: string): Point => pinsOf(doc, doc.components[id]!).find((p) => p.def.id === pin)!.pos
  return connect(doc, at(a, pinA), at(b, pinB))
}
const leg = (doc: SchematicDoc, id: Id, pin: string): Point => legsOf(doc, doc.components[id]!, doc.wiring.parts[id]!).find((l) => l.pin === pin)!.pos
/** Connections as text, for readable failures. */
const wired = (doc: SchematicDoc) => [...wiringNets(doc).pinsOf.values()]
  .map((legs) => [...new Set(legs.map((l) => `${doc.components[l.component]!.ref}.${l.pin}`))].sort().join(' ')).filter((t) => t.includes(' ')).sort()

/** Runs a change of the wiring view, then updates the schematic, as the editor does. */
const inWiring = (doc: SchematicDoc, change: (d: SchematicDoc) => SchematicDoc) => syncSchematic(doc, change(doc))
const inSchematic = (doc: SchematicDoc, change: (d: SchematicDoc) => SchematicDoc) => syncWiring(doc, change(doc))

describe('breadboards', () => {
  it('have the number of holes they are named after', () => {
    expect(BOARDS.bb400.holes).toHaveLength(400)
    expect(BOARDS.bb170.holes).toHaveLength(170)
  })
})

describe('codes printed on the parts', () => {
  it('gives the color bands of a resistor', () => {
    expect(resistorBands(220)).toEqual(['#cf3535', '#cf3535', '#8a5a33', '#c79a35']) // red red brown gold
    expect(resistorBands(4700)).toEqual(['#efcb29', '#8a55b8', '#cf3535', '#c79a35']) // yellow violet red gold
    expect(resistorBands(4.7)[2]).toBe('#c79a35') // gold: divided by ten
  })
  it('gives the code of a ceramic capacitor', () => {
    expect([100e-9, 22e-12, 4.7e-9, 10e-9].map(capacitorCode)).toEqual(['104', '22', '472', '103'])
  })
})

describe('from the schematic to the wiring view', () => {
  it('opens a schematic saved before the wiring view existed', () => {
    const { wiring: _, ...old } = plantGptNode()
    const opened = parseDoc(JSON.parse(JSON.stringify(old)))!
    expect(sameCircuit(syncWiring(null, opened))).toBe(true)
    const saved = syncWiring(null, plantGptNode())
    expect(parseDoc(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
  })
  it('wires the whole Plant-GPT node', () => {
    const doc = syncWiring(null, plantGptNode())
    expect(sameCircuit(doc)).toBe(true)
    expect(syncWiring(doc, doc)).toBe(doc)
  })
  it('puts small parts on a breadboard, each leg in a strip of its own', () => {
    let doc = emptyDoc()
    const r = addPart(doc, { kind: 'resistor', value: '220', pos: { x: 0, y: 0 } })
    const l = addPart(r.doc, { kind: 'led', value: 'rouge', pos: { x: 20, y: 0 } })
    doc = syncWiring(null, l.doc)
    expect(Object.values(doc.wiring.boards)).toHaveLength(1)
    expect(wired(doc)).toEqual([])
    doc = inSchematic(doc, (d) => wire(d, r.id, '2', l.id, 'A'))
    expect(wired(doc)).toEqual(['D1.A R1.2'])
    expect(sameCircuit(doc)).toBe(true)
  })
  it('removes the wire when the connection is deleted, and the part when it is deleted', () => {
    const a = addPart(emptyDoc(), { kind: 'resistor', value: '1k', pos: { x: 0, y: 0 } })
    const b = addPart(a.doc, { kind: 'resistor', value: '1k', pos: { x: 20, y: 0 } })
    const joined = syncWiring(null, wire(b.doc, a.id, '2', b.id, '1'))
    expect(Object.keys(joined.wiring.wires)).toHaveLength(1)
    const cut = inSchematic(joined, (d) => deleteSelection(d, new Set(Object.keys(d.wires))))
    expect(Object.keys(cut.wiring.wires)).toHaveLength(0)
    const gone = inSchematic(joined, (d) => deleteSelection(d, new Set([b.id])))
    expect(Object.keys(gone.wiring.parts)).toEqual([a.id])
    expect(Object.keys(gone.wiring.wires)).toHaveLength(0)
  })
})

describe('parts and wires do not hide each other', () => {
  const PLUGGED = ['resistor', 'led', 'led_rgb_ca', 'led_rgb_cc', 'capacitor', 'button', 'switch', 'potentiometer', 'diode', 'npn', 'nmos', 'conn:4', 'bmp280', 'bmp280_6', 'ads1015', 'bh1750']
  it.each(PLUGGED)('%s stands in front, with its wires around it and in visible holes', (kind) => {
    const pi = addPart(emptyDoc(), { kind: 'rpi', value: '', pos: { x: 0, y: 0 } })
    const part = addPart(pi.doc, { kind, value: '', pos: { x: 80, y: 0 } })
    const signals = pinsOf(part.doc, part.doc.components[pi.id]!).filter((p) => p.def.type === 'bidi')
    const drawn = pinsOf(part.doc, part.doc.components[part.id]!).reduce((d, p, i) => connect(d, signals[i]!.pos, p.pos), part.doc)
    const doc = syncWiring(null, drawn)
    const c = doc.components[part.id]!, at = doc.wiring.parts[part.id]!
    expect(isFront(doc, part.id)).toBe(true)
    const wires = Object.values(doc.wiring.wires)
    expect(wires.length).toBeGreaterThan(1)
    expect(wires.filter((w) => crosses(w.points, partRect(doc, kind, at)))).toEqual([])
    expect(wires.flatMap((w) => [w.points[0]!, w.points.at(-1)!]).filter((p) => contains(coverRect(doc, c, at), p))).toEqual([])
  })
  it('keeps boards wired by their own pins behind the wires, unless asked otherwise', () => {
    const doc = syncWiring(null, plantGptNode())
    const pi = Object.values(doc.components).find((c) => c.kind === 'rpi')!.id
    expect(isFront(doc, pi)).toBe(false)
    const front = setFront(doc, new Set([pi]), true)
    expect(isFront(front, pi)).toBe(true)
    // The choice survives a move, a rotation and a save.
    const moved = rotateInWiring(moveInWiring(front, new Set([pi]), { x: -4, y: 0 }), new Set([pi]))
    expect(isFront(parseDoc(JSON.parse(JSON.stringify(moved)))!, pi)).toBe(true)
  })
})

describe('from the wiring view to the schematic', () => {
  const start = () => {
    const board = addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 })
    const b = board.doc.wiring.boards[board.id]!
    const hole = (column: number, y: number): Point => ({ x: b.pos.x + 2 * (column - 1), y: b.pos.y + y })
    return { doc: board.doc, board: board.id, hole }
  }
  it('connects two parts that share a strip', () => {
    const s = start()
    let doc = s.doc
    const r = addToWiring(doc, { kind: 'resistor', value: '220' }, s.hole(5, 20))
    doc = syncSchematic(doc, r.doc)
    const l = addToWiring(doc, { kind: 'led', value: 'rouge' }, s.hole(7, 18)) // anode in column 7, like pin 2 of R1
    expect(newContacts(doc, l.doc)).toEqual([[r.id, l.id]])
    doc = syncSchematic(doc, l.doc)
    expect(computeNets(doc).nets.filter((n) => n.pins.length > 1).map((n) => n.pins.length)).toEqual([2])
    expect(sameCircuit(doc)).toBe(true)
  })
  it('notices a part whose own pins end up in the same strip', () => {
    const s = start()
    const flat = addToWiring(s.doc, { kind: 'resistor', value: '220' }, s.hole(5, 2))
    expect(selfShorts(s.doc, flat.doc)).toEqual([])
    const along = addToWiring(s.doc, { kind: 'bmp280', value: '' }, s.hole(3, 28)) // its row of pins in the first group of a rail
    expect(selfShorts(s.doc, along.doc)).toEqual([along.id])
    expect(selfShorts(along.doc, moveInWiring(along.doc, new Set([along.id]), { x: -2, y: 0 }))).toEqual([]) // already known
    const pi = addToWiring(s.doc, { kind: 'rpi', value: '' }, { x: -80, y: 0 })
    expect(selfShorts(s.doc, pi.doc)).toEqual([]) // its ground pins are joined by design
  })
  it('keeps the connection when one of them moves away, and cuts it with the wire', () => {
    const s = start()
    const r = addToWiring(s.doc, { kind: 'resistor', value: '220' }, s.hole(5, 20))
    const l = addToWiring(r.doc, { kind: 'led', value: 'rouge' }, s.hole(7, 18))
    let doc = syncSchematic(s.doc, l.doc)
    doc = inWiring(doc, (d) => moveInWiring(d, new Set([l.id]), { x: 10, y: 0 }))
    expect(wired(doc)).toEqual(['D1.A R1.2'])
    doc = inWiring(doc, (d) => deleteFromWiring(d, new Set(Object.keys(d.wiring.wires))))
    expect(wired(doc)).toEqual([])
    expect(sameCircuit(doc)).toBe(true)
  })
  it('only stretches the wires during a rough move, and leaves every end on its pin', () => {
    const doc = syncWiring(null, plantGptNode())
    const pi = Object.values(doc.components).find((c) => c.kind === 'rpi')!.id
    const by = { x: -6, y: 4 }
    const rough = moveInWiring(doc, new Set([pi]), by, true), real = moveInWiring(doc, new Set([pi]), by)
    expect(rough.wiring.parts).toEqual(real.wiring.parts)
    expect(sameCircuit(rough)).toBe(true)
    expect(sameCircuit(real)).toBe(true)
  })
  it('names the ground and the supplies with symbols', () => {
    let doc = emptyDoc()
    const pi = addToWiring(doc, { kind: 'rpi', value: '' }, { x: 0, y: 0 })
    doc = syncSchematic(doc, pi.doc)
    const bmp = addToWiring(doc, { kind: 'bmp280', value: '' }, { x: 40, y: 0 })
    doc = syncSchematic(doc, bmp.doc)
    for (const [a, b] of [['1', 'VCC'], ['6', 'GND'], ['3', 'SDA']] as const) doc = inWiring(doc, (d) => connectPoints(d, leg(d, pi.id, a), leg(d, bmp.id, b)))
    const names = computeNets(doc).nets.filter((n) => n.pins.some((p) => p.component === bmp.id && p.pin.id !== 'SCL')).map((n) => n.names[0]).sort()
    expect(names).toEqual(['3V3', 'GND', undefined])
    expect(sameCircuit(doc)).toBe(true)
    expect(Object.values(doc.wiring.wires).map((w) => w.color)).toEqual(['red', 'black', 'blue'])
  })
  it('keeps the circuit when the breadboard is deleted', () => {
    const doc = syncWiring(null, plantGptNode())
    const before = wired(doc)
    const after = inWiring(doc, (d) => deleteFromWiring(d, new Set(Object.keys(d.wiring.boards))))
    expect(wired(after)).toEqual(before)
    expect(Object.keys(after.wiring.boards)).toHaveLength(0)
    expect(sameCircuit(after)).toBe(true)
  })
})

describe('both views always show the same circuit', () => {
  // Small seeded generator, so that a failure can be replayed.
  const random = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const KINDS = ['resistor', 'led', 'capacitor', 'npn', 'bmp280', 'ads1015', 'battery', 'button', 'led_rgb_ca', 'rpi', 'uno', 'conn:4']

  it.each([1, 2, 3, 4, 5, 6])('after random changes on either side (series %i)', (seed) => {
    const next = random(seed)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const around = (n: number) => 2 * Math.floor((next() - 0.5) * n)
    let doc = seed % 2 ? syncWiring(null, plantGptNode()) : addBoard(emptyDoc(), 'bb400', { x: 0, y: 0 }).doc
    for (let step = 0; step < 60; step++) {
      const before = doc
      const real = Object.keys(doc.wiring.parts)
      const wiringSide = next() < 0.5
      const what = real.length < 3 ? 0 : next()
      let label = ''
      let changed: SchematicDoc
      if (wiringSide) {
        const legs = [...wiringNets(doc).pinsOf.values()].flat()
        if (what < 0.2) [label, changed] = ['add', addToWiring(doc, { kind: pick(KINDS), value: '' }, { x: around(60), y: around(40) }).doc]
        else if (what < 0.5) [label, changed] = ['connect', connectPoints(doc, pick(legs).pos, pick(legs).pos)]
        else if (what < 0.75) {
          label = 'move'
          changed = moveInWiring(doc, new Set([pick([...real, ...Object.keys(doc.wiring.boards)])]), { x: around(30), y: around(20) })
        } else if (what < 0.85) [label, changed] = ['rotate', rotateInWiring(doc, new Set([pick(real)]))]
        else [label, changed] = ['delete', deleteFromWiring(doc, new Set([pick([...real, ...Object.keys(doc.wiring.wires)])]))]
        if (label === 'move' || label === 'rotate') {
          const now = wiringNets(changed).ofPin
          for (const legs of wiringNets(before).pinsOf.values()) {
            if (new Set(legs.map((l) => now.get(`${l.component}/${l.pin}`))).size > 1) throw new Error(`Step ${step}: "${label}" cut a connection`)
          }
        }
        doc = syncSchematic(before, changed)
      } else {
        const parts = Object.values(doc.components)
        const pin = () => pick(pinsOf(doc, pick(parts))).pos
        if (what < 0.2) [label, changed] = ['add', addPart(doc, { kind: pick([...KINDS, 'gnd', 'supply']), value: '3V3', pos: { x: around(120), y: around(80) } }).doc]
        else if (what < 0.55) [label, changed] = ['connect', connect(doc, pin(), pin())]
        else if (what < 0.7) [label, changed] = ['label', setLabel(doc, pin(), pick(['A', 'B', 'SDA']))]
        else [label, changed] = ['delete', deleteSelection(doc, new Set([pick([...Object.keys(doc.components), ...Object.keys(doc.wires), ...Object.keys(doc.labels)])]))]
        doc = syncWiring(before, changed)
      }
      if (!sameCircuit(doc)) throw new Error(`Step ${step}: "${label}" in the ${wiringSide ? 'wiring view' : 'schematic'} left the two views different`)
    }
  })
})
