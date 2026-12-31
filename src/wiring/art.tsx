import { createContext, useContext, useState, type ReactNode } from 'react'
import { defOf } from '../catalog/index.ts'
import { parseQuantity } from '../core/units.ts'
import type { Breadboard, RealPart, SchematicDoc } from '../core/types.ts'
import { libraryFile } from '../library/library.ts'
import { PART_ART, type ArtProps } from '../parts/art.tsx'
import { U } from '../core/geometry.ts'
import { Box, Breakout, CHIP, GOLD, Lead, METAL, METAL_EDGE, Shine, SmallChip, Txt } from '../parts/draw.tsx'
import { BOARDS } from './boards.ts'
import { capacitorCode, resistorBands } from './codes.ts'
import { footprintOf, isElectrolytic, realPart } from './footprints.ts'

/**
 * Drawings of the real parts, made for this project. Colors are written in the shapes rather than in the style sheet,
 * so that an exported drawing stands on its own.
 */

// -------------------------------------------------------------------------------------------------- small parts

function Resistor({ value }: { value: string }) {
  const bands = resistorBands(parseQuantity(value) ?? 0)
  return (
    <>
      <Lead points={[[-40, 0], [40, 0]]} />
      <path d="M-25 -7Q-25 -10 -21 -10Q-16 -10 -13 -8H13Q16 -10 21 -10Q25 -10 25 -7V7Q25 10 21 10Q16 10 13 8H-13Q-16 10 -21 10Q-25 10 -25 7Z" fill="#e3c79a" stroke="#a5854f" strokeWidth={1} />
      {bands.length === 1 ? <rect x={-2} y={-8} width={4} height={16} fill={bands[0]} />
        : bands.map((c, i) => <rect key={i} x={[-20, -10.5, -2.5, 15][i]} y={i === 0 || i === 3 ? -9.6 : -8} width={4.4} height={i === 0 || i === 3 ? 19.2 : 16} fill={c} />)}
      <path d="M-22 -6H22" stroke="#fff" strokeWidth={2} opacity={0.35} />
    </>
  )
}

const LED_TINT: Record<string, readonly [string, string]> = {
  rouge: ['#ee4b4b', '#a31f1f'], verte: ['#42bd68', '#1d7038'], bleue: ['#4d93f5', '#1f509b'], jaune: ['#f8cf33', '#a47e06'], blanche: ['#f4f7f8', '#97a2a8'],
}
const Dome = ({ fill, edge }: { fill: string; edge: string }) => (
  <>
    <path d="M-9 -30V-70A19 19 0 0 1 29 -70V-30Z" fill={fill} stroke={edge} strokeWidth={1.2} />
    <path d="M-13 -30Q-13 -34 -9 -34H33V-22H-9Q-13 -22 -13 -26Z" fill={fill} stroke={edge} strokeWidth={1.2} />
    <path d="M-3 -40V-68A13 13 0 0 1 3 -78" fill="none" stroke="#fff" strokeWidth={3.4} strokeLinecap="round" opacity={0.6} />
  </>
)

function Led({ value }: { value: string }) {
  const [fill, edge] = Object.hasOwn(LED_TINT, value) ? LED_TINT[value]! : LED_TINT.rouge! // the value comes from a file
  return (
    <>
      <Lead points={[[0, 0], [0, -10], [3, -14], [3, -24]]} /><Lead points={[[20, 0], [20, -24]]} />
      <Dome fill={fill} edge={edge} />
      <path d="M3 -36V-50H8M20 -36V-56L10 -60" fill="none" stroke={edge} strokeWidth={2.4} opacity={0.55} />
      <Txt x={-8} y={-6} size={9} fill="#5b6f77">+</Txt>
    </>
  )
}

function RgbLed({ common }: { common: string }) {
  return (
    <>
      <Lead points={[[-20, 0], [-20, -8], [-5, -22], [-5, -30]]} /><Lead points={[[0, 0], [0, -8], [5, -20], [5, -30]]} />
      <Lead points={[[20, 0], [20, -8], [15, -20], [15, -30]]} /><Lead points={[[40, 0], [40, -8], [25, -22], [25, -30]]} />
      <g transform="translate(0 -6)">
        <Dome fill="#eef3f4" edge="#8d9aa0" />
        <circle cx={3} cy={-52} r={4.6} fill="#ee4b4b" /><circle cx={10} cy={-62} r={4.6} fill="#42bd68" /><circle cx={17} cy={-52} r={4.6} fill="#4d93f5" />
      </g>
      {([['R', -20], [common, 0], ['G', 20], ['B', 40]] as const).map(([t, x]) => <Txt key={t} x={x + 6.5} y={-1} size={8.5} fill="#34474f" anchor="start">{t}</Txt>)}
    </>
  )
}

