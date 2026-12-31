import { beforeEach, describe, expect, it } from 'vitest'
import { pinsOf } from '../catalog/index.ts'
import { addPart, connect, deleteSelection, mirrorSelection, moveSelection, rotateSelection, setLabel, settle } from '../core/commands.ts'
import { copySelection, paste } from '../core/clipboard.ts'
import { emptyDoc } from '../core/doc.ts'
import { isTangled } from '../core/untangle.ts'
import { same } from '../core/geometry.ts'
import { computeNets, pinKey } from '../core/nets.ts'
import type { Id, Point, SchematicDoc, Wire } from '../core/types.ts'
import { normalizeWires } from '../core/wires.ts'
import { duplicate, groupSelection, remove, ungroupSelection } from '../editor/actions.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { select, undo, useEditor } from '../store/editor.ts'
import { loadDoc, showSheet } from '../store/view.ts'
import { parseDoc } from '../store/schema.ts'
import { copyInWiring, deleteFromWiring, moveInWiring, rotateInWiring } from '../wiring/edit.ts'
import { addToWiring } from '../wiring/place.ts'
import { connectPoints, replug } from '../wiring/connect.ts'
import { changeKind } from '../wiring/model.ts'
import { contactsOf, wiringNets } from '../wiring/nets.ts'
import { sameCircuit, syncSchematic, syncViews, syncWiring, type Sheet } from '../wiring/sync.ts'
import { addToGroup, allWires, dropEmptyGroups, groupWires, leaveGroup, membersOf, renameGroup, ungroup, withGroups } from './groups.ts'
import { addLayer, around, chosenLayer, moveToLayer, NO_LAYER, removeLayer, type Level } from './layers.ts'
import { seenOf } from './seen.ts'

const SHEETS: readonly Sheet[] = ['schematic', 'wiring']
const example = () => syncViews(null, plantGptNode(), 'schematic')
const idOf = (doc: SchematicDoc, ref: string): Id => Object.values(doc.components).find((c) => c.ref === ref)!.id
const pinAt = (doc: SchematicDoc, ref: string, pin: string): Point => pinsOf(doc, doc.components[idOf(doc, ref)]!).find((p) => p.def.id === pin)!.pos
const wiresOf = (doc: SchematicDoc, sheet: Sheet): Wire[] => Object.values(sheet === 'wiring' ? doc.wiring.wires : doc.wires)
const ends = (w: Wire): Point[] => [w.points[0]!, w.points.at(-1)!]

/** Pins at the ends of a wire, as "U3.SDA". */
function pinsAt(doc: SchematicDoc, sheet: Sheet, w: Wire): string[] {
  const name = (id: Id, pin: string) => `${doc.components[id]!.ref}.${pin}`
  if (sheet === 'wiring') {
    const { nodeAt, legsAtNode } = contactsOf(doc)
    return ends(w).flatMap((p) => (legsAtNode.get(nodeAt(p)) ?? []).map((l) => name(l.component, l.pin)))
  }
  return Object.values(doc.components).flatMap((c) => pinsOf(doc, c).filter((p) => ends(w).some((e) => same(e, p.pos))).map((p) => name(c.id, p.def.id)))
}
const wiresAt = (doc: SchematicDoc, sheet: Sheet, ...pins: string[]): Id[] => wiresOf(doc, sheet).filter((w) => pinsAt(doc, sheet, w).some((p) => pins.includes(p))).map((w) => w.id)
/** Pins that the wires of a group touch. */
const reached = (doc: SchematicDoc, sheet: Sheet, group: Id): string[] => [...new Set(wiresOf(doc, sheet).filter((w) => w.group === group).flatMap((w) => pinsAt(doc, sheet, w)))].filter((p) => !p.startsWith('#')).sort()
const circuit = (doc: SchematicDoc) => computeNets(doc).nets.map((n) => n.pins.map((p) => pinKey(p.component, p.pin.id)).sort().join(' ')).sort()

