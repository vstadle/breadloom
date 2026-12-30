import { U } from '../store/editor.ts'
import { Box, GOLD, METAL, MM, MountingHole, Shine, Txt } from '../wiring/draw.tsx'
import type { ArtProps, Drawings } from './art.tsx'

const GOLD_EDGE = '#a98a26'
/**
 * The board in millimeters, lying down, from figures 3 and 20 of the datasheet. Pin 1 is at the origin of the drawing. The
 * chip, the debug pads and the mounting holes are moved by a millimeter at most, to leave the pin names readable.
 */
const LENGTH = 51, WIDTH = 21, FIRST = 1.37, EDGE = 1.61
const HOLE = 0.5
const columns = Array.from({ length: 20 }, (_, i) => FIRST + 2.54 * i)
const DEBUG = [9.2, 11.5, 13.8]

const n = (v: number): number => Math.round(v * MM * 10) / 10
/** Outline with the half holes of the castellated edges cut out: what is under the board shows through them. */
const OUTLINE = (() => {
  const r = n(HOLE), notch = (dx: number, dy: number) => `a${r} ${r} 0 0 0 ${n(dx)} ${n(dy)}`
  const top = columns.map((x) => `H${n(x - HOLE)}${notch(2 * HOLE, 0)}`).join('')
  const right = DEBUG.map((y) => `V${n(y - HOLE)}${notch(0, 2 * HOLE)}`).join('')
  const bottom = [...columns].reverse().map((x) => `H${n(x + HOLE)}${notch(-2 * HOLE, 0)}`).join('')
  return `M${n(0.8)} 0${top}H${n(LENGTH - 0.8)}Q${n(LENGTH)} 0 ${n(LENGTH)} ${n(0.8)}${right}V${n(WIDTH - 0.8)}Q${n(LENGTH)} ${n(WIDTH)} ${n(LENGTH - 0.8)} ${n(WIDTH)}${bottom}H${n(0.8)}Q0 ${n(WIDTH)} 0 ${n(WIDTH - 0.8)}V${n(0.8)}Q0 0 ${n(0.8)} 0Z`
})()

/** Pad of an edge pin, drawn with the edge at the top. Those of the ground are square inside, to be found by touch and by eye. */
function Pad({ x, y, turn, square }: { x: number; y: number; turn: 0 | 90 | 180; square: boolean }) {
  const w = n(0.8), deep = n(2.4), r = n(HOLE), round = square ? 2 : w
  return (
    <g transform={`translate(${n(x)} ${n(y)}) rotate(${turn})`}>
      <path d={`M${-w} 0H${-r}A${r} ${r} 0 0 0 ${r} 0H${w}V${deep - round}Q${w} ${deep} ${w - round} ${deep}H${round - w}Q${-w} ${deep} ${-w} ${deep - round}Z`} fill={GOLD} stroke={GOLD_EDGE} strokeWidth={0.6} />
      <circle cy={n(EDGE)} r={r} fill="#6f5a17" />
    </g>
  )
}

const Small = ({ x, y, w, h, fill = '#c9a06a' }: { x: number; y: number; w: number; h: number; fill?: string }) => (
  <><Box x={n(x)} y={n(y)} w={n(w)} h={n(h)} r={0.8} fill={METAL} /><Box x={n(x) + (w > h ? 2 : 0)} y={n(y) + (w > h ? 0 : 2)} w={n(w) - (w > h ? 4 : 0)} h={n(h) - (w > h ? 0 : 4)} r={0} fill={fill} /></>
)
const Black = ({ x, y, w, h, dot = false }: { x: number; y: number; w: number; h: number; dot?: boolean }) => (
  <><Box x={n(x)} y={n(y)} w={n(w)} h={n(h)} r={1.5} fill="#2b2f32" edge="#121416" />{dot && <circle cx={n(x) + 5} cy={n(y + h) - 5} r={1.7} fill="#8b9499" />}</>
)

