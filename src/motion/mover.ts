import type { Point } from '../core/types.ts'
import { springAt, SPRINGS, timing, type Rhythm } from './motion.ts'

/**
 * Moves things on the sheet by springs that can be interrupted: a new move starts from the place and with the speed that
 * the thing has at that moment. What is kept is how far each thing still is from its final place, where React has already
 * drawn it. A part and the wires that hold it follow the same equation, so they never come apart on the way.
 */
interface Run {
  readonly rhythm: Rhythm
  /** Start of this move, later than now for things that go one after the other. */
  readonly start: number
  readonly offsets: readonly number[]
  readonly speeds: readonly number[]
  readonly write: (offsets: readonly number[]) => void
  readonly end: () => void
}
const runs = new Map<string, Run>()
let frame = 0
/** One time for all that is done until the next frame: what starts together stays together, however long the rest takes. */
let clock = 0
const time = (): number => (clock ||= performance.now())

/** Where a run is: a spring is linear, so two numbers are enough for all its offsets. */
function where({ rhythm, start, offsets, speeds }: Run, now: number): { offsets: number[]; speeds: number[] } {
  const spring = SPRINGS[rhythm], t = Math.max(0, now - start) / 1000
  const rest = springAt(spring, t), pushed = springAt(spring, t, 1)
  const [a, b, da, db] = [1 - rest.x, pushed.x - rest.x, -rest.v, pushed.v - rest.v]
  return { offsets: offsets.map((o, i) => o * a + speeds[i]! * b), speeds: offsets.map((o, i) => o * da + speeds[i]! * db) }
}

function tick(now: number): void {
  frame = 0
  clock = now
  for (const [key, run] of runs) {
    if (now - run.start > timing(run.rhythm).duration * 1.2) {
      runs.delete(key)
      run.end()
    } else run.write(where(run, now).offsets)
  }
  clock = 0
  if (runs.size) frame = requestAnimationFrame(tick)
}

export const isMoving = (key: string): boolean => runs.has(key)
export const nowOf = (key: string): { offsets: number[]; speeds: number[] } | null => {
  const run = runs.get(key)
  return run ? where(run, time()) : null
}

/** Brings the offsets back to 0. The first position is written at once: nothing shows at its final place before. */
export function moveBack(key: string, rhythm: Rhythm, offsets: readonly number[], speeds: readonly number[] | null, write: Run['write'], end: () => void, delay = 0): void {
  runs.set(key, { rhythm, start: time() + delay, offsets, speeds: speeds ?? offsets.map(() => 0), write, end })
  write(offsets)
  frame ||= requestAnimationFrame(tick)
}

/** Forgets a move. Its owner writes the final place, if the thing is still there. */
export const stopMoving = (key: string): boolean => runs.delete(key)
export const movingKeys = (): string[] => [...runs.keys()]

// -------------------------------------------------------------------------------------------------------- polylines

const lengthsOf = (points: readonly Point[]): number[] => {
  const at = [0]
  for (let i = 1; i < points.length; i++) at.push(at[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y))
  const total = at.at(-1)! || 1
  return at.map((d) => d / total)
}
const pointAt = (points: readonly Point[], at: readonly number[], t: number): Point => {
  let i = 1
  while (i < points.length - 1 && at[i]! < t) i++
  const span = at[i]! - at[i - 1]! || 1, k = Math.min(1, Math.max(0, (t - at[i - 1]!) / span))
  const a = points[i - 1]!, b = points[i]!
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
}

/** Both lines cut at the corners of either: they have as many points, and one can turn into the other. */
export function pairUp(from: readonly Point[], to: readonly Point[]): { from: Point[]; to: Point[]; at: number[] } {
  const a = lengthsOf(from), b = lengthsOf(to)
  const at = [...new Set([...a, ...b].map((t) => Math.round(t * 1e4) / 1e4))].sort((x, y) => x - y)
  return { from: at.map((t) => pointAt(from, a, t)), to: at.map((t) => pointAt(to, b, t)), at }
}
/** The same cut for values that go with the points of `from`, like their speeds. */
export const alongWith = (from: readonly Point[], values: readonly Point[], at: readonly number[]): Point[] => at.map((t) => pointAt(values, lengthsOf(from), t))

/** Path through points that may lie in any direction and touch each other, with its corners softened. */
export function softPath(points: readonly Point[], radius: number): string {
  const p = points.filter((q, i) => i === 0 || Math.hypot(q.x - points[i - 1]!.x, q.y - points[i - 1]!.y) > 0.01)
  const n = (v: number) => v.toFixed(1)
  let d = `M${n(p[0]!.x)} ${n(p[0]!.y)}`
  for (let i = 1; i < p.length - 1; i++) {
    const c = p[i]!
    if (!radius) { d += `L${n(c.x)} ${n(c.y)}`; continue }
    const cut = (q: Point): string => {
      const length = Math.hypot(q.x - c.x, q.y - c.y), r = Math.min(radius, length / 2) / length
      return `${n(c.x + (q.x - c.x) * r)} ${n(c.y + (q.y - c.y) * r)}`
    }
    d += `L${cut(p[i - 1]!)}Q${n(c.x)} ${n(c.y)} ${cut(p[i + 1]!)}`
  }
  const last = p.at(-1)!
  return p.length > 1 ? `${d}L${n(last.x)} ${n(last.y)}` : d
}

// ------------------------------------------------------------------------------- what is drawn in both of two drawings

/** Tells whether a line runs entirely over other ones: a wire that was only cut in two, or joined, has not changed to the eye. */
export function coverOf(lines: Iterable<readonly Point[]>): (line: readonly Point[]) => boolean {
  const spans = new Map<string, [number, number][]>()
  const cut = (a: Point, b: Point): readonly [string, number, number] => (a.y === b.y ? [`h${a.y}`, Math.min(a.x, b.x), Math.max(a.x, b.x)] : [`v${a.x}`, Math.min(a.y, b.y), Math.max(a.y, b.y)])
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const [on, from, to] = cut(line[i - 1]!, line[i]!)
      const list = spans.get(on)
      if (list) list.push([from, to])
      else spans.set(on, [[from, to]])
    }
  }
  for (const [on, list] of spans) {
    list.sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const s of list) {
      const last = merged.at(-1)
      if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1])
      else merged.push([...s])
    }
    spans.set(on, merged)
  }
  return (line) => line.every((b, i) => {
    if (i === 0) return true
    const [on, from, to] = cut(line[i - 1]!, b)
    return (spans.get(on) ?? []).some((s) => s[0] <= from && s[1] >= to)
  })
}
