import { pinsOf } from '../catalog/index.ts'
import { key, orthogonal, same, stretch } from './geometry.ts'
import type { Id, Point, SchematicDoc, Wire } from './types.ts'

/** Slides segments of wires sideways, one alone or a whole bundle. */

/** Segment of a wire that runs along a-b: parallel, side by side over the longest stretch, and near. -1 when none is parallel. */
function segmentBeside(points: readonly Point[], a: Point, b: Point): number {
  const horizontal = a.y === b.y
  const spanOf = (p: Point, q: Point) => (horizontal ? [Math.min(p.x, q.x), Math.max(p.x, q.x)] : [Math.min(p.y, q.y), Math.max(p.y, q.y)]) as [number, number]
  const [from, to] = spanOf(a, b)
  let best = -1, score = -Infinity
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!, q = points[i]!
    if (horizontal ? p.y !== q.y : p.x !== q.x) continue
    const [start, end] = spanOf(p, q)
    const common = Math.min(end, to) - Math.max(start, from) // below 0: they are apart, the last resort
    const s = common - Math.abs(horizontal ? p.y - a.y : p.x - a.x) - (common > 0 ? 0 : 10_000)
    if (s > score) [best, score] = [i - 1, s]
  }
  return best
}

/** The segment that each wire of a bundle slides when one of them is grabbed. A wire with no parallel segment isn't in it. */
export function bundleOf(wires: Readonly<Record<Id, Wire>>, ids: Iterable<Id>, grabbed: Id, segment: number): Map<Id, number> {
  const a = wires[grabbed]?.points[segment], b = wires[grabbed]?.points[segment + 1]
  const bundle = new Map<Id, number>()
  if (!a || !b) return bundle
  bundle.set(grabbed, segment)
  for (const id of ids) {
    const beside = id === grabbed || !wires[id] ? -1 : segmentBeside(wires[id].points, a, b)
    if (beside >= 0) bundle.set(id, beside)
  }
  return bundle
}

/** Slides a segment sideways. Segments aligned with it across junctions move along; branches stretch. */
export const moveSegment = (doc: SchematicDoc, wire: Id, segment: number, delta: number): SchematicDoc => moveTogether(doc, [wire], wire, segment, delta)

/** Same, for a bundle: the other wires slide what runs beside the grabbed segment by as much. */
export function moveTogether(doc: SchematicDoc, ids: Iterable<Id>, wireId: Id, segment: number, delta: number): SchematicDoc {
  const a = doc.wires[wireId]?.points[segment], b = doc.wires[wireId]?.points[segment + 1]
  if (!a || !b || delta === 0) return doc
  const horizontal = a.y === b.y
  const shift = (p: Point): Point => (horizontal ? { x: p.x, y: p.y + delta } : { x: p.x + delta, y: p.y })
  const pinned = new Set(Object.values(doc.components).flatMap((c) => pinsOf(doc, c).map((p) => key(p.pos))))

  // Collect the aligned run: wire -> its aligned segment.
  const run = bundleOf(doc.wires, ids, wireId, segment)
  const junctions = new Set<string>()
  const queue: Id[] = [...run.keys()]
  while (queue.length) {
    const w = doc.wires[queue.pop()!]!
    const s = run.get(w.id)!
    for (const [i, p] of [[0, w.points[s]!], [w.points.length - 1, w.points[s + 1]!]] as const) {
      if (!same(w.points[i]!, p) || pinned.has(key(p)) || junctions.has(key(p))) continue
      junctions.add(key(p))
      for (const o of Object.values(doc.wires)) {
        if (run.has(o.id)) continue
        const n = o.points.length
        for (const [e, q] of [[0, 1], [n - 1, n - 2]] as const) {
          const aligned = horizontal ? o.points[q]!.y === p.y : o.points[q]!.x === p.x
          if (same(o.points[e]!, p) && aligned) {
            run.set(o.id, Math.min(e, q))
            queue.push(o.id)
            break
          }
        }
      }
    }
  }

  const wires = { ...doc.wires }
  for (const w of Object.values(doc.wires)) {
    const s = run.get(w.id)
    const n = w.points.length
    if (s !== undefined) {
      // In a bundle, the far end may sit on a junction that another wire carries away.
      const end = (p: Point): Point => (junctions.has(key(p)) ? shift(p) : p)
      const pts: Point[] = s > 0 ? [end(w.points[0]!), ...w.points.slice(1, s)] : []
      if (s === 0 && !junctions.has(key(w.points[0]!))) pts.push(w.points[0]!) // held by a pin: leave it with a corner
      pts.push(shift(w.points[s]!), shift(w.points[s + 1]!))
      if (s + 1 === n - 1 && !junctions.has(key(w.points[n - 1]!))) pts.push(w.points[n - 1]!)
      if (s + 2 < n) pts.push(...w.points.slice(s + 2, n - 1), end(w.points[n - 1]!))
      wires[w.id] = { ...w, points: orthogonal(pts), auto: false }
      continue
    }
    let pts: readonly Point[] = w.points
    if (junctions.has(key(w.points[0]!))) pts = stretch(pts, 'first', shift(w.points[0]!))
    if (junctions.has(key(w.points[n - 1]!))) pts = stretch(pts, 'last', shift(w.points[n - 1]!))
    if (pts !== w.points) wires[w.id] = { ...w, points: pts, auto: false }
  }
  const labels = { ...doc.labels }
  for (const l of Object.values(doc.labels)) if (junctions.has(key(l.pos))) labels[l.id] = { ...l, pos: shift(l.pos) }
  return { ...doc, wires: Object.fromEntries(Object.entries(wires).filter(([, w]) => w.points.length >= 2)), labels }
}
