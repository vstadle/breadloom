import { arrangePins } from '../catalog/module.ts'
import type { ModulePin, RealPart } from '../core/types.ts'
import { PartError } from './partError.ts'

/** From the pins read on a drawing to those of a module, on the grid. Plain data only: nothing here needs a page. */

/** A pin where it is on the drawing, in inches from the top left corner. */
export interface RawPin {
  readonly id: string
  readonly name: string
  readonly x: number
  readonly y: number
}

/** A pin on a point of the grid, in grid units. */
export interface GridPin extends RawPin {
  /** The same for all the pins joined inside the part. */
  readonly net: string
  /** On the side: not one of the pins that set the grid. */
  readonly socket: boolean
}

/** From inches to grid units. */
export interface Fit {
  readonly scale: number
  readonly dx: number
  readonly dy: number
}

export const MAX_PINS = 120

/** Shift of the drawing that brings the pins closest to the grid, and how far the worst one stays from it. */
function fitToGrid(points: readonly { x: number; y: number }[], scale: number): { dx: number; dy: number; drift: number } {
  const axis = (values: readonly number[]) => {
    let best = { shift: 0, drift: Infinity }
    for (const v of values) {
      const shift = Math.round(v) - v
      const off = values.map((o) => o + shift - Math.round(o + shift))
      const middle = (Math.min(...off) + Math.max(...off)) / 2
      const drift = (Math.max(...off) - Math.min(...off)) / 2
      if (drift < best.drift - 1e-6) best = { shift: shift - middle, drift }
    }
    return best
  }
  const x = axis(points.map((p) => p.x * scale)), y = axis(points.map((p) => p.y * scale))
  return { dx: x.shift, dy: y.shift, drift: Math.max(x.drift, y.drift) }
}

const at = (p: { x: number; y: number }): string => `${p.x},${p.y}`
const GENERIC = /^((pin|connector|con|no name yet)?[\s._-]*\d*)$/i
const UNUSED = /^(null|nc|n\/c|n\.c\.?|not connected|no connect|unused)$/i

/** Some parts call their pins "pin3" and give the signal in the description: "22, GPIO1, TXD0", "3.3 Volts (1)". */
export function pinName(name: string, description: string): string {
  if (UNUSED.test(name)) return 'NC'
  if (name && !GENERIC.test(name)) return name
  const words = description.replace(/\(\d+\)\s*$/, '').split(',').map((w) => w.trim()).filter((w) => w && !GENERIC.test(w))
  const volts = /^([\d.]+) ?v(olts?)?$/i.exec(words[0] ?? '')
  if (volts) return `${volts[1]}V`
  if (/^ground$/i.test(words[0] ?? '')) return 'GND'
  const label = [words.slice(0, 2).join(' '), words[0] ?? ''].find((w) => w.length <= 16) ?? ''
  return label || (/\d+$/.exec(name)?.[0] ?? '')
}

/** Pins on the same 2.54 mm grid: the headers of a board, without the small connectors it may also have. */
function mainPins<T extends { x: number; y: number }>(pins: readonly T[], scale: number): T[] {
  let best: T[] = []
  for (const o of pins) {
    const near = (d: number) => Math.abs(d / 2 - Math.round(d / 2)) * 2 < 0.16
    const group = pins.filter((p) => near((p.x - o.x) * scale) && near((p.y - o.y) * scale))
    if (group.length > best.length) best = group
  }
  return best
}

/** From row a to row j of a breadboard. */
const BOARD_SPAN = 22
/** Holes less than three rows apart are on the same strip, whichever side of the breadboard the part is on. */
function canPlug(legs: readonly { net: string; x: number; y: number; socket?: boolean }[]): boolean {
  const plugged = legs.filter((l) => !l.socket)
  if (plugged.length === 0) return false
  const clear = (along: 'x' | 'y', across: 'x' | 'y') => {
    const span = plugged.map((l) => l[across])
    if (Math.max(...span) - Math.min(...span) > BOARD_SPAN) return false
    const columns = new Map<number, typeof plugged>()
    for (const l of plugged) columns.set(l[along], [...(columns.get(l[along]) ?? []), l])
    return [...columns.values()].every((c) => c.every((a, i) => c.slice(i + 1).every((b) => a.net === b.net || Math.abs(a[across] - b[across]) > 4)))
  }
  return clear('x', 'y') || clear('y', 'x')
}

/**
 * Pins that go into the holes. A programming header in the middle of a board faces up: when it is what keeps the board
 * from being plugged, only the long rows on the edges count.
 */
function pluggedPins<T extends { net: string; x: number; y: number; socket: boolean }>(pins: readonly T[]): readonly T[] {
  if (canPlug(pins)) return pins.filter((p) => !p.socket)
  const all = pins.filter((p) => !p.socket)
  let best: T[] = []
  for (const across of ['x', 'y'] as const) {
    const rows = [...new Set(all.map((p) => p[across]))].map((v) => all.filter((p) => p[across] === v)).filter((row) => row.length >= 4)
    for (const [i, one] of rows.entries()) {
      for (const other of [[], ...rows.slice(i + 1)]) {
        const both = [...one, ...other]
        if (both.length > best.length && canPlug(both)) best = both
      }
    }
  }
  return best.length >= all.length * 0.6 ? best : []
}

