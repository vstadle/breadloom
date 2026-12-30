import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { motionOn, settleTime, springAt, springEasing, SPRINGS, type Rhythm } from '../src/motion/motion.ts'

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
