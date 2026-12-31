import type { ReactNode } from 'react'
import { U } from '../core/geometry.ts'
import type { Footprint, Leg } from '../core/types.ts'

/** What the drawings of the real parts are made of. Colors are written in the shapes: an exported drawing stands on its own. */

export const FONT = "'Barlow Semi Condensed', Barlow, sans-serif"
export const METAL = '#c9ced1'
export const METAL_EDGE = '#8b9499'
export const CHIP = '#33383c'
export const GOLD = '#e8c14b'

export const Box = ({ x, y, w, h, fill, edge, r = 1.5, width = 1 }: { x: number; y: number; w: number; h: number; fill: string; edge?: string; r?: number; width?: number }) =>
  <rect x={x} y={y} width={w} height={h} rx={r} fill={fill} stroke={edge ?? 'none'} strokeWidth={width} />
export const Txt = ({ x, y, size = 9, fill = '#fff', anchor = 'middle', turn = 0, bold = false, children }: {
  x: number; y: number; size?: number; fill?: string; anchor?: 'start' | 'middle' | 'end'; turn?: number; bold?: boolean; children: ReactNode
}) => (
  <text x={x} y={y} fontSize={size} fill={fill} textAnchor={anchor} fontFamily={FONT} fontWeight={bold ? 600 : 500} transform={turn ? `rotate(${turn} ${x} ${y})` : undefined}>{children}</text>
)
/** Metal lead from a leg to the body. */
export const Lead = ({ points }: { points: readonly (readonly [number, number])[] }) => {
  const d = `M${points.map(([x, y]) => `${x} ${y}`).join('L')}`
  return <><path d={d} fill="none" stroke="#7d868b" strokeWidth={3.6} strokeLinejoin="round" strokeLinecap="round" /><path d={d} fill="none" stroke="#c6ccd0" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" /></>
}
export const MountingHole = ({ x, y, r = 11 }: { x: number; y: number; r?: number }) => <><circle cx={x} cy={y} r={r} fill={GOLD} /><circle cx={x} cy={y} r={r * 0.55} fill="#fdfdfd" stroke="#b08d1e" strokeWidth={0.8} /></>
export const SolderPin = ({ x, y }: { x: number; y: number }) => <><circle cx={x} cy={y} r={5.4} fill={GOLD} stroke="#a98a26" strokeWidth={0.8} /><rect x={x - 2.2} y={y - 2.2} width={4.4} height={4.4} fill="#f8eec4" stroke="#a98a26" strokeWidth={0.6} /></>
/** Diagonal light on a flat metal surface. */
export const Shine = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => <path d={`M${x} ${y + h * 0.75}L${x + w} ${y + h * 0.2}V${y + h * 0.5}L${x} ${y + h}Z`} fill="#fff" opacity={0.28} />

export interface Look {
  readonly fill: string
  readonly edge: string
}
export const PURPLE: Look = { fill: '#5b3d99', edge: '#38236a' }
export const BLUE: Look = { fill: '#1f63b5', edge: '#123f77' }

/** Circuit board with its row of pins at the bottom and the names printed above them. */
export function Breakout({ footprint, names, look, title, titleY, children }: { titleY?: number; footprint: Footprint; names: ReadonlyMap<string, string>; look: Look; title: string; children?: ReactNode }) {
  const b = footprint.body
  const bottom = footprint.legs.filter((l) => l.y === 0), top = footprint.legs.filter((l) => l.y !== 0)
  const width = (b.x2 - b.x1) * U
  const middle = ((b.x1 + b.x2) / 2) * U
  const name = (l: Leg) => names.get(l.pin) ?? l.pin
  return (
    <>
      <Box x={b.x1 * U} y={b.y1 * U} w={width} h={(b.y2 - b.y1) * U} r={4} fill={look.fill} edge={look.edge} width={1.2} />
      {children}
      {bottom.map((l) => <g key={l.pin}><SolderPin x={l.x * U} y={0} /><Txt x={l.x * U + 3.4} y={-9} size={9.5} turn={-90} anchor="start">{name(l)}</Txt></g>)}
      {top.map((l) => <g key={l.pin}><SolderPin x={l.x * U} y={l.y * U} /><Txt x={l.x * U + 3.4} y={l.y * U + 9} size={9.5} turn={-90} anchor="end">{name(l)}</Txt></g>)}
      <Txt x={middle} y={titleY ?? (top.length ? -66 : b.y1 * U + 14)} size={Math.min(11, (width * 1.9) / Math.max(title.length, 1))} bold>{title}</Txt>
    </>
  )
}
export const SmallChip = ({ x, y, w, h, legs = 0 }: { x: number; y: number; w: number; h: number; legs?: number }) => (
  <>
    {Array.from({ length: legs }, (_, i) => y + ((i + 0.5) * h) / legs).map((cy) => <rect key={cy} x={x - 3.5} y={cy - 1.2} width={w + 7} height={2.4} fill={METAL} />)}
    <Box x={x} y={y} w={w} h={h} r={1.5} fill={CHIP} edge="#17191b" /><circle cx={x + 4.5} cy={y + 4.5} r={1.5} fill="#8b9499" />
  </>
)

export const MM = U / 1.27
/** Metal shell of a socket. */
export const Socket = ({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) => (
  <><Box x={x * MM} y={y * MM} w={w * MM} h={h * MM} r={2} fill="#dde1e3" edge="#5d666b" width={1.2} /><Shine x={x * MM} y={y * MM} w={w * MM} h={h * MM} />{children}</>
)
export const Chip = ({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) => (
  <><Box x={x * MM} y={y * MM} w={w * MM} h={h * MM} r={2} fill="#4b5054" edge="#25292c" width={1.2} />{children}</>
)
