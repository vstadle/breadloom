import { beforeEach, describe, expect, it } from 'vitest'
import { defOf } from '../catalog/index.ts'
import { emptyDoc } from '../core/doc.ts'
import { computeNets, drawnNets, pinKey } from '../core/nets.ts'
import { MAX_TEXT } from '../core/text.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { commitWiring, NO_ROOM, select, undo, useEditor } from '../store/editor.ts'
import { loadDoc, showSheet } from '../store/view.ts'
import { moveInWiring } from '../wiring/edit.ts'
import { addBoard, addToWiring } from '../wiring/place.ts'
import { contactsOf, selfShorts } from '../wiring/nets.ts'
import { sameCircuit } from '../wiring/sync.ts'
import { currentSeries, drop } from './moves.ts'
import { copy, duplicate, insert, insertLabel, nudge, paste, pinPosition, renameNet, rotate, selectAll, setRef, setValue } from './actions.ts'

const state = useEditor.getState
const idOf = (ref: string): Id => Object.values(state().doc.components).find((c) => c.ref === ref)!.id
/** Pins joined on the schematic. */
const circuit = (doc: SchematicDoc = state().doc): string[] =>
  computeNets(doc).nets.map((n) => n.pins.filter((p) => !defOf(doc, doc.components[p.component]!.kind).netName).map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).sort().join(' ')).filter(Boolean).sort()

describe('moving a part on the breadboard, step by step', () => {
  beforeEach(() => {
    loadDoc(plantGptNode())
    showSheet('wiring')
  })

  it('never lets the board join the pins of a LED that is turned', () => {
    const start = state().doc, before = circuit(), led = idOf('D1')
    const holes = (doc: SchematicDoc) => contactsOf(doc).legs.filter((l) => l.component === led).map((l) => `${l.pos.x},${l.pos.y}`)
    select([led])
    rotate() // a quarter turn would put its four legs in the same column
    expect(state().doc.wiring.parts[led]!.rot).toBe(180)
    expect(holes(state().doc)).toEqual(holes(start).reverse())
    expect(state().info).toContain('Tourné de 180°')
    expect(circuit()).toEqual(before)
    expect(sameCircuit(state().doc)).toBe(true)
    rotate()
    expect(state().doc.wiring).toEqual(start.wiring) // a full turn: the very same wires
    expect(circuit()).toEqual(before)
  })

  it('gives every part its place and its wires back after a full turn, whatever it met', () => {
    const start = state().doc, before = circuit()
    for (const id of Object.keys(start.wiring.parts)) {
      select([id])
      for (let i = 0; i < 4; i++) {
        rotate()
        expect(circuit()).toEqual(before)
        expect(sameCircuit(state().doc)).toBe(true)
        if (state().doc.wiring.parts[id]!.rot === 0) break
      }
      expect(state().doc.wiring).toEqual(start.wiring)
    }
  })

  it('forgets what a part touched on its way with the arrows', () => {
    const start = state().doc, before = circuit()
    for (const ref of ['D1', 'R1', 'U3']) {
      select([idOf(ref)])
      const path = [[2, 0], [2, 0], [0, 2], [0, 2], [2, 0], [0, -2], [0, -2], [-2, 0], [-2, 0], [-2, 0]] as const
      for (const [x, y] of path) nudge(x, y)
      const at = state().doc.wiring.parts[idOf(ref)]!.pos, from = start.wiring.parts[idOf(ref)]!.pos
      if (at.x !== from.x || at.y !== from.y) nudge(from.x - at.x, from.y - at.y) // it has jumped over a rail
      expect(circuit()).toEqual(before)
      expect(state().doc.wiring).toEqual(start.wiring)
    }
  })

  it('forgets it with the mouse too, even when the part was let go in between', () => {
    const start = state().doc, before = circuit(), led = idOf('D1')
    for (const x of [2, 4, -4]) {
      select([led])
      expect(drop(currentSeries(), { x, y: 0 })).toBe(true)
      select([])
      select([led])
      expect(drop(currentSeries(), { x: -x, y: 0 })).toBe(true)
      expect(circuit()).toEqual(before)
      expect(state().doc.wiring).toEqual(start.wiring)
    }
  })

  it('keeps what the board connects where the part stays', () => {
    select([idOf('D1')])
    drop(currentSeries(), { x: 2, y: 0 })
    expect(state().info).toContain('Relié par la breadboard')
    const joined = circuit()
    select([idOf('U3')])
    drop(currentSeries(), { x: 0, y: -40 })
    expect(circuit()).toEqual(joined)
    expect(sameCircuit(state().doc)).toBe(true)
  })

  it('starts again from what is on screen after another change', () => {
    const led = idOf('D1')
    select([led])
    nudge(2, 0)
    nudge(2, 0)
    undo()
    const shown = state().doc
    nudge(0, 0)
    nudge(2, 0)
    expect(state().doc.wiring.parts[led]!.pos.x).toBe(shown.wiring.parts[led]!.pos.x + 2)
  })
})

