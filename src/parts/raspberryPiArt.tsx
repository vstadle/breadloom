import { U } from '../core/geometry.ts'
import type { ArtProps, Drawings } from './art.tsx'
import { Box, Chip, GOLD, MM, MountingHole, Socket, Txt } from './draw.tsx'

const PIN_TINT = (name: string): string => (name === 'GND' ? '#b7cfc2' : /^(3V3|5V)$/.test(name) ? '#ffc9a8' : '#ffffff')

function RaspberryPi({ footprint, names, title }: ArtProps) {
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

export const RASPBERRY_PI_ART: Drawings = { rpi: (p) => <RaspberryPi {...p} /> }
