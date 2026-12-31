import { beforeEach, describe, expect, it } from 'vitest'
import { pinsOf } from '../catalog/index.ts'
import { addPart } from '../core/commands.ts'
import { key, onPolyline } from '../core/geometry.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { copy, paste, remove, selectAll } from '../editor/actions.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { chooseLayer, commit, currentLayer, redo, seenDoc, select, setLevel, setLevels, setOthers, undo, useEditor } from '../store/editor.ts'
import { loadDoc, showSheet } from '../store/view.ts'
import { parseDoc } from '../store/schema.ts'
import { contactsOf } from '../wiring/nets.ts'
import { sameCircuit, syncViews } from '../wiring/sync.ts'
import { addLayer, ALL_SHOWN, around, joinLayer, layerIds, layerOf, moveToLayer, NO_LAYER, othersLevel, partsOf, removeLayer, renameLayer, type Level, type Levels } from './layers.ts'
import { seenOf } from './seen.ts'

const idOf = (doc: SchematicDoc, ref: string): Id => Object.values(doc.components).find((c) => c.ref === ref)!.id
const refs = (doc: SchematicDoc, ids: Iterable<Id>): string[] => [...ids].flatMap((id) => (doc.components[id] && !doc.components[id].ref.startsWith('#') ? doc.components[id].ref : [])).sort()

/** The Plant-GPT node, cut into three layers. The Raspberry Pi has none. */
function layered(): { doc: SchematicDoc; soil: Id; air: Id; led: Id } {
  const base = syncViews(null, plantGptNode(), 'schematic')
  const bare = base.layers.reduce<SchematicDoc>((d, l) => removeLayer(d, l.id), base)
  const soil = addLayer(bare, [idOf(bare, 'U4'), idOf(bare, 'U3')], 'Sol')
  const air = addLayer(soil.doc, [idOf(bare, 'U2')], 'Air')
  const led = addLayer(air.doc, [idOf(bare, 'D1'), idOf(bare, 'R1')], 'LED')
  return { doc: led.doc, soil: soil.id, air: air.id, led: led.id }
}
/** Parts found at both ends of a wire of the wiring view, by reference. */
function endsOf(doc: SchematicDoc, id: Id): string[][] {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  const { points } = doc.wiring.wires[id]!
  return [points[0]!, points.at(-1)!].map((p) => refs(doc, (legsAtNode.get(nodeAt(p)) ?? []).map((l) => l.component)))
}
/** Ends of the wires that touch nothing visible, in both views: neither a pin, nor another wire. */
function looseEnds(seen: SchematicDoc): string[] {
  const { nodeAt, legsAtNode } = contactsOf(seen)
  const jumpers = Object.values(seen.wiring.wires).flatMap((w) => [w.points[0]!, w.points.at(-1)!].map(nodeAt))
  const pins = new Set(Object.values(seen.components).flatMap((c) => pinsOf(seen, c).map((p) => key(p.pos))))
  const wires = Object.values(seen.wires)
  return [
    ...jumpers.filter((n) => !legsAtNode.has(n) && jumpers.filter((o) => o === n).length < 2),
    ...wires.flatMap((w) => [w.points[0]!, w.points.at(-1)!].filter((p) => !pins.has(key(p)) && !wires.some((o) => o !== w && onPolyline(p, o.points))).map(key)),
  ]
}
const pinAt = (doc: SchematicDoc, ref: string, pin: string) => pinsOf(doc, doc.components[idOf(doc, ref)]!).find((p) => p.def.id === pin)!.pos

