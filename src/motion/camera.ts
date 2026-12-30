import { motionOn, settleTime, springAt, SPRINGS, type Spring } from './motion.ts'

/**
 * Moves the view of a sheet. The view on screen is always the one the application knows, at every frame: a click in the
 * middle of a move lands where it is seen. A new move starts from there, with the speed of the last one.
 */

export interface View {
  readonly x: number
  readonly y: number
  readonly zoom: number
}
interface Spot {
  readonly x: number
  readonly y: number
}

/** The clock and the switch, which the tests replace. */
interface Stage {
  readonly on: () => boolean
  readonly now: () => number
  readonly frame: (draw: (time: number) => void) => void
}
const PAGE: Stage = { on: motionOn, now: () => performance.now(), frame: (draw) => void requestAnimationFrame(draw) }

/** The camera has no weight to overshoot with: it slows down and stops. */
const FAR: Spring = SPRINGS.scene
const NEAR: Spring = { ...SPRINGS.quick, bounce: 0 }
/** One notch of the wheel: nearly there in 90 ms. */
export const NOTCH: Spring = { duration: 0.12, bounce: 0 }
/** Pixels under which a move is a small one. */
const SHORT = 180

/** Time a pan let go takes to lose two thirds of its speed, in seconds. */
const FRICTION = 0.2
const SLOWEST = 140, FASTEST = 3200, STILL = 8 // pixels per second
/** A pointer that waited this long before the release holds the sheet, it doesn't throw it. In milliseconds. */
const HELD = 60
const SAMPLED = 90

/** The view zoomed around a point of the screen, which stays still. */
export function zoomed(view: View, at: Spot, zoom: number): View {
  const k = zoom / view.zoom
  return { zoom, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k }
}

/** Speeds: pixels per second, and the logarithm of the zoom, which the eye reads as regular. */
interface Speed {
  readonly x: number
  readonly y: number
  readonly s: number
}
const AT_REST: Speed = { x: 0, y: 0, s: 0 }

interface Flight {
  /** View after some seconds. */
  readonly path: (t: number) => View
  readonly to: View
  readonly seconds: number
  readonly start: number
  /** It turns around a point of the screen, so that the next notch adds up with it. */
  readonly around: boolean
}

export function createCamera(read: () => View, write: (view: View) => void, stage: Stage = PAGE) {
  let flight: Flight | null = null
  let asked = false // a frame is on its way
  let time = 0 // of the last frame drawn, in seconds from the start
  let shown: View | null = null
  let pans: { readonly t: number; readonly x: number; readonly y: number }[] = []

  const ask = (): void => {
    if (!asked) stage.frame(draw)
    asked = true
  }
  const draw = (now: number): void => {
    asked = false
    if (!flight) return
    if (read() !== shown) { // something else has set the view: it wins
      flight = null
      return
    }
    time = Math.max(time, (now - flight.start) / 1000)
    const over = time >= flight.seconds
    shown = over ? flight.to : flight.path(time)
    if (over) flight = null
    else ask()
    write(shown)
  }

  const speed = (): Speed => {
    if (!flight) return AT_REST
    const h = 1e-3, a = flight.path(Math.max(0, time - h)), b = flight.path(time + h), dt = time < h ? time + h : 2 * h
    return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt, s: Math.log(b.zoom / a.zoom) / dt }
  }

  const fly = (path: Flight['path'], to: View, seconds: number, around = false): void => {
    flight = { path, to, seconds, around, start: stage.now() }
    time = 0
    shown = read()
    ask()
  }

  /** What is left of an earlier speed: it carries the view a little further, and dies out with the spring. */
  const carried = (spring: Spring, t: number): number => springAt(spring, t, 1).x - springAt(spring, t, 0).x

  const stop = (): void => { flight = null }
  const jump = (to: View): void => {
    stop()
    write(to)
  }

  const glide = (to: View, spring?: Spring): void => {
    const from = read()
    pans = []
    if (!stage.on()) return jump(to)
    const ln = Math.log(to.zoom / from.zoom), k = to.zoom / from.zoom
    const chosen = spring ?? (Math.hypot(to.x - from.x, to.y - from.y) + Math.abs(ln) * 600 < SHORT ? NEAR : FAR)
    if (!flight && to.x === from.x && to.y === from.y && to.zoom === from.zoom) return
    const v = speed()
    // Everything on the sheet goes straight to its new place: the shift follows the zoom, which grows by equal ratios.
    const share = (p: number) => (Math.abs(ln) < 1e-4 ? p : (Math.exp(ln * p) - 1) / (k - 1))
    fly((t) => {
      const p = springAt(chosen, t).x, u = share(p), more = carried(chosen, t)
      return { x: from.x + (to.x - from.x) * u + v.x * more, y: from.y + (to.y - from.y) * u + v.y * more, zoom: from.zoom * Math.exp(ln * p + v.s * more) }
    }, to, settleTime(chosen))
  }

  return {
    /** Where the view is going, or where it is. */
    aimed: (): View => flight?.to ?? read(),
    moving: (): boolean => flight !== null,
    stop,
    jump,
    glide,

    /** Zooms around a point of the screen. Notches that follow one another add up. `bump` is the kick felt at the end of the zoom. */
    turn(at: Spot, factor: number, limits: readonly [number, number], spring: Spring): void {
      const from = read()
      const base = flight?.around ? flight.to.zoom : from.zoom
      const goal = Math.min(Math.max(base * factor, limits[0]), limits[1])
      if (!stage.on()) return jump(zoomed(from, at, goal))
      const ln = Math.log(goal / from.zoom)
      const v = speed().s + (goal === base ? Math.sign(Math.log(factor)) * 1.6 : 0) // nothing left to zoom: it gives a little, then comes back
      fly((t) => zoomed(from, at, from.zoom * Math.exp(ln * springAt(spring, t).x + v * carried(spring, t))), zoomed(from, at, goal), settleTime(spring), true)
    },

    /** Moves with the hand. */
    pan(dx: number, dy: number): void {
      stop()
      const view = read(), now = stage.now()
      pans = [...pans.filter((p) => now - p.t < SAMPLED), { t: now, x: dx, y: dy }]
      write({ ...view, x: view.x + dx, y: view.y + dy })
    },
    /** The hand is put down on the sheet. */
    hold(): void {
      stop()
      pans = []
    },
    /** The hand lets go: the sheet goes on with its speed, and slows down. */
    release(): void {
      const now = stage.now(), last = pans.at(-1), first = pans[0]
      const moved = pans.slice(1)
      pans = []
      if (!stage.on() || !last || !first || !moved.length || now - last.t > HELD) return
      const dt = (now - first.t) / 1000
      const vx = moved.reduce((s, p) => s + p.x, 0) / dt, vy = moved.reduce((s, p) => s + p.y, 0) / dt
      const pace = Math.hypot(vx, vy)
      if (pace < SLOWEST) return
      const k = Math.min(1, FASTEST / pace), from = read()
      const at = (gone: number): View => ({ ...from, x: from.x + vx * k * FRICTION * gone, y: from.y + vy * k * FRICTION * gone })
      fly((t) => at(1 - Math.exp(-t / FRICTION)), at(1), FRICTION * Math.log((pace * k) / STILL))
    },

    /** Comes in with a small zoom, around a point of the screen. */
    enter(to: View, at: Spot): void {
      if (!stage.on()) return jump(to)
      jump(zoomed(to, at, to.zoom * 0.94))
      glide(to, { ...SPRINGS.base, bounce: 0 })
    },
  }
}
