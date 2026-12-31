import type { Dir, PinDef, PinType, Rect, Shape, SymbolDef } from '../core/types.ts'

/** What the symbols of the schematic are made of. */

export const pin = (id: string, name: string, x: number, y: number, dir: Dir, len: number, type: PinType = 'passive'): PinDef =>
  ({ id, name, number: id, pos: { x, y }, dir, len, type })
export const line = (...pts: [number, number][]): Shape => ({ t: 'line', pts })
export const poly = (fill: 'ink' | 'body' | 'value' | undefined, ...pts: [number, number][]): Shape =>
  ({ t: 'line', pts, closed: true, ...(fill && { fill }) })
export const box = (x1: number, y1: number, x2: number, y2: number): Rect => ({ x1, y1, x2, y2 })
/** Arrow head with its tip at (x, y), pointing along (dx, dy), a unit vector. */
export const arrow = (x: number, y: number, dx: number, dy: number, size = 0.7): Shape =>
  poly('ink', [x, y], [x - dx * size - dy * size * 0.45, y - dy * size + dx * size * 0.45], [x - dx * size + dy * size * 0.45, y - dy * size - dx * size * 0.45])

type Draft = Omit<SymbolDef, 'pinNames' | 'value'> & Partial<Pick<SymbolDef, 'pinNames' | 'value'>>
export const symbol = (d: Draft): SymbolDef => ({ pinNames: 'none', value: { type: 'none' }, ...d })
