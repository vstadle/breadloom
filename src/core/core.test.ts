import { describe, expect, it } from 'vitest'
import { bodyOf, findDef, pinsOf, searchCatalog } from '../catalog/index.ts'
import { pinsFromText } from '../catalog/module.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import {
  addModule, addPart, connect, connectToNewPart, copySelection, deleteSelection, emptyDoc, isTangled, mirrorSelection, moveSegment, moveSelection, paste,
  rotateSelection, setLabel, settle, snapPart, stretch,
} from './commands.ts'
import { key, onPolyline, simplify } from './geometry.ts'
import { computeNets, pinKey, sameNets } from './nets.ts'
import type { Id, Point, Rot, SchematicDoc, Wire } from './types.ts'
import { formatQuantity, parseQuantity } from './units.ts'
import { normalizeWires } from './wires.ts'

const P = (x: number, y: number): Point => ({ x, y })
const wire = (id: Id, ...pts: Point[]): Wire => ({ id, points: pts, auto: false })
const withWires = (...wires: Wire[]): SchematicDoc => ({ ...emptyDoc(), wires: Object.fromEntries(wires.map((w) => [w.id, w])) })

function build() {
  const s = { doc: emptyDoc() }
  const part = (kind: string, value: string, x: number, y: number, rot: Rot = 0): Id => {
    const r = addPart(s.doc, { kind, value, pos: P(x, y), rot })
    s.doc = r.doc
    return r.id
  }
  const pin = (id: Id, name: string): Point => pinsOf(s.doc, s.doc.components[id]!).find((p) => p.def.id === name)!.pos
  const link = (a: Id, pa: string, b: Id, pb: string) => { s.doc = connect(s.doc, pin(a, pa), pin(b, pb)) }
  const linked = (a: Id, pa: string, b: Id, pb: string): boolean => {
    const n = computeNets(s.doc)
    return n.ofPin.get(pinKey(a, pa)) === n.ofPin.get(pinKey(b, pb))
  }
  return { s, part, pin, link, linked }
}

/** Net contents as sorted text, independent of IDs and order. */
function netText(doc: SchematicDoc): string[] {
  return computeNets(doc).nets
    .filter((n) => new Set(n.pins.map((p) => p.component)).size > 1) // not the supply pins joined inside a board
    .map((n) => n.pins.map((p) => `${doc.components[p.component]!.ref}.${p.pin.id}`).sort().join(' '))
    .filter((t) => t.includes(' ')).sort()
}

const orthogonal = (doc: SchematicDoc) => Object.values(doc.wires).every((w) => w.points.every((p, i) => i === 0 || p.x === w.points[i - 1]!.x || p.y === w.points[i - 1]!.y))

describe('units', () => {
  it.each([['220', 220], ['4k7', 4700], ['4,7k', 4700], ['10 kΩ', 10000], ['100n', 1e-7], ['100nF', 1e-7], ['0R5', 0.5], ['3V3', 3.3], ['2M2', 2.2e6], ['47R', 47], ['9V', 9]])('reads %s', (text, value) => {
    expect(parseQuantity(text)).toBeCloseTo(value, 12)
  })
  it.each(['', 'abc', 'k', '4k7k', '-5', 'SDA'])('refuses "%s"', (text) => expect(parseQuantity(text)).toBeNull())
  it('writes engineering notation', () => {
    expect(formatQuantity(4700, 'Ω')).toBe('4,7 kΩ')
    expect(formatQuantity(1e-7, 'F')).toBe('100 nF')
    expect(formatQuantity(220, 'Ω')).toBe('220 Ω')
    expect(formatQuantity(0.0068, 'A')).toBe('6,8 mA')
    expect(formatQuantity(0, 'A')).toBe('0 A')
  })
})