function Capacitor({ value }: { value: string }) {
  if (isElectrolytic(value)) {
    return (
      <>
        <Lead points={[[-20, 0], [-20, -8], [-10, -16]]} /><Lead points={[[20, 0], [20, -8], [10, -16]]} />
        <Box x={-24} y={-64} w={48} h={50} r={5} fill="#2f3f66" edge="#1a2440" />
        <rect x={10} y={-64} width={10} height={50} fill="#c5cde0" /><Txt x={15} y={-34} size={13} fill="#1a2440" bold>−</Txt>
        <Txt x={-7} y={-36} size={10}>{value.replace(/u/i, 'µ')}{/f$/i.test(value) ? '' : 'F'}</Txt>
      </>
    )
  }
  const farads = parseQuantity(value)
  return (
    <>
      <Lead points={[[-20, 0], [-20, -10], [-12, -20]]} /><Lead points={[[20, 0], [20, -10], [12, -20]]} />
      <ellipse cx={0} cy={-39} rx={23} ry={24} fill="#e39a3b" stroke="#9c6114" strokeWidth={1.2} />
      <path d="M-14 -48A17 17 0 0 1 2 -57" fill="none" stroke="#fff" strokeWidth={3} strokeLinecap="round" opacity={0.45} />
      <Txt x={0} y={-35} size={12} fill="#5e3706" bold>{farads ? capacitorCode(farads) : ''}</Txt>
    </>
  )
}

function Diode({ value }: { value: string }) {
  const glass = /4148|914/.test(value)
  return (
    <>
      <Lead points={[[-40, 0], [40, 0]]} />
      <Box x={-20} y={-9} w={40} h={18} r={glass ? 7 : 2.5} fill={glass ? '#d9793a' : '#2e3236'} edge={glass ? '#8d4212' : '#101214'} />
      <rect x={9} y={-9} width={6} height={18} fill={glass ? '#23262a' : '#cfd5d8'} />
      <path d="M-15 -5H6" stroke="#fff" strokeWidth={2} strokeLinecap="round" opacity={0.35} />
    </>
  )
}