describe('a place where the board would join the pins of a part', () => {
  const vertical = () => {
    loadDoc(emptyDoc())
    showSheet('wiring')
    const board = addBoard(state().doc, 'bb400', { x: 0, y: 0 })
    const { pos } = board.doc.wiring.boards[board.id]!
    const led = addToWiring(board.doc, { kind: 'led_rgb_ca', value: '', rot: 90 }, { x: pos.x - 30, y: pos.y })
    commitWiring(led.doc)
    return { led: led.id, column: { x: pos.x + 20, y: pos.y + 18 } }
  }
  it('is refused, with an explanation', () => {
    const { led, column } = vertical()
    const doc = state().doc, at = doc.wiring.parts[led]!.pos
    const dropped = moveInWiring(doc, new Set([led]), { x: column.x - at.x, y: column.y - at.y })
    expect(selfShorts(doc, dropped)).toEqual([led])
    expect(commitWiring(dropped)).toBe(false)
    expect(state().doc).toBe(doc)
    expect(state().notice).toContain('relierait entre elles des broches de D1')
  })
  it('is jumped over with the arrows', () => {
    loadDoc(emptyDoc())
    showSheet('wiring')
    const board = addBoard(state().doc, 'bb400', { x: 0, y: 0 })
    const { pos } = board.doc.wiring.boards[board.id]!
    const led = addToWiring(board.doc, { kind: 'led_rgb_ca', value: '' }, { x: pos.x + 6, y: pos.y - 14 })
    commitWiring(led.doc)
    select([led.id])
    const rows: number[] = []
    for (let i = 0; i < 9; i++) {
      nudge(0, 2)
      expect(selfShorts(emptyDoc(), state().doc)).toEqual([])
      rows.push(state().doc.wiring.parts[led.id]!.pos.y - pos.y)
    }
    expect(rows).toContain(0) // the first row of the board, past both rails
    expect(rows).not.toContain(-8)
  })
  it('stops the arrows when it is too wide to jump over', () => {
    const { led } = vertical()
    select([led])
    for (let i = 0; i < 40; i++) nudge(2, 0)
    expect(selfShorts(emptyDoc(), state().doc)).toEqual([])
    expect(state().notice).toContain('Impossible ici')
  })
})