const BUS = ['RPI1.3', 'RPI1.5', 'U2.SDA', 'U2.SCL', 'U3.SDA', 'U3.SCL']
/** The example with a group « Bus » made of the wires of the I2C bus, in one view. */
function bus(sheet: Sheet): { doc: SchematicDoc; group: Id } {
  const doc = example()
  const made = groupWires(doc, wiresAt(doc, sheet, ...BUS), 'Bus')!
  return { doc: made.doc, group: made.id }
}

/** What must hold after any change. */
function check(doc: SchematicDoc, saved = true): void {
  const groups = new Set(doc.groups.map((g) => g.id))
  for (const w of allWires(doc)) {
    if (w.group !== undefined && !groups.has(w.group)) throw new Error(`Unknown group on ${w.id}`)
    if (Object.values(w).includes(undefined as never)) throw new Error(`Empty field on ${w.id}`)
  }
  for (const g of groups) {
    const views = SHEETS.filter((s) => wiresOf(doc, s).some((w) => w.group === g))
    if (views.length !== 1) throw new Error(`Group ${g} found in ${views.length} views`)
  }
  if (saved) expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toStrictEqual(doc)
}

describe.each(SHEETS)('groups of wires (%s)', (sheet) => {
  it('hold wires, not parts, and leave the circuit alone', () => {
    const doc = example()
    const ids = wiresAt(doc, sheet, ...BUS)
    const made = groupWires(doc, [...ids, idOf(doc, 'U3')], '  Bus I2C ')!
    expect(made.doc.groups).toEqual([{ id: made.id, name: 'Bus I2C' }])
    expect(membersOf(made.doc, made.id).sort()).toEqual([...ids].sort())
    expect(circuit(made.doc)).toEqual(circuit(doc))
    expect(sameCircuit(made.doc)).toBe(true)
    expect(made.doc.components).toBe(doc.components)
    expect(groupWires(doc, [ids[0]!])).toBeNull()
    check(made.doc)
  })

  it('take a wire from another group, and end with their last one', () => {
    const doc = example()
    const [a, b, c, d] = wiresOf(doc, sheet).map((w) => w.id) as [Id, Id, Id, Id]
    const one = groupWires(doc, [a, b])!
    const two = groupWires(one.doc, [b, c])!
    expect([membersOf(two.doc, one.id), membersOf(two.doc, two.id).sort()]).toEqual([[a], [b, c].sort()])
    expect(new Set(two.doc.groups.map((g) => g.name)).size).toBe(2)
    const more = addToGroup(two.doc, [a, d], two.id)
    expect(more.groups.map((g) => g.id)).toEqual([two.id])
    expect([...withGroups(more, [a])].sort()).toEqual([a, b, c, d].sort())
    expect(ungroup(more, two.id)).toStrictEqual(doc)
    expect(renameGroup(more, two.id, ' ')).toBe(more)
    check(leaveGroup(more, [a]))
  })

  it('are one undo step, and disappear with their wires', () => {
    loadDoc(example())
    showSheet(sheet)
    const start = useEditor.getState().doc
    select(wiresAt(start, sheet, ...BUS))
    groupSelection()
    expect(useEditor.getState().doc.groups).toHaveLength(1)
    ungroupSelection()
    expect(useEditor.getState().doc.groups).toEqual([])
    undo()
    expect(useEditor.getState().doc.groups).toHaveLength(1)
    remove()
    expect(useEditor.getState().doc.groups).toEqual([])
    undo()
    undo()
    expect(useEditor.getState().doc).toBe(start)
  })

  it('go to a layer as a whole, and a wire that goes alone leaves', () => {
    const { doc, group } = bus(sheet)
    const layer = doc.layers[2]!.id
    const ids = membersOf(doc, group)
    const moved = moveToLayer(doc, ids, layer)
    expect(moved.groups[0]!.layer).toBe(layer)
    expect(allWires(moved).filter((w) => w.layer !== undefined)).toEqual([])
    const alone = moveToLayer(moved, [ids[0]!], NO_LAYER)
    const wire = wiresOf(alone, sheet).find((w) => w.id === ids[0])!
    expect([wire.group, wire.layer, membersOf(alone, group).length]).toEqual([undefined, NO_LAYER, ids.length - 1])
    expect(chosenLayer(alone, wire)).toBe(NO_LAYER)
    expect(moveToLayer(moved, [group], null)).toStrictEqual(doc)
    check(alone)
  })

  it('come back on their own when their layer is removed', () => {
    const { doc, group } = bus(sheet)
    const added = addLayer(doc, membersOf(doc, group), 'Câbles')
    const wire = () => wiresOf(added.doc, sheet).find((w) => w.group === group)!
    expect(chosenLayer(added.doc, wire())).toBe(added.id)
    expect(removeLayer(added.doc, added.id)).toStrictEqual(doc)
    // A layer that vanished without a word, as in a file changed by hand.
    const orphan = { ...added.doc, layers: doc.layers }
    expect(chosenLayer(orphan, wire())).toBeUndefined()
    expect(seenOf(orphan, new Map<string, Level>([[added.id, 'hidden']])).doc).toBe(orphan)
  })

  it('show what their layer says rather than the parts they join', () => {
    const { doc, group } = bus(sheet)
    const ids = membersOf(doc, group)
    const own = addLayer(doc, ids, 'Câbles')
    const seen = (levels: ReadonlyMap<string, Level>) => new Set(wiresOf(seenOf(own.doc, levels).doc, sheet).map((w) => w.id))
    const without = seen(new Map([[own.id, 'hidden']]))
    expect(ids.filter((id) => without.has(id))).toEqual([])
    expect(without.size).toBe(wiresOf(doc, sheet).length - ids.length) // the others don't care
    const alone = seen(around(own.doc, own.id, 'hidden'))
    expect([...alone].sort()).toEqual([...ids].sort()) // shown although every part is hidden
    expect(seenOf(own.doc, new Map([[own.id, 'faint']])).faint).toEqual(new Set(ids))
    // Left to itself, a wire goes with the parts at its ends.
    const loose = seenOf(doc, around(doc, doc.layers[2]!.id, 'hidden')).doc
    expect(wiresOf(loose, sheet).filter((w) => ids.includes(w.id))).toEqual([])
  })
})

