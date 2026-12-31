import { expect, it } from 'vitest'
import { addPart, setLabel } from '../core/commands.ts'
import { emptyDoc } from '../core/doc.ts'
import { MAX_TEXT } from '../core/text.ts'
import type { SchematicDoc } from '../core/types.ts'
import { isNewer, parseDoc } from './schema.ts'

const reread = (doc: unknown) => parseDoc(JSON.parse(JSON.stringify(doc)))
const long = 'x'.repeat(MAX_TEXT + 1)

/** One resistor whose first pin has a name. */
function small(): { doc: SchematicDoc; part: string; label: string } {
  const added = addPart(emptyDoc('Essai'), { kind: 'resistor', value: '1k', pos: { x: 0, y: 0 } })
  const doc = setLabel(added.doc, { x: -4, y: 0 }, 'SDA')
  return { doc, part: added.id, label: Object.keys(doc.labels)[0]! }
}

it('opens a schematic saved with a text that is too long, and cuts it', () => {
  const { doc, part, label } = small()
  const c = doc.components[part]!, l = doc.labels[label]!
  const read = reread({
    ...doc, name: long,
    components: { [part]: { ...c, ref: long, value: long, props: { note: long } } },
    labels: { [label]: { ...l, name: `a\u0001${long}` } },
    customModules: [{ id: 'm', name: long, pins: [{ name: long, side: 'left', type: 'passive' }] }],
  })
  expect(read).not.toBeNull()
  expect([read!.name, read!.components[part]!.ref, read!.components[part]!.value, read!.components[part]!.props.note, read!.labels[label]!.name, read!.customModules[0]!.pins[0]!.name].map((t) => String(t).length)).toEqual(Array(6).fill(MAX_TEXT))
  expect(read!.labels[label]!.name).toMatch(/^a x/)
  expect(reread(doc)).toEqual(doc) // nothing else changes
})

it('refuses an id that would be mistaken for a part and its pin', () => {
  const { doc, part } = small()
  const c = doc.components[part]!
  expect(reread({ ...doc, components: { 'a/b': { ...c, id: 'a/b' } } })).toBeNull()
  expect(reread({ ...doc, components: { ab: { ...c, id: 'ab' } } })).not.toBeNull()
})

it('refuses an id that every object already has', () => {
  const { doc, part } = small()
  const c = doc.components[part]!
  const named = (id: string) => parseDoc({ ...doc, components: Object.fromEntries([[id, { ...c, id }]]) })
  for (const id of ['constructor', 'toString']) expect(named(id)).toBeNull()
  expect(Object.keys(named('__proto__')?.components ?? {})).toEqual([]) // left out while it is read
})

it('tells a schematic of a newer version from a damaged one', () => {
  const { doc } = small()
  expect(reread({ ...doc, version: 2 })).toBeNull()
  expect([{ ...doc, version: 2 }, doc, { ...doc, version: 'x' }, null, 'text', {}].map(isNewer)).toEqual([true, false, false, false, false, false])
})
