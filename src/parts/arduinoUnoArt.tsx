import { U } from '../core/geometry.ts'
import type { Leg } from '../core/types.ts'
import type { ArtProps, Drawings } from './art.tsx'
import { Box, GOLD, METAL, Shine, SmallChip, Txt } from './draw.tsx'

function ArduinoUno({ footprint, names }: ArtProps) {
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

export const ARDUINO_UNO_ART: Drawings = { uno: (p) => <ArduinoUno {...p} /> }
