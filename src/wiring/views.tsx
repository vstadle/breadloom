import { memo, useMemo } from 'react'
import type { Breadboard, Component, Jumper, Point, Rect, SchematicDoc, WiringPart } from '../core/types.ts'
import { U } from '../store/editor.ts'
import { BoardArt, PartArt } from './art.tsx'
import { boardRect } from './boards.ts'
import { WIRE_COLORS } from './colors.ts'
import { partRect } from './footprints.ts'

/** What the wiring view is made of, shared by the screen and the exports. */

/** Right angles softened by a small radius, as wires bend. */
export function jumperPathData(points: readonly Point[], radius = 7): string {
  let d = `M${points[0]!.x * U} ${points[0]!.y * U}`
  for (let i = 1; i < points.length - 1; i++) {
    const [a, p, b] = [points[i - 1]!, points[i]!, points[i + 1]!]
    const cut = (q: Point): [number, number] => {
      const length = (Math.abs(q.x - p.x) + Math.abs(q.y - p.y)) * U
      const r = Math.min(radius, length / 2) / length
      return [(p.x + (q.x - p.x) * r) * U, (p.y + (q.y - p.y) * r) * U]
    }
    d += `L${cut(a).join(' ')}Q${p.x * U} ${p.y * U} ${cut(b).join(' ')}`
  }
  const last = points.at(-1)!
  return `${d}L${last.x * U} ${last.y * U}`
}

export const JumperView = memo(function JumperView({ wire, lit = false, selected = false }: { wire: Jumper; lit?: boolean; selected?: boolean }) {
  const c = WIRE_COLORS[wire.color] ?? WIRE_COLORS.green!
  const d = jumperPathData(wire.points)
  return (
    <g className={`jumper ${wire.color}`} data-id={wire.id}>
      {(selected || lit) && <path className={selected ? 'halo selected' : 'halo'} d={d} />}
      <path className="edge" d={d} fill="none" stroke={c.edge} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" />
      <path d={d} fill="none" stroke={c.core} strokeWidth={4.6} strokeLinecap="round" strokeLinejoin="round" />
      {[wire.points[0]!, wire.points.at(-1)!].map((p, i) => <circle key={i} cx={p.x * U} cy={p.y * U} r={3.1} fill={c.edge} />)}
    </g>
  )
})

const Outline = ({ rect, className }: { rect: Rect; className: string }) =>
  <rect className={className} x={rect.x1 * U - 5} y={rect.y1 * U - 5} width={(rect.x2 - rect.x1) * U + 10} height={(rect.y2 - rect.y1) * U + 10} rx={6} />

export const PartView = memo(function PartView({ component: c, at, modules, selected = false, ghost = false }: { component: Component; at: WiringPart; modules: SchematicDoc['customModules']; selected?: boolean; ghost?: boolean }) {
  const doc = { customModules: modules }
  // The drawing itself doesn't change while the part moves.
  const art = useMemo(() => <PartArt doc={{ customModules: modules }} kind={c.kind} value={c.value} />, [modules, c.kind, c.value])
  return (
    <g className={`part${ghost ? ' ghost' : ''}`} data-id={c.id} data-ref={c.ref}>
      <g transform={`translate(${at.pos.x * U} ${at.pos.y * U}) rotate(${at.rot})`}>{art}</g>
      {selected && <Outline className="outline" rect={partRect(doc, c.kind, at)} />}
    </g>
  )
})

export const BoardView = memo(function BoardView({ board: b, selected = false, ghost = false }: { board: Breadboard; selected?: boolean; ghost?: boolean }) {
  const art = useMemo(() => <BoardArt kind={b.kind} />, [b.kind])
  return (
    <g className={`board${ghost ? ' ghost' : ''}`} data-id={b.id}>
      <g transform={`translate(${b.pos.x * U} ${b.pos.y * U}) rotate(${b.rot})`}>{art}</g>
      {selected && <Outline className="outline" rect={boardRect(b)} />}
    </g>
  )
})

/** End of a wire attached to a pin that is drawn above it. */
export const PlugView = ({ wire, at }: { wire: Jumper; at: Point }) =>
  <circle data-plug={wire.id} cx={at.x * U} cy={at.y * U} r={3.6} fill={WIRE_COLORS[wire.color]?.core} stroke={WIRE_COLORS[wire.color]?.edge} strokeWidth={1.4} pointerEvents="none" />