it('gives a point of the schematic the rank of the strongest wire there', () => {
  const doc = example()
  const at = pinAt(doc, 'U3', 'SDA')
  const own = addLayer(doc, wiresAt(doc, 'schematic', 'U3.SDA'), 'Câbles')
  expect(seenOf(own.doc, around(own.doc, own.id, 'hidden')).rankAt(at)).toBe(2)
  expect(seenOf(own.doc, new Map(own.doc.layers.map((l) => [l.id, 'hidden']))).rankAt(at)).toBe(0)
  expect(seenOf(own.doc, new Map([...around(own.doc, own.id, 'hidden'), [own.id, 'faint']])).rankAt(at)).toBe(1)
})

describe('a wire that is changed keeps its group', () => {
  it('when it is cut by a branch, and joined again without it', () => {
    const { doc, group } = bus('schematic')
    const wire = wiresOf(doc, 'schematic').filter((w) => w.group === group).reduce((a, b) => (b.points.length > a.points.length ? b : a))
    const corner = wire.points[1]!
    const pin = pinAt(doc, 'U3', 'A3')
    const cut = connect(doc, pin, corner)
    expect(cut).not.toBe(doc)
    const pieces = wiresOf(cut, 'schematic').filter((w) => !doc.wires[w.id])
    expect(wiresOf(cut, 'schematic').filter((w) => ends(w).some((p) => same(p, corner)) && w.group === group)).toHaveLength(2)
    const branch = pieces.find((w) => ends(w).some((p) => same(p, pin)))!
    expect(branch.group).toBeUndefined()
    const joined = deleteSelection(cut, new Set([branch.id]))
    expect(membersOf(joined, group)).toHaveLength(membersOf(doc, group).length)
    expect(circuit(joined)).toEqual(circuit(doc))
    check(joined)
  })

  it('when a wire without a group is joined to it', () => {
    const a = addPart(example(), { kind: 'resistor', value: '1k', pos: { x: 100, y: 100 } })
    const b = addPart(a.doc, { kind: 'resistor', value: '1k', pos: { x: 130, y: 100 } })
    const [from, to] = [pinsOf(b.doc, b.doc.components[a.id]!)[1]!.pos, pinsOf(b.doc, b.doc.components[b.id]!)[0]!.pos]
    const half = { x: 112, y: from.y }
    const first = connect(b.doc, from, half, [half])
    const id = Object.keys(first.wires).find((w) => !b.doc.wires[w])!
    for (const tagged of [first, moveToLayer(first, [id], NO_LAYER)]) {
      const whole = connect(tagged, half, to)
      const wire = Object.values(whole.wires).filter((w) => !b.doc.wires[w.id])
      expect(wire).toHaveLength(1)
      expect(wire[0]!.layer).toBe(tagged.wires[id]!.layer)
      expect('layer' in wire[0]!).toBe('layer' in tagged.wires[id]!)
    }
  })

  it('where another wire runs over it', () => {
    const line = (id: Id, y: number, more: Partial<Wire> = {}): Wire => ({ id, auto: false, points: [{ x: 100, y: 100 }, { x: 120, y: 100 }, { x: 120, y }], ...more })
    const doc = { ...emptyDoc(), wires: { a: line('a', 110), b: line('b', 90, { layer: NO_LAYER }) } }
    const drawn = Object.values(normalizeWires(doc).wires)
    expect(drawn).toHaveLength(3)
    expect(drawn.filter((w) => w.layer === undefined).map((w) => ends(w).some((p) => p.y === 110))).toEqual([true])
  })

  it('when a part is put in series on it', () => {
    const { doc, group } = bus('schematic')
    const long = wiresOf(doc, 'schematic').filter((w) => w.group === group).flatMap((w) => w.points.slice(1).map((q, i) => ({ p: w.points[i]!, q })))
      .reduce((a, b) => (Math.abs(b.p.x - b.q.x) > Math.abs(a.p.x - a.q.x) ? b : a))
    const count = membersOf(doc, group).length
    const added = addPart(doc, { kind: 'resistor', value: '1k', pos: { x: Math.round((long.p.x + long.q.x) / 2), y: long.p.y } })
    expect(membersOf(added.doc, group)).toHaveLength(count + 1)
    check(added.doc)
  })

  it.each(['U3', 'U2', 'RPI1', 'U4'])('when %s is moved, turned or mirrored on the schematic', (ref) => {
    const { doc, group } = bus('schematic')
    const before = reached(doc, 'schematic', group)
    let now = doc
    const id = new Set([idOf(doc, ref)])
    const steps = [
      (d: SchematicDoc) => moveSelection(d, id, { x: 0, y: 14 }), (d: SchematicDoc) => moveSelection(d, id, { x: 12, y: -30 }),
      (d: SchematicDoc) => moveSelection(d, id, { x: -20, y: 8 }), (d: SchematicDoc) => rotateSelection(d, id), (d: SchematicDoc) => rotateSelection(d, id), (d: SchematicDoc) => mirrorSelection(d, id),
    ]
    for (const step of steps) {
      const next = settle(step(now), id)
      if (isTangled(now, next)) continue
      now = next
      expect(reached(now, 'schematic', group)).toEqual(before)
      expect(membersOf(now, group).length).toBeGreaterThan(1)
      check(now)
    }
    expect(now).not.toBe(doc)
  })

  it.each(['U3', 'U2', 'RPI1'])('when %s is moved, turned or plugged elsewhere on the breadboard', (ref) => {
    const { doc, group } = bus('wiring')
    const before = membersOf(doc, group).sort()
    const id = new Set([idOf(doc, ref)])
    let now = doc
    for (const change of [
      (d: SchematicDoc) => moveInWiring(d, id, { x: 0, y: -40 }), (d: SchematicDoc) => rotateInWiring(d, id), (d: SchematicDoc) => moveInWiring(d, id, { x: -6, y: 0 }), (d: SchematicDoc) => moveInWiring(d, id, { x: 4, y: 0 }, true),
    ]) {
      now = change(now)
      expect(membersOf(now, group).sort()).toEqual(before)
    }
    const { legs } = contactsOf(now)
    const free = legs.find((l) => l.component === idOf(now, 'U3') && l.pin === 'A3')!
    expect(membersOf(replug(now, before[0]!, 0, free.pos), group).sort()).toEqual(before)
    check(now)
  })

  it('when the model of its part changes', () => {
    for (const sheet of SHEETS) {
      const doc = example()
      const made = groupWires(doc, wiresAt(doc, sheet, 'U2.SDA', 'U2.SCL', 'U2.GND', 'U2.VCC'), 'Capteur')!
      const before = reached(made.doc, sheet, made.id)
      const four = changeKind(made.doc, idOf(doc, 'U2'), 'bmp280')!
      expect(reached(four, sheet, made.id)).toEqual(before)
      const six = changeKind(four, idOf(doc, 'U2'), 'bmp280_6')!
      expect(reached(six, sheet, made.id)).toEqual(before)
      check(six)
    }
  })

  it('when its part has to leave a pin it was put on', () => {
    // Pin against pin on the schematic, then this contact is cut on the breadboard.
    let doc = example()
    const pin = pinAt(doc, 'U3', 'A3')
    const added = addPart(doc, { kind: 'resistor', value: '1k', pos: { x: pin.x - 4, y: pin.y } })
    const [far, near] = pinsOf(added.doc, added.doc.components[added.id]!).map((p) => p.pos).sort((a, b) => a.x - b.x) as [Point, Point]
    expect(near).toEqual(pin)
    const wired = connect(added.doc, far, pinAt(doc, 'U4', 'DO'))
    const id = Object.keys(wired.wires).find((w) => !doc.wires[w] && ends(wired.wires[w]!).some((p) => same(p, far)))!
    doc = syncWiring(doc, moveToLayer(wired, [id], NO_LAYER))
    const contact = wiresOf(doc, 'wiring').filter((w) => pinsAt(doc, 'wiring', w).includes('U3.A3')).map((w) => w.id)
    const apart = syncSchematic(doc, deleteFromWiring(doc, new Set(contact)))
    expect(apart.components[added.id]!.pos).not.toEqual(doc.components[added.id]!.pos)
    expect(sameCircuit(apart)).toBe(true)
    expect(computeNets(apart).openWireEnds).toEqual([]) // the old wire doesn't stay there, leading nowhere
    expect(Object.values(apart.wires).filter((w) => w.layer === NO_LAYER).flatMap((w) => pinsAt(apart, 'schematic', w)).filter((p) => p.startsWith('R2.'))).toHaveLength(1)
    check(apart)
  })

  it('when the breadboard makes its part change place', () => {
    // A leg of the resistor touches the LED: the schematic joins them, then the user cuts this on the schematic.
    const start = example()
    const r1 = idOf(start, 'R1')
    const made = groupWires(start, wiresAt(start, 'wiring', 'R1.1', 'R1.2'), 'Rouge')!
    const before = reached(made.doc, 'wiring', made.id)
    const strip = contactsOf(made.doc).legs.find((l) => l.component === idOf(start, 'D1') && l.pin === 'G')!.pos
    const leg = contactsOf(made.doc).legs.find((l) => l.component === r1 && l.pin === '1')!.pos
    let joined = made.doc
    for (const dy of [0, 2, -2, 4]) {
      joined = syncSchematic(made.doc, moveInWiring(made.doc, new Set([r1]), { x: strip.x - leg.x, y: strip.y - leg.y + dy }))
      if (circuit(joined).join() !== circuit(made.doc).join()) break
    }
    expect(circuit(joined)).not.toEqual(circuit(made.doc))
    // Back to the schematic as it was: the two legs may no longer share a strip.
    const apart = syncWiring(joined, { ...joined, components: made.doc.components, wires: made.doc.wires, labels: made.doc.labels, noConnects: made.doc.noConnects })
    expect(sameCircuit(apart)).toBe(true)
    expect(reached(apart, 'wiring', made.id)).toEqual(before)
    check(dropEmptyGroups(apart))
  })

  it.each(SHEETS.flatMap((sheet) => SHEETS.map((from) => [sheet, from] as const)))('when a part on its way is deleted (group on the %s, deleted from the %s)', (sheet, from) => {
    const { doc, group } = bus(sheet)
    const gone = new Set([idOf(doc, 'U2')])
    const next = from === 'wiring' ? syncSchematic(doc, deleteFromWiring(doc, gone)) : syncWiring(doc, deleteSelection(doc, gone))
    expect(reached(next, sheet, group)).toEqual(reached(doc, sheet, group).filter((p) => !p.startsWith('U2.')))
    expect(sameCircuit(next)).toBe(true)
    check(dropEmptyGroups(next))
  })
})

