import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { findIssues } from '../src/checks/issues.ts'
import { addPart, connect, deleteSelection, dropUnusedModules, emptyDoc, setLabel, withModule } from '../src/core/commands.ts'
import { pinKey } from '../src/core/nets.ts'
import { pinsOf } from '../src/catalog/index.ts'
import type { ModuleDef, SchematicDoc } from '../src/core/types.ts'
import { parseDoc, parseModule } from '../src/store/schema.ts'
import { selfShorts } from '../src/wiring/edit.ts'
import { legsOf, plugRotation } from '../src/wiring/footprints.ts'
import { contactsOf, isPlugged, wiringNets } from '../src/wiring/nets.ts'
import { sameCircuit, syncViews } from '../src/wiring/sync.ts'
import { itemOf, searchLibrary, type LibraryRow } from '../src/library/library.ts'

const dir = new URL('../public/library/', import.meta.url)
const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, dir), 'utf8'))
const rows = read('index.json') as LibraryRow[]
const items = rows.map(itemOf)
const partNamed = (name: string): ModuleDef => parseModule(read(`${rows.find((r) => r[1] === name)![0]}.json`))!
const names = (query: string, count = 5) => searchLibrary(items, query).slice(0, count).map((i) => i.name)

describe('library files', () => {
  it('has a description and a drawing for every part of the list', () => {
    expect(rows.length).toBeGreaterThan(2000)
    expect(new Set(rows.map((r) => r[0])).size).toBe(rows.length)
    expect(rows.filter((r) => !existsSync(new URL(`${r[0]}.json`, dir)) || !existsSync(new URL(`${r[0]}.${r[5]}`, dir))).map((r) => r[0])).toEqual([])
  })
  it('holds no script and no link to the outside', () => {
    const drawings = rows.filter((r) => r[5] === 'svg').map((r) => [r[0], readFileSync(new URL(`${r[0]}.svg`, dir), 'utf8')] as const)
    expect(drawings.filter(([, svg]) => /<script|<foreignObject|\son\w+=|href="(?!#|data:image)|url\((?!["']?#)|@import/i.test(svg)).map(([id]) => id)).toEqual([])
  })
})

describe('search', () => {
  it('finds parts by reference, however it is written', () => {
    expect(names('dht22')[0]).toMatch(/^DHT22/)
    expect(names('HC-SR04')[0]).toMatch(/^HC-SR04/)
    expect(names('hcsr04')[0]).toMatch(/^HC-SR04/)
    expect(names('esp32').every((n) => /esp32/i.test(n))).toBe(true)
  })
  it('understands common French words', () => {
    expect(names('capteur ultrason').join()).toMatch(/ultrasonic/i)
    expect(names('écran oled').every((n) => /oled/i.test(n))).toBe(true)
    expect(names('relais').join()).toMatch(/relay/i)
    expect(names('capteur d’humidité du sol'.replace('’', "'")).join()).toMatch(/soil/i)
  })
  it('gives nothing rather than anything', () => {
    expect(names('zzzz')).toEqual([])
    expect(names('a')).toEqual([])
    expect(names('dht22 zzzz')).toEqual([])
  })
})

/** A Raspberry Pi and a part, with some wires drawn between them on the schematic. */
function wired(module: ModuleDef, pairs: readonly (readonly [string, string])[]): { doc: SchematicDoc; part: string; pi: string } {
  const pi = addPart(emptyDoc(), { kind: 'rpi', value: '', pos: { x: 0, y: 0 } })
  const part = addPart(withModule(pi.doc, module), { kind: `mod:${module.id}`, value: module.name, pos: { x: 120, y: 0 } })
  let doc = part.doc
  for (const [from, to] of pairs) {
    const a = pinsOf(doc, doc.components[pi.id]!).find((p) => p.def.name === from)!, b = pinsOf(doc, doc.components[part.id]!).find((p) => p.def.name === to)!
    doc = connect(doc, a.pos, b.pos)
  }
  return { doc: syncViews(null, doc, 'schematic'), part: part.id, pi: pi.id }
}

describe('parts of the library in a circuit', () => {
  it('wires a sensor on the breadboard, from the schematic', () => {
    const { doc, part } = wired(partNamed('DHT22 Humidity and Temperature Sensor'), [['3V3', 'VDD'], ['GND', 'GND'], ['GPIO4', 'DATA']])
    expect(isPlugged(doc, part)).toBe(true)
    expect(sameCircuit(doc)).toBe(true)
    expect(selfShorts(emptyDoc(), doc)).toEqual([])
  })
  it('turns a board drawn upright so that it fits, and leaves its programming header out of the holes', () => {
    const nano = partNamed('Arduino Nano (Rev3.0)')
    expect(plugRotation({ ...nano.real!, legs: nano.real!.legs })).toBe(90)
    const { doc, part } = wired(nano, [['GND', 'GND']])
    expect(doc.wiring.parts[part]!.rot).toBe(90)
    expect(isPlugged(doc, part)).toBe(true)
    expect(selfShorts(emptyDoc(), doc)).toEqual([])
    const { nodeAt } = contactsOf(doc)
    const legs = legsOf(doc, doc.components[part]!, doc.wiring.parts[part]!)
    expect(legs.filter((l) => l.socket).length).toBe(6)
    expect(legs.every((l) => nodeAt(l.pos).startsWith('@') === Boolean(l.socket))).toBe(true)
  })
  it('joins the pins that are one inside the part', () => {
    const { doc, part } = wired(partNamed('Adafruit CAN Pal Breakout'), [['GPIO4', 'CAN_H']])
    const nets = wiringNets(doc)
    const high = pinsOf(doc, doc.components[part]!).filter((p) => p.def.name === 'CAN_H').map((p) => nets.ofPin.get(pinKey(part, p.def.id)))
    expect(high.length).toBe(2)
    expect(new Set(high).size).toBe(1)
    expect(selfShorts(emptyDoc(), doc)).toEqual([])
  })
  it('travels with the document, and leaves with its last component', () => {
    const { doc, part } = wired(partNamed('DHT22 Humidity and Temperature Sensor'), [])
    const again = parseDoc(JSON.parse(JSON.stringify(doc)))!
    expect(again.customModules.map((m) => m.name)).toEqual(['DHT22 Humidity and Temperature Sensor'])
    expect(dropUnusedModules(again)).toBe(again)
    expect(dropUnusedModules(deleteSelection(again, new Set([part]))).customModules).toEqual([])
  })
})

describe('checks', () => {
  const good = () => JSON.parse(JSON.stringify(partNamed('DHT22 Humidity and Temperature Sensor')))
  it('refuses a drawing that would be loaded from another site', () => {
    for (const src of ['https://example.com/a.svg', '//example.com/a.svg', '../secret.svg', 'data:text/html;base64,AAAA', 'javascript:alert(1)']) {
      const m = good()
      m.real.art.src = src
      expect(parseModule(m)).toBeNull()
    }
  })
  it('refuses a part whose legs and pins disagree', () => {
    const missing = good()
    missing.real.legs.pop()
    expect(parseModule(missing)).toBeNull()
    const unknown = good()
    unknown.ties = [['1', '99']]
    expect(parseModule(unknown)).toBeNull()
  })
})

describe('error detection', () => {
  /** A part next to a Raspberry Pi that gives it 3.3 V, its ground and the I2C bus. */
  const wired = (module: ModuleDef, supply: string) => {
    let doc = withModule(emptyDoc(), module)
    const add = (kind: string, x: number) => {
      const r = addPart(doc, { kind, value: 'x', pos: { x, y: 0 } })
      doc = r.doc
      return pinsOf(doc, doc.components[r.id]!)
    }
    const pi = add('rpi', -400), part = add(`mod:${module.id}`, 0)
    const name = (pins: typeof pi, id: string, text: string) => { doc = setLabel(doc, pins.find((p) => p.def.id === id)!.pos, text) }
    for (const [id, text] of [['1', '3V3'], ['3', 'SDA'], ['5', 'SCL'], ['6', 'GND']] as const) name(pi, id, text)
    for (const p of part) {
      if (p.def.type === 'ground') name(part, p.def.id, 'GND')
      else if (p.def.name === supply) name(part, p.def.id, '3V3')
      else if (p.def.role) name(part, p.def.id, p.def.role.toUpperCase())
    }
    return doc
  }
  it('stays quiet for every part of the library, just placed', () => {
    for (const r of rows) {
      const module = read(`${r[0]}.json`) as ModuleDef
      expect(findIssues(addPart(withModule(emptyDoc(), module), { kind: `mod:${module.id}`, value: 'x', pos: { x: 0, y: 0 } }).doc), r[0]).toEqual([])
    }
  })
  it('stays quiet for the modules that are wired as they should be', { timeout: 20_000 }, () => {
    let count = 0
    for (const r of rows) {
      const module = read(`${r[0]}.json`) as ModuleDef
      const supply = module.pins.find((p) => p.type === 'power_in')?.name
      if (!supply || !/^\+?(VCC|VDD|VIN|3\.?3V|3V3?)$/i.test(supply)) continue
      count++
      // On a part without I2C, the names of the bus lead nowhere: that is the test circuit, not the part.
      expect(findIssues(wired(module, supply)).filter((i) => !i.id.startsWith('label:')).map((i) => i.title), r[0]).toEqual([])
    }
    expect(count).toBeGreaterThan(900)
  })
})