function Pico({ footprint, names, title }: ArtProps) {
  const [first] = footprint.legs
  return (
    <>
      <g transform={`translate(${first!.x * U - n(FIRST)} ${n(EDGE) - n(WIDTH)})`}>
        <path d={OUTLINE} fill="#1b7a48" stroke="#0e4c2b" strokeWidth={1.2} />
        {columns.map((x, i) => (
          <g key={x}><Pad x={x} y={0} turn={0} square={[2, 7, 12, 17].includes(i)} /><Pad x={x} y={WIDTH} turn={180} square={[2, 7, 12, 17].includes(i)} /></g>
        ))}
        {DEBUG.map((y) => <Pad key={y} x={LENGTH} y={y} turn={90} square={y === DEBUG[1]} />)}
        {[2.64, 48.36].flatMap((x) => [4.8, 16.2].map((y) => <MountingHole key={`${x}/${y}`} x={n(x)} y={n(y)} r={5.3} />))}
        {/* Micro USB, over the edge */}
        <Box x={n(-1.35)} y={n(6.4)} w={n(1)} h={n(8.2)} r={1.5} fill="#aeb6ba" edge="#5d666b" />
        <Box x={n(-0.7)} y={n(6.75)} w={n(5.3)} h={n(7.5)} r={2} fill="#dde1e3" edge="#5d666b" width={1.2} /><Shine x={n(-0.7)} y={n(6.75)} w={n(5.3)} h={n(7.5)} />
        {[8.3, 12.7].map((y) => <Box key={y} x={n(1.9)} y={n(y - 0.45)} w={n(1.5)} h={n(0.9)} r={1} fill="#6b757a" />)}
        {/* LED of the board, and the button to load a program */}
        <Box x={n(5)} y={n(15)} w={n(0.8)} h={n(1.6)} r={1} fill="#d9f5c8" edge="#5d8a4a" />
        <Box x={n(8.7)} y={n(12)} w={n(4.5)} h={n(3.4)} r={2} fill="#dfe3e4" edge="#7b868c" /><circle cx={n(10.95)} cy={n(13.7)} r={n(1.25)} fill="#f8f9f9" stroke="#9aa4a9" strokeWidth={1} />
        <Txt x={n(10.95)} y={n(11.45)} size={8} fill="#d5ecdf">BOOTSEL</Txt>
        {/* Power supply */}
        <Black x={9.4} y={6.7} w={2.6} h={2.6} dot /><Small x={7.4} y={6.8} w={1.2} h={2} /><Small x={12.4} y={6.8} w={0.9} h={1.8} />
        {/* Memory, chip, crystal */}
        <Black x={17.3} y={12.4} w={3.1} h={2.2} dot />
        {[14.6, 15.5, 16.4, 17.3, 18.2, 19.1].map((x) => <Small key={x} x={x} y={9.4} w={0.6} h={1.1} />)}
        <Black x={22.6} y={8.5} w={6.8} h={6.6} dot /><Txt x={n(26)} y={n(12.2)} size={11} fill="#c9ced1">{/pico ?2/i.test(title) ? 'RP2350' : 'RP2040'}</Txt>
        <Small x={30.3} y={9.4} w={0.6} h={1} /><Small x={30.3} y={11.2} w={0.6} h={1} />
        <Box x={n(32.6)} y={n(11.9)} w={n(2.4)} h={n(3.2)} r={3} fill="#dde1e3" edge="#7b868c" />
        <Txt x={n(40.2)} y={n(11.6)} size={Math.min(17, 210 / Math.max(title.length, 1))} bold>{title}</Txt>
        <Txt x={n(46.9)} y={n(11.5)} size={8} fill="#d5ecdf" turn={-90}>DEBUG</Txt>
      </g>
      {footprint.legs.map((l) => (
        <g key={l.pin}>
          <rect x={l.x * U - 2.2} y={l.y * U - 2.2} width={4.4} height={4.4} fill="#f8eec4" stroke={GOLD_EDGE} strokeWidth={0.6} />
          <Txt x={l.x * U + 3.4} y={l.y * U + (l.y ? 9.5 : -9.5)} size={9.5} turn={-90} anchor={l.y ? 'end' : 'start'}>{names.get(l.pin)}</Txt>
        </g>
      ))}
    </>
  )
}

export const PICO_ART: Drawings = { pico: Pico }
