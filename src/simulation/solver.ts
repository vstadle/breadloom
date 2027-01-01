/**
 * Steady state of a circuit: nodal analysis solved by Newton's method, with the models and the junction limiting of
 * SPICE. Nodes are numbered from 0. Knows nothing of the schematic: see simulate.ts for that.
 */
export type Element =
  | { readonly t: 'R'; readonly a: number; readonly b: number; readonly ohms: number }
  /** Source with its internal resistance, never zero: two batteries in parallel then share the current. */
  | { readonly t: 'V'; readonly plus: number; readonly minus: number; readonly volts: number; readonly ohms: number }
  | { readonly t: 'D'; readonly a: number; readonly k: number; readonly is: number; readonly n: number }
  | { readonly t: 'Q'; readonly c: number; readonly b: number; readonly e: number; readonly is: number; readonly bf: number; readonly br: number }
  | { readonly t: 'M'; readonly d: number; readonly g: number; readonly s: number; readonly vto: number; readonly beta: number }

/** Thermal voltage at 27 °C, the usual temperature of simulators. */
export const VT = (1.380649e-23 * 300.15) / 1.602176634e-19
/** Tiny leak from every node to the ground: nodes held by nothing stay computable, as in SPICE. */
export const GMIN = 1e-12

const MAX_STEP = 25
/** What an element costs in each round, and once to be made, in operations of the elimination. */
const ELEMENT = 30, MAKING = 300

interface Junction { readonly current: number; readonly slope: number }
function junction(v: number, is: number, vt: number): Junction {
  const e = Math.exp(Math.min(v / vt, 200))
  return { current: is * (e - 1), slope: Math.max((is * e) / vt, 1e-18) }
}

/** The current of a junction grows so fast that a full Newton step would overflow: SPICE's pnjlim. */
function limit(next: number, last: number, vt: number, is: number): number {
  const critical = vt * Math.log(vt / (Math.SQRT2 * is))
  if (next <= critical || Math.abs(next - last) <= 2 * vt) return next
  if (last <= 0) return vt * Math.log(next / vt)
  const arg = 1 + (next - last) / vt
  return arg > 0 ? last + vt * Math.log(arg) : critical
}

/** Drain current of a MOSFET (level 1), and how it follows the gate and the drain. Expects vds >= 0. */
function channel(vgs: number, vds: number, vto: number, beta: number) {
  const over = vgs - vto
  if (over <= 0) return { current: 0, gm: 0, gds: 0 }
  if (vds >= over) return { current: (beta / 2) * over * over, gm: beta * over, gds: 0 }
  return { current: beta * vds * (over - vds / 2), gm: beta * vds, gds: beta * (over - vds) }
}

/** Current that enters an element by each of its ends, in the order of its fields. */
export function currentsOf(el: Element, v: ArrayLike<number>): number[] {
  const at = (n: number) => v[n]!
  switch (el.t) {
    case 'R': {
      const i = (at(el.a) - at(el.b)) / el.ohms
      return [i, -i]
    }
    case 'V': {
      const i = (at(el.plus) - at(el.minus) - el.volts) / el.ohms
      return [i, -i]
    }
    case 'D': {
      const i = junction(at(el.a) - at(el.k), el.is, el.n * VT).current
      return [i, -i]
    }
    case 'Q': {
      const forward = junction(at(el.b) - at(el.e), el.is, VT).current, reverse = junction(at(el.b) - at(el.c), el.is, VT).current
      const c = forward - reverse - reverse / el.br, b = forward / el.bf + reverse / el.br
      return [c, b, -c - b]
    }
    case 'M': {
      const flipped = at(el.d) < at(el.s)
      const low = Math.min(at(el.d), at(el.s))
      const i = channel(at(el.g) - low, Math.abs(at(el.d) - at(el.s)), el.vto, el.beta).current * (flipped ? -1 : 1)
      return [i, 0, -i]
    }
  }
}

/**
 * The work that some calculations may still do, in operations. Counted, never timed: a circuit stops at the same place at
 * each visit, on a slow phone too.
 */
export interface Budget { left: number }
/** Thrown in the middle of a calculation: what it had found so far is worth nothing. */
export class OverBudget extends Error {}

/** What is spent from. Null when nothing counts, as for the simulation: it is only computed when it is asked for. */
let budget: Budget | null = null

/** Does some work on a budget: each call of solve() in it is paid from there. */
export function within<T>(paid: Budget, work: () => T): T {
  const before = budget
  budget = paid
  try { return work() } finally { budget = before }
}
export function spend(operations: number): void {
  if (budget && (budget.left -= operations) < 0) throw new OverBudget()
}

/**
 * Solves a·x = b in place, for n nodes, with the largest pivot of each column. Returns false when the system has no single
 * solution. Few parts meet at each node, so most of `a` is zero: only the rest is looked at. Each row is an array of its
 * own: two rows change places without being copied.
 */
function gauss(n: number): (a: Float64Array[], b: Float64Array) => boolean {
  /** What isn't zero in the column of the pivot, then in its row. */
  const below = new Int32Array(n), filled = new Int32Array(n), values = new Float64Array(n)
  return (a, b) => {
    for (let k = 0; k < n; k++) {
      let p = k, largest = 0, rows = 0, count = 0
      for (let i = k; i < n; i++) {
        const size = Math.abs(a[i]![k]!)
        if (size === 0) continue
        below[rows++] = i
        if (size > largest) { p = i; largest = size }
      }
      if (!(largest > 1e-300)) return false
      const top = a[p]!, sum = b[p]!, pivot = top[k]!
      a[p] = a[k]!
      a[k] = top
      b[p] = b[k]!
      b[k] = sum
      for (let j = k + 1; j < n; j++) {
        const value = top[j]!
        if (value === 0) continue
        filled[count] = j
        values[count++] = value
      }
      for (let r = 0; r < rows; r++) {
        const i = below[r]!, row = a[i]!
        if (i === k || row[k] === 0) continue // the pivot itself, and the row that gave it its place
        const f = row[k]! / pivot
        for (let c = 0; c < count; c++) row[filled[c]!]! -= f * values[c]!
        b[i]! -= f * sum
      }
      spend(rows * count)
    }
    for (let i = n - 1; i >= 0; i--) {
      const row = a[i]!
      let sum = b[i]!
      for (let j = i + 1; j < n; j++) sum -= row[j]! * b[j]!
      b[i] = sum / row[i]!
    }
    return true
  }
}

