import { defOf, describePart } from '../catalog/index.ts'
import type { SchematicDoc } from '../core/types.ts'
import { BOARDS } from './boards.ts'
import type { WiringHit } from './edit.ts'
import { contactsOf, wiringNets } from './nets.ts'

/** What is under the pointer, in words. */
export function nameOf(doc: SchematicDoc, hit: WiringHit): string {
  if (hit.type === 'leg') {
    const c = doc.components[hit.component]!
    const pin = defOf(doc, c.kind).pins.find((p) => p.id === hit.pin)!
    const number = pin.number && pin.number !== pin.name ? `, broche ${pin.number}` : ''
    return `${c.ref} · ${pin.name}${number}`
  }
  if (hit.type === 'part') return describePart(doc, hit.id)
  if (hit.type === 'board') return BOARDS[doc.wiring.boards[hit.id]!.kind].name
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
