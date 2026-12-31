import { pinsOf } from '../catalog/index.ts'
import { addPart, setLabel, updateComponent } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { findIssues } from './issues.ts'

/** Circuits described by names: every pin of a group carries the same label, or goes to a power symbol. */
export function circuit() {
  let doc: SchematicDoc = emptyDoc()
  let row = 0
  const ids: Record<string, Id> = {}
  const add = (ref: string, kind: string, value = '') => {
    const r = addPart(doc, { kind, value, pos: { x: 0, y: (row += 60) } })
    doc = updateComponent(r.doc, r.id, { ref })
    ids[ref] = r.id
  }
  const at = (pin: string): Point => {
    const ref = pin.slice(0, pin.indexOf('.')), name = pin.slice(ref.length + 1)
    const found = pinsOf(doc, doc.components[ids[ref]!]!).find((p) => p.def.id === name)
    if (!found) throw new Error(`No pin ${pin}`)
    return found.pos
  }
  const power = (name: string, ...pins: string[]) => {
    for (const pin of pins) doc = addPart(doc, { kind: name === 'GND' ? 'gnd' : 'supply', value: name === 'GND' ? '' : name, pos: at(pin) }).doc
  }
  const net = (name: string, ...pins: string[]) => { for (const pin of pins) doc = setLabel(doc, at(pin), name) }
  const change = (f: (d: SchematicDoc) => SchematicDoc) => { doc = f(doc) }
  /** Rules that spoke, with their level. */
  const found = () => findIssues(doc).map((i) => `${i.level} ${i.id.split(':')[0]}`)
  return { add, at, power, net, change, found, ids, issues: () => findIssues(doc), get doc() { return doc } }
}

/** A Raspberry Pi that powers the 3V3, 5V and GND symbols. */
export function withPi(...supplies: ('3V3' | '5V')[]) {
  const c = circuit()
  c.add('RPI1', 'rpi')
  c.power('GND', 'RPI1.6')
  if (supplies.includes('3V3')) c.power('3V3', 'RPI1.1')
  if (supplies.includes('5V')) c.power('5V', 'RPI1.2')
  return c
}
