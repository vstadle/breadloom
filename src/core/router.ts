import { bodyOf, fieldsOf, pinsOf, textRect } from '../catalog/index.ts'
import { DX, DY, inflate, isHorizontal, opposite, overlaps, rectOf, same, simplify, union } from './geometry.ts'
import { labelRect } from './labels.ts'
import type { Dir, Id, Point, Rect, SchematicDoc, Wire } from './types.ts'

export interface RouteEnd {
  readonly pos: Point
  /** Outward direction of the pin, when the end is a pin. */
  readonly dir?: Dir
}

/** End of a wire at a point: takes the outward direction of the pin that sits there. */
export function endAt(doc: SchematicDoc, pos: Point): RouteEnd {
  for (const c of Object.values(doc.components)) {
    for (const p of pinsOf(doc, c)) if (same(p.pos, pos)) return { pos, dir: p.dir }
  }
  return { pos }
}

export const STEP = 10
const BEND = 42
const CROSS = 30
const NEAR_BODY = 14
const NEAR_WIRE = 9
const ON_TEXT = 70
const MARGIN = 14

const FREE = 0
export const BLOCKED = 1

export class Grid {
  readonly w: number
  readonly h: number
  readonly cell: Uint8Array
  readonly extra: Uint8Array
  /** Bit 1: another wire runs from this point to the right. Bit 2: downwards. */
  readonly run: Uint8Array
  readonly area: Rect

  constructor(area: Rect) {
    this.area = area
    this.w = area.x2 - area.x1 + 1
    this.h = area.y2 - area.y1 + 1
    this.cell = new Uint8Array(this.w * this.h)
    this.extra = new Uint8Array(this.w * this.h)
    this.run = new Uint8Array(this.w * this.h)
  }

  index(x: number, y: number): number {
    return (y - this.area.y1) * this.w + (x - this.area.x1)
  }

  inside(x: number, y: number): boolean {
    return x >= this.area.x1 && x <= this.area.x2 && y >= this.area.y1 && y <= this.area.y2
  }

  fill(r: Rect, f: (i: number) => void): void {
    const x1 = Math.max(Math.ceil(r.x1), this.area.x1), x2 = Math.min(Math.floor(r.x2), this.area.x2)
    const y1 = Math.max(Math.ceil(r.y1), this.area.y1), y2 = Math.min(Math.floor(r.y2), this.area.y2)
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) f(this.index(x, y))
  }
}

/** What a wire must avoid. 'pins' is for crowded places: ugly shapes are accepted, but nothing that would connect. */
export type Avoid = 'all' | 'pins'

function buildGrid(doc: SchematicDoc, area: Rect, ignoreWires: ReadonlySet<Id>, avoid: Avoid): Grid {
  const g = new Grid(area)
  for (const c of Object.values(doc.components)) {
    const body = bodyOf(doc, c)
    if (!overlaps(inflate(body, 6), area)) continue
    if (avoid === 'all') {
      g.fill(inflate(body, 1), (i) => { g.extra[i] = Math.max(g.extra[i]!, NEAR_BODY) })
      g.fill(body, (i) => { g.cell[i] = BLOCKED })
      const fields = fieldsOf(doc, c)
      for (const f of [fields.ref, fields.value]) {
        if (f?.text) g.fill(textRect(f), (i) => { g.extra[i] = Math.max(g.extra[i]!, ON_TEXT) })
      }
    }
    for (const p of pinsOf(doc, c)) {
      // The tip and the stub: a wire on the tip would connect, a wire across the stub would be misleading.
      const stub = { x: p.pos.x - DX[p.dir] * p.def.len, y: p.pos.y - DY[p.dir] * p.def.len }
      if (avoid === 'all') g.fill(rectOf([p.pos, stub]), (i) => { g.cell[i] = BLOCKED })
      else if (g.inside(p.pos.x, p.pos.y)) g.cell[g.index(p.pos.x, p.pos.y)] = BLOCKED
    }
  }
  for (const l of Object.values(doc.labels)) {
    if (g.inside(l.pos.x, l.pos.y)) g.cell[g.index(l.pos.x, l.pos.y)] = BLOCKED
    if (avoid === 'all') g.fill(labelRect(l), (i) => { g.cell[i] = BLOCKED })
  }
  for (const w of Object.values(doc.wires)) {
    if (ignoreWires.has(w.id)) continue
    w.points.forEach((p, n) => {
      if (!g.inside(p.x, p.y)) return
      const i = g.index(p.x, p.y)
      if (n === 0 || n === w.points.length - 1) g.cell[i] = BLOCKED // an end: touching it connects
      else if (avoid === 'all') g.cell[i] ||= BLOCKED // a corner: touching it only looks like a connection
      else g.extra[i] = Math.max(g.extra[i]!, 120)
    })
    markRuns(g, w.points)
  }
  return g
}

