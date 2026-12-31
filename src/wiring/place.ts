import { makeComponent } from '../core/doc.ts'
import { contains, inflate, key, overlaps, pointAt, rectOf, snapPoint, sub, toSheet, union } from '../core/geometry.ts'
import type { Breadboard, Id, Point, Rect, Rot, SchematicDoc, Wiring, WiringPart } from '../core/types.ts'
import { newId } from '../core/wires.ts'
import { boardRect, BOARDS, holeAt, holesOf, isStrip, stripHoles } from './boards.ts'
import { coverRect, footprintOf, legsOf, partRect, placedParts, plugRotation } from './footprints.ts'
import { contactsOf, wiringNets } from './nets.ts'

export const PITCH = 2
export const withWiring = (doc: SchematicDoc, patch: Partial<Wiring>): SchematicDoc => ({ ...doc, wiring: { ...doc.wiring, ...patch } })
export const distance = (a: Point, b: Point): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)

// ------------------------------------------------------------------------------------------------------- placement

/** Closest point around `start` that suits, or null when there is none within so many steps. */
export function nearest(start: Point, step: number, steps: number, suits: (p: Point) => boolean): Point | null {
  let best: Point | null = null
  let distanceOfBest = Infinity
  for (let ring = 1; ring < steps; ring++) {
    if (best && ring * step > distanceOfBest) break
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]] as const) {
        const d = Math.hypot(dx, dy) * step
        const p = { x: start.x + dx * step, y: start.y + dy * step }
        if (d < distanceOfBest && suits(p)) {
          best = p
          distanceOfBest = d
        }
      }
    }
  }
  return best
}

/** Closest place to `near` where a part keeps clear of the others. */
export function freeSpot(taken: readonly Rect[], body: Rect, near: Point, gap: number, step = PITCH): Point {
  const center = { x: (body.x1 + body.x2) / 2, y: (body.y1 + body.y2) / 2 }
  const start = snapPoint(sub(near, center), step)
  const free = (p: Point) => {
    const r = inflate({ x1: body.x1 + p.x, y1: body.y1 + p.y, x2: body.x2 + p.x, y2: body.y2 + p.y }, gap)
    return !taken.some((t) => overlaps(t, r))
  }
  return free(start) ? start : nearest(start, step, 200, free) ?? start
}

const rectsOf = (doc: SchematicDoc): Rect[] => [
  ...placedParts(doc).map(([c, at]) => partRect(doc, c.kind, at)),
  ...Object.values(doc.wiring.boards).map(boardRect),
]

export function wiringBounds(doc: SchematicDoc): Rect | null {
  const all = [...rectsOf(doc), ...Object.values(doc.wiring.wires).map((w) => rectOf(w.points))]
  return all.length ? all.reduce(union) : null
}

/** Free holes for every leg of a part, each in a strip of its own. */
function plugSpot(doc: SchematicDoc, id: Id): WiringPart | null {
  const c = doc.components[id]!
  const footprint = footprintOf(doc, c.kind)
  const { taken } = wiringNets(doc)
  const { nodeAt } = contactsOf(doc)
  const used = new Set<string>()
  for (const b of Object.values(doc.wiring.boards)) for (const h of holesOf(b)) if (taken.has(key(h.pos))) used.add(h.strip)
  const bodies = placedParts(doc).filter(([other]) => other.id !== id).map(([other, at]) => partRect(doc, other.kind, at))
  let best: { at: WiringPart; score: number } | null = null
  for (const b of Object.values(doc.wiring.boards)) {
    const def = BOARDS[b.kind]
    const tall = footprint.body.y1 < -9.8 || footprint.legs.length > 4
    for (const row of def.rows) {
      for (let column = 0; column < def.columns; column++) {
        const local = { x: 2 * column, y: row.y }
        const rot = (((b.rot === 90 || b.rot === 270 ? 90 : 0) + plugRotation(footprint)) % 360) as Rot
        const lead = footprint.legs.find((l) => !l.socket)!
        const at: WiringPart = { rot, pos: sub(toSheet(local, { ...b, mirror: false }), toSheet(lead, { pos: { x: 0, y: 0 }, rot, mirror: false })) }
        const placed = legsOf(doc, c, at).filter((l) => !l.socket)
        const strips = placed.map((l) => holeAt(doc.wiring, l.pos))
        if (strips.some((s) => !s || s.sign || used.has(s.strip))) continue
        const twins = new Set(placed.map((l) => l.pin)).size
        if (new Set(strips.map((s) => s!.strip)).size < Math.max(twins, placed.length)) continue
        const body = partRect(doc, c.kind, at)
        if (bodies.some((r) => overlaps(inflate(r, 1.8), body))) continue // leave a free column for the wires
        const covered = [...taken].some((k) => {
          const p = pointAt(k)
          return contains(body, p) && isStrip(nodeAt(p))
        })
        if (covered) continue
        // Tall boards hang over the top edge, so that the holes below them stay free. The rest fills the lower half.
        const wanted = tall ? 'j' : footprint.body.y1 < -2 ? 'c' : 'b'
        // A wide board lets few holes out: keep two of them for the wires on each side when there is a way.
        const room = Math.min(...strips.map((s) => stripHoles(doc.wiring, s!.strip).filter((h) => !contains(body, h.pos)).length))
        const score = Math.max(0, 2 - room) * 1000 + Math.abs(def.rows.findIndex((r) => r.letter === wanted) - def.rows.indexOf(row)) * 30 + Math.abs(column - 2)
        if (!best || score < best.score) best = { at, score }
      }
    }
  }
  return best?.at ?? null
}

