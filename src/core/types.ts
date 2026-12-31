/** Grid unit = 1.27 mm (50 mil), the KiCad schematic grid. Pins sit every 2 units. The Y axis points down. */
export type Id = string

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Rect {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

/** 0 = right, 1 = down, 2 = left, 3 = up. */
export type Dir = 0 | 1 | 2 | 3
export type Rot = 0 | 90 | 180 | 270

export type PropValue = string | number | boolean

export interface Component {
  readonly id: Id
  readonly kind: string
  readonly ref: string
  readonly value: string
  readonly pos: Point
  readonly rot: Rot
  readonly mirror: boolean
  /** Layer the part belongs to, if any. */
  readonly layer?: Id
  readonly props: Readonly<Record<string, PropValue>>
}

export interface Wire {
  readonly id: Id
  /** Orthogonal polyline, at least two points. */
  readonly points: readonly Point[]
  /** True while the router owns the shape. Becomes false once the user has shaped the wire by hand. */
  readonly auto: boolean
  /** Layer chosen for the wire, '' for none. Left out, the wire follows the parts it joins (see layers/seen.ts). */
  readonly layer?: string
  /** Group of wires it belongs to. The layer of the group then counts, not its own. */
  readonly group?: Id
}

export interface NetLabel {
  readonly id: Id
  readonly name: string
  readonly pos: Point
  /** Side on which the text extends. */
  readonly dir: Dir
}

export type PinType = 'passive' | 'input' | 'output' | 'bidi' | 'power_in' | 'power_out' | 'ground' | 'nc'

export interface ModulePin {
  /** Tells apart pins of the same name. Without it, the number or the name is used. */
  readonly id?: string
  readonly name: string
  readonly number?: string
  readonly side: 'left' | 'right' | 'top' | 'bottom'
  readonly type: PinType
  readonly role?: 'sda' | 'scl'
  /** Highest voltage the pin accepts, when the part has a hard limit. */
  readonly maxVolts?: number
}

/** Drawing of a real part taken from a library, with the place of its pins (1 unit = 1.27 mm). */
export interface RealPart {
  readonly legs: readonly { readonly pin: string; readonly x: number; readonly y: number; readonly socket?: boolean }[]
  readonly body: Rect
  readonly plugs: boolean
  /** File of the library, or the image itself ("data:image/…") for an imported part. */
  readonly art: { readonly src: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly credit: { readonly author: string; readonly source: string; readonly url?: string; readonly license: string }
}

export interface ModuleDef {
  readonly id: Id
  readonly name: string
  readonly pins: readonly ModulePin[]
  /** Pins joined inside the part. */
  readonly ties?: readonly (readonly string[])[]
  readonly real?: RealPart
}

export interface Leg {
  /** Pin of the symbol. Empty for a leg that is connected to nothing. */
  readonly pin: string
  readonly x: number
  readonly y: number
  /** Reached by a wire only: a side connector, a header that faces up. */
  readonly socket?: boolean
}

/** The real part: where its legs are (1 unit = 1.27 mm) and the room its body takes. */
export interface Footprint {
  readonly legs: readonly Leg[]
  readonly body: Rect
  /** False for boards and batteries, which are wired from a distance and never pushed into a breadboard. */
  readonly plugs: boolean
}

/** Place of a component in the wiring view. The component itself (kind, value, reference) is shared by both views. */
export interface WiringPart {
  readonly pos: Point
  readonly rot: Rot
  /** Drawn over the wires, or under them. Chosen by the user; see isFront for the usual case. */
  readonly front?: boolean
}

export interface Breadboard {
  readonly id: Id
  readonly kind: 'bb400' | 'bb170'
  readonly pos: Point
  readonly rot: Rot
  /** Layer chosen for it, '' for none. Left out, it is shown as long as a part plugged into it is. */
  readonly layer?: string
}

/** Wire of the wiring view. It only connects at its two ends, whatever it passes over. */
export interface Jumper extends Wire {
  readonly color: string
}

export interface Wiring {
  readonly parts: Readonly<Record<Id, WiringPart>>
  readonly boards: Readonly<Record<Id, Breadboard>>
  readonly wires: Readonly<Record<Id, Jumper>>
}

/** Group of parts shown or hidden together (see layers/layers.ts). */
export interface Layer {
  readonly id: Id
  readonly name: string
}

/** Wires of one view that are selected, moved and put in a layer together (see layers/groups.ts). */
export interface WireGroup {
  readonly id: Id
  readonly name: string
  /** Same meaning as for a wire. */
  readonly layer?: string
}

export interface SchematicDoc {
  readonly version: 1
  readonly id: Id
  readonly name: string
  readonly components: Readonly<Record<Id, Component>>
  readonly wires: Readonly<Record<Id, Wire>>
  readonly labels: Readonly<Record<Id, NetLabel>>
  readonly noConnects: Readonly<Record<Id, Point>>
  readonly customModules: readonly ModuleDef[]
  readonly ignoredIssues: readonly string[]
  readonly layers: readonly Layer[]
  readonly groups: readonly WireGroup[]
  /** Same circuit, drawn with real parts. Kept in step with the schematic (see wiring/sync.ts). */
  readonly wiring: Wiring
}

/** Drawing primitives, kept as data so the screen, the SVG export and the KiCad export share one source. */
export type Shape =
  | { readonly t: 'line'; readonly pts: readonly (readonly [number, number])[]; readonly closed?: boolean; readonly fill?: 'ink' | 'body' | 'value' }
  | { readonly t: 'rect'; readonly r: Rect; readonly fill?: 'body' }
  | { readonly t: 'circle'; readonly c: readonly [number, number]; readonly r: number; readonly fill?: 'ink' | 'body' }

export interface PinDef {
  readonly id: string
  readonly name: string
  readonly number: string
  readonly pos: Point
  /** Outward direction: where a wire leaves the pin. */
  readonly dir: Dir
  /** Length of the stub between the pin tip and the body. */
  readonly len: number
  readonly type: PinType
  readonly role?: 'sda' | 'scl'
  readonly maxVolts?: number
}

export type ValueField =
  | { readonly type: 'quantity'; readonly unit: string }
  | { readonly type: 'choice'; readonly options: readonly { readonly value: string; readonly label: string }[] }
  | { readonly type: 'text' }
  | { readonly type: 'none' }

export interface SymbolDef {
  readonly kind: string
  readonly name: string
  readonly refPrefix: string
  readonly pins: readonly PinDef[]
  readonly shapes: readonly Shape[]
  /** Body, without the pins. Used for hit testing and as an obstacle for the wires. */
  readonly body: Rect
  readonly value: ValueField
  /** 'inside' for modules, 'outside' for parts whose pins need a letter next to them. */
  readonly pinNames: 'inside' | 'outside' | 'none'
  /** Power symbols name their net and have no visible reference. 'value' means the net takes the value's name. */
  readonly netName?: 'GND' | 'value'
  /** Pins joined inside the part, beyond the supply pins of the same name, which always are. */
  readonly ties?: readonly (readonly string[])[]
}