describe('layers', () => {
  it('hold real parts, one layer each, and change nothing to the circuit', () => {
    const { doc, soil, air, led } = layered()
    expect(refs(doc, partsOf(doc, soil))).toEqual(['U3', 'U4'])
    expect(refs(doc, partsOf(doc, NO_LAYER))).toEqual(['RPI1'])
    const moved = moveToLayer(doc, Object.keys(doc.components), air)
    expect(refs(doc, partsOf(moved, air))).toEqual(['D1', 'R1', 'RPI1', 'U2', 'U3', 'U4'])
    expect(partsOf(moved, soil)).toEqual([])
    expect(Object.values(moved.components).filter((c) => c.ref.startsWith('#') && c.layer)).toEqual([]) // power symbols follow their wires
    expect(sameCircuit(moved)).toBe(true)
    expect(moveToLayer(doc, [idOf(doc, 'D1')], led)).toBe(doc)
  })

  it('are added, renamed and removed without losing a part', () => {
    const { doc, soil } = layered()
    const more = addLayer(doc)
    expect(more.doc.layers.map((l) => l.name)).toEqual(['Sol', 'Air', 'LED', 'Calque 4'])
    expect(renameLayer(doc, soil, '  Humidité  ').layers[0]!.name).toBe('Humidité')
    expect(renameLayer(doc, soil, '  ')).toBe(doc)
    const less = removeLayer(doc, soil)
    expect(less.layers.map((l) => l.name)).toEqual(['Air', 'LED'])
    expect(refs(less, partsOf(less, NO_LAYER))).toEqual(['RPI1', 'U3', 'U4'])
    expect(Object.keys(less.components)).toEqual(Object.keys(doc.components))
  })

  it('treat a part of an unknown layer as a part without one', () => {
    const { doc, soil } = layered()
    const orphan = { ...doc, layers: doc.layers.filter((l) => l.id !== soil) }
    expect(layerOf(orphan, idOf(doc, 'U3'))).toBe(NO_LAYER)
  })

  it('tell when all but one are set back', () => {
    const { doc, soil, air } = layered()
    expect(othersLevel(doc, soil, ALL_SHOWN)).toBe('full')
    expect(othersLevel(doc, soil, around(doc, soil, 'faint'))).toBe('faint')
    expect(othersLevel(doc, air, around(doc, soil, 'faint'))).toBeNull()
    expect(othersLevel(doc, soil, new Map<string, Level>([[air, 'hidden']]))).toBeNull()
  })

  it('are saved with the schematic, and absent from older ones', () => {
    const { doc } = layered()
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
    const { layers: _, ...old } = JSON.parse(JSON.stringify(syncViews(null, plantGptNode(), 'schematic'))) as SchematicDoc
    expect(parseDoc(old)!.layers).toEqual([])
    expect(parseDoc({ ...doc, layers: [doc.layers[0], doc.layers[0]] })).toBeNull()
  })
})

