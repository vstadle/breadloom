import type { Dir, Point, Rect, Rot } from './types.ts'

/** Pixels per grid unit at zoom 1. */
export const U = 10

export const DX = [1, 0, -1, 0] as const
export const DY = [0, 1, 0, -1] as const

export const key = (p: Point): string => `${p.x},${p.y}`
/** The point that a key stands for. */
export function pointAt(k: string): Point {
  const [x, y] = k.split(',').map(Number) as [number, number]
  return { x, y }
}
export const same = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
export const opposite = (d: Dir): Dir => ((d + 2) % 4) as Dir
export const isHorizontal = (d: Dir): boolean => d % 2 === 0

export const snap = (v: number, step = 1): number => Math.round(v / step) * step + 0 // + 0 turns -0 into 0
export const snapPoint = (p: Point, step = 1): Point => ({ x: snap(p.x, step), y: snap(p.y, step) })

export interface Placement {
  readonly pos: Point
  readonly rot: Rot
  readonly mirror: boolean
}

/** Local symbol coordinates to sheet coordinates: mirror, then rotate clockwise, then translate. */
export function toSheet(p: Point, at: Placement): Point {
  let x = at.mirror ? -p.x : p.x
  let y = p.y
  for (let i = 0; i < at.rot / 90; i++) [x, y] = [-y, x]
  return { x: x + at.pos.x + 0, y: y + at.pos.y + 0 }
}

export function dirToSheet(d: Dir, at: Placement): Dir {
  const mirrored = at.mirror && isHorizontal(d) ? opposite(d) : d
  return ((mirrored + at.rot / 90) % 4) as Dir
}

export function rectOf(points: Iterable<Point>): Rect {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const p of points) {
    x1 = Math.min(x1, p.x)
    y1 = Math.min(y1, p.y)
    x2 = Math.max(x2, p.x)
    y2 = Math.max(y2, p.y)
  }
  return { x1, y1, x2, y2 }
}

export function rectToSheet(r: Rect, at: Placement): Rect {
  return rectOf([toSheet({ x: r.x1, y: r.y1 }, at), toSheet({ x: r.x2, y: r.y2 }, at)])
}

export const inflate = (r: Rect, by: number): Rect => ({ x1: r.x1 - by, y1: r.y1 - by, x2: r.x2 + by, y2: r.y2 + by })
export const contains = (r: Rect, p: Point): boolean => p.x >= r.x1 && p.x <= r.x2 && p.y >= r.y1 && p.y <= r.y2
export const overlaps = (a: Rect, b: Rect): boolean => a.x1 <= b.x2 && a.x2 >= b.x1 && a.y1 <= b.y2 && a.y2 >= b.y1
export const union = (a: Rect, b: Rect): Rect => ({
  x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2),
})

/** True when p lies on the orthogonal segment a-b, ends included. */
export function onSegment(p: Point, a: Point, b: Point): boolean {
  if (a.x === b.x) return p.x === a.x && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y)
  if (a.y === b.y) return p.y === a.y && p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x)
  return false
}

export function onPolyline(p: Point, pts: readonly Point[]): boolean {
  for (let i = 1; i < pts.length; i++) if (onSegment(p, pts[i - 1]!, pts[i]!)) return true
  return false
}

/** Closest point of an orthogonal polyline, with its distance and segment index. */
export function closestOnPolyline(p: Point, pts: readonly Point[]): { point: Point; distance: number; segment: number } {
  let best = { point: pts[0]!, distance: Infinity, segment: 0 }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!
    const point = {
      x: Math.min(Math.max(p.x, Math.min(a.x, b.x)), Math.max(a.x, b.x)),
      y: Math.min(Math.max(p.y, Math.min(a.y, b.y)), Math.max(a.y, b.y)),
    }
    const distance = Math.hypot(p.x - point.x, p.y - point.y)
    if (distance < best.distance) best = { point, distance, segment: i - 1 }
  }
  return best
}

/** Drops repeated points and points in the middle of a straight run. A run that folds back is flattened too. */
export function simplify(pts: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const p of pts) {
    if (out.length > 0 && same(out[out.length - 1]!, p)) continue
    while (out.length >= 2) {
      const a = out[out.length - 2]!, b = out[out.length - 1]!
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) out.pop()
      else break
    }
    if (out.length > 0 && same(out[out.length - 1]!, p)) continue
    out.push(p)
  }
  return out
}

/** Moves one end of a hand-shaped wire while keeping its shape as much as possible. */
export function stretch(points: readonly Point[], end: 'first' | 'last', to: Point): Point[] {
  const p = end === 'first' ? [...points] : [...points].reverse()
  const p0 = p[0]!, p1 = p[1]!
  const horizontal = p0.y === p1.y
  let out: Point[]
  if (p.length === 2) {
    if (to.x === p1.x || to.y === p1.y) out = [to, p1]
    else if (horizontal) {
      const mid = Math.round((to.x + p1.x) / 2)
      out = [to, { x: mid, y: to.y }, { x: mid, y: p1.y }, p1]
    } else {
      const mid = Math.round((to.y + p1.y) / 2)
      out = [to, { x: to.x, y: mid }, { x: p1.x, y: mid }, p1]
    }
  } else out = [to, horizontal ? { x: p1.x, y: to.y } : { x: to.x, y: p1.y }, ...p.slice(2)]
  out = simplify(out)
  return end === 'first' ? out : out.reverse()
}

export function crosses(points: readonly Point[], r: Rect): boolean {
  for (let i = 1; i < points.length; i++) {
    const s = rectOf([points[i - 1]!, points[i]!])
    if (s.x1 < r.x2 && s.x2 > r.x1 && s.y1 < r.y2 && s.y2 > r.y1) return true
  }
  return false
}

/** Adds a corner wherever two consecutive points are not aligned. */
export function orthogonal(pts: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const p of pts) {
    const q = out.at(-1)
    if (q && q.x !== p.x && q.y !== p.y) out.push({ x: q.x, y: p.y })
    out.push(p)
  }
  return simplify(out)
}

export function dirBetween(a: Point, b: Point): Dir {
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) return b.x >= a.x ? 0 : 2
  return b.y >= a.y ? 1 : 3
}
