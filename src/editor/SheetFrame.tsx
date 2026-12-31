import type { ReactNode, RefObject } from 'react'
import { key, U } from '../core/geometry.ts'
import type { Point } from '../core/types.ts'
import { useLeavingOne } from '../motion/lists.ts'
import { useMotion } from '../motion/motion.ts'
import type { Mode, Sheet, View } from '../store/editor.ts'
import { showCursor } from './cursor.ts'
import { KeyCursor } from './KeyCursor.tsx'
import type { Gestures } from './useGestures.ts'

const SHEETS = {
  schematic: { label: 'Feuille du schéma', dots: 'dots', className: '' },
  wiring: { label: 'Feuille de câblage', dots: 'wiring-dots', className: ' wiring' },
} as const

/** The sheet itself: its dots, its place under the view, the pointer, the keyboard. `cursor` is the one over what the pointer finds. */
export function SheetFrame({ sheet, svg, active, view, mode, gestures: { panning, band, handlers }, cursor, className = '', children }: {
  sheet: Sheet; svg: RefObject<SVGSVGElement | null>; active: boolean; view: View; mode: Mode; gestures: Pick<Gestures, 'panning' | 'band' | 'handlers'>
  cursor: string; className?: string; children: ReactNode
}) {
  const own = SHEETS[sheet]
  const step = 2 * U * view.zoom
  const frame = useLeavingOne(band)
  return (
    <svg ref={svg} className={`${active ? 'canvas' : 'waiting'}${own.className}${className}`} style={{ cursor: panning ? 'grab' : mode.type === 'wire' ? 'crosshair' : mode.type === 'place' ? 'none' : cursor }}
      tabIndex={active ? 0 : -1} aria-hidden={!active || undefined} role="application" aria-label={own.label}
      onKeyUp={(e) => { if (e.key === 'Tab') showCursor() }} {...handlers}>
      <defs>
        <pattern id={own.dots} width={step} height={step} x={view.x - step / 2} y={view.y - step / 2} patternUnits="userSpaceOnUse">
          <circle className="dot" cx={step / 2} cy={step / 2} r={Math.min(1.1, 0.5 + view.zoom * 0.5)} />
        </pattern>
      </defs>
      {view.zoom > 0.45 && <rect width="100%" height="100%" fill={`url(#${own.dots})`} />}
      <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
        {children}
        {active && <KeyCursor />}
        {frame && <rect className={`band${frame.leaving ? ' leaving' : ''}`} x={frame.item.x1 * U} y={frame.item.y1 * U} width={(frame.item.x2 - frame.item.x1) * U} height={(frame.item.y2 - frame.item.y1) * U} rx={3 / view.zoom} />}
      </g>
    </svg>
  )
}

/** Circles around the places a message is about. */
export function Marks({ marks, r }: { marks: readonly Point[]; r: number }) {
  const lively = useMotion()
  return (
    <>
      {marks.map((p, i) => <circle key={i} className="mark" cx={p.x * U} cy={p.y * U} r={r} />)}
      {lively && marks.flatMap((p) => [0, 1].map((n) => <circle key={`${key(p)}/${n}`} className={`mark-ring r${n}`} cx={p.x * U} cy={p.y * U} r={r} />))}
    </>
  )
}