describe('what the layers let through', () => {
  it('is the document itself when nothing is set back', () => {
    const { doc, soil } = layered()
    expect(seenOf(doc, ALL_SHOWN).doc).toBe(doc)
    expect(seenOf(doc, new Map<string, Level>([[soil, 'full'], ['gone', 'hidden']])).doc).toBe(doc)
  })

  it('shows one layer alone, with the wires between its parts and no loose one', () => {
    const { doc, soil } = layered()
    const { doc: seen, faint } = seenOf(doc, around(doc, soil, 'hidden'))
    expect(refs(doc, Object.keys(seen.components))).toEqual(['U3', 'U4'])
    expect(refs(doc, Object.keys(seen.wiring.parts))).toEqual(['U3', 'U4'])
    expect(faint.size).toBe(0)
    expect(Object.keys(seen.wiring.boards)).toHaveLength(1) // the converter is plugged into it
    // AO to A0 is inside the layer. SDA and SCL leave it.
    const passes = (at: { x: number; y: number }) => Object.values(seen.wires).some((w) => w.points.some((p) => key(p) === key(at)))
    expect([passes(pinAt(doc, 'U4', 'AO')), passes(pinAt(doc, 'U3', 'A0')), passes(pinAt(doc, 'U3', 'SDA'))]).toEqual([true, true, false])
    for (const id of Object.keys(seen.wiring.wires)) expect(endsOf(doc, id).flat().filter((r) => !['U3', 'U4'].includes(r))).toEqual([])
    // Its supplies are named, those of the others are gone.
    const symbols = Object.values(seen.components).filter((c) => c.ref.startsWith('#'))
    expect(symbols.map((c) => c.kind).sort()).toEqual(['gnd', 'gnd', 'gnd', 'supply', 'supply'])
  })

  it('hides the breadboard once nothing plugged into it is left', () => {
    const { doc } = layered()
    const alone = addLayer(doc, [idOf(doc, 'U4')], 'Sonde')
    const { doc: seen } = seenOf(alone.doc, around(alone.doc, alone.id, 'hidden'))
    expect(refs(doc, Object.keys(seen.wiring.parts))).toEqual(['U4'])
    expect([seen.wiring.boards, seen.wiring.wires]).toEqual([{}, {}])
  })

  it('shows a breadboard with its own layer once it has one, whatever it carries', () => {
    const { doc, soil, led } = layered()
    const [board] = Object.keys(doc.wiring.boards) as [Id]
    const chosen = moveToLayer(doc, [board], led)
    expect(seenOf(chosen, around(chosen, soil, 'hidden')).doc.wiring.boards).toEqual({})
    expect(seenOf(chosen, around(chosen, soil, 'faint')).faint.has(board)).toBe(true)
    expect(seenOf(chosen, new Map<string, Level>([[led, 'hidden']])).doc.wiring.boards).toEqual({})
    expect(Object.keys(seenOf(chosen, around(chosen, led, 'hidden')).doc.wiring.boards)).toEqual([board])
    expect(moveToLayer(chosen, [board], null).wiring.boards).toEqual(doc.wiring.boards) // it follows its parts again
    expect(moveToLayer(doc, [board], NO_LAYER).wiring.boards[board]!.layer).toBe(NO_LAYER)
    expect(sameCircuit(chosen)).toBe(true)
    expect(parseDoc(JSON.parse(JSON.stringify(chosen)))).toEqual(chosen)
  })

  it('keeps the others behind, and in full the wires plugged into the layer', () => {
    const { doc, soil } = layered()
    const { doc: seen, faint } = seenOf(doc, around(doc, soil, 'faint'))
    expect(Object.keys(seen.components)).toHaveLength(Object.keys(doc.components).length)
    expect(refs(doc, faint)).toEqual(['D1', 'R1', 'RPI1', 'U2'])
    for (const id of Object.keys(doc.wiring.wires)) {
      const ends = endsOf(doc, id).flat()
      if (ends.some((r) => r === 'U3' || r === 'U4')) expect(faint.has(id)).toBe(false)
      else if (ends.length === 2) expect(faint.has(id)).toBe(true)
    }
    expect(faint.has(Object.keys(doc.wiring.boards)[0]!)).toBe(false)
  })

  it('never leaves a wire hanging, for every way to set four layers', () => {
    const { doc } = layered()
    const ids = layerIds(doc)
    const LEVELS: Level[] = ['full', 'faint', 'hidden']
    for (let n = 0; n < 3 ** ids.length; n++) {
      const levels: Levels = new Map(ids.map((id, i) => [id, LEVELS[Math.floor(n / 3 ** i) % 3]!]))
      const { doc: seen, faint } = seenOf(doc, levels)
      for (const c of Object.values(doc.components)) {
        if (c.ref.startsWith('#')) continue
        const level = levels.get(layerOf(doc, c.id))
        expect([Boolean(seen.components[c.id]), Boolean(seen.wiring.parts[c.id]), faint.has(c.id)]).toEqual([level !== 'hidden', level !== 'hidden', level === 'faint'])
      }
      expect(looseEnds(seen)).toEqual([])
      if (n === 0) expect(seen).toBe(doc)
      if (ids.every((id) => levels.get(id) === 'hidden')) expect([seen.components, seen.wires, seen.labels, seen.wiring.parts, seen.wiring.wires, seen.wiring.boards]).toEqual([{}, {}, {}, {}, {}, {}])
    }
  })

  it('always shows the part that follows the pointer', () => {
    const { doc, soil } = layered()
    const levels = around(doc, soil, 'hidden')
    const ghost = addPart(doc, { kind: 'resistor', value: '1k', pos: { x: 100, y: 100 } })
    expect(seenOf(ghost.doc, levels).doc.components[ghost.id]).toBeUndefined()
    expect(seenOf(ghost.doc, levels, ghost.id).doc.components[ghost.id]).toBeDefined()
  })
})

