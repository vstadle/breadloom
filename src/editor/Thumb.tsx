import { boundsOf, defOf } from '../catalog/index.ts'
import type { Component, SchematicDoc } from '../core/types.ts'
import { U } from '../core/geometry.ts'
import { ComponentView } from './SymbolView.tsx'

/** Small drawing of a symbol, for the palette and the search results. */
export function Thumb({ doc, kind, value, detailed = false }: { doc: Pick<SchematicDoc, 'customModules'>; kind: string; value: string; detailed?: boolean }) {
  const def = defOf(doc, kind)
  const sample: Component = { id: 'thumb', kind, value: def.netName || detailed ? value : def.value.type === 'choice' ? value : '', ref: '', pos: { x: 0, y: 0 }, rot: 0, mirror: false, props: {} }
  const b = boundsOf(doc, sample)
  const pad = 0.8
  const w = b.x2 - b.x1 + 2 * pad, h = b.y2 - b.y1 + 2 * pad
  return (
    <svg className={`thumb${detailed ? '' : ' plain'}`} viewBox={`${(b.x1 - pad) * U} ${(b.y1 - pad) * U} ${w * U} ${h * U}`} aria-hidden="true">
      <ComponentView modules={doc.customModules} component={sample} def={def} />
    </svg>
  )
}
