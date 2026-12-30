import type { ReactNode } from 'react'
import { U } from '../store/editor.ts'
import { BLUE, Box, Breakout, Chip, CHIP, METAL, METAL_EDGE, MM, SolderPin, Txt } from '../wiring/draw.tsx'
import type { ArtProps, Drawings } from './art.tsx'

const WHITE = '#f3f6f7'
/** Plain hole for a screw: what is below shows through. */
const Hole = ({ x, y, r = 12 }: { x: number; y: number; r?: number }) => <circle cx={x} cy={y} r={r} fill="#fdfdfd" stroke="#9fb2c6" strokeWidth={1.6} />
/** Small part soldered flat. */
const Smd = ({ x, y, fill = '#c9a06a' }: { x: number; y: number; fill?: string }) => (
  <><Box x={x - 3.5} y={y - 7} w={7} h={14} r={1} fill="#dfe4e6" /><Box x={x - 3.5} y={y - 3.8} w={7} h={7.6} r={0} fill={fill} /></>
)

/** Half circles that face each other, as printed over the antenna. */
const Waves = ({ x, y }: { x: number; y: number }) => {
  const arc = (r: number, side: 1 | -1) => {
    const dx = r * 0.72, dy = r * 0.69 * side
    return `M${x - dy} ${y - dx}A${r} ${r} 0 0 ${side > 0 ? 0 : 1} ${x - dy} ${y + dx}`
  }
  return <><path d={[30, 48, 66, 84, 102].flatMap((r) => [arc(r, 1), arc(r, -1)]).join('')} fill="none" stroke={WHITE} strokeWidth={2.6} strokeLinecap="round" /><circle cx={x} cy={y} r={5} fill={WHITE} /></>
}

function Rc522(p: ArtProps) {
  const b = p.footprint.body
  const left = b.x1 * U, bottom = b.y2 * U
  const at = (mm: number) => left + mm * MM, up = (mm: number) => bottom - mm * MM
  return (
    <Breakout {...p} look={{ fill: '#1650a0', edge: '#0c326a' }} titleY={up(54.5)}>
      {/* The antenna is a loop of copper around the upper half. */}
      {[0, 6, 12].map((d) => <rect key={d} x={at(2.4) + d} y={up(57.6) + d} width={35.2 * MM - 2 * d} height={32 * MM - 2 * d} rx={26 - d} fill="none" stroke="#2c6cc4" strokeWidth={2.6} />)}
      <Waves x={at(20)} y={up(41)} />
      {[[2.9, 21], [37.1, 21], [7.4, 52.4], [32.6, 52.4]].map(([x, y]) => <Hole key={`${x}/${y}`} x={at(x!)} y={up(y!)} />)}
      <Box x={at(1.4)} y={up(13.4)} w={4.4 * MM} h={11 * MM} r={16} fill={METAL} edge={METAL_EDGE} width={1.2} /><Box x={at(2.3)} y={up(12.4)} w={2.6 * MM} h={9 * MM} r={10} fill="#dfe3e5" />
      <Chip x={(at(17.5) / MM)} y={up(16.6) / MM} w={5} h={5} /><circle cx={at(18.6)} cy={up(15.5)} r={2} fill="#8b9499" />
      {[12.8, 15.7, 18.6, 21.5, 24.4, 27.3].map((x, i) => <Smd key={x} x={at(x)} y={up(22.4)} fill={i % 3 === 1 ? '#c98a3a' : '#8c6f63'} />)}
      {[11.5, 14, 26.5, 29, 31.5].map((x) => <Smd key={x} x={at(x)} y={up(14.3)} />)}
    </Breakout>
  )
}

/** Turned on, with the kind of page one draws first on it: a value and its curve. */
function Oled({ footprint, names, title }: ArtProps) {
  const b = footprint.body
  const left = b.x1 * U, top = b.y1 * U, w = (b.x2 - b.x1) * U, h = (b.y2 - b.y1) * U
  const at = (mm: number) => left + mm * MM, down = (mm: number) => top + mm * MM
  const lit = '#bfeaff'
  return (
    <>
      <Box x={left} y={top} w={w} h={h} r={5} fill={BLUE.fill} edge={BLUE.edge} width={1.2} />
      {[[2.1, 2.1], [24.9, 2.1], [2.1, 24.9], [24.9, 24.9]].map(([x, y]) => <Hole key={`${x}/${y}`} x={at(x!)} y={down(y!)} r={11.5} />)}
      {footprint.legs.map((l) => <g key={l.pin}><SolderPin x={l.x * U} y={0} /><Txt x={l.x * U} y={16.5} size={9}>{names.get(l.pin)}</Txt></g>)}
      <Box x={at(0.2)} y={down(4.6)} w={26.6 * MM} h={17 * MM} r={2} fill="#0b0f13" edge="#2a343c" />
      <Box x={at(1.6)} y={down(5.8)} w={23.8 * MM} h={11.9 * MM} r={1} fill="#141b22" />
      <Txt x={at(3)} y={down(11.4)} size={33} fill={lit} anchor="start" bold>24 °C</Txt>
      <Txt x={at(23.9)} y={down(9)} size={12} fill={lit} anchor="end">43 %</Txt>
      <path d={`M${at(3)} ${down(16)}l22 -8l18 3l24 -14l20 6l26 -10l24 9l30 -6`} fill="none" stroke={lit} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {/* Flat cable of the glass, folded under the board. */}
      <Box x={at(7.8)} y={down(21.4)} w={11.4 * MM} h={2.2 * MM} r={1} fill="#20262b" edge="#c98a3a" />
      <Txt x={left + w / 2} y={down(25.7)} size={Math.min(11, (18 * MM * 1.9) / Math.max(title.length, 1))} bold>{title}</Txt>
    </>
  )
}

