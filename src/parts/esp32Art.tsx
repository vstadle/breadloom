import type { ReactNode } from 'react'
import { U } from '../store/editor.ts'
import { Box, Chip, CHIP, GOLD, METAL, METAL_EDGE, MM, Shine, Socket, SolderPin, Txt } from '../wiring/draw.tsx'
import type { ArtProps, Drawings } from './art.tsx'
import { OUTLINE, printed, type Kind } from './esp32.ts'

/** Millimeters from here on, the USB socket on the left: x from the edge of the board on that side, y from the row of VIN or 5V. */
const Small = ({ x, y, w = 1.9, h = 1, fill = CHIP }: { x: number; y: number; w?: number; h?: number; fill?: string }) => (
  <><Box x={(x - w / 2) * MM} y={(y - h / 2) * MM} w={w * MM} h={h * MM} r={1} fill={METAL} /><rect x={(x - w / 2 + 0.45) * MM} y={(y - h / 2) * MM} width={(w - 0.9) * MM} height={h * MM} fill={fill} /></>
)
/** Push button, with its name printed towards the middle of the board. */
const Push = ({ x, y, name, below }: { x: number; y: number; name: string; below: boolean }) => (
  <>
    <Box x={(x - 2.5) * MM} y={(y - 1.6) * MM} w={5 * MM} h={3.2 * MM} r={1.5} fill="#d5d9db" edge={METAL_EDGE} />
    <Box x={(x - 1.3) * MM} y={(y - 1) * MM} w={2.6 * MM} h={2 * MM} r={5} fill="#3b4146" edge="#1d2124" />
    <Txt x={x * MM} y={(y + (below ? 1.6 : -1.6)) * MM + (below ? 9 : -3)} size={8.5} fill="#e6eaeb">{name}</Txt>
  </>
)
const Regulator = ({ x, y }: { x: number; y: number }) => (
  <>
    {[-2.3, 0, 2.3].map((dy) => <rect key={dy} x={(x - 3.4) * MM} y={(y + dy - 0.4) * MM} width={2 * MM} height={0.8 * MM} fill={METAL} />)}
    <rect x={(x + 1.4) * MM} y={(y - 1.6) * MM} width={2 * MM} height={3.2 * MM} fill={METAL} />
    <Chip x={x - 1.8} y={y - 3.3} w={3.6} h={6.6} />
  </>
)
/** Radio module: its antenna track, then the metal can over the chip. 25.5 x 18 mm, `x` is the side of the can. */
const Wroom = ({ x, title }: { x: number; title: string }) => {
  const y = (28 - 18) / 2 - 1.3 // from the row of pins
  const track = `M${(x + 19.2) * MM} ${(y + 1.2) * MM}h${5 * MM}v${2.6 * MM}h${-3.4 * MM}v${2.6 * MM}h${3.4 * MM}v${2.6 * MM}h${-3.4 * MM}v${2.6 * MM}h${3.4 * MM}v${2.4 * MM}h${-5 * MM}M${(x + 19.2) * MM} ${(y + 3.8) * MM}h${1.8 * MM}`
  return (
    <>
      <Box x={x * MM} y={y * MM} w={25.5 * MM} h={18 * MM} r={1.5} fill="#1b1f22" edge="#0c0e0f" />
      {Array.from({ length: 14 }, (_, i) => x + 1.4 + i * 1.27).flatMap((px) => [y - 0.1, y + 17.2].map((py) => <rect key={`${px}/${py}`} x={(px - 0.4) * MM} y={py * MM} width={0.8 * MM} height={0.9 * MM} fill={GOLD} />))}
      <path d={track} fill="none" stroke="#b9a56a" strokeWidth={4} strokeLinejoin="miter" />
      <Box x={(x + 1) * MM} y={(y + 1.1) * MM} w={17.2 * MM} h={15.8 * MM} r={3} fill="#d3d8da" edge={METAL_EDGE} width={1.2} />
      <Shine x={(x + 1) * MM} y={(y + 1.1) * MM} w={17.2 * MM} h={15.8 * MM} />
      <Txt x={(x + 9.6) * MM} y={(y + 8.6) * MM} size={Math.min(17, 230 / Math.max(title.length, 1))} fill="#2b3033" bold>{title}</Txt>
      <Txt x={(x + 9.6) * MM} y={(y + 11.2) * MM} size={9.5} fill="#5d666b">Wi-Fi + Bluetooth</Txt>
      <circle cx={(x + 2.6) * MM} cy={(y + 15.2) * MM} r={2.4} fill="#7b868c" />
    </>
  )
}

