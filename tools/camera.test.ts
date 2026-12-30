import { describe, expect, it } from 'vitest'
import { createCamera, NOTCH, zoomed, type View } from '../src/motion/camera.ts'

const START: View = { x: 100, y: 50, zoom: 1 }
const LIMITS = [0.15, 5] as const

/** A camera whose clock is moved by hand, one frame at a time. */
function setUp(on = true) {
  let view = START, now = 0, asked: ((t: number) => void)[] = []
  const seen: View[] = []
  const camera = createCamera(() => view, (v) => { view = v; seen.push(v) }, { on: () => on, now: () => now, frame: (draw) => { asked.push(draw) } })
  return {
    camera, seen,
    view: () => view,
    put: (v: View) => { view = v },
    waiting: () => asked.length,
    run(ms: number, step = 10) {
      for (const end = now + ms; now < end;) {
        now += step
        const draws = asked
        asked = []
        for (const d of draws) d(now)
      }
    },
  }
}
const world = (v: View, x: number, y: number) => [(x - v.x) / v.zoom, (y - v.y) / v.zoom]

describe('the camera', () => {
  it('arrives exactly, and asks for frames only while it moves', () => {
    const s = setUp(), to = { x: -300, y: 420, zoom: 2.5 }
    s.camera.glide(to)
    expect(s.view()).toBe(START) // nothing before the first frame
    s.run(400)
    expect(s.camera.moving()).toBe(true)
    expect(s.waiting()).toBe(1)
    s.run(600)
    expect(s.view()).toEqual(to)
    expect([s.camera.moving(), s.waiting()]).toEqual([false, 0])
  })

  it('takes everything straight to its new place, even through a large zoom', () => {
    const s = setUp(), to = { x: -2000, y: -900, zoom: 4 }
    s.camera.glide(to)
    s.run(1000)
    for (const [x, y] of [[0, 0], [300, 200], [-150, 80]] as const) { // points of the sheet, before the zoom
      const at = (v: View) => [x * v.zoom + v.x, y * v.zoom + v.y] as const
      const a = at(START), b = at(to), length = Math.hypot(b[0] - a[0], b[1] - a[1])
      let far = 0
      for (const v of s.seen) {
        const p = at(v)
        expect(Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length).toBeLessThan(1e-6)
        const done = Math.hypot(p[0] - a[0], p[1] - a[1])
        expect(done).toBeGreaterThanOrEqual(far - 1e-6) // never back
        far = done
      }
    }
  })

  it('keeps its speed when it is sent elsewhere, and still arrives', () => {
    const s = setUp()
    s.camera.glide({ x: 1100, y: 50, zoom: 1 })
    s.run(120)
    const a = s.view()
    s.run(10)
    const b = s.view(), step = b.x - a.x
    s.camera.glide({ x: -400, y: 50, zoom: 2 })
    s.run(10)
    expect(s.view().x - b.x).toBeGreaterThan(step * 0.5) // still going the first way for a moment
    s.run(1000)
    expect(s.view()).toEqual({ x: -400, y: 50, zoom: 2 })
  })

  it('zooms around the pointer, notch after notch, without delay', () => {
    const s = setUp(), at = { x: 640, y: 380 }
    const under = world(START, at.x, at.y)
    for (let i = 0; i < 3; i++) {
      s.camera.turn(at, 1.15, LIMITS, NOTCH)
      s.run(30)
    }
    s.run(100)
    expect(s.view().zoom).toBeGreaterThan(1.15 ** 3 * 0.97) // nearly there 130 ms after the last notch
    s.run(300)
    expect(s.view().zoom).toBeCloseTo(1.15 ** 3, 9)
    for (const v of s.seen) world(v, at.x, at.y).forEach((c, i) => expect(c).toBeCloseTo(under[i]!, 6))
  })

  it('gives a little at the end of the zoom, then comes back', () => {
    const s = setUp()
    s.put({ ...START, zoom: 5 })
    s.camera.turn({ x: 0, y: 0 }, 1.15, LIMITS, NOTCH)
    s.run(400)
    const top = Math.max(...s.seen.map((v) => v.zoom))
    expect(top).toBeGreaterThan(5.05)
    expect(top).toBeLessThan(5.5)
    expect(s.view().zoom).toBe(5)
  })

  it('goes on when a pan is let go, and slows down', () => {
    const s = setUp()
    for (let i = 0; i < 10; i++) {
      s.run(10)
      s.camera.pan(12, -6)
    }
    const let_go = s.view()
    s.camera.release()
    s.run(20)
    const first = s.view().x - let_go.x
    s.run(2000)
    expect(first).toBeGreaterThan(10)
    expect(s.view().x - let_go.x).toBeGreaterThan(120)
    expect(s.view().x - let_go.x).toBeLessThan(400)
    expect((s.view().y - let_go.y) / (s.view().x - let_go.x)).toBeCloseTo(-0.5, 6)
    expect(s.camera.moving()).toBe(false)
  })

  it('stays where the hand put it when it waited, moved slowly, or comes back on the sheet', () => {
    const s = setUp()
    const throwIt = (step: number) => { for (let i = 0; i < 8; i++) { s.run(10); s.camera.pan(step, 0) } }
    throwIt(20)
    s.run(80)
    s.camera.release()
    expect(s.camera.moving()).toBe(false)
    throwIt(1)
    s.camera.release()
    expect(s.camera.moving()).toBe(false)
    throwIt(20)
    s.camera.release()
    s.run(50)
    s.camera.hold()
    const held = s.view()
    s.run(500)
    expect(s.view()).toBe(held)
  })

  it('lets go when something else sets the view', () => {
    const s = setUp()
    s.camera.glide({ x: 900, y: 50, zoom: 1 })
    s.run(50)
    const other = { x: 7, y: 7, zoom: 1 }
    s.put(other)
    s.run(500)
    expect(s.view()).toBe(other)
    expect(s.camera.moving()).toBe(false)
  })

  it('comes in from close by, toward the same point', () => {
    const s = setUp(), to = { x: 40, y: 30, zoom: 0.8 }
    s.camera.enter(to, { x: 500, y: 400 })
    expect(s.view()).toEqual(zoomed(to, { x: 500, y: 400 }, 0.8 * 0.94))
    s.run(900)
    expect(s.view()).toEqual(to)
  })

  it('is there at once when motion is reduced', () => {
    const s = setUp(false), to = { x: 5, y: 6, zoom: 3 }
    s.camera.glide(to)
    expect(s.view()).toEqual(to)
    s.camera.turn({ x: 10, y: 10 }, 1.15, LIMITS, NOTCH)
    expect(s.view()).toEqual(zoomed(to, { x: 10, y: 10 }, 3 * 1.15))
    s.camera.pan(50, 0)
    s.camera.pan(50, 0)
    s.camera.release()
    s.camera.enter(START, { x: 0, y: 0 })
    expect(s.view()).toBe(START)
    expect(s.waiting()).toBe(0)
  })
})
