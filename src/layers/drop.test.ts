import { describe, expect, it } from 'vitest'
import type { Id, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { syncViews } from '../wiring/sync.ts'
import { contentsOf } from './contents.ts'
import { landed, landingOn, takenWith } from './drop.ts'
import { groupWires, membersOf } from './groups.ts'
import { layerOf, NO_LAYER } from './layers.ts'

const start = syncViews(null, plantGptNode(), 'schematic')
const layer = (name: string): string => start.layers.find((l) => l.name === name)!.id
const part = (ref: string): Id => Object.values(start.components).find((c) => c.ref === ref)!.id
const LED = layer('LED'), SOIL = layer('Humidité du sol')
const [BOARD] = Object.keys(start.wiring.boards) as [Id]
/** Wires listed with the LED on the breadboard. They follow it there: no layer was chosen for them. */
const [a, b, c] = contentsOf(start, 'wiring').get(LED)!.wires as [Id, Id, Id]
const { doc: grouped, id: group } = groupWires(start, [a, b], 'Couleurs')!
const drop = (doc: SchematicDoc, ids: readonly Id[], to: string, over: Id | null = null) => landed(doc, 'wiring', ids, { layer: to, group: over })

describe('what goes with a row', () => {
  const D1 = part('D1'), R1 = part('R1')
  it('is the row alone, unless it is selected', () => {
    expect(takenWith(start, new Set(), [D1])).toEqual([D1])
    expect(takenWith(start, new Set([R1, a]), [D1])).toEqual([D1])
    expect(takenWith(grouped, new Set([a]), [a, b])).toEqual([a, b]) // a group that is only partly selected
  })

  it('is the parts of the selection, which the wires and the breadboard follow by themselves', () => {
    expect(takenWith(start, new Set([D1, a, R1, BOARD]), [D1])).toEqual([D1, R1])
  })

  it('is the whole selection when a wire or a breadboard is what is taken', () => {
    expect(takenWith(start, new Set([D1, a, BOARD]), [a])).toEqual([D1, a, BOARD])
    expect(takenWith(start, new Set([D1, a, BOARD]), [BOARD])).toEqual([D1, a, BOARD])
  })
})

it('lands in a group only with a wire', () => {
  expect(landingOn(grouped, [a], LED, group)).toEqual({ layer: LED, group })
  expect(landingOn(grouped, [part('D1'), c], LED, group)).toEqual({ layer: LED, group })
  expect(landingOn(grouped, [part('D1'), BOARD], LED, group)).toEqual({ layer: LED, group: null })
  expect(landingOn(grouped, [a], LED, undefined)).toEqual({ layer: LED, group: null })
})

describe('a drop', () => {
  it('moves parts and breadboards to the layer', () => {
    const next = drop(start, [part('D1'), BOARD], SOIL)!
    expect(contentsOf(next, 'wiring').get(SOIL)).toMatchObject({ parts: expect.arrayContaining([part('D1')]), boards: [BOARD] })
    expect(layerOf(drop(start, [part('D1')], NO_LAYER)!, part('D1'))).toBe(NO_LAYER)
  })

  it('changes nothing where the items are already, or on a layer that is gone', () => {
    expect(drop(start, [part('D1')], LED)).toBeNull()
    expect(drop(start, [a, b], LED)).toBeNull()
    expect(drop(grouped, [a, b], LED)).toBeNull()
    expect(drop(grouped, [a], LED, group)).toBeNull()
    expect(drop(start, [part('D1')], 'gone')).toBeNull()
  })

  it('lets the wires listed there go on following their parts', () => {
    const next = drop(start, [part('U2'), a], LED)!
    expect(layerOf(next, part('U2'))).toBe(LED)
    expect(next.wiring.wires[a]).toBe(start.wiring.wires[a])
    expect(drop(start, [a], SOIL)!.wiring.wires[a]!.layer).toBe(SOIL)
  })

  it('adds wires to a group, or takes them out of it', () => {
    const more = drop(grouped, [c, part('U2')], LED, group)!
    expect(membersOf(more, group).sort()).toEqual([a, b, c].sort())
    expect(layerOf(more, part('U2'))).toBe(LED) // the part goes to the layer of the group
    const less = drop(more, [c], LED)!
    expect(membersOf(less, group).sort()).toEqual([a, b].sort())
    expect(less.wiring.wires[c]!.layer).toBe(LED)
  })
})