/** Crossed wires of the steel mesh, cut to a disc. */
function meshPath(cx: number, cy: number, r: number, step: number): string {
  const k = Math.SQRT1_2
  let d = ''
  for (let o = -r + step / 2; o < r; o += step) {
    const half = Math.sqrt(r * r - o * o)
    for (const s of [1, -1]) {
      const x = cx + o * k, y = cy + s * o * k
      d += `M${(x - half * k).toFixed(1)} ${(y + s * half * k).toFixed(1)}L${(x + half * k).toFixed(1)} ${(y - s * half * k).toFixed(1)}`
    }
  }
  return d
}

/** Seen from the side of the sensor. The trimmer and the comparator are underneath. */
function GasSensor(p: ArtProps) {
  const b = p.footprint.body
  const x = ((b.x1 + b.x2) / 2) * U, top = b.y1 * U
  const cy = top + 12.9 * MM
  return (
    <Breakout {...p} look={BLUE} titleY={-50}>
      {[-8.2, 8.2].flatMap((dx) => [2.3, 30.4].map((y) => <Hole key={`${dx}/${y}`} x={x + dx * MM} y={top + y * MM} r={11} />))}
      <circle cx={x} cy={cy} r={9.5 * MM} fill={METAL} stroke={METAL_EDGE} strokeWidth={1.4} />
      <circle cx={x} cy={cy} r={8.5 * MM} fill="#e9ecee" stroke="#a7afb4" strokeWidth={1} />
      <circle cx={x} cy={cy} r={7 * MM} fill="#7f878c" stroke="#5d666b" strokeWidth={1.4} />
      <path d={meshPath(x, cy, 7 * MM - 1, 6)} stroke="#c3cacd" strokeWidth={1.5} fill="none" />
      <circle cx={x} cy={cy} r={4.6 * MM} fill="#ffffff" opacity={0.16} />
    </Breakout>
  )
}

const WIRES = ['#7a4a2a', '#d63b3b', '#f28a26'] as const

function Servo({ footprint, names, title }: ArtProps) {
  const b = footprint.body
  const top = b.y1 * U, end = top + 32.2 * MM // of the ear on the side of the cable
  const case1 = top + 5 * MM, case2 = end - 5 * MM
  const shaft = case2 - 5.9 * MM
  const glass = '#2f7fe0', edge = '#17488c'
  const ear = (y: number, hole: number): ReactNode => <><Box x={-5.9 * MM} y={y} w={11.8 * MM} h={5.6 * MM} r={3} fill="#4a93ea" edge={edge} width={1.2} /><circle cx={0} cy={hole} r={8} fill="#fdfdfd" stroke={edge} strokeWidth={1.2} /></>
  return (
    <>
      {footprint.legs.map((l, i) => {
        const d = `M${l.x * U} -46C${l.x * U} -72 ${l.x * 4} -76 ${l.x * 4} ${end - 20}`
        return <g key={l.pin}><path d={d} fill="none" stroke="#3a2417" strokeWidth={8.4} /><path d={d} fill="none" stroke={WIRES[i]} strokeWidth={6.6} /></g>
      })}
      {ear(top, top + 2.4 * MM)}{ear(end - 5.6 * MM, end - 2.4 * MM)}
      <Box x={-5.9 * MM} y={case1} w={11.8 * MM} h={case2 - case1} r={4} fill={glass} edge={edge} width={1.4} />
      <Box x={-4.9 * MM} y={case1 + MM} w={9.8 * MM} h={7.6 * MM} r={3} fill="#4a93ea" />
      <Txt x={0} y={case1 + 5.7 * MM} size={Math.min(13, 120 / Math.max(title.length, 1))} bold>{title}</Txt>
      {/* The gears show through the case. */}
      <circle cx={0} cy={shaft - 6.6 * MM} r={3.4 * MM} fill="#7db4f2" stroke={edge} strokeWidth={1} /><circle cx={0} cy={shaft} r={5.7 * MM} fill="#7db4f2" stroke={edge} strokeWidth={1.2} />
      <path d={`M-22 ${shaft}A22 22 0 0 0 22 ${shaft}L12 ${shaft - 15.5 * MM}A12 12 0 0 0 -12 ${shaft - 15.5 * MM}Z`} fill={WHITE} stroke="#a9b4ba" strokeWidth={1.4} />
      {[6, 8.6, 11.2, 13.8].map((d) => <circle key={d} cx={0} cy={shaft - d * MM} r={3.4} fill="#c3ccd1" />)}
      <circle cx={0} cy={shaft} r={11} fill="#dfe5e8" stroke="#a9b4ba" strokeWidth={1.2} /><path d={`M-6 ${shaft}h12M0 ${shaft - 6}v12`} stroke="#6b757a" strokeWidth={2.4} />
      <Box x={-31} y={-50} w={62} h={64} r={2} fill={CHIP} edge="#121416" />
      {footprint.legs.map((l, i) => (
        <g key={l.pin}>
          <rect x={l.x * U - 5.4} y={-5.4} width={10.8} height={10.8} fill="#0d0f10" stroke={WIRES[i]} strokeWidth={1.4} /><rect x={l.x * U - 2.4} y={-2.4} width={4.8} height={4.8} fill="#e8c14b" />
          <Txt x={l.x * U + 3.4} y={-10} size={9.5} turn={-90} anchor="start">{names.get(l.pin)}</Txt>
        </g>
      ))}
    </>
  )
}

export const BREAKOUTS_ART: Drawings = {
  rc522: (p) => <Rc522 {...p} />, oled: (p) => <Oled {...p} />, oled_vcc: (p) => <Oled {...p} />, mq: (p) => <GasSensor {...p} />, servo: (p) => <Servo {...p} />,
}