describe('nets', () => {
  it('does not connect wires that only cross', () => {
    const n = computeNets(withWires(wire('a', P(0, 5), P(10, 5)), wire('b', P(5, 0), P(5, 10))))
    expect(n.ofWire.get('a')).not.toBe(n.ofWire.get('b'))
    expect(n.junctions).toEqual([])
  })
  it('connects a wire that ends on another one and shows a junction', () => {
    const n = computeNets(withWires(wire('a', P(0, 5), P(10, 5)), wire('b', P(5, 5), P(5, 10))))
    expect(n.ofWire.get('a')).toBe(n.ofWire.get('b'))
    expect(n.junctions).toEqual([P(5, 5)])
  })
  it('connects by name, whatever the distance', () => {
    let doc = withWires(wire('a', P(0, 0), P(10, 0)), wire('b', P(100, 90), P(110, 90)))
    doc = setLabel(setLabel(doc, P(0, 0), 'SDA'), P(110, 90), 'SDA')
    const n = computeNets(doc)
    expect(n.ofWire.get('a')).toBe(n.ofWire.get('b'))
    expect(n.nets[n.ofWire.get('a')!]!.name).toBe('SDA')
  })
  it('connects a 3V3 symbol to a 3V3 label', () => {
    const { s, part, pin } = build()
    const a = part('supply', '3V3', 0, 0), r = part('resistor', '1k', 40, 0)
    s.doc = setLabel(s.doc, pin(r, '1'), '3V3')
    const n = computeNets(s.doc)
    expect(n.ofPin.get(pinKey(a, '1'))).toBe(n.ofPin.get(pinKey(r, '1')))
  })
  it('reports both names of a short circuit', () => {
    const { s, part, link } = build()
    const a = part('supply', '3V3', 0, 0), g = part('gnd', '', 10, 10)
    link(a, '1', g, '1')
    const net = computeNets(s.doc).nets.find((n) => n.pins.length === 2)!
    expect([...net.names].sort()).toEqual(['3V3', 'GND'])
  })
  it('finds open wire ends', () => {
    expect(computeNets(withWires(wire('a', P(0, 0), P(4, 0)))).openWireEnds).toEqual([P(0, 0), P(4, 0)])
  })
})

describe('normalizeWires', () => {
  it('splits at a junction and joins again when the branch goes away', () => {
    const t = normalizeWires(withWires(wire('a', P(0, 0), P(10, 0)), wire('b', P(5, 0), P(5, 8))))
    expect(Object.keys(t.wires)).toHaveLength(3)
    const branch = Object.values(t.wires).find((w) => w.points.some((p) => p.y === 8))!
    const back = deleteSelection(t, new Set([branch.id]))
    expect(Object.values(back.wires).map((w) => w.points)).toEqual([[P(0, 0), P(10, 0)]])
  })
  it('turns overlapping wires into a real connection', () => {
    const doc = normalizeWires(withWires(wire('a', P(0, 0), P(10, 0), P(10, 5)), wire('b', P(4, 0), P(20, 0))))
    const n = computeNets(doc)
    expect(new Set(n.ofWire.values()).size).toBe(1)
    expect(n.junctions).toEqual([P(10, 0)])
  })
  it('is stable', () => {
    const doc = plantGptNode()
    expect(normalizeWires(doc)).toBe(doc)
  })
  it('drops wires without length', () => {
    expect(simplify([P(0, 0), P(5, 0), P(0, 0)])).toEqual([P(0, 0)])
    expect(normalizeWires(withWires(wire('a', P(1, 1), P(1, 1)))).wires).toEqual({})
  })
})

describe('router', () => {
  it('goes straight when it can', () => {
    const { s, part, link } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 20, 0)
    link(a, '2', b, '1')
    expect(Object.values(s.doc.wires)[0]!.points).toEqual([P(4, 0), P(16, 0)])
  })
  it('goes around a part in the way', () => {
    const { s, part, link } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 60, 0)
    const m = part('ads1015', '', 30, 0)
    link(a, '2', b, '1')
    const body = bodyOf(s.doc, s.doc.components[m]!)
    const pts = Object.values(s.doc.wires)[0]!.points
    for (let x = Math.ceil(body.x1); x <= body.x2; x++) for (let y = Math.ceil(body.y1); y <= body.y2; y++) expect(onPolyline(P(x, y), pts)).toBe(false)
    expect(netText(s.doc)).toEqual(['R1.2 R2.1'])
  })
  it('joins the wire of a pin that is already connected', () => {
    const { s, part, link } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 60, 0), c = part('resistor', '1k', 30, -20, 90)
    link(a, '2', b, '1')
    link(c, '2', b, '1')
    expect(computeNets(s.doc).junctions).toEqual([P(30, 0)])
    expect(netText(s.doc)).toEqual(['R1.2 R2.1 R3.2'])
  })
  it('never touches the pins it passes by', () => {
    const { s, part, link } = build()
    const pi = part('rpi', '', 0, 0)
    const r = part('resistor', '1k', -30, 40)
    link(pi, '3', r, '2')
    link(pi, '2', r, '1')
    expect(netText(s.doc)).toEqual(['R1.1 U1.2 U1.4', 'R1.2 U1.3'])
  })
})

