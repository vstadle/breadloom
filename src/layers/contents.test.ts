import { describe, expect, it } from 'vitest'
import type { Id, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { contactsOf } from '../wiring/nets.ts'
import { syncViews, type Sheet } from '../wiring/sync.ts'
import { contentsOf, type LayerContent } from './contents.ts'
import { groupWires } from './groups.ts'
import { layerIds, moveToLayer, NO_LAYER, removeLayer } from './layers.ts'

const start = syncViews(null, plantGptNode(), 'schematic')
const layer = (doc: SchematicDoc, name: string): Id => doc.layers.find((l) => l.name === name)!.id
const refs = (doc: SchematicDoc, ids: readonly Id[]) => ids.map((id) => doc.components[id]!.ref).sort()
const listed = (c: LayerContent): Id[] => [...c.wires, ...c.groups.flatMap((g) => g.wires)]
/** Wires of the breadboard that touch a part. */
const wiresOf = (doc: SchematicDoc, ref: string): Id[] => {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  const at = (id: Id) => [doc.wiring.wires[id]!.points[0]!, doc.wiring.wires[id]!.points.at(-1)!].flatMap((p) => (legsAtNode.get(nodeAt(p)) ?? []).map((l) => doc.components[l.component]!.ref))
  return Object.keys(doc.wiring.wires).filter((id) => at(id).includes(ref))
}

describe('what the panel lists under a layer', () => {
  it('is every part and every wire of the view, once', () => {
    for (const sheet of ['schematic', 'wiring'] as Sheet[]) {
      const contents = contentsOf(start, sheet)
      expect([...contents.keys()]).toEqual(layerIds(start))
      const wires = [...contents.values()].flatMap(listed)
      expect([...wires].sort()).toEqual(Object.keys(sheet === 'wiring' ? start.wiring.wires : start.wires).sort())
      expect([...contents.values()].flatMap((c) => refs(start, c.parts)).sort()).toEqual(['D1', 'R1', 'RPI1', 'U2', 'U3', 'U4'])
    }
  })

  it('puts a wire with the parts it joins, rather than with those without a layer', () => {
    const contents = contentsOf(start, 'wiring')
    const led = contents.get(layer(start, 'LED'))!
    expect(refs(start, led.parts)).toEqual(['D1', 'R1'])
    for (const id of wiresOf(start, 'D1')) expect(led.wires).toContain(id)
    // From the Raspberry Pi, which has none, only what goes to the rails is left.
    for (const id of contents.get(NO_LAYER)!.wires) expect(wiresOf(start, 'RPI1')).toContain(id)
  })

  it('lists the breadboard, in the wiring view', () => {
    const [board] = Object.keys(start.wiring.boards) as [Id]
    const home = (doc: SchematicDoc) => [...contentsOf(doc, 'wiring')].find(([, c]) => c.boards.includes(board))![0]
    expect(home(start)).toBe(NO_LAYER) // it carries parts of several layers
    expect([...contentsOf(start, 'schematic').values()].flatMap((c) => c.boards)).toEqual([])
    const led = layer(start, 'LED')
    expect(home(moveToLayer(start, [board], led))).toBe(led)
    expect(home(moveToLayer(start, Object.keys(start.components), led))).toBe(led) // with its parts, when they agree
    expect(home(removeLayer(moveToLayer(start, [board], led), led))).toBe(NO_LAYER)
  })

  it('follows the layer chosen for a wire or a group, as long as it exists', () => {
    const [a, b, c] = wiresOf(start, 'D1') as [Id, Id, Id]
    const soil = layer(start, 'Humidité du sol')
    const moved = moveToLayer(start, [a], soil)
    expect(contentsOf(moved, 'wiring').get(soil)!.wires).toContain(a)
    const none = moveToLayer(start, [a], NO_LAYER)
    expect(contentsOf(none, 'wiring').get(NO_LAYER)!.wires).toContain(a)
    const grouped = groupWires(start, [b, c], 'Couleurs')!
    expect(contentsOf(grouped.doc, 'wiring').get(layer(start, 'LED'))!.groups).toEqual([{ group: { id: grouped.id, name: 'Couleurs' }, wires: [b, c] }])
    expect([...contentsOf(grouped.doc, 'schematic').values()].flatMap((l) => l.groups)).toEqual([]) // the other view has its own wires
    const away = moveToLayer(grouped.doc, [grouped.id], soil)
    expect(contentsOf(away, 'wiring').get(soil)!.groups[0]!.wires).toEqual([b, c])
    const gone = removeLayer(away, soil)
    expect(contentsOf(gone, 'wiring').get(layer(start, 'LED'))!.groups).toHaveLength(1)
  })
})
