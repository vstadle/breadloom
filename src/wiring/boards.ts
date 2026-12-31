import { key, rectToSheet, toSheet } from '../core/geometry.ts'
import type { Breadboard, Id, Point, Rect, Wiring } from '../core/types.ts'

export interface Hole {
  readonly x: number
  readonly y: number
  /** Holes of the same strip are joined under the board. */
  readonly strip: string
  readonly sign?: '+' | '-'
}

export interface BoardDef {
  readonly name: string
  readonly columns: number
  readonly rect: Rect
  readonly holes: readonly Hole[]
  /** Rows by their printed letter, from top to bottom. */
  readonly rows: readonly { readonly letter: string; readonly y: number }[]
  readonly rails: readonly { readonly y: number; readonly sign: '+' | '-' }[]
}

function boardDef(name: string, columns: number, withRails: boolean): BoardDef {
  const top = ['j', 'i', 'h', 'g', 'f'].map((letter, i) => ({ letter, y: 2 * i }))
  const bottom = ['e', 'd', 'c', 'b', 'a'].map((letter, i) => ({ letter, y: 14 + 2 * i }))
  const rails = withRails ? ([[-8, '+'], [-6, '-'], [28, '+'], [30, '-']] as const).map(([y, sign]) => ({ y, sign })) : []
  const holes: Hole[] = []
  for (let c = 0; c < columns; c++) {
    for (const r of top) holes.push({ x: 2 * c, y: r.y, strip: `t${c + 1}` })
    for (const r of bottom) holes.push({ x: 2 * c, y: r.y, strip: `b${c + 1}` })
  }
  // 25 holes per rail, in groups of five.
  rails.forEach((r, n) => {
    for (let c = 0; c < columns - 1; c++) if (c % 6 !== 5) holes.push({ x: 2 * c, y: r.y, strip: `rail${n}`, sign: r.sign })
  })
  const right = 2 * (columns - 1)
  return {
    name, columns, holes, rows: [...top, ...bottom], rails,
    rect: { x1: -3.3, y1: withRails ? -10.6 : -2.8, x2: right + 3.3, y2: withRails ? 32.6 : 24.8 },
  }
}

export const BOARDS: Readonly<Record<Breadboard['kind'], BoardDef>> = {
  bb400: boardDef('Breadboard (400 points)', 30, true),
  bb170: boardDef('Mini breadboard (170 points)', 17, false),
}

export const isBoardKind = (kind: string): kind is Breadboard['kind'] => kind in BOARDS

export interface PlacedHole {
  readonly pos: Point
  /** Unique across the sheet: "board/strip". */
  readonly strip: string
  readonly sign?: '+' | '-'
}

interface Placed {
  readonly at: ReadonlyMap<string, PlacedHole>
  readonly strips: ReadonlyMap<string, readonly PlacedHole[]>
}
const cache = new WeakMap<Breadboard, Placed>()

function placed(b: Breadboard): Placed {
  let p = cache.get(b)
  if (!p) {
    const at = new Map<string, PlacedHole>()
    const strips = new Map<string, PlacedHole[]>()
    for (const h of BOARDS[b.kind].holes) {
      const hole: PlacedHole = { pos: toSheet(h, { ...b, mirror: false }), strip: `${b.id}/${h.strip}`, ...(h.sign && { sign: h.sign }) }
      at.set(key(hole.pos), hole)
      strips.set(hole.strip, [...(strips.get(hole.strip) ?? []), hole])
    }
    cache.set(b, (p = { at, strips }))
  }
  return p
}

export const holesOf = (b: Breadboard): Iterable<PlacedHole> => placed(b).at.values()
export const boardRect = (b: Breadboard): Rect => rectToSheet(BOARDS[b.kind].rect, { ...b, mirror: false })

/** Hole at a point. The board drawn last lies on top. */
export function holeAt(wiring: Wiring, p: Point): PlacedHole | null {
  const k = key(p)
  let found: PlacedHole | null = null
  for (const b of Object.values(wiring.boards)) found = placed(b).at.get(k) ?? found
  return found
}

/** A node is a strip, "board/strip", or a point that touches no breadboard, "@x,y" (see contactsOf). */
export const isStrip = (node: string): boolean => !node.startsWith('@')
/** Breadboard that a strip belongs to. */
export const boardOf = (strip: string): Id => strip.slice(0, strip.lastIndexOf('/'))

export function stripHoles(wiring: Wiring, strip: string): readonly PlacedHole[] {
  const b = wiring.boards[boardOf(strip)]
  return b ? placed(b).strips.get(strip) ?? [] : []
}