describe('copies', () => {
  beforeEach(() => loadDoc(example()))

  it.each(SHEETS)('of grouped wires make a group of their own (%s)', (sheet) => {
    const { doc, group } = bus(sheet)
    const layer = doc.layers[0]!.id
    const inLayer = moveToLayer(doc, [group], layer)
    const parts = new Set(['RPI1', 'U2', 'U3'].map((r) => idOf(doc, r)))
    for (const id of sheet === 'wiring' ? Object.keys(doc.wiring.boards) : membersOf(doc, group)) parts.add(id) // as a selection frame does
    const by = { x: 0, y: 200 }
    const copyTo = (target: SchematicDoc, from = inLayer) => (sheet === 'wiring' ? copyInWiring(from, parts, target, by).doc : paste(target, copySelection(from, parts)!, by).doc)
    const same = copyTo(inLayer)
    expect(same.groups).toHaveLength(2)
    const copy = same.groups.find((g) => g.id !== group)!
    expect([copy.name, copy.layer]).toEqual(['Bus', layer])
    expect(membersOf(same, group)).toEqual(membersOf(inLayer, group))
    expect(membersOf(same, copy.id)).toHaveLength(membersOf(inLayer, group).length)
    check(same)

    // Another schematic doesn't have these layers.
    const other = copyTo({ ...example(), layers: [] })
    expect(other.groups).toHaveLength(1)
    expect(other.groups[0]).toStrictEqual({ id: other.groups[0]!.id, name: 'Bus' })
    expect(Object.values(other.components).filter((c) => c.pos.y > 100 && c.layer !== undefined)).toEqual([])

    // A wire copied without the rest of its group is on its own, in the layer it had.
    const [kept, ...rest] = membersOf(inLayer, group)
    const single = copyTo(inLayer, leaveGroup(inLayer, rest))
    const lone = wiresOf(single, sheet).filter((w) => !inLayer.wires[w.id] && !inLayer.wiring.wires[w.id])
    expect(lone.filter((w) => w.group !== undefined)).toEqual([])
    expect(lone.filter((w) => w.layer === layer)).toHaveLength(membersOf(inLayer, group).length)
    expect(kept).toBeDefined()
    check(single)
  })

  it('made with Ctrl + D keep the group of the originals untouched', () => {
    for (const sheet of SHEETS) {
      loadDoc(bus(sheet).doc)
      showSheet(sheet)
      const { doc } = useEditor.getState()
      select([...['RPI1', 'U2', 'U3'].map((r) => idOf(doc, r)), ...(sheet === 'wiring' ? Object.keys(doc.wiring.boards) : membersOf(doc, doc.groups[0]!.id))])
      duplicate()
      const next = useEditor.getState().doc
      expect(next.groups).toHaveLength(2)
      expect(membersOf(next, doc.groups[0]!.id).sort()).toEqual(membersOf(doc, doc.groups[0]!.id).sort())
      expect(sameCircuit(next)).toBe(true)
      check(next)
    }
  })
})