/** What lies between the USB socket and the radio module, which is not the same on both boards. */
const PIECES: Readonly<Record<Kind, ReactNode>> = {
  esp32_30: (
    <>
      <Push x={2.9} y={4.4} name="EN" below /><Push x={2.9} y={21} name="BOOT" below={false} />
      <Regulator x={12.8} y={7.7} /><Chip x={9.8} y={16.2} w={4.9} h={4.9} />
      <Small x={12.8} y={12.9} w={4.6} h={2.1} /><Small x={17.4} y={18.6} w={2.8} h={1.6} />
      {[9, 10.7, 12.4, 14.1].map((y) => <Small key={y} x={21.5} y={y} />)}
      <Small x={21.5} y={16} fill="#ee4b4b" /><Small x={21.5} y={6.6} fill="#4d93f5" />
      <Txt x={21.5 * MM} y={17.6 * MM} size={7.5} fill="#e6eaeb">PWR</Txt>
    </>
  ),
  esp32_38: (
    <>
      <Push x={4} y={5.3} name="EN" below /><Push x={4} y={20.1} name="BOOT" below={false} />
      <Regulator x={19} y={12.7} /><Chip x={9.7} y={10.2} w={5.2} h={5.2} />
      <Small x={11.4} y={19.6} w={2.8} h={1.6} /><Small x={19.4} y={19.6} w={2.8} h={1.6} />
      {[17, 19.4, 21.8].map((x) => <Small key={x} x={x} y={6} />)}
      <Small x={12.6} y={6} fill="#ee4b4b" /><Txt x={12.6 * MM} y={4.8 * MM} size={7.5} fill="#e6eaeb">PWR</Txt>
    </>
  ),
}
/** Distance from the USB side of the board to the radio module. */
const WROOM_AT: Readonly<Record<Kind, number>> = { esp32_30: 25.15, esp32_38: 28.8 }

function DevKit({ kind, footprint, title }: ArtProps & { kind: Kind }) {
  const { usb, side } = OUTLINE[kind]
  const { legs, body: b } = footprint
  const top = legs[0]!, long = 2 * (legs.length / 2 - 1) * U
  // Without the antenna, which sticks out of the longer board.
  const width = kind === 'esp32_38' ? long + 2 * usb * MM : (b.x2 - b.x1) * U
  const height = (b.y2 - b.y1) * U
  return (
    <>
      <g transform={`translate(${b.x1 * U} ${top.y * U})`}>
        <Box x={0} y={-side * MM} w={width} h={height} r={kind === 'esp32_38' ? 5 : 12} fill="#24292c" edge="#0c0e0f" width={1.4} />
        {kind === 'esp32_30' && [2.2, 49.25].flatMap((x) => [0.9, 24.5].map((y) => <g key={`${x}/${y}`}><circle cx={x * MM} cy={y * MM} r={1.75 * MM} fill="#b9b7ab" /><circle cx={x * MM} cy={y * MM} r={1.2 * MM} fill="#fdfdfd" /></g>))}
        {PIECES[kind]}
        <Socket x={-1.6} y={8.95} w={6.2} h={7.5}><path d={`M${0.4 * MM} ${10.6 * MM}h${1.6 * MM}M${0.4 * MM} ${14.8 * MM}h${1.6 * MM}`} stroke="#5d666b" strokeWidth={4} /></Socket>
        <Wroom x={WROOM_AT[kind]} title={title} />
      </g>
      {legs.map((l) => (
        <g key={l.pin}>
          <SolderPin x={l.x * U} y={l.y * U} />
          <Txt x={l.x * U + 3.3} y={l.y * U + (l.y === top.y ? 8.5 : -8.5)} size={9.5} fill="#f2f5f5" turn={-90} anchor={l.y === top.y ? 'end' : 'start'}>{printed(kind, l.pin)}</Txt>
        </g>
      ))}
    </>
  )
}

export const ESP32_ART: Drawings = {
  esp32_30: (p) => <DevKit kind="esp32_30" {...p} />,
  esp32_38: (p) => <DevKit kind="esp32_38" {...p} />,
}
