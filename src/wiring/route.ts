import { inflate, overlaps, rectOf, same, simplify, union } from '../core/geometry.ts'
import { direct, Grid, markRuns, search } from '../core/router.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { boardRect, holesOf } from './boards.ts'
import { coverRect, placedParts } from './footprints.ts'
import { contactsOf } from './nets.ts'

const OVER_HOLE = 30
const OVER_PART = 90
const OVER_LEG = 250 // a wire crossing a pin looks connected to it
const MARGIN = 8
/** Grid points that are looked at, about ten times a large sheet. Beyond, the search would take seconds for each wire. */
const MAX_AREA = 500_000

/**
 * Path of a wire from hole to hole. Nothing is forbidden, since a wire can pass over anything, but running between the
 * holes and around the parts is much easier to read.
 */
export function jumperPath(doc: SchematicDoc, from: Point, to: Point, ignore: ReadonlySet<Id> = new Set()): Point[] {
  if (same(from, to)) return [from]
  const span = rectOf([from, to])
  let area = inflate(span, MARGIN)
  const parts = placedParts(doc).map(([c, at]) => coverRect(doc, c, at))
  for (const r of parts) {
    if (overlaps(r, span)) area = union(area, inflate({ x1: Math.floor(r.x1), y1: Math.floor(r.y1), x2: Math.ceil(r.x2), y2: Math.ceil(r.y2) }, 4))
  }
  if ((area.x2 - area.x1) * (area.y2 - area.y1) > MAX_AREA) return direct({ pos: from }, { pos: to })
  const g = new Grid(area)
  const atLeast = (cost: number) => (i: number) => { g.extra[i] = Math.max(g.extra[i]!, cost) }
  const point = (p: Point, cost: number) => { if (g.inside(p.x, p.y)) atLeast(cost)(g.index(p.x, p.y)) }
  for (const b of Object.values(doc.wiring.boards)) {
    if (overlaps(boardRect(b), area)) for (const h of holesOf(b)) point(h.pos, OVER_HOLE)
  }
  for (const r of parts) g.fill(r, atLeast(OVER_PART))
  for (const l of contactsOf(doc).legs) point(l.pos, OVER_LEG)
  for (const w of Object.values(doc.wiring.wires)) {
    if (ignore.has(w.id)) continue
    markRuns(g, w.points)
    point(w.points[0]!, OVER_LEG)
    point(w.points.at(-1)!, OVER_LEG)
  }
  const path = search(g, { pos: from }, { pos: to }, 'pins', [])
  if (path) return path
  g.run.fill(0) // walled in by other wires: running along one of them is the lesser evil
  return search(g, { pos: from }, { pos: to }, 'pins', []) ?? direct({ pos: from }, { pos: to })
}

export function jumperVia(doc: SchematicDoc, from: Point, via: readonly Point[], to: Point, ignore?: ReadonlySet<Id>): Point[] {
  const stops = [from, ...via, to]
  return simplify(stops.slice(1).flatMap((p, i) => jumperPath(doc, stops[i]!, p, ignore)))
}