describe('gestures', () => {
  it('puts a part in series when it is dropped on a wire', () => {
    const { s, part, link, linked } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 40, 0)
    link(a, '2', b, '1')
    const snapped = snapPart(s.doc, { kind: 'led', value: 'rouge', pos: P(19.6, 0.8), rot: 90 })
    expect(snapped).toMatchObject({ pos: P(20, 0) })
    s.doc = addPart(s.doc, snapped).doc
    const led = Object.values(s.doc.components).find((c) => c.kind === 'led')!.id
    expect(linked(a, '2', b, '1')).toBe(false)
    const nets = netText(s.doc)
    expect(nets).toHaveLength(2)
    expect(nets.join()).toContain('D1.A')
    expect(s.doc.components[led]!.rot % 180).toBe(0)
  })
  it('turns the part to follow a vertical wire', () => {
    const { s, part, link } = build()
    const a = part('supply', '3V3', 0, 0), g = part('gnd', '', 0, 30)
    link(a, '1', g, '1')
    const snapped = snapPart(s.doc, { kind: 'resistor', value: '220', pos: P(0.7, 14.2) })
    expect(snapped.rot).toBe(90)
    expect(snapped.pos.x).toBe(0)
  })
  it('keeps the connections when a part moves, turns or is mirrored', () => {
    const doc = plantGptNode()
    const before = netText(doc)
    for (const c of Object.values(doc.components)) {
      const sel = new Set([c.id])
      const moved = settle(moveSelection(doc, sel, P(6, -4)), sel)
      expect(netText(moved), `move ${c.ref}`).toEqual(before)
      expect(orthogonal(moved)).toBe(true)
      expect(netText(rotateSelection(doc, sel)), `rotate ${c.ref}`).toEqual(before)
      expect(netText(mirrorSelection(doc, sel)), `mirror ${c.ref}`).toEqual(before)
    }
  })
  it('comes back to the same nets after a move and its opposite', () => {
    const doc = plantGptNode()
    const all = new Set(Object.values(doc.components).slice(0, 4).map((c) => c.id))
    const there = settle(moveSelection(doc, all, P(-8, 10)), all)
    expect(netText(settle(moveSelection(there, all, P(8, -10)), all))).toEqual(netText(doc))
  })
  it.each([1, 2, 3])('never connects or disconnects anything in silence when wired parts move (series %i)', (series) => {
    let seed = 7919 * series
    const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n
    const start = plantGptNode()
    let doc = start
    let accepted = 0
    for (let i = 0; i < 25; i++) {
      const sel = new Set(Object.keys(doc.components).filter(() => random(3) === 0))
      const moved = moveSelection(doc, sel, P(2 * (random(15) - 7), 2 * (random(15) - 7)))
      const tips = Object.values(moved.components).flatMap((c) => pinsOf(moved, c).map((p) => key(p.pos)))
      if (new Set(tips).size < tips.length || isTangled(doc, moved)) continue // pin on pin is wanted, a tangle is refused
      const next = settle(moved, sel)
      expect(sameNets(start, next), `move ${i}`).toBe(true)
      expect(orthogonal(next)).toBe(true)
      doc = next
      accepted++
    }
    expect(accepted).toBeGreaterThan(15)
  })
  it('connects a loose ground dropped on a wire', () => {
    const { s, part, link, linked } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 40, 0), g = part('gnd', '', 20, 20)
    link(a, '2', b, '1')
    s.doc = settle(moveSelection(s.doc, new Set([g]), P(0, -20)), new Set([g]))
    expect(linked(g, '1', a, '2')).toBe(true)
  })
  it('keeps two touching parts connected when one is pulled away', () => {
    const { s, part, linked } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 8, 0)
    expect(linked(a, '2', b, '1')).toBe(true)
    s.doc = settle(moveSelection(s.doc, new Set([b]), P(10, 6)), new Set([b]))
    expect(linked(a, '2', b, '1')).toBe(true)
  })
  it('slides a segment with its junctions and keeps the nets', () => {
    const { s, part, link } = build()
    const a = part('resistor', '1k', 0, 0), b = part('resistor', '1k', 40, 0), g = part('gnd', '', 20, 20)
    link(a, '2', b, '1')
    s.doc = connect(s.doc, P(20, 0), P(20, 20))
    const before = netText(s.doc)
    const w = Object.values(s.doc.wires).find((v) => key(v.points[0]!) === '4,0' || key(v.points.at(-1)!) === '4,0')!
    s.doc = normalizeWires(moveSegment(s.doc, w.id, 0, -6))
    expect(netText(s.doc)).toEqual(before)
    expect(before.join()).toContain(s.doc.components[g]!.ref)
    expect(orthogonal(s.doc)).toBe(true)
    expect(Object.values(s.doc.wires).flatMap((v) => v.points).filter((p) => p.y === -6).length).toBeGreaterThanOrEqual(4)
  })
  it('stretches a hand-made wire without breaking it', () => {
    expect(stretch([P(0, 0), P(10, 0), P(10, 10)], 'first', P(-2, 3))).toEqual([P(-2, 3), P(10, 3), P(10, 10)])
    expect(stretch([P(0, 0), P(10, 0)], 'last', P(10, 6))).toEqual([P(0, 0), P(5, 0), P(5, 6), P(10, 6)])
  })
  it('adds a part at the end of a wire, facing it', () => {
    const { s, part, pin, linked } = build()
    const r = part('resistor', '1k', 0, 0)
    const out = connectToNewPart(s.doc, pin(r, '2'), P(16, 0), { kind: 'led', value: 'rouge' })
    s.doc = out.doc
    expect(linked(r, '2', out.id, 'A')).toBe(true)
    expect(pin(out.id, 'K')).toEqual(P(24, 0))
  })
  it('deletes the wires of a deleted part only', () => {
    const doc = plantGptNode()
    const r1 = Object.values(doc.components).find((c) => c.ref === 'R1')!
    const after = deleteSelection(doc, new Set([r1.id]))
    expect(netText(after)).toEqual(netText(doc).filter((t) => !/\bR1\./.test(t)))
    expect(Object.values(after.labels).filter((l) => l.name === 'LED_R')).toHaveLength(1)
  })
  it('copies a group with its inner wires and new references', () => {
    const { s, part, link } = build()
    const a = part('resistor', '1k', 0, 0), b = part('led', 'rouge', 20, 0)
    link(a, '2', b, 'A')
    const clip = copySelection(s.doc, new Set([a, b]))!
    const pasted = paste(s.doc, clip, P(0, 20))
    expect(netText(pasted.doc)).toEqual(['D1.A R1.2', 'D2.A R2.2'])
    expect(pasted.ids).toHaveLength(3)
  })
})

