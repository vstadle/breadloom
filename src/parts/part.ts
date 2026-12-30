import type { SymbolDef } from '../core/types.ts'
import type { GpioModel } from '../simulation/models.ts'
import type { Footprint } from '../wiring/footprints.ts'

/** I2C address of a board, from where its address pin goes. Left free, the pin is held low by the board. */
export interface I2cAddress {
  readonly pin?: string
  readonly low: number
  readonly high?: number
  readonly sda?: number
  readonly scl?: number
}

/** A board of this project, all in one place. Its drawing is in art.tsx: only what is shown needs React. */
export interface BuiltPart {
  readonly symbol: SymbolDef
  /** Tile of the palette. */
  readonly tile: { readonly label: string; readonly value: string; readonly keywords: string; readonly hidden?: boolean }
  /** Legs and outline of the real board, from its drawing with dimensions. */
  readonly footprint: Footprint
  readonly address?: I2cAddress
  /** For a board whose GPIO can be simulated. */
  readonly gpio?: GpioModel
}

/** The same part sold with other pins: the inspector lets the user switch, and the wires stay. */
export interface Model {
  readonly kind: string
  readonly label: string
}