describe('random changes on either side', () => {
  const random = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  it.each([1, 2, 3, 4, 5, 6])('never lose track of a group (series %i)', (seed) => {
    const next = random(seed)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
    const far = (n: number) => 2 * Math.floor((next() - 0.5) * n)
    let doc = example()
    for (let step = 0; step < 50; step++) {
      const before = doc
      const sheet = pick(SHEETS)
      const what = next()
      const wires = wiresOf(doc, sheet).map((w) => w.id)
      const parts = Object.keys(doc.wiring.parts)
      if (what < 0.35 && wires.length > 3) {
        const some = [pick(wires), pick(wires), pick(wires)]
        const layer = pick([NO_LAYER, null, ...doc.layers.map((l) => l.id)])
        const changed = what < 0.2 ? groupWires(doc, some)?.doc ?? doc : what < 0.3 ? moveToLayer(doc, what < 0.25 ? withGroups(doc, some) : some, layer) : leaveGroup(doc, some)
        doc = dropEmptyGroups(changed)
        expect(circuit(doc)).toEqual(circuit(before))
        expect(seenOf(doc, around(doc, doc.layers[0]!.id, 'hidden')).doc).toBeDefined()
      } else if (parts.length < 3) {
        doc = syncViews(before, addToWiring(doc, { kind: pick(['resistor', 'led', 'npn', 'bh1750']), value: '' }, { x: far(60), y: far(40) }).doc, 'wiring')
      } else if (sheet === 'wiring') {
        const legs = [...wiringNets(doc).pinsOf.values()].flat()
        const one = new Set([pick(parts)])
        const changed = what < 0.5 ? connectPoints(doc, pick(legs).pos, pick(legs).pos) : what < 0.7 ? moveInWiring(doc, one, { x: far(30), y: far(20) })
          : what < 0.85 ? rotateInWiring(doc, one) : what < 0.93 ? copyInWiring(doc, new Set([...one, pick(parts), ...Object.keys(doc.wiring.boards)]), doc, { x: 0, y: 160 }).doc : deleteFromWiring(doc, new Set([pick([...parts, ...wires])]))
        doc = dropEmptyGroups(syncViews(before, changed, 'wiring'))
      } else {
        const pin = () => pick(pinsOf(doc, pick(Object.values(doc.components)))).pos
        const one = new Set([pick(Object.keys(doc.components))])
        const moved = what < 0.7 ? settle(moveSelection(doc, one, { x: far(40), y: far(30) }), one) : what < 0.8 ? settle(rotateSelection(doc, one), one) : null
        const changed = what < 0.5 ? connect(doc, pin(), pin()) : moved ? (isTangled(doc, moved) ? doc : moved) : what < 0.88 ? setLabel(doc, pin(), pick(['A', 'B', 'SDA']))
          : what < 0.94 ? paste(doc, copySelection(doc, new Set([...one, pick(parts)]))!, { x: 0, y: 120 }).doc : deleteSelection(doc, new Set([pick([...Object.keys(doc.components), ...wires])]))
        doc = dropEmptyGroups(syncViews(before, changed, 'schematic'))
      }
      if (!sameCircuit(doc)) throw new Error(`Step ${step}: the two views differ`)
      check(doc, step % 10 === 9)
    }
  })
})
