import { createContext, useContext, useState, type ReactNode } from 'react'
import { defOf } from '../catalog/index.ts'
import { parseQuantity } from '../core/units.ts'
import type { Breadboard, RealPart, SchematicDoc } from '../core/types.ts'
import { libraryFile } from '../library/library.ts'
import { U } from '../store/editor.ts'
import { BOARDS } from './boards.ts'
import { capacitorCode, resistorBands } from './codes.ts'
import { footprintOf, isElectrolytic, realPart, type Footprint, type Leg } from './footprints.ts'

/**
 * Drawings of the real parts, made for this project. Colors are written in the shapes rather than in the style sheet,
 * so that an exported drawing stands on its own.
 */

const FONT = "'Barlow Semi Condensed', Barlow, sans-serif"
const METAL = '#c9ced1'
const METAL_EDGE = '#8b9499'
const CHIP = '#33383c'
const GOLD = '#e8c14b'

const Box = ({ x, y, w, h, fill, edge, r = 1.5, width = 1 }: { x: number; y: number; w: number; h: number; fill: string; edge?: string; r?: number; width?: number }) =>
  <rect x={x} y={y} width={w} height={h} rx={r} fill={fill} stroke={edge ?? 'none'} strokeWidth={width} />
const Txt = ({ x, y, size = 9, fill = '#fff', anchor = 'middle', turn = 0, bold = false, children }: {
  x: number; y: number; size?: number; fill?: string; anchor?: 'start' | 'middle' | 'end'; turn?: number; bold?: boolean; children: ReactNode
}) => (
  <text x={x} y={y} fontSize={size} fill={fill} textAnchor={anchor} fontFamily={FONT} fontWeight={bold ? 600 : 500} transform={turn ? `rotate(${turn} ${x} ${y})` : undefined}>{children}</text>
)
/** Metal lead from a leg to the body. */
const Lead = ({ points }: { points: readonly (readonly [number, number])[] }) => {
  const d = `M${points.map(([x, y]) => `${x} ${y}`).join('L')}`
  return <><path d={d} fill="none" stroke="#7d868b" strokeWidth={3.6} strokeLinejoin="round" strokeLinecap="round" /><path d={d} fill="none" stroke="#c6ccd0" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" /></>
}
const MountingHole = ({ x, y, r = 11 }: { x: number; y: number; r?: number }) => <><circle cx={x} cy={y} r={r} fill={GOLD} /><circle cx={x} cy={y} r={r * 0.55} fill="#fdfdfd" stroke="#b08d1e" strokeWidth={0.8} /></>
const SolderPin = ({ x, y }: { x: number; y: number }) => <><circle cx={x} cy={y} r={5.4} fill={GOLD} stroke="#a98a26" strokeWidth={0.8} /><rect x={x - 2.2} y={y - 2.2} width={4.4} height={4.4} fill="#f8eec4" stroke="#a98a26" strokeWidth={0.6} /></>
/** Diagonal light on a flat metal surface. */
const Shine = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => <path d={`M${x} ${y + h * 0.75}L${x + w} ${y + h * 0.2}V${y + h * 0.5}L${x} ${y + h}Z`} fill="#fff" opacity={0.28} />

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
  const [fill, edge] = LED_TINT[value] ?? LED_TINT.rouge!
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

// ------------------------------------------------------------------------------------------------ breakout boards

interface Look {
  readonly fill: string
  readonly edge: string
}
const PURPLE: Look = { fill: '#5b3d99', edge: '#38236a' }
const BLUE: Look = { fill: '#1f63b5', edge: '#123f77' }

