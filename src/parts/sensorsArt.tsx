import { U } from '../core/geometry.ts'
import type { Footprint } from '../core/types.ts'
import type { ArtProps, Drawings } from './art.tsx'
import { BLUE, Box, Breakout, GOLD, METAL, METAL_EDGE, MountingHole, PURPLE, SmallChip, SolderPin } from './draw.tsx'

/** Middle of the board and its upper edge: the pieces are placed from there. */
const placeOf = ({ body: b }: Footprint) => ({ x: ((b.x1 + b.x2) / 2) * U, top: b.y1 * U })

function Bmp280(p: ArtProps) {
  const { x, top } = placeOf(p.footprint)
  return (
    <Breakout {...p} look={PURPLE}>
      <Box x={x - 11} y={top + 24} w={22} h={22} r={2} fill={METAL} edge={METAL_EDGE} /><circle cx={x + 5} cy={top + 30} r={1.8} fill="#5b6266" />
      <Box x={x - 26} y={top + 28} w={6} h={11} fill="#c9a06a" /><Box x={x + 20} y={top + 28} w={6} h={11} fill="#33383c" />
    </Breakout>
  )
}

function Ads1015(p: ArtProps) {
  const b = p.footprint.body
  const { x, top } = placeOf(p.footprint)
  return (
    <Breakout {...p} look={BLUE}>
      <MountingHole x={b.x1 * U + 16} y={top + 18} r={9} /><MountingHole x={b.x2 * U - 16} y={top + 18} r={9} />
      <SmallChip x={x - 14} y={top + 34} w={28} h={28} legs={5} />
      <Box x={x - 50} y={top + 42} w={8} h={14} fill="#c9a06a" /><Box x={x + 42} y={top + 42} w={8} h={14} fill="#33383c" />
    </Breakout>
  )
}

function Bh1750(p: ArtProps) {
  const { x, top } = placeOf(p.footprint)
  return (
    <Breakout {...p} look={BLUE}>
      <Box x={x - 14} y={top + 24} w={28} h={20} r={2} fill="#d8b56a" edge="#8d6f2a" /><Box x={x - 7} y={top + 28} w={14} h={12} fill="#2b2f32" />
    </Breakout>
  )
}

/** Soil probe and its amplifier board, joined by two wires. */
function SoilSensor(p: ArtProps) {
  const low: Footprint = { ...p.footprint, body: { ...p.footprint.body, y1: -19 } }
  const { x } = placeOf(low)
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

export const SENSORS_ART: Drawings = {
  bmp280: (p) => <Bmp280 {...p} />, bmp280_6: (p) => <Bmp280 {...p} />, ads1015: (p) => <Ads1015 {...p} />,
  yl69: (p) => <SoilSensor {...p} />, bh1750: (p) => <Bh1750 {...p} />,
}