describe('working with layers', () => {
  let ids: ReturnType<typeof layered>
  const state = useEditor.getState
  beforeEach(() => {
    ids = layered()
    loadDoc(ids.doc)
    showSheet('schematic')
  })
  const add = () => {
    const added = addPart(state().doc, { kind: 'resistor', value: '1k', pos: { x: 100, y: 100 } })
    commit(added.doc, [added.id])
    return added.id
  }

  it('puts a new part in the current layer, and shows that layer', () => {
    chooseLayer(ids.led)
    setLevel(ids.led, 'hidden')
    const part = add()
    expect(layerOf(state().doc, part)).toBe(ids.led)
    expect(seenDoc().components[part]).toBeDefined()
    expect(state().selection.has(part)).toBe(true)
    undo()
    expect(state().doc.components[part]).toBeUndefined()
    redo()
    expect(layerOf(state().doc, part)).toBe(ids.led)
  })

  it('leaves copies in the layer of their model', () => {
    chooseLayer(ids.led)
    select([idOf(state().doc, 'U2')])
    copy()
    paste({ x: 150, y: 150 })
    expect(partsOf(state().doc, ids.air)).toHaveLength(2)
    expect(joinLayer(state().doc, state().doc, ids.led)).toBe(state().doc)
  })

  it('flips from one layer to the next while the others are set back', () => {
    chooseLayer(ids.soil)
    expect(state().levels).toBe(ALL_SHOWN)
    setOthers('hidden')
    chooseLayer(ids.air)
    expect(refs(state().doc, Object.keys(seenDoc().components))).toEqual(['U2'])
    setOthers('full')
    chooseLayer(ids.led)
    expect(seenDoc()).toBe(state().doc)
  })

  it('selects and deletes only what is seen', () => {
    chooseLayer(ids.soil)
    select([idOf(state().doc, 'D1'), idOf(state().doc, 'U3')])
    setOthers('hidden')
    expect(refs(state().doc, state().selection)).toEqual(['U3'])
    selectAll()
    expect(refs(state().doc, state().selection)).toEqual(['U3', 'U4'])
    remove()
    expect(refs(state().doc, Object.keys(state().doc.components))).toEqual(['D1', 'R1', 'RPI1', 'U2'])
    expect(sameCircuit(state().doc)).toBe(true)
  })

  it('shows again what a list or an alert points to', () => {
    chooseLayer(ids.soil)
    setOthers('hidden')
    const led = idOf(state().doc, 'D1')
    select([led])
    expect(seenDoc().components[led]).toBeDefined()
    expect(refs(state().doc, Object.keys(seenDoc().components))).toEqual(['D1', 'R1', 'U3', 'U4'])
    setOthers('hidden')
    const loose = Object.keys(state().doc.wires).find((id) => !seenDoc().wires[id])!
    select([loose])
    expect(seenDoc().wires[loose]).toBeDefined()
  })

  it('opens every schematic in full, and survives the undo of a layer', () => {
    const added = addLayer(state().doc)
    commit(added.doc)
    chooseLayer(added.id)
    undo()
    expect(currentLayer(state())).toBe(NO_LAYER)
    setLevels(around(state().doc, ids.air, 'hidden'))
    loadDoc(ids.doc)
    expect(state().levels).toBe(ALL_SHOWN)
  })
})
