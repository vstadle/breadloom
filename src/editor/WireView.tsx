import { memo } from 'react'
import { LABEL_CHAR } from '../core/labels.ts'
import type { NetLabel, Point, Wire } from '../core/types.ts'
import { U } from '../core/geometry.ts'

export const pathOf = (points: readonly Point[]): string => `M${points.map((p) => `${p.x * U} ${p.y * U}`).join('L')}`

export const WireView = memo(function WireView({ wire, selected, lit }: { wire: Wire; selected: boolean; lit: boolean }) {
  return <path className={`wire${selected ? ' selected' : ''}${lit ? ' lit' : ''}`} data-id={wire.id} d={pathOf(wire.points)} />
})

/** Flag with the net name, its tip on the connection point. */
export const LabelView = memo(function LabelView({ label, selected, lit }: { label: NetLabel; selected: boolean; lit: boolean }) {
  const w = (label.name.length * LABEL_CHAR + 1.6) * U
  const h = 0.9 * U
  const flip = label.dir === 2 || label.dir === 1 // these two read towards the connection point
  const turn = label.dir === 1 || label.dir === 3 ? -90 : 0
  const s = flip ? -1 : 1
  return (
    <g className={`net-label${selected ? ' selected' : ''}${lit ? ' lit' : ''}`} data-id={label.id} transform={`translate(${label.pos.x * U} ${label.pos.y * U}) rotate(${turn})`}>
      <path d={`M0 0L${7 * s} ${-h}H${w * s}V${h}H${7 * s}Z`} />
      <text x={(w / 2 + 3) * s} y={4.2} textAnchor="middle" fontSize={12}>{label.name}</text>
    </g>
  )
})