/** Finds a place for a part that has none yet: on a breadboard when it can be plugged, next to it otherwise. */
export function placePart(doc: SchematicDoc, id: Id): SchematicDoc {
  const c = doc.components[id]!
  const footprint = footprintOf(doc, c.kind)
  const spot = footprint.plugs && c.kind !== 'yl69' ? plugSpot(doc, id) : null
  let at = spot
  if (!at) {
    const all = rectsOf(doc)
    const around = all.length ? all.reduce(union) : { x1: 0, y1: 0, x2: 0, y2: 0 }
    const boards = Object.values(doc.wiring.boards).map(boardRect)
    const middle = boards.length ? boards.reduce(union) : around
    const cy = (middle.y1 + middle.y2) / 2
    // Controller boards on the left, the rest above, on the side the breadboard fills up last.
    const near = footprint.legs.length > 20 ? { x: middle.x1 - 34, y: cy } : { x: middle.x2 - 8, y: middle.y1 - 14 }
    // With their legs: on those of another part, they would join it.
    const taken = [...placedParts(doc).map(([other, place]) => coverRect(doc, other, place)), ...boards]
    at = { rot: 0, pos: freeSpot(taken, union(footprint.body, rectOf(footprint.legs)), all.length ? near : { x: 0, y: 0 }, 3) }
  }
  return withWiring(doc, { parts: { ...doc.wiring.parts, [id]: at } })
}

/** The place of the component on the schematic is chosen later, by syncSchematic. */
export function addToWiring(doc: SchematicDoc, part: { kind: string; value: string; rot?: Rot }, pos: Point): { doc: SchematicDoc; id: Id } {
  const c = makeComponent(doc, { kind: part.kind, value: part.value, pos: { x: 0, y: 0 } })
  const at = { pos: snapPoint(pos, PITCH), rot: part.rot ?? 0 }
  const next = { ...doc, components: { ...doc.components, [c.id]: c } }
  return { doc: withWiring(next, { parts: { ...doc.wiring.parts, [c.id]: at } }), id: c.id }
}

export function addBoard(doc: SchematicDoc, kind: Breadboard['kind'], center: Point, rot: Rot = 0): { doc: SchematicDoc; id: Id } {
  const r = BOARDS[kind].rect
  const middle = toSheet({ x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 }, { pos: { x: 0, y: 0 }, rot, mirror: false })
  const b: Breadboard = { id: newId('b'), kind, rot, pos: snapPoint(sub(center, middle), PITCH) }
  return { doc: withWiring(doc, { boards: { ...doc.wiring.boards, [b.id]: b } }), id: b.id }
}

/** What the plugged parts hide of the breadboards. */
export const coversOf = (doc: SchematicDoc): Rect[] => placedParts(doc).filter(([c]) => footprintOf(doc, c.kind).plugs).map(([c, at]) => coverRect(doc, c, at))
