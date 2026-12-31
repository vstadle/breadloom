import { defOf, describePart, pinsOf } from '../catalog/index.ts'
import { key } from '../core/geometry.ts'
import { computeNets } from '../core/nets.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { BOARDS, holeAt } from './boards.ts'
import type { WiringHit } from './edit.ts'
import { contactsOf, wiringNets } from './nets.ts'
import type { Sheet } from './sync.ts'

/** Name of a breadboard, with a number when there are several of its kind. Empty when it is gone. */
export function boardWords(doc: SchematicDoc, id: Id): string {
  const kind = doc.wiring.boards[id]?.kind
  if (!kind) return ''
  const alike = Object.values(doc.wiring.boards).filter((b) => b.kind === kind)
  return BOARDS[kind].name + (alike.length > 1 ? ` nº ${alike.findIndex((b) => b.id === id) + 1}` : '')
}

/** What is under the pointer, in words. Empty for something that is gone: the pointer may rest where it was. */
export function nameOf(doc: SchematicDoc, hit: WiringHit): string {
  if (hit.type === 'leg') {
    const c = doc.components[hit.component]
    const pin = c && defOf(doc, c.kind).pins.find((p) => p.id === hit.pin)
    if (!pin) return ''
    const number = pin.number && pin.number !== pin.name ? `, broche ${pin.number}` : ''
    return `${c.ref} · ${pin.name}${number}`
  }
  if (hit.type === 'part') return describePart(doc, hit.id)
  if (hit.type === 'board') return boardWords(doc, hit.id)
  if (hit.type === 'wire') {
    const nets = wiringNets(doc)
    const legs = nets.pinsOf.get(nets.ofWire.get(hit.id)!) ?? []
    return [...new Set(legs.map((l) => doc.components[l.component]!.ref))].join(' – ')
  }
  const legs = contactsOf(doc).legsAtNode.get(hit.strip) ?? []
  return legs.map((l) => {
    const c = doc.components[l.component]!
    return `${c.ref} ${defOf(doc, c.kind).pins.find((p) => p.id === l.pin)?.name ?? l.pin}`
  }).join(' – ')
}

/** What is at one end of a wire. A pin of a part is named first, whichever way the wire was drawn. */
interface End {
  readonly words: string
  readonly pin: boolean
}

const pinWords = (doc: SchematicDoc, component: Id, pin: string): End => {
  const c = doc.components[component]!
  const def = defOf(doc, c.kind).pins.find((p) => p.id === pin)
  return { words: `${c.ref} ${def?.name || def?.number || pin}`, pin: true }
}

/** What the wires of the schematic can end on, by place. Read once for all of them. */
const drawnEnds = new WeakMap<SchematicDoc, ReadonlyMap<string, End>>()
function endsOnSheet(doc: SchematicDoc): ReadonlyMap<string, End> {
  let ends = drawnEnds.get(doc)
  if (!ends) {
    const found = new Map<string, End>(computeNets(doc).openWireEnds.map((p) => [key(p), { words: 'bout libre', pin: false }]))
    for (const l of Object.values(doc.labels)) found.set(key(l.pos), { words: `étiquette ${l.name}`, pin: false })
    const parts = Object.values(doc.components)
    for (const symbol of [true, false]) { // a part comes last: it is worth more than the name written on its pin
      for (const c of parts) {
        if (Boolean(defOf(doc, c.kind).netName) !== symbol) continue
        for (const p of pinsOf(doc, c)) found.set(key(p.pos), symbol ? { words: describePart(doc, c.id), pin: false } : pinWords(doc, c.id, p.def.id))
      }
    }
    drawnEnds.set(doc, (ends = found))
  }
  return ends
}

function pluggedEnd(doc: SchematicDoc, p: Point): End {
  const { nodeAt, legsAtNode } = contactsOf(doc)
  const hole = holeAt(doc.wiring, p), node = nodeAt(p)
  if (hole?.sign && node === hole.strip) return { words: `rail ${hole.sign === '+' ? '+' : '−'}`, pin: false }
  const leg = legsAtNode.get(node)?.[0]
  if (leg) return pinWords(doc, leg.component, leg.pin)
  return { words: hole ? `colonne ${hole.strip.slice(hole.strip.lastIndexOf('/') + 2)}` : 'bout libre', pin: false }
}

/** A wire named by its two ends: "U3 SDA → RPI1 GPIO2". */
export function wireWords(doc: SchematicDoc, sheet: Sheet, id: Id): string {
  const points = (sheet === 'wiring' ? doc.wiring.wires : doc.wires)[id]?.points
  if (!points) return ''
  const [a, b] = [points[0]!, points.at(-1)!].map((p): End => (sheet === 'wiring' ? pluggedEnd(doc, p) : endsOnSheet(doc).get(key(p)) ?? { words: 'jonction', pin: false })) as [End, End]
  return (b.pin && !a.pin ? [b, a] : [a, b]).map((e) => e.words).join(' → ')
}