const Button = () => (
  <>
    {[0, 40].flatMap((x) => [0, 60].map((y) => <Lead key={`${x}${y}`} points={[[x, y], [x, y === 0 ? 10 : 50]]} />))}
    <Box x={-5} y={6} w={50} h={48} r={3} fill="#4a5054" edge="#24282b" />
    <Box x={-1} y={10} w={42} h={40} r={2} fill={METAL} edge={METAL_EDGE} />
    {[[4, 15], [36, 15], [4, 45], [36, 45]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r={2.4} fill="#6d767b" />)}
    <circle cx={20} cy={30} r={13} fill="#2b2f32" stroke="#111" strokeWidth={1} /><circle cx={16} cy={26} r={4} fill="#fff" opacity={0.18} />
  </>
)
const Switch = () => (
  <>
    {[-20, 0, 20].map((x) => <Lead key={x} points={[[x, 0], [x, -12]]} />)}
    <Box x={-34} y={-44} w={68} h={34} r={2} fill={METAL} edge={METAL_EDGE} /><Shine x={-34} y={-44} w={68} h={34} />
    <Box x={-19} y={-34} w={38} h={14} r={1} fill="#24282b" /><Box x={-17} y={-39} w={18} h={24} r={2} fill="#4a5054" edge="#111" />
  </>
)
const Potentiometer = ({ value }: { value: string }) => (
  <>
    {[-20, 0, 20].map((x) => <Lead key={x} points={[[x, 0], [x, -10]]} />)}
    <Box x={-38} y={-84} w={76} h={76} r={4} fill="#2f6fd6" edge="#17418a" />
    <circle cx={0} cy={-48} r={25} fill="#f1f4f5" stroke="#b5bfc4" strokeWidth={1.4} />
    <path d="M-15 -48H15M0 -63V-33" stroke="#7b868c" strokeWidth={5} strokeLinecap="round" /><path d="M0 -48V-68" stroke="#2f6fd6" strokeWidth={3} strokeLinecap="round" />
    <Txt x={0} y={-13} size={9.5}>{value}</Txt>
  </>
)
const Transistor = ({ value, legs }: { value: string; legs: string }) => (
  <>
    {[-20, 0, 20].map((x) => <Lead key={x} points={[[x, 0], [x, -10], [x * 0.55, -20], [x * 0.55, -26]]} />)}
    <path d="M-20 -24V-54Q-20 -64 -10 -64H10Q20 -64 20 -54V-24Z" fill="#33383c" stroke="#141618" strokeWidth={1.2} />
    <path d="M-14 -56Q-12 -59 -8 -59" fill="none" stroke="#fff" strokeWidth={2} strokeLinecap="round" opacity={0.3} />
    <Txt x={0} y={-42} size={8.5} fill="#dfe4e6">{value.slice(0, 8)}</Txt>
    {[...legs].map((t, i) => <Txt key={t} x={-12 + 12 * i} y={-28} size={8} fill="#f4c81f" bold>{t}</Txt>)}
  </>
)
const Battery = ({ value }: { value: string }) => {
  const volts = parseQuantity(value)
  return (
    <>
      <Box x={-94} y={16} w={208} h={374} r={8} fill="#23303a" edge="#0f171d" />
      <path d="M-94 130H114V382Q114 390 106 390H-86Q-94 390 -94 382Z" fill="#e0a62f" />
      <Box x={-86} y={4} w={192} h={16} r={3} fill="#39444c" edge="#0f171d" />
      <circle cx={-40} cy={0} r={13} fill={METAL} stroke={METAL_EDGE} strokeWidth={1.4} /><circle cx={-40} cy={0} r={5.5} fill="#eef1f2" />
      <path d="M44 -9L52 -14H68L76 -9V9L68 14H52L44 9Z" fill={METAL} stroke={METAL_EDGE} strokeWidth={1.4} /><circle cx={60} cy={0} r={5.5} fill="#8b9499" />
      <Txt x={-40} y={46} size={26} bold>+</Txt><Txt x={60} y={44} size={26} bold>−</Txt>
      <Txt x={10} y={280} size={54} fill="#23303a" bold>{volts === null ? '' : `${String(volts).replace('.', ',')} V`}</Txt>
    </>
  )
}
const Header = ({ count, first }: { count: number; first: number }) => (
  <>
    {Array.from({ length: count }, (_, i) => first + 2 * i).map((x, i) => (
      <g key={x} transform={`translate(${x * U} 0)`}>
        <path d="M-10 -6L-6 -10H6L10 -6V6L6 10H-6L-10 6Z" fill={CHIP} stroke="#17191b" strokeWidth={0.8} />
        <rect x={-3} y={-3} width={6} height={6} fill={GOLD} stroke="#a98a26" strokeWidth={0.7} />
        <Txt x={0} y={-13} size={8.5} fill="#5b6f77">{i + 1}</Txt>
      </g>
    ))}
  </>
)

/** Module typed by the user, or whose image can't be read. */
function Module(p: ArtProps) {
  const b = p.footprint.body
  const x = ((b.x1 + b.x2) / 2) * U, top = b.y1 * U
  const tall = p.footprint.legs.length > 20
  return <Breakout {...p} look={{ fill: '#22685a', edge: '#103f36' }}>{tall ? null : <SmallChip x={x - 13} y={top + 23} w={26} h={20} legs={4} />}</Breakout>
}

// ------------------------------------------------------------------------------------------------- library parts

/** Where the image of a library part is. An export replaces it by the images themselves, or null for one that can't be read. */
export const ArtSource = createContext<(src: string) => string | null>((src) => (src.startsWith('data:') ? src : libraryFile(src)))

/** An image can't run anything nor reach another site, whatever the drawing contains. */
function LibraryArt({ real, fallback }: { real: RealPart; fallback: ReactNode }) {
  const { src, x, y, w, h } = real.art
  const [failed, setFailed] = useState(false)
  const href = useContext(ArtSource)(src)
  if (failed || !href) return fallback
  return <image href={href} x={x * U} y={y * U} width={w * U} height={h * U} preserveAspectRatio="none" onError={() => setFailed(true)} />
}