/** Circuit board with its row of pins at the bottom and the names printed above them. */
function Breakout({ footprint, names, look, title, titleY, children }: { titleY?: number; footprint: Footprint; names: ReadonlyMap<string, string>; look: Look; title: string; children?: ReactNode }) {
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
const SmallChip = ({ x, y, w, h, legs = 0 }: { x: number; y: number; w: number; h: number; legs?: number }) => (
  <>
    {Array.from({ length: legs }, (_, i) => y + ((i + 0.5) * h) / legs).map((cy) => <rect key={cy} x={x - 3.5} y={cy - 1.2} width={w + 7} height={2.4} fill={METAL} />)}
    <Box x={x} y={y} w={w} h={h} r={1.5} fill={CHIP} edge="#17191b" /><circle cx={x + 4.5} cy={y + 4.5} r={1.5} fill="#8b9499" />
  </>
)

/** Soil probe and its amplifier board, joined by two wires. */
function SoilSensor(p: { footprint: Footprint; names: ReadonlyMap<string, string>; title: string }) {
  const low: Footprint = { ...p.footprint, body: { ...p.footprint.body, y1: -19 } }
  const x = ((low.body.x1 + low.body.x2) / 2) * U
  return (
    <>
      <path d={`M${x - 6} -190V-216M${x + 6} -190V-216`} stroke="#23262a" strokeWidth={3.4} />
      <path d={`M${x - 44} -214H${x + 44}V-280L${x + 40} -506L${x + 30} -520L${x + 20} -506L${x + 16} -290H${x - 16}L${x - 20} -506L${x - 30} -520L${x - 40} -506L${x - 44} -280Z`} fill="#2b3135" stroke="#111416" strokeWidth={1.2} strokeLinejoin="round" />
      {[-30, 30].map((dx) => <path key={dx} d={`M${x + dx} -300V-500`} stroke="#d5d9db" strokeWidth={9} strokeLinecap="round" />)}
      <Box x={x - 14} y={-226} w={28} h={16} fill="#16191b" /><SolderPin x={x - 6} y={-218} /><SolderPin x={x + 6} y={-218} />
      <Breakout {...p} footprint={low} look={BLUE} titleY={-166}>
        <SmallChip x={x - 12} y={-92} w={24} h={30} legs={4} />
        <Box x={x - 16} y={-148} w={32} h={32} r={2} fill="#3f82e8" edge="#17418a" /><circle cx={x} cy={-132} r={9} fill={GOLD} stroke="#8d6f13" /><path d={`M${x - 6} -132H${x + 6}`} stroke="#8d6f13" strokeWidth={2} />
        <Box x={x - 14} y={-198} w={28} h={14} fill="#16191b" />
        <circle cx={x - 30} cy={-104} r={4} fill="#ee4b4b" /><circle cx={x + 30} cy={-104} r={4} fill="#42bd68" />
      </Breakout>
    </>
  )
}

function Module({ kind, footprint, names, title }: { kind: string; footprint: Footprint; names: ReadonlyMap<string, string>; title: string }) {
  const b = footprint.body
  const x = ((b.x1 + b.x2) / 2) * U, top = b.y1 * U
  const p = { footprint, names, title }
  switch (kind) {
    case 'bmp280':
    case 'bmp280_6': return (
      <Breakout {...p} look={PURPLE}>
        <Box x={x - 11} y={top + 24} w={22} h={22} r={2} fill={METAL} edge={METAL_EDGE} /><circle cx={x + 5} cy={top + 30} r={1.8} fill="#5b6266" />
        <Box x={x - 26} y={top + 28} w={6} h={11} fill="#c9a06a" /><Box x={x + 20} y={top + 28} w={6} h={11} fill="#33383c" />
      </Breakout>
    )
    case 'ads1015': return (
      <Breakout {...p} look={BLUE}>
        <MountingHole x={b.x1 * U + 16} y={top + 18} r={9} /><MountingHole x={b.x2 * U - 16} y={top + 18} r={9} />
        <SmallChip x={x - 14} y={top + 34} w={28} h={28} legs={5} />
        <Box x={x - 50} y={top + 42} w={8} h={14} fill="#c9a06a" /><Box x={x + 42} y={top + 42} w={8} h={14} fill="#33383c" />
      </Breakout>
    )
    case 'bh1750': return (
      <Breakout {...p} look={BLUE}>
        <Box x={x - 14} y={top + 24} w={28} h={20} r={2} fill="#d8b56a" edge="#8d6f2a" /><Box x={x - 7} y={top + 28} w={14} h={12} fill="#2b2f32" />
      </Breakout>
    )
    case 'yl69': return <SoilSensor {...p} />
  }
  const tall = footprint.legs.length > 20
  return <Breakout {...p} look={{ fill: '#22685a', edge: '#103f36' }}>{tall ? null : <SmallChip x={x - 13} y={top + 23} w={26} h={20} legs={4} />}</Breakout>
}

// ------------------------------------------------------------------------------------------------ controller boards

const MM = U / 1.27
/** Metal shell of a socket. */
const Socket = ({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) => (
  <><Box x={x * MM} y={y * MM} w={w * MM} h={h * MM} r={2} fill="#dde1e3" edge="#5d666b" width={1.2} /><Shine x={x * MM} y={y * MM} w={w * MM} h={h * MM} />{children}</>
)
const Chip = ({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) => (
  <><Box x={x * MM} y={y * MM} w={w * MM} h={h * MM} r={2} fill="#4b5054" edge="#25292c" width={1.2} />{children}</>
)

const PIN_TINT = (name: string): string => (name === 'GND' ? '#b7cfc2' : /^(3V3|5V)$/.test(name) ? '#ffc9a8' : '#ffffff')

function RaspberryPi({ footprint, names, title }: { footprint: Footprint; names: ReadonlyMap<string, string>; title: string }) {
  const usb = (x: number, tongue: string) => (
    <Socket key={x} x={x - 6.6} y={70.5} w={13.2} h={17.5}>
      <path d={`M${(x - 4.6) * MM} ${81 * MM}l${1.6 * MM} ${5 * MM}M${(x + 4.6) * MM} ${81 * MM}l${-1.6 * MM} ${5 * MM}`} stroke="#6b757a" strokeWidth={4.5} strokeLinecap="round" />
      <Box x={(x - 4) * MM} y={73 * MM} w={8 * MM} h={2.4 * MM} fill={tongue} />
    </Socket>
  )
  const flat = (y: number) => <g key={y}><Box x={3 * MM} y={y * MM} w={17 * MM} h={2.6 * MM} fill="#3a4045" edge="#1d2124" /><Box x={4.4 * MM} y={(y + 1.9) * MM} w={14.2 * MM} h={1.4 * MM} fill="#e9ecec" /></g>
  return (
    <>
      <g transform={`translate(${(4.77 - 56) * MM} ${-8.37 * MM})`}>
        <Box x={0} y={0} w={56 * MM} h={85 * MM} r={3 * MM} fill="#2f8a5b" edge="#1c5a3a" width={1.6} />
        {[[3.5, 3.5], [52.5, 3.5], [3.5, 61.5], [52.5, 61.5]].map(([x, y]) => <MountingHole key={`${x}/${y}`} x={x! * MM} y={y! * MM} r={2.9 * MM} />)}
        {/* USB-C power, then two micro HDMI */}
        <Socket x={-1.4} y={6.7} w={7.4} h={9} /><Box x={-0.6 * MM} y={8.2 * MM} w={2.2 * MM} h={6 * MM} r={8} fill="#6b757a" />
        {[25.8, 39.2].map((y) => <Socket key={y} x={-1.4} y={y - 3.4} w={7.6} h={6.8}><path d={`M${0.4 * MM} ${(y - 2) * MM}h${3 * MM}v${4 * MM}h${-3 * MM}`} fill="none" stroke="#6b757a" strokeWidth={3.4} /></Socket>)}
        <Socket x={11} y={4.5} w={13} h={11}><Txt x={17.5 * MM} y={10.6 * MM} size={11} fill="#5d666b">Wi-Fi</Txt></Socket>
        <Box x={10.5 * MM} y={20 * MM} w={17.5 * MM} h={17.5 * MM} r={3} fill="#e4e7e8" edge="#6b757a" width={1.2} />
        <Box x={12.4 * MM} y={21.9 * MM} w={13.7 * MM} h={13.7 * MM} r={2} fill="#f3f5f5" edge="#aab3b7" /><circle cx={24.6 * MM} cy={23.4 * MM} r={2.6} fill="#4b5054" />
        <Chip x={11.5} y={40.5} w={13} h={9.5}><Txt x={18 * MM} y={46 * MM} size={11} fill="#c9ced1">RAM</Txt></Chip>
        {flat(51.6)}{flat(56.4)}
        <Chip x={26} y={58} w={9.5} h={9.5}><Txt x={30.75 * MM} y={63.5 * MM} size={11} fill="#c9ced1">RP1</Txt></Chip>
        <Socket x={2.2} y={66.5} w={16.1} h={21.3}><Box x={5 * MM} y={83 * MM} w={10.4 * MM} h={3 * MM} fill="#6b757a" /></Socket>
        {usb(28.6, '#3b82e6')}{usb(46.8, '#33383c')}
        <Txt x={9 * MM} y={19.2 * MM} size={8} fill="#cfe6d9" turn={-90}>POWER</Txt>
      </g>
      <Txt x={-268} y={80} size={15} fill="#e6f4ec" bold>{title}</Txt>
      {/* Pin names, in the same two columns as the pins. */}
      <rect x={-143} y={-11} width={130} height={402} rx={4} fill="#1f6a45" />
      <path d="M-78 -7V387" stroke="#3f9168" strokeWidth={1} />
      {footprint.legs.map((l) => {
        const name = names.get(l.pin)!
        const odd = l.x === 0
        return (
          <g key={l.pin}>
            <Txt x={odd ? -82 : -74} y={l.y * U + 3.4} size={name.length > 9 ? 9.5 : 10} fill={PIN_TINT(name)} anchor={odd ? 'end' : 'start'}>{name}</Txt>
          </g>
        )
      })}
      <Box x={-12} y={-12} w={44} h={404} r={4} fill="#2b3033" edge="#121416" />
      {footprint.legs.map((l) => (
        <g key={l.pin}><circle cx={l.x * U} cy={l.y * U} r={8.4} fill="#3d4347" /><rect x={l.x * U - 3.2} y={l.y * U - 3.2} width={6.4} height={6.4} fill={l.pin === '1' ? '#fff3c2' : GOLD} stroke="#8d6f13" strokeWidth={0.8} /></g>
      ))}
    </>
  )
}

function ArduinoUno({ footprint, names }: { footprint: Footprint; names: ReadonlyMap<string, string> }) {
  const left = footprint.legs.filter((l) => l.x < 0), right = footprint.legs.filter((l) => l.x > 0)
  const strip = (x: number, from: number, to: number) => <Box key={`${x}/${from}`} x={x * U - 10} y={from * U - 10} w={20} h={(to - from) * U + 20} r={1.5} fill="#2b3033" edge="#121416" />
  const x0 = -200, y0 = -260
  const pin = (l: Leg) => <rect key={l.pin} x={l.x * U - 3.4} y={l.y * U - 3.4} width={6.8} height={6.8} fill="#0d0f10" stroke="#5c656a" strokeWidth={0.8} />
  return (
    <>
      <path d={`M${x0 + 6} ${y0}H${x0 + 400}L${x0 + 420} ${y0 + 20}V${y0 + 500}L${x0 + 400} ${y0 + 520}V${y0 + 540}H${x0 + 20}L${x0} ${y0 + 520}V${y0 + 6}Q${x0} ${y0} ${x0 + 6} ${y0}Z`} fill="#0f7f8c" stroke="#07505a" strokeWidth={1.6} />
      {[[x0 + 20, y0 + 110], [x0 + 360, y0 + 104], [x0 + 70, y0 + 522], [x0 + 350, y0 + 522]].map(([x, y]) => <circle key={`${x}/${y}`} cx={x} cy={y} r={11} fill="#f7f9f9" stroke="#cfe3e6" strokeWidth={2.4} />)}
      {/* Power jack and USB socket stick out of the board. */}
      <Box x={x0 + 25} y={y0 - 15} w={70} h={110} r={3} fill="#24282b" edge="#0c0d0e" /><Box x={x0 + 33} y={y0 - 15} w={54} h={18} r={2} fill="#3a4045" />
      <Box x={x0 + 255} y={y0 - 50} w={96} h={126} r={3} fill="#dde1e3" edge="#5d666b" width={1.4} /><Shine x={x0 + 255} y={y0 - 50} w={96} h={126} />
      <Box x={x0 + 374} y={y0 + 20} w={34} h={34} r={2} fill="#e3e6e7" edge="#7b868c" /><circle cx={x0 + 391} cy={y0 + 37} r={9.5} fill="#c93636" stroke="#7a1616" />
      <Txt x={x0 + 364} y={y0 + 37} size={9.5} turn={-90}>RESET</Txt>
      {[[x0 + 45, y0 + 132], [x0 + 45, y0 + 182]].map(([x, y]) => <g key={y}><circle cx={x! + 5} cy={y!} r={23} fill="#d9dee0" stroke="#7b868c" strokeWidth={1.4} /><path d={`M${x! - 14} ${y! + 13}A23 23 0 0 0 ${x! + 24} ${y! + 13}Z`} fill="#24282b" /></g>)}
      <SmallChip x={x0 + 226} y={y0 + 128} w={36} h={36} legs={6} />
      <Box x={x0 + 280} y={y0 + 140} w={20} h={38} r={8} fill="#dde1e3" edge="#7b868c" />
      {/* Microcontroller, in its long socket */}
      <Box x={x0 + 88} y={y0 + 226} w={66} h={282} r={3} fill="#24282b" edge="#0c0d0e" />
      {Array.from({ length: 14 }, (_, i) => y0 + 236 + i * 20).map((y) => <g key={y}><rect x={x0 + 84} y={y} width={6} height={6} fill={METAL} /><rect x={x0 + 152} y={y} width={6} height={6} fill={METAL} /></g>)}
      <circle cx={x0 + 121} cy={y0 + 236} r={6} fill="#3a4045" /><Txt x={x0 + 125} y={y0 + 370} size={13} fill="#c9ced1" turn={-90}>ATMEGA328P</Txt>
      <Txt x={x0 + 236} y={y0 + 330} size={30} bold turn={-90}>ARDUINO</Txt><Txt x={x0 + 272} y={y0 + 330} size={26} bold turn={-90}>UNO</Txt>
      {/* Programming header */}
      {[0, 20, 40].flatMap((x) => [0, 20].map((y) => <g key={`${x}/${y}`}><Box x={x0 + 185 + x} y={y0 + 488 + y} w={18} h={18} fill="#2b3033" /><rect x={x0 + 191 + x} y={y0 + 494 + y} width={6} height={6} fill={GOLD} /></g>))}
      <Txt x={x0 + 214} y={y0 + 482} size={9}>ICSP</Txt>
      {strip(-18, -4, 10)}{strip(-18, 14, 24)}{strip(20, -11, 7)}{strip(20, 10, 24)}
      {left.map((l) => <g key={l.pin}>{pin(l)}<Txt x={l.x * U + 14} y={l.y * U + 3.4} size={10} anchor="start">{names.get(l.pin)}</Txt></g>)}
      {right.map((l) => <g key={l.pin}>{pin(l)}<Txt x={l.x * U - 14} y={l.y * U + 3.4} size={10} anchor="end">{names.get(l.pin)!.replace(/^D/, '')}</Txt></g>)}
      <Txt x={x0 + 366} y={y0 + 330} size={9.5} turn={-90}>DIGITAL</Txt><Txt x={x0 + 66} y={y0 + 330} size={9.5} turn={-90}>POWER</Txt><Txt x={x0 + 58} y={y0 + 452} size={9.5} turn={-90}>ANALOG IN</Txt>
    </>
  )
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
  if (kind === 'rpi') return <RaspberryPi footprint={footprint} names={names} title={title} />
  if (kind === 'uno') return <ArduinoUno footprint={footprint} names={names} />
  const generic = <Module kind={kind} footprint={footprint} names={names} title={title} />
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