/** Notes where an existing wire runs, so that new ones neither overlap it nor stick to it. */
export function markRuns(g: Grid, points: readonly Point[]): void {
  const beside = (i: number) => { g.extra[i] = Math.max(g.extra[i]!, NEAR_WIRE) }
  for (let s = 1; s < points.length; s++) {
    const r = rectOf([points[s - 1]!, points[s]!])
    if (r.y1 === r.y2) {
      g.fill({ ...r, x2: r.x2 - 1 }, (i) => { g.run[i]! |= 1 })
      for (const dy of [-1, 1]) g.fill({ ...r, y1: r.y1 + dy, y2: r.y2 + dy }, beside)
    } else {
      g.fill({ ...r, y2: r.y2 - 1 }, (i) => { g.run[i]! |= 2 })
      for (const dx of [-1, 1]) g.fill({ ...r, x1: r.x1 + dx, x2: r.x2 + dx }, beside)
    }
  }
}

/** More than the priority can grow from one step to the next: a bend on a wire, the dearest cell and the estimate. */
const BUCKETS = 1024

/**
 * States by increasing priority. The priorities are whole numbers and never go down during a search, so a ring of
 * buckets does the work of a heap, several times faster.
 */
class Queue {
  private readonly first = new Int32Array(BUCKETS).fill(-1)
  private readonly states: number[] = []
  private readonly after: number[] = []
  private at = 0
  size = 0
  push(priority: number, state: number): void {
    if (this.size === 0 || priority < this.at) this.at = priority // only among the first ones
    const b = priority % BUCKETS
    this.after.push(this.first[b]!)
    this.first[b] = this.states.push(state) - 1
    this.size++
  }
  pop(): number {
    while (this.first[this.at % BUCKETS]! < 0) this.at++
    const b = this.at % BUCKETS, entry = this.first[b]!
    this.first[b] = this.after[entry]!
    this.size--
    return this.states[entry]!
  }
}

const DIRS = [0, 1, 2, 3] as const

/** A* over (cell, direction). Bends, crossings and tight spots cost extra. Returns null when there is no way through. */
export function search(g: Grid, from: RouteEnd, to: RouteEnd, avoid: Avoid, landing: readonly Wire[]): Point[] | null {
  const cells = g.w * g.h
  const cost = new Float64Array(cells * 4).fill(Infinity)
  const came = new Int32Array(cells * 4).fill(-1)
  const goal = g.index(to.pos.x, to.pos.y)
  const start = g.index(from.pos.x, from.pos.y)
  // Overlapping parts can leave another part's stub on the ends themselves: both ends are always reachable.
  g.cell[goal] = FREE
  g.cell[start] = FREE
  const landable = new Uint8Array(cells)
  for (const w of landing) {
    for (let i = 1; i < w.points.length; i++) g.fill(rectOf([w.points[i - 1]!, w.points[i]!]), (c) => { if (g.cell[c] === FREE) landable[c] = 1 })
  }
  landable[goal] = 1
  const near = rectOf([to.pos, ...landing.flatMap((w) => [...w.points])])
  const queue = new Queue()
  const estimate = (x: number, y: number, d: number): number => {
    if (landing.length) return STEP * (Math.max(near.x1 - x, 0, x - near.x2) + Math.max(near.y1 - y, 0, y - near.y2))
    const dx = to.pos.x - x, dy = to.pos.y - y
    const ahead = isHorizontal(d as Dir) ? dy === 0 && dx * DX[d as Dir] >= 0 : dx === 0 && dy * DY[d as Dir] >= 0
    return STEP * (Math.abs(dx) + Math.abs(dy)) + (ahead ? 0 : BEND)
  }
  for (const d of DIRS) {
    if (from.dir !== undefined && d === opposite(from.dir)) continue
    const c = from.dir === undefined || d === from.dir ? 0 : BEND
    cost[start * 4 + d] = c
    queue.push(c + estimate(from.pos.x, from.pos.y, d), start * 4 + d)
  }
  const arrival = to.dir === undefined ? undefined : opposite(to.dir)
  const closed = new Uint8Array(cells * 4)
  let end = -1
  while (queue.size > 0) {
    const state = queue.pop()
    if (closed[state]) continue
    closed[state] = 1
    const at = state >> 2, d = (state & 3) as Dir
    if (landable[at] && at !== start) {
      end = state
      break
    }
    const x = (at % g.w) + g.area.x1, y = Math.floor(at / g.w) + g.area.y1
    const base = cost[state]!
    // Bending on top of another wire looks like a junction: only allowed on the starting point.
    const onWire = at !== start && (g.run[at]! !== 0
      || (g.inside(x - 1, y) && (g.run[at - 1]! & 1) !== 0) || (g.inside(x, y - 1) && (g.run[at - g.w]! & 2) !== 0))
    for (const nd of DIRS) {
      if (nd === opposite(d) || (nd !== d && ((onWire && avoid === 'all') || at === start))) continue
      const nx = x + DX[nd], ny = y + DY[nd]
      if (!g.inside(nx, ny)) continue
      const next = g.index(nx, ny)
      if (next !== goal && g.cell[next] !== FREE) continue
      const edge = nd === 0 ? g.run[at]! & 1 : nd === 2 ? g.run[next]! & 1 : nd === 1 ? g.run[at]! & 2 : g.run[next]! & 2
      if (edge) continue // never run on top of another wire
      let c = base + STEP + (nd === d ? 0 : onWire ? 4 * BEND : BEND) + g.extra[next]!
      if (onWire) c += CROSS
      if (next === goal && arrival !== undefined && nd !== arrival) {
        if (nd === opposite(arrival)) continue
        c += BEND
      }
      const s = next * 4 + nd
      if (c < cost[s]!) {
        cost[s] = c
        came[s] = state
        queue.push(c + estimate(nx, ny, nd), s)
      }
    }
  }
  if (end < 0) return null
  const path: Point[] = []
  for (let s = end; s >= 0; s = came[s]!) {
    const at = s >> 2
    path.push({ x: (at % g.w) + g.area.x1, y: Math.floor(at / g.w) + g.area.y1 })
  }
  return simplify(path.reverse())
}