// ----------------------------------------------------------------------------------------------------- entry points

/** Drawing of a part, its first leg or its center at the origin. */
export function PartArt({ doc, kind, value }: { doc: Pick<SchematicDoc, 'customModules'>; kind: string; value: string }) {
  const def = defOf(doc, kind)
  switch (kind) {
    case 'resistor': return <Resistor value={value} />
    case 'led': return <Led value={value} />
    case 'led_rgb_ca': return <RgbLed common="A" />
    case 'led_rgb_cc': return <RgbLed common="K" />
    case 'capacitor': return <Capacitor value={value} />
    case 'diode': return <Diode value={value} />
    case 'button': return <Button />
    case 'switch': return <Switch />
    case 'potentiometer': return <Potentiometer value={value} />
    case 'npn': return <Transistor value={value} legs="EBC" />
    case 'nmos': return <Transistor value={value} legs="SGD" />
    case 'battery': return <Battery value={value} />
  }
  const footprint = footprintOf(doc, kind)
  if (kind.startsWith('conn:')) return <Header count={def.pins.length} first={footprint.legs[0]!.x} />
  const names = new Map(def.pins.map((p) => [p.id, p.name]))
  const title = value || def.name
  const drawing = PART_ART[kind]
  if (drawing) return drawing({ footprint, names, title })
  const generic = <Module footprint={footprint} names={names} title={title} />
  const real = realPart(doc, kind)
  return real ? <LibraryArt key={real.art.src} real={real} fallback={generic} /> : generic
}

/** Breadboard, with the hole of column 1 of the top row at the origin. */
export function BoardArt({ kind }: { kind: Breadboard['kind'] }) {
  const b = BOARDS[kind]
  const { x1, y1, x2, y2 } = b.rect
  const right = 2 * (b.columns - 1) * U
  // One path for all the holes: hundreds of separate elements would slow the sheet down.
  const holes = b.holes.map((h) => `M${h.x * U - 3.4} ${h.y * U - 3.4}h6.8v6.8h-6.8z`).join('')
  const shades = b.holes.map((h) => `M${h.x * U - 3.4} ${h.y * U + 3.4}v-6.8h6.8`).join('')
  const numbers = Array.from({ length: b.columns }, (_, i) => i + 1).filter((n) => n === 1 || n % 5 === 0)
  return (
    <>
      <Box x={x1 * U} y={y1 * U} w={(x2 - x1) * U} h={(y2 - y1) * U} r={6} fill="#eceeec" edge="#b9bfbd" width={1.4} />
      <rect x={x1 * U + 1} y={98} width={(x2 - x1) * U - 2} height={24} fill="#d9dcda" /><path d={`M${x1 * U + 1} 98H${x2 * U - 1}`} stroke="#c3c8c5" strokeWidth={1.4} />
      {b.rails.length > 0 && [-45, 265].map((y) => <path key={y} d={`M${x1 * U + 1} ${y}H${x2 * U - 1}`} stroke="#cdd2cf" strokeWidth={1.4} />)}
      {b.rails.map((r) => {
        const y = (r.y + (r.sign === '+' ? -1 : 1)) * U
        const color = r.sign === '+' ? '#d64545' : '#3a69c4'
        return (
          <g key={r.y}>
            <path d={`M-8 ${y}H${right - 12}`} stroke={color} strokeWidth={1.6} />
            {[-20, right + 14].map((x) => <Txt key={x} x={x} y={r.y * U + 5} size={16} fill={color} bold>{r.sign === '+' ? '+' : '−'}</Txt>)}
          </g>
        )
      })}
      <path d={holes} fill="#4b5250" /><path d={shades} fill="none" stroke="#262b29" strokeWidth={1.2} />
      {b.rows.map((r) => [-19, right + 19].map((x) => <Txt key={`${r.letter}${x}`} x={x} y={r.y * U + 3.4} size={10} fill="#7f8986">{r.letter}</Txt>))}
      {numbers.map((n) => [-14, 240].map((y) => <Txt key={`${n}/${y}`} x={(n - 1) * 20} y={y} size={9} fill="#7f8986">{n}</Txt>))}
    </>
  )
}
