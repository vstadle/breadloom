import { memo } from 'react'
import { FIELD_SIZE, fieldsOf, pinsOf } from '../catalog/index.ts'
import type { FieldText } from '../catalog/index.ts'
import { DX, DY, isHorizontal } from '../core/geometry.ts'
import type { Component, SchematicDoc, Shape, SymbolDef } from '../core/types.ts'
import { U } from '../store/editor.ts'

const LED_FILL: Record<string, string> = { rouge: '#e5484d', verte: '#30a46c', bleue: '#3e8bff', jaune: '#f5c400', blanche: '#ffffff' }

function ShapeView({ shape, value }: { shape: Shape; value: string }) {
  const fill = (f: 'ink' | 'body' | 'value' | undefined) => (f === 'value' ? Object.hasOwn(LED_FILL, value) ? LED_FILL[value] : 'none' : f ? undefined : 'none')
  const cls = (f: string | undefined) => (f === 'ink' ? 'shape ink' : f === 'body' ? 'shape body' : 'shape')
  if (shape.t === 'rect') {
    const { x1, y1, x2, y2 } = shape.r
    return <rect className={cls(shape.fill)} style={{ fill: fill(shape.fill) }} x={x1 * U} y={y1 * U} width={(x2 - x1) * U} height={(y2 - y1) * U} />
  }
  if (shape.t === 'circle') return <circle className={cls(shape.fill)} style={{ fill: fill(shape.fill) }} cx={shape.c[0] * U} cy={shape.c[1] * U} r={shape.r * U} />
  const d = `M${shape.pts.map(([x, y]) => `${+(x * U).toFixed(2)} ${+(y * U).toFixed(2)}`).join('L')}${shape.closed ? 'Z' : ''}`
  return <path className={cls(shape.fill)} style={{ fill: fill(shape.fill) }} d={d} />
}

function Field({ field, name }: { field: FieldText; name: 'ref' | 'value' }) {
  return (
    <text className={`field ${name}`} data-field={name} x={field.pos.x * U} y={field.pos.y * U} textAnchor={field.anchor} fontSize={FIELD_SIZE * U}>
      {field.text}
    </text>
  )
}

/** Drawing of a component: body, stubs, pin names, reference and value. Text always stays upright. */
export const ComponentView = memo(function ComponentView({ modules, component: c, def, selected = false, ghost = false }: {
  /** Only what the drawing needs from the document, so that moving one part doesn't redraw the others. */
  modules: SchematicDoc['customModules']
  component: Component
  def: SymbolDef
  selected?: boolean
  ghost?: boolean
}) {
  const doc = { customModules: modules }
  const pins = pinsOf(doc, c)
  const fields = fieldsOf(doc, c)
  return (
    <g className={`component${selected ? ' selected' : ''}${ghost ? ' ghost' : ''}${def.netName ? ' power' : ''}`} data-id={c.id} data-ref={c.ref}>
      {pins.map((p) => (
        <line key={p.def.id} className="stub" x1={p.pos.x * U} y1={p.pos.y * U} x2={(p.pos.x - DX[p.dir] * p.def.len) * U} y2={(p.pos.y - DY[p.dir] * p.def.len) * U} />
      ))}
      <g transform={`translate(${c.pos.x * U} ${c.pos.y * U}) rotate(${c.rot})${c.mirror ? ' scale(-1 1)' : ''}`}>
        {def.shapes.map((s, i) => <ShapeView key={i} shape={s} value={c.value} />)}
      </g>
      {def.pinNames !== 'none' && pins.map((p) => {
        const inside = def.pinNames === 'inside'
        const along = inside ? -(p.def.len + 0.6) : -0.4
        const x = (p.pos.x + DX[p.dir] * along) * U, y = (p.pos.y + DY[p.dir] * along) * U
        const horizontal = isHorizontal(p.dir)
        // Horizontal pins on the right and vertical pins on top have their text ending at the anchor.
        const end = p.dir === 0 || p.dir === 3
        const nx = (p.pos.x - DX[p.dir] * p.def.len * 0.5) * U, ny = (p.pos.y - DY[p.dir] * p.def.len * 0.5) * U
        return (
          <g key={p.def.id}>
            <text className="pin-name" textAnchor={end ? 'end' : 'start'} fontSize={12} x={horizontal ? x : x + 4} y={horizontal ? (inside ? y + 4 : y - 3) : y}
              transform={horizontal ? undefined : `rotate(-90 ${x + 4} ${y})`}>{p.def.name}</text>
            {inside && p.def.number && (
              <text className="pin-number" textAnchor="middle" fontSize={8.5} x={horizontal ? nx : nx - 3} y={horizontal ? ny - 3 : ny}
                transform={horizontal ? undefined : `rotate(-90 ${nx - 3} ${ny})`}>{p.def.number}</text>
            )}
          </g>
        )
      })}
      {fields.ref && <Field field={fields.ref} name="ref" />}
      {fields.value && <Field field={fields.value} name="value" />}
    </g>
  )
})