describe('copies on the schematic', () => {
  beforeEach(() => {
    loadDoc(plantGptNode())
    showSheet('schematic')
  })
  /** Pins joined by the wires alone: names connect on purpose. */
  const drawn = (doc: SchematicDoc) => drawnNets(doc).nets.map((n) => n.pins.map((p) => pinKey(p.component, p.pin.id)).sort().join(' ')).filter(Boolean).sort()

  it('made with Ctrl + D touch nothing, wherever their model is', () => {
    const start = state().doc, before = drawn(start)
    for (const c of Object.values(start.components)) {
      loadDoc(start)
      select([c.id])
      duplicate()
      const { doc, selection } = state()
      const [copy] = selection
      expect(doc.components[copy!]!.kind, c.ref).toBe(c.kind)
      const [own, others] = [true, false].map((mine) => drawn(doc).filter((n) => n.includes(copy!) === mine)) as [string[], string[]]
      expect(others, c.ref).toEqual(before)
      expect(own.join(' ').split(' ').every((p) => p.startsWith(`${copy!}/`)), c.ref).toBe(true)
      for (const w of Object.values(start.wires)) expect(doc.wires[w.id]).toEqual(w)
    }
  })

  it('keep the wires between them', () => {
    const start = state().doc, two = [idOf('U3'), idOf('U4')]
    select(two)
    duplicate()
    const copies = [...state().selection].filter((id) => state().doc.components[id])
    const between = (doc: SchematicDoc, ids: Id[]) => drawn(doc).filter((n) => ids.every((id) => n.includes(id))).length
    expect(between(state().doc, copies)).toBe(between(start, two))
    expect(between(start, two)).toBeGreaterThan(0)
  })

  it('go beside what is under the pointer, and are refused when there is no room', () => {
    const start = state().doc, before = drawn(start), adc = idOf('U3')
    select([idOf('#PWR4')])
    copy()
    const pin = pinPosition(adc, 'SDA')!
    paste(pin)
    const [symbol] = state().selection
    const { pos } = state().doc.components[symbol!]!
    expect(Math.hypot(pos.x - pin.x, pos.y - pin.y)).toBeLessThan(16)
    expect(drawn(state().doc).filter((n) => !n.includes(symbol!))).toEqual(before)

    loadDoc(start)
    selectAll()
    copy()
    const doc = state().doc
    paste(doc.components[adc]!.pos)
    expect(state().doc).toBe(doc)
    expect(state().notice).toBe(NO_ROOM)
    paste({ x: 0, y: 400 })
    expect(Object.keys(state().doc.components)).toHaveLength(2 * Object.keys(start.components).length)
    expect(state().notice).toBeNull()
  })
})

describe('what is typed or drawn and can’t be done', () => {
  const LONG = 'x'.repeat(MAX_TEXT + 1)
  beforeEach(() => {
    loadDoc(plantGptNode())
    showSheet('schematic')
  })

  it('is said for a net name that is too long, and changes nothing', () => {
    const { doc } = state(), at = pinPosition(idOf('U4'), 'DO')!, symbol = Object.values(doc.components).find((c) => c.kind === 'supply')!.id
    renameNet(at, LONG)
    expect([state().doc, state().notice]).toEqual([doc, expect.stringContaining('trop long')])
    expect(setValue(symbol, LONG)).toContain('trop long')
    const box = { at: { x: 0, y: 200 }, wire: { from: pinPosition(idOf('U3'), 'A3')!, via: [] } }
    useEditor.setState({ quickAdd: box })
    insertLabel(LONG, box)
    expect(state().doc).toBe(doc)
    expect(state().quickAdd).toBe(box) // what was typed can still be shortened
    expect(state().notice).toContain('trop long')
  })

  it('never gives two parts the same reference once it is cut', () => {
    expect(setRef(idOf('U3'), `${LONG}1`)).toBeNull()
    expect(setRef(idOf('U4'), `${LONG}2`)).toContain('déjà utilisé')
  })

  it('is said for a wire that can’t be drawn to a new part or a name', () => {
    const { doc } = state(), from = pinPosition(idOf('R1'), '2')!, over = pinPosition(idOf('R1'), '1')!
    const box = { at: { x: -62, y: 80 }, wire: { from, via: [over] } }
    insertLabel('ESSAI', box)
    expect([state().doc, state().notice]).toEqual([doc, NO_ROOM])
    insert({ kind: 'resistor', value: '1k' }, box)
    expect(Object.keys(state().doc.components)).toHaveLength(Object.keys(doc.components).length + 1)
    expect(state().notice).toContain('sans son fil')
  })
})
