import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { motionOn, settleTime, springAt, springEasing, SPRINGS, type Rhythm } from '../src/motion/motion.ts'
import { moveBack, nowOf } from '../src/motion/mover.ts'

describe('springs', () => {
  it('start at rest, end in place, and overshoot by their bounce only', () => {
    for (const s of Object.values(SPRINGS)) {
      expect(springAt(s, 0)).toEqual({ x: 0, v: 0 })
      expect(springAt(s, settleTime(s)).x).toBeCloseTo(1, 2)
      const top = Math.max(...Array.from({ length: 400 }, (_, i) => springAt(s, i / 200).x))
      if (s.bounce === 0) expect(top).toBeLessThanOrEqual(1)
      else expect(top).toBeLessThan(1 + s.bounce / 2)
    }
  })
  it('go on from the speed they had when they are interrupted', () => {
    const { v } = springAt(SPRINGS.base, 0.1)
    expect(springAt(SPRINGS.scene, 0, v).v).toBeCloseTo(v, 6)
    const h = 1e-6
    for (const s of Object.values(SPRINGS)) for (const t of [0.05, 0.2]) expect(springAt(s, t, 3).v).toBeCloseTo((springAt(s, t + h, 3).x - springAt(s, t - h, 3).x) / (2 * h), 3)
  })
  it('never make anyone wait: all over in less than a second', () => {
    for (const s of Object.values(SPRINGS)) expect(settleTime(s)).toBeLessThan(0.9)
    expect(settleTime(SPRINGS.press)).toBeLessThan(0.3)
  })
  it('are the same in the style sheet', () => {
    const css = readFileSync(new URL('../src/motion/tokens.css', import.meta.url), 'utf8')
    for (const name of Object.keys(SPRINGS) as Rhythm[]) {
      expect(css).toContain(`--${name}: ${Math.round(settleTime(SPRINGS[name]) * 1000)}ms ${springEasing(SPRINGS[name])};`)
    }
  })
  it('do nothing outside a page', () => expect(motionOn()).toBe(false))
})

describe('things that move on the sheet', () => {
  afterEach(() => vi.unstubAllGlobals())
  /** A page whose clock runs on while the work is being done, and whose frames are drawn by hand. */
  function page() {
    let now = 5000, asked: ((t: number) => void)[] = []
    vi.stubGlobal('performance', { now: () => (now += 3) })
    vi.stubGlobal('requestAnimationFrame', (draw: (t: number) => void) => asked.push(draw))
    return (ms: number) => {
      for (const end = now + ms; now < end;) {
        now += 16
        const draws = asked
        asked = []
        for (const d of draws) d(now)
      }
    }
  }
  it('stay together when they move together, and see each other where they are drawn', () => {
    const run = page(), part: number[] = [], wire: number[] = [], pin: number[] = []
    moveBack('part', 'base', [100], null, ([x]) => part.push(x!), () => part.push(0))
    moveBack('wire', 'base', [100], null, ([x]) => { wire.push(x!); pin.push(nowOf('part')?.offsets[0] ?? 0) }, () => wire.push(0))
    run(1000)
    expect(part.length).toBeGreaterThan(20)
    expect(wire).toEqual(part)
    expect(pin).toEqual(part.slice(0, pin.length))
    expect(part.at(-1)).toBe(0)
  })
  it('go on from where they are, with their speed, when they are sent elsewhere', () => {
    const run = page(), seen: number[] = []
    const write = ([x]: readonly number[]) => { seen.push(x!) }
    moveBack('part', 'base', [100], null, write, () => seen.push(0))
    run(100)
    const { offsets, speeds } = nowOf('part')!, last = seen.at(-1)! - seen.at(-2)!
    moveBack('part', 'base', offsets, speeds, write, () => seen.push(0))
    run(17)
    expect(seen.at(-1)! - offsets[0]!).toBeLessThan(last / 2) // no stop in between
    run(1000)
    expect(seen.at(-1)).toBe(0)
  })
})