describe('catalog', () => {
  it.each([['res 220', 'resistor', '220'], ['led verte', 'led', 'verte'], ['4k7', 'resistor', '4k7'], ['connecteur 6', 'conn:6', ''], ['gnd', 'gnd', ''], ['3v3', 'supply', '3V3'], ['humidite sol', 'yl69', 'YL-69'], ['yl69', 'yl69', 'YL-69'], ['nmos', 'nmos', '2N7000'], ['rasp', 'rpi', 'Raspberry Pi 5'], ['cond 10u', 'capacitor', '10u']])('finds "%s"', (query, kind, value) => {
    expect(searchCatalog(query)[0]).toMatchObject({ kind, value })
  })
  it('puts every pin on the pin grid', () => {
    for (const kind of searchCatalog('').map((h) => h.kind)) {
      const def = findDef(emptyDoc(), kind)!
      for (const p of def.pins) expect([p.pos.x % 2 === 0, p.pos.y % 2 === 0], `${kind}.${p.id}`).toEqual([true, true])
      expect(new Set(def.pins.map((p) => p.id)).size).toBe(def.pins.length)
      expect(new Set(def.pins.map((p) => key(p.pos))).size).toBe(def.pins.length)
    }
  })
  it('makes a module from a list of pins', () => {
    const pins = pinsFromText('VCC, GND\nSDA; SCL, INT')
    expect(pins.map((p) => p.side)).toEqual(['top', 'bottom', 'right', 'right', 'right'])
    const { doc, kind } = addModule(emptyDoc(), { name: 'SHT31', pins })
    expect(findDef(doc, kind)!.pins.map((p) => p.name).sort()).toEqual(['GND', 'INT', 'SCL', 'SDA', 'VCC'])
  })
})

describe('Plant-GPT node', () => {
  it('has the wiring recorded in the project', () => {
    expect(netText(plantGptNode())).toEqual([
      '#PWR1.1 #PWR2.1 #PWR3.1 #PWR8.1 #PWR9.1 D1.COM RPI1.1 RPI1.17 U2.VCC U3.VDD U4.VCC',
      '#PWR10.1 #PWR4.1 #PWR5.1 #PWR6.1 #PWR7.1 RPI1.14 RPI1.20 RPI1.25 RPI1.30 RPI1.34 RPI1.39 RPI1.6 RPI1.9 U2.GND U3.ADDR U3.GND U4.GND',
      'D1.B RPI1.16', 'D1.G RPI1.15', 'D1.R R1.2', 'R1.1 RPI1.13', 'RPI1.11 U4.DO', 'RPI1.3 U2.SDA U3.SDA', 'RPI1.5 U2.SCL U3.SCL', 'U3.A0 U4.AO',
    ])
  })
  it('has no loose wire end', () => expect(computeNets(plantGptNode()).openWireEnds).toEqual([]))
})
