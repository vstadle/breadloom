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

/** Tile of the palette. */
export interface Tile { readonly label: string; readonly value: string; readonly keywords: string; readonly hidden?: boolean }

/** A board of this project, all in one place. Its drawing is in art.tsx: only what is shown needs React. */
export interface BuiltPart {
  readonly symbol: SymbolDef
  readonly tile: Tile
  /** Legs and outline of the real board, from its drawing with dimensions. */
  readonly footprint: Footprint
  readonly address?: I2cAddress
  /** For a board whose GPIO can be simulated. */
  readonly gpio?: GpioModel
}

/** A resistor, a LED, a transistor… Its drawing is in wiring/art.tsx. */
export interface BasicPart {
  readonly symbol: SymbolDef
  readonly tile: Tile
  readonly footprint: Footprint
  /** Pins it can't work without: at least one of each group. Left out, it needs them all. */
  readonly needed?: readonly (readonly string[])[]
  /** Ends that lead a current on. The base or the gate of a transistor only commands, and a capacitor lets nothing through in steady state. */
  readonly leads: readonly string[]
  /** Whether a supply can go through it. False for a part that only draws a current from it. */
  readonly passes: boolean
  /** Opened and closed by hand. */
  readonly contact?: true
  /** For a transistor: the pin that commands it, and the one its voltage is measured from. */
  readonly command?: readonly [pin: string, from: string]
  readonly light?: Light
}

/** What a LED has at its ends: a pin for each color, and one that they share. */
export interface Light {
  readonly colors: readonly string[]
  readonly common: string
  /** Which of them are on the side of the +. */
  readonly anodes: readonly string[]
}

/** The same part sold with other pins: the inspector lets the user switch, and the wires stay. */
export interface Model {
  readonly kind: string
  readonly label: string
}