/** Quick look around an end: false when it is walled in, which spares a full search of the grid. */
function isOpen(g: Grid, end: Point, other: Point): boolean {
  const goal = g.index(other.x, other.y)
  const start = g.index(end.x, end.y)
  const seen = new Set([start])
  const queue = [start]
  for (let q = 0; q < queue.length; q++) {
    if (queue.length > 500) return true
    const at = queue[q]!
    const x = (at % g.w) + g.area.x1, y = Math.floor(at / g.w) + g.area.y1
    for (const d of DIRS) {
      const nx = x + DX[d], ny = y + DY[d]
      if (!g.inside(nx, ny)) continue
      const next = g.index(nx, ny)
      if (next === goal) return true
      if (seen.has(next) || g.cell[next] !== FREE) continue
      seen.add(next)
      queue.push(next)
    }
  }
  return false
}

/** Straight line or simple corner that ignores every obstacle. Last resort, when an end is walled in by pins. */
export function direct(from: RouteEnd, to: RouteEnd): Point[] {
  const horizontalFirst = from.dir === undefined ? Math.abs(to.pos.x - from.pos.x) >= Math.abs(to.pos.y - from.pos.y) : isHorizontal(from.dir)
  const corner = horizontalFirst ? { x: to.pos.x, y: from.pos.y } : { x: from.pos.x, y: to.pos.y }
  return simplify([from.pos, corner, to.pos])
}

/**
 * Shape of a new wire between two points: right angles, few bends, around the parts. With `landing`, the wire may also
 * end anywhere on one of these wires, which are already connected to the target.
 */
export function route(doc: SchematicDoc, from: RouteEnd, to: RouteEnd, ignoreWires: ReadonlySet<Id> = new Set(), landing: readonly Wire[] = []): Point[] {
  if (from.pos.x === to.pos.x && from.pos.y === to.pos.y) return [from.pos]
  const span = rectOf([from.pos, to.pos])
  let area = inflate(span, MARGIN)
  // Include the parts met on the way, so that the wire can go around them.
  for (const c of Object.values(doc.components)) {
    const body = bodyOf(doc, c)
    if (overlaps(body, span)) area = union(area, inflate({ x1: Math.floor(body.x1), y1: Math.floor(body.y1), x2: Math.ceil(body.x2), y2: Math.ceil(body.y2) }, 6))
  }
  const attempt = (within: Rect, avoid: Avoid): Point[] | null => {
    const g = buildGrid(doc, within, ignoreWires, avoid)
    return isOpen(g, from.pos, to.pos) && isOpen(g, to.pos, from.pos) ? search(g, from, to, avoid, landing) : null
  }
  return attempt(area, 'all') ?? attempt(inflate(area, 12), 'pins') ?? direct(from, to)
}

/** Route through points chosen by the user. */
export function routeVia(doc: SchematicDoc, from: RouteEnd, via: readonly Point[], to: RouteEnd): Point[] {
  const stops: RouteEnd[] = [from, ...via.map((pos) => ({ pos })), to]
  const points: Point[] = []
  for (let i = 1; i < stops.length; i++) {
    let a = stops[i - 1]!
    if (i > 1 && points.length >= 2) {
      const p = points[points.length - 2]!, q = points[points.length - 1]!
      a = { pos: a.pos, dir: q.x > p.x ? 0 : q.x < p.x ? 2 : q.y > p.y ? 1 : 3 }
    }
    points.push(...route(doc, a, stops[i]!))
  }
  return simplify(points)
}
