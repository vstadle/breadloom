import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { currentsOf, GMIN, solve, VT, type Element } from '../src/simulation/solver.ts'

/** Random numbers that are the same at every run, so that a failure can be replayed. */
function dice(seed: number) {
  let s = seed
  const next = () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! }
}

const NODES = 8
/** A few sources and many parts thrown between the nodes. Every node leads to the ground, so that all are defined. */
function randomCircuit(seed: number): Element[] {
  const d = dice(seed)
  const node = () => d.below(NODES)
  const ohms = () => d.pick([1, 47, 220, 1e3, 4.7e3, 1e4, 1e5, 1e6])
  const elements: Element[] = []
  for (let n = 1; n < NODES; n++) elements.push({ t: 'R', a: n, b: d.below(n), ohms: ohms() })
  for (let i = 0; i < 1 + d.below(3); i++) elements.push({ t: 'V', plus: 1 + d.below(NODES - 1), minus: d.next() < 0.7 ? 0 : node(), volts: d.pick([1.5, 3.3, 5, 9, 12]), ohms: d.pick([0.01, 0.1, 25, 40]) })
  for (let i = 0; i < 3 + d.below(6); i++) {
    const [a, b, c] = [node(), node(), node()]
    if (a === b || b === c || a === c) continue
    const kind = d.below(5)
    if (kind === 0) elements.push({ t: 'R', a, b, ohms: ohms() })
    else if (kind <= 2) elements.push({ t: 'D', a, k: b, ...d.pick([{ is: 1e-18, n: 2 }, { is: 2.52e-9, n: 1.752 }, { is: 3e-26, n: 2 }]) })
    else if (kind === 3) elements.push({ t: 'Q', c: a, b, e: c, is: 1e-14, bf: 200, br: 3 })
    else elements.push({ t: 'M', d: a, g: b, s: c, vto: d.pick([1.6, 2.1, 3.3]), beta: d.pick([0.25, 2, 10]) })
  }
  return elements.filter((e) => e.t !== 'V' || e.plus !== e.minus)
}

function netlist(elements: readonly Element[]): string {
  const lines = elements.flatMap((e, i) => {
    switch (e.t) {
      case 'R': return [`R${i} ${e.a} ${e.b} ${e.ohms}`]
      case 'V': return [`V${i} x${i} ${e.minus} ${e.volts}`, `RV${i} x${i} ${e.plus} ${e.ohms}`]
      case 'D': return [`D${i} ${e.a} ${e.k} MD${i}`, `.model MD${i} D(IS=${e.is} N=${e.n})`]
      case 'Q': return [`Q${i} ${e.c} ${e.b} ${e.e} MQ${i}`, `.model MQ${i} NPN(IS=${e.is} BF=${e.bf} BR=${e.br})`]
      // The bulk goes to the most negative place, to leave only the channel: the diode of a real part is added apart.
      case 'M': return [`M${i} ${e.d} ${e.g} ${e.s} bulk MM${i} W=1u L=1u`, `.model MM${i} NMOS(LEVEL=1 VTO=${e.vto} KP=${e.beta} GAMMA=0 IS=1e-30)`]
    }
  })
  const nodes = Array.from({ length: NODES - 1 }, (_, i) => `v(${i + 1})`)
  return ['random circuit', 'VB bulk 0 -100', ...lines, `.options gmin=${GMIN} reltol=1e-7 abstol=1e-15 vntol=1e-9 itl1=1000`, '.control', 'op', ...nodes.map((v) => `print ${v}`), 'quit', '.endc', '.end', ''].join('\n')
}

function ngspice(elements: readonly Element[], file: string): number[] | null {
  writeFileSync(file, netlist(elements))
  const { stdout } = spawnSync('ngspice', ['-b', file], { encoding: 'utf8', timeout: 10_000 })
  const found = [...stdout.matchAll(/^v\((\d+)\) = (\S+)/gm)].map((m) => Number(m[2]))
  return found.length === NODES - 1 ? found : null
}

const GROUND = new Set([0])

describe('solver', () => {
  it('finds a steady state where the currents cancel out at every node', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const elements = randomCircuit(seed)
      const v = solve(NODES, GROUND, elements)
      expect(v, `circuit ${seed}`).not.toBeNull()
      const sum = new Array<number>(NODES).fill(0)
      let largest = 0
      for (const e of elements) {
        const ends = e.t === 'R' ? [e.a, e.b] : e.t === 'V' ? [e.plus, e.minus] : e.t === 'D' ? [e.a, e.k] : e.t === 'Q' ? [e.c, e.b, e.e] : [e.d, e.g, e.s]
        currentsOf(e, v!).forEach((i, end) => { sum[ends[end]!]! += i; largest = Math.max(largest, Math.abs(i)) })
      }
      for (const s of sum.slice(1)) expect(Math.abs(s), `circuit ${seed}`).toBeLessThan(1e-9 + largest * 1e-6)
    }
  })

  it('settles when only the leak holds a part of the circuit, like a battery behind an open switch', () => {
    const red = { is: 0.01 / Math.exp((1.95 - 0.06) / (2 * VT)), n: 2 }
    for (const volts of [1.5, 3, 4.5, 9, 12]) {
      for (const ohms of [47, 220, 1e3, 1e4]) {
        // The battery first, as in the application: the order of the nodes changes the rounding.
        const parts: Element[] = [{ t: 'V', plus: 0, minus: 1, volts, ohms: 0.1 }, { t: 'R', a: 0, b: 2, ohms }, { t: 'R', a: 2, b: 4, ohms: 6 }, { t: 'D', a: 4, k: 3, ...red }]
        for (const leak of [GMIN, 1e-9]) expect(solve(5, new Set([3]), parts, leak), `${volts} V, ${ohms} Ω`).not.toBeNull()
      }
    }
  })

  const installed = spawnSync('ngspice', ['--version']).status === 0
  it.skipIf(!installed)('agrees with ngspice on random circuits', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'breadloom-'))
    let compared = 0
    const wrong: string[] = []
    for (let seed = 1; seed <= 150; seed++) {
      const elements = randomCircuit(seed)
      const theirs = ngspice(elements, join(dir, 'circuit.cir'))
      if (!theirs) continue // ngspice itself gives up on a few of them
      compared++
      const ours = solve(NODES, GROUND, elements)!
      const gap = Math.max(...theirs.map((v, i) => Math.abs(v - ours[i + 1]!)))
      if (gap > 1e-3) wrong.push(`circuit ${seed}: ${gap.toFixed(4)} V`)
    }
    rmSync(dir, { recursive: true })
    expect(wrong).toEqual([])
    expect(compared).toBeGreaterThan(130)
  })
})