/** Voltage of every node, or null when no steady state was found. The nodes of `ground` are at 0 V. */
export function solve(nodes: number, ground: ReadonlySet<number>, elements: readonly Element[], gmin = GMIN): Float64Array | null {
  const row = new Int32Array(nodes).fill(-1)
  let n = 0
  for (let i = 0; i < nodes; i++) if (!ground.has(i)) row[i] = n++
  const v = new Float64Array(nodes)
  /** Last voltage of each junction, two per element at most. */
  const last = new Float64Array(elements.length * 2)
  spend(n * n + MAKING * elements.length) // before taking the memory
  const a = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n)

  const eliminate = gauss(n)

  const enter = (r: number, g: number, plus: number, minus: number, amps: number) => {
    if (r < 0) return
    if (plus >= 0) a[r]![plus]! += g
    if (minus >= 0) a[r]![minus]! -= g
    b[r]! -= amps
  }
  /** Current `amps + g·v(plus − minus)` flowing out of node `from` into node `to`. */
  const stamp = (from: number, to: number, g: number, plus: number, minus: number, amps: number) => {
    enter(row[from]!, g, row[plus]!, row[minus]!, amps)
    enter(row[to]!, -g, row[plus]!, row[minus]!, -amps)
  }

  const newton = (leak: number, share: number, rounds: number): boolean => {
    for (let round = 0; round < rounds; round++) {
      spend(n * n + ELEMENT * elements.length)
      b.fill(0)
      for (let i = 0; i < n; i++) a[i]!.fill(0)[i] = leak
      let limited = false
      /** Voltage to use for a junction, kept within reach of the last one. */
      const held = (slot: number, p: number, q: number, vt: number, is: number): number => {
        const now = v[p]! - v[q]!
        const kept = limit(now, last[slot]!, vt, is)
        if (Math.abs(kept - now) > 1e-9) limited = true
        last[slot] = kept
        return kept
      }
      for (const [i, el] of elements.entries()) {
        if (el.t === 'R') stamp(el.a, el.b, 1 / el.ohms, el.a, el.b, 0)
        else if (el.t === 'V') stamp(el.plus, el.minus, 1 / el.ohms, el.plus, el.minus, (-el.volts * share) / el.ohms)
        else if (el.t === 'D') {
          const u = held(2 * i, el.a, el.k, el.n * VT, el.is)
          const j = junction(u, el.is, el.n * VT)
          stamp(el.a, el.k, j.slope, el.a, el.k, j.current - j.slope * u)
        } else if (el.t === 'Q') {
          const be = held(2 * i, el.b, el.e, VT, el.is), bc = held(2 * i + 1, el.b, el.c, VT, el.is)
          const f = junction(be, el.is, VT), r = junction(bc, el.is, VT)
          stamp(el.c, el.e, f.slope, el.b, el.e, f.current - f.slope * be)
          stamp(el.e, el.c, r.slope, el.b, el.c, r.current - r.slope * bc)
          stamp(el.b, el.e, f.slope / el.bf, el.b, el.e, (f.current - f.slope * be) / el.bf)
          stamp(el.b, el.c, r.slope / el.br, el.b, el.c, (r.current - r.slope * bc) / el.br)
        } else {
          const [d, s] = v[el.d]! >= v[el.s]! ? [el.d, el.s] : [el.s, el.d]
          const vgs = v[el.g]! - v[s]!, vds = v[d]! - v[s]!
          const m = channel(vgs, vds, el.vto, el.beta)
          stamp(d, s, m.gm, el.g, s, m.current - m.gm * vgs - m.gds * vds)
          stamp(d, s, m.gds, d, s, 0)
        }
      }
      if (!eliminate(a, b)) return false
      let change = 0
      for (let i = 0; i < nodes; i++) {
        if (row[i]! < 0) continue
        const step = b[row[i]!]! - v[i]!
        if (!Number.isFinite(step)) return false
        change = Math.max(change, Math.abs(step) / (1 + Math.abs(v[i]!)))
        // No jump beyond any usual supply. Late rounds take half steps: a transistor that hesitates between two states settles.
        v[i]! += Math.max(-MAX_STEP, Math.min(MAX_STEP, round > 60 ? step / 2 : step))
      }
      // Behind an open contact, the leak is so weak that rounding errors alone move the voltages by a millionth.
      if (change < (round > 60 ? 1e-5 : 1e-7) && !limited) return true
    }
    return false
  }
  const reset = () => { v.fill(0); last.fill(0) }

  if (newton(gmin, 1, 150)) return v
  // Hard start: first with a strong leak everywhere, then weaker and weaker.
  reset()
  let ok = true
  for (let leak = 1e-2; ok && leak > gmin; leak /= 10) ok = newton(leak, 1, 150)
  if (ok && newton(gmin, 1, 150)) return v
  // Last resort: raise the sources little by little.
  reset()
  ok = true
  for (let share = 0.02; ok && share < 1; share += 0.02) ok = newton(gmin, share, 150)
  return ok && newton(gmin, 1, 150) ? v : null
}