/** Net of each pin: the same for the pins joined inside the part. A bus may name pins that don't exist. */
export function netsOfPins(ids: readonly string[], buses: readonly (readonly string[])[]): ReadonlyMap<string, string> {
  const netOf = new Map(ids.map((id) => [id, id]))
  for (const bus of buses) {
    const joined = new Set(bus.filter((id) => netOf.has(id)).map((id) => netOf.get(id)!))
    if (joined.size > 1) for (const [id, net] of netOf) if (joined.has(net)) netOf.set(id, [...joined][0]!)
  }
  return netOf
}

/**
 * Finds the pins that set the grid, `main`, and what puts them on it.
 * `scales` holds the grid units per inch for each size the drawing may have, the most likely first.
 */
export function fitPins(raw: readonly RawPin[], scales: readonly number[]): { main: readonly RawPin[]; fit: Fit } {
  // The headers set the grid. Small connectors on the side follow, or are left out when they carry the same signals.
  const groups = scales.map((k) => mainPins(raw, k))
  const largest = groups.reduce((x, y) => (y.length > x.length ? y : x))
  const regular = scales.some((k) => fitToGrid(raw, k).drift < 0.3) // a chip drawn a little too wide
  const main = regular ? raw : largest.length >= Math.max(2, raw.length * 0.4) || largest.length >= Math.max(3, raw.length * 0.25) ? largest : raw
  let fit = { scale: 1, dx: 0, dy: 0, drift: Infinity }
  for (const k of scales) {
    for (const stretch of [1, 1.0066, 1.016, 0.96, 1.04, 0.92, 1.08, 1.12, 1.16, 1.2, 1.25, 1.27, 1.33]) {
      const f = fitToGrid(main, k * stretch)
      const collide = new Set(main.map((p) => `${Math.round(p.x * k * stretch + f.dx)},${Math.round(p.y * k * stretch + f.dy)}`)).size < new Set(main.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)).size
      if (collide || (stretch !== 1 && f.drift > 0.2)) continue
      if (f.drift < 0.2 ? fit.drift >= 0.2 : f.drift < fit.drift) fit = { scale: k * stretch, dx: f.dx, dy: f.dy, drift: f.drift }
    }
  }
  if (!Number.isFinite(fit.drift)) throw new PartError('Les broches de ce composant sont trop serrées pour un câblage à la main.')
  return { main, fit }
}

/** Gives each pin its point of the grid, and leaves out those that repeat another one. In the order of `raw`. */
export function placePins(raw: readonly RawPin[], main: readonly RawPin[], fit: Fit, netOf: ReadonlyMap<string, string>): { kept: readonly GridPin[]; drift: number } {
  const kept: GridPin[] = []
  const seen = new Map<string, GridPin>()
  let drift = 0
  for (const p of [...main, ...raw.filter((q) => !main.includes(q))]) {
    const exact = { x: p.x * fit.scale + fit.dx, y: p.y * fit.scale + fit.dy }
    const spot = { x: Math.round(exact.x), y: Math.round(exact.y) }
    const off = Math.max(Math.abs(exact.x - spot.x), Math.abs(exact.y - spot.y))
    const net = netOf.get(p.id)!
    if (!main.includes(p)) {
      const twin = kept.some((k) => k.net === net || (k.name.toLowerCase() === p.name.toLowerCase() && !GENERIC.test(p.name)))
      if (twin) continue // already within reach on the main row
    }
    if (seen.has(at(spot))) {
      const same = seen.get(at(spot))!
      if (Math.hypot(exact.x - spot.x, exact.y - spot.y) < 0.35 && (same.net === net || same.name === p.name || p.id.startsWith(`${same.id} `))) continue // one hole described twice
      throw new PartError('Les broches de ce composant sont trop serrées pour un câblage à la main.')
    }
    const pin = { id: p.id, name: p.name.slice(0, 24) || String(kept.length + 1), net, ...spot, socket: !main.includes(p) }
    if (main.includes(p)) drift = Math.max(drift, off)
    seen.set(at(spot), pin)
    kept.push(pin)
  }
  if (kept.length > MAX_PINS) throw new PartError(`Ce composant a plus de ${MAX_PINS} broches.`)
  const order = new Map(raw.map((p, i) => [p.id, i]))
  kept.sort((p, q) => order.get(p.id)! - order.get(q.id)!)
  return { kept, drift }
}

/** Names, legs and ties of the module. Its legs are counted from `origin`. */
export function modulePins(kept: readonly GridPin[], drift: number): { origin: GridPin; pins: ModulePin[]; ties: string[][]; legs: RealPart['legs']; plugs: boolean } {
  const origin = kept.find((p) => !p.socket) ?? kept[0]!
  const ids = new Map(kept.map((p, i) => [p.id, String(i + 1)]))
  const plugged = drift <= 0.25 ? pluggedPins(kept) : []
  const isSocket = (p: GridPin) => (plugged.length ? !plugged.includes(p) : p.socket)
  const legs = kept.map((p) => ({ pin: ids.get(p.id)!, x: p.x - origin.x, y: p.y - origin.y, ...(isSocket(p) && { socket: true }) }))
  const ties = [...new Set(kept.map((p) => p.net))].map((net) => kept.filter((p) => p.net === net).map((p) => ids.get(p.id)!)).filter((g) => g.length > 1)
  return { origin, pins: arrangePins(kept.map((p) => ({ id: ids.get(p.id)!, name: p.name }))), ties, legs, plugs: plugged.length > 0 }
}
