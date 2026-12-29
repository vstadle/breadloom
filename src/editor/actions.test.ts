import { beforeEach, describe, expect, it } from 'vitest'
import { defOf } from '../catalog/index.ts'
import { emptyDoc } from '../core/commands.ts'
import { computeNets } from '../core/nets.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { commitWiring, loadDoc, select, showSheet, undo, useEditor } from '../store/editor.ts'
import { addBoard, addToWiring, moveInWiring, selfShorts } from '../wiring/edit.ts'
import { currentSeries, drop } from '../wiring/moves.ts'
import { contactsOf } from '../wiring/nets.ts'
import { sameCircuit } from '../wiring/sync.ts'
import { nudge, rotate } from './actions.ts'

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
    expect(state().info).toContain('Relié par la plaque')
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
