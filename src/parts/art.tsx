import type { ReactNode } from 'react'
import type { Footprint } from '../wiring/footprints.ts'
import { BREAKOUTS_ART } from './breakoutsArt.tsx'
import { ESP32_ART } from './esp32Art.tsx'
import { PICO_ART } from './picoArt.tsx'

export interface ArtProps {
  readonly footprint: Footprint
  /** Name printed beside each pin, by pin id. */
  readonly names: ReadonlyMap<string, string>
  readonly title: string
}
/** Drawing of each board, by kind, its origin at the one of the footprint. Made of the pieces of wiring/draw.tsx. */
export type Drawings = Readonly<Record<string, (p: ArtProps) => ReactNode>>

export const PART_ART: Drawings = { ...ESP32_ART, ...PICO_ART, ...BREAKOUTS_ART }
