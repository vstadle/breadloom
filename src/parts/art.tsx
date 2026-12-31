import type { ReactNode } from 'react'
import type { Footprint } from '../core/types.ts'
import { ARDUINO_UNO_ART } from './arduinoUnoArt.tsx'
import { BREAKOUTS_ART } from './breakoutsArt.tsx'
import { ESP32_ART } from './esp32Art.tsx'
import { PICO_ART } from './picoArt.tsx'
import { RASPBERRY_PI_ART } from './raspberryPiArt.tsx'
import { SENSORS_ART } from './sensorsArt.tsx'

export interface ArtProps {
  readonly footprint: Footprint
  /** Name printed beside each pin, by pin id. */
  readonly names: ReadonlyMap<string, string>
  readonly title: string
}
/** Drawing of each board, by kind, its origin at the one of the footprint. Made of the pieces of draw.tsx. */
export type Drawings = Readonly<Record<string, (p: ArtProps) => ReactNode>>

export const PART_ART: Drawings = { ...RASPBERRY_PI_ART, ...ARDUINO_UNO_ART, ...SENSORS_ART, ...ESP32_ART, ...PICO_ART, ...BREAKOUTS_ART }
