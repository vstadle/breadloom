import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alongWith, coverOf, isMoving, moveBack, movingKeys, nowOf, pairUp, softPath, stopMoving } from '../src/motion/mover.ts'

const p = (x: number, y: number) => ({ x, y })

describe('springs that move things on the sheet', () => {
  let now = 1000, asked: ((t: number) => void)[] = []
  /** A page without a page: its clock is moved by hand, one frame at a time. */
  const run = (ms: number, step = 10) => {
    for (const end = now + ms; now < end;) {
      now += step
      const draws = asked
      asked = []
      for (const d of draws) d(now)
    }
  }
  /** Moves something, and keeps what was drawn. */
  const start = (key: string, offsets: readonly number[], speeds: readonly number[] | null = null, delay = 0) => {
    const seen: number[][] = [], ended = vi.fn()
    moveBack(key, 'base', offsets, speeds, (o) => { seen.push([...o]) }, ended, delay)
    return { seen, ended, last: () => seen.at(-1)! }
  }
  beforeEach(() => {
    vi.stubGlobal('performance', { now: () => now })
    vi.stubGlobal('requestAnimationFrame', (draw: (t: number) => void) => asked.push(draw))
  })
  afterEach(() => {
    run(3000) // nothing is left for the next test
    vi.unstubAllGlobals()
  })

  it('draw the old place at once, end once, and ask for frames only while something moves', () => {
    const a = start('a', [100, -40])
    expect(a.seen).toEqual([[100, -40]])
    expect([isMoving('a'), movingKeys(), asked.length]).toEqual([true, ['a'], 1])
    run(200)
    expect(a.last()[1]! / a.last()[0]!).toBeCloseTo(-0.4, 9) // all its distances get shorter together
    expect(a.ended).not.toHaveBeenCalled()
    run(2000)
    expect(Math.abs(a.last()[0]!)).toBeLessThan(0.5)
    expect(a.ended).toHaveBeenCalledTimes(1)
    expect([isMoving('a'), nowOf('a'), movingKeys(), asked.length]).toEqual([false, null, [], 0])
  })

  it('wait for their turn at the old place', () => {
    const a = start('a', [100], null, 100), b = start('b', [100])
    run(100)
    expect(a.seen.every(([x]) => x === 100)).toBe(true)
    expect(b.last()[0]).toBeLessThan(60)
    run(200)
    expect(a.last()[0]).toBeCloseTo(b.seen.at(-11)![0]!, 9) // the same way, 100 ms later
  })

  it('go on after an interruption as if nothing had happened, when they still go to the same place', () => {
    const a = start('a', [100, 30]), b = start('b', [100, 30])
    run(110)
    const { offsets, speeds } = nowOf('a')!
    expect(offsets).toEqual(a.last())
    expect(speeds[0]).toBeLessThan(-200) // in full move, in pixels per second
    const again = start('a', offsets, speeds)
    for (let i = 0; i < 25; i++) {
      run(10)
      again.last().forEach((x, k) => expect(x).toBeCloseTo(b.last()[k]!, 9))
    }
    expect(a.ended).not.toHaveBeenCalled() // the first move is forgotten, the new one ends in its place
    run(2000)
    expect([again.ended.mock.calls.length, b.ended.mock.calls.length]).toEqual([1, 1])
  })

  it('jump neither in place nor in speed when they are sent elsewhere halfway', () => {
    const a = start('a', [100])
    run(100, 1)
    const { offsets, speeds } = nowOf('a')!, before = a.last()[0]! - a.seen.at(-2)![0]!
    // The new place is 250 further: on screen, the thing is where it was.
    const b = start('a', [offsets[0]! + 250], speeds)
    expect(b.seen[0]![0]! - 250).toBeCloseTo(a.last()[0]!, 9)
    expect(nowOf('a')!.offsets[0]).toBeCloseTo(offsets[0]! + 250, 9)
    expect(nowOf('a')!.speeds[0]).toBeCloseTo(speeds[0]!, 9)
    run(1, 1)
    const after = b.last()[0]! - b.seen[0]![0]!
    expect(before).toBeLessThan(-0.2)
    expect(Math.abs(after - before)).toBeLessThan(0.1) // pixels, in a millisecond
    // Without its speed it would nearly stop.
    const c = start('a', [offsets[0]! + 250])
    run(1, 1)
    expect(Math.abs(c.last()[0]! - c.seen[0]![0]!)).toBeLessThan(Math.abs(after) / 2)
  })

  it('are forgotten without a word when they are stopped', () => {
    const a = start('a', [100])
    run(50)
    const drawn = a.seen.length
    expect([stopMoving('a'), stopMoving('a'), isMoving('a')]).toEqual([true, false, false])
    run(1000)
    expect(a.seen.length).toBe(drawn)
    expect(a.ended).not.toHaveBeenCalled()
  })
})

describe('lines that turn into each other', () => {
  it('are cut at the corners of both', () => {
    expect(pairUp([p(0, 0), p(10, 0)], [p(0, 0), p(4, 0), p(4, 6)])).toEqual({
      at: [0, 0.4, 1], from: [p(0, 0), p(4, 0), p(10, 0)], to: [p(0, 0), p(4, 0), p(4, 6)],
    })
    const both = pairUp([p(0, 0), p(0, 4), p(4, 4)], [p(0, 0), p(6, 0), p(6, 2)])
    expect(both).toEqual({ at: [0, 0.5, 0.75, 1], from: [p(0, 0), p(0, 4), p(2, 4), p(4, 4)], to: [p(0, 0), p(4, 0), p(6, 0), p(6, 2)] })
  })
  it('may start from a single point', () => {
    expect(pairUp([p(5, 5), p(5, 5)], [p(0, 0), p(4, 0)])).toEqual({ at: [0, 1], from: [p(5, 5), p(5, 5)], to: [p(0, 0), p(4, 0)] })
  })
  it('take the speeds of their points with them', () => {
    expect(alongWith([p(0, 0), p(10, 0)], [p(0, 0), p(8, -4)], [0, 0.25, 1])).toEqual([p(0, 0), p(2, -1), p(8, -4)])
  })
})

describe('the path of a line on its way', () => {
  it('has soft corners, never longer than half of a side', () => {
    const line = [p(0, 0), p(10, 0), p(10, 4)]
    expect(softPath(line, 0)).toBe('M0.0 0.0L10.0 0.0L10.0 4.0')
    expect(softPath(line, 3)).toBe('M0.0 0.0L7.0 0.0Q10.0 0.0 10.0 2.0L10.0 4.0')
  })
  it('leaves out the points that touch', () => {
    expect(softPath([p(0, 0), p(0, 0), p(6, 0), p(6, 0.005)], 3)).toBe('M0.0 0.0L6.0 0.0')
    expect(softPath([p(5, 5), p(5, 5)], 3)).toBe('M5.0 5.0')
  })
})

describe('a line over others', () => {
  it('has not changed to the eye when they cover all of it', () => {
    const covered = coverOf([[p(0, 0), p(4, 0)], [p(10, 0), p(4, 0), p(4, 5)], [p(12, 0), p(20, 0)]])
    expect(covered([p(1, 0), p(9, 0)])).toBe(true) // over two lines that touch
    expect(covered([p(9, 0), p(4, 0), p(4, 3)])).toBe(true)
    expect(covered([p(8, 0), p(14, 0)])).toBe(false) // there is a hole between 10 and 12
    expect(covered([p(4, 0), p(4, 6)])).toBe(false)
    expect(covered([p(0, 1), p(4, 1)])).toBe(false)
  })
})
