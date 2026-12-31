import type { Footprint, SymbolDef } from '../core/types.ts'

/** I2C address of a board, from where its address pin goes. Left free, the pin is held low by the board. */
export interface I2cAddress {
  readonly pin?: string
  readonly low: number
  readonly high?: number
  readonly sda?: number
  readonly scl?: number
}

export interface GpioModel {
  readonly volts: number
  /** Resistance of an output, from the voltage it loses under load. */
  readonly out: number
  readonly pull: number
  readonly pulldown: boolean
  /** Pull-up resistors soldered on the board, by pin. */
  readonly fixed: Readonly<Record<string, number>>
  /** Current to stay below, in amperes. */
  readonly max: number
  /** Current that a pin may take from a voltage above its supply, when the maker gives one: a large resistor is then enough. */
  readonly inject?: number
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
