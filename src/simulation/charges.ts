import { useEditor } from '../store/editor.ts'
import type { Point, Rect } from '../core/types.ts'
import { rectOf, U } from '../core/geometry.ts'
import { motionOn } from '../motion/motion.ts'

/**
 * The charges that run in the wires. One loop moves them all: each keeps its own speed, which glides to the one asked for,
 * so that a current starts, stops or turns round like something that has a weight. They are the dots of a dashed line, which
 * follow the corners by themselves.
 */

/** Below this current, in amperes, a wire is at rest: what is left is only the rounding of the calculation. */
export const LEAST = 1e-6

/**
 * Pace of a current. A LED of 5 mA and a motor of 500 mA must both be told apart from nothing: each decade counts the same.
 * 0.05 mA creeps, 5 mA walks, 100 mA runs.
 */
export function paceOf(amps: number): { readonly speed: number; readonly gap: number } {
  const decades = Math.log10(Math.abs(amps) / 5e-5)
  return { speed: Math.min(190, 16 * 1.95 ** decades), gap: Math.round(Math.max(13, Math.min(34, 25 - 3.4 * decades))) }
}

export interface Stream {
  readonly key: string
  readonly points: readonly Point[]
  /** From the first point to the last. */
  readonly amps: number
  /** Color of the wire on the breadboard, '' on the schematic. */
  readonly color: string
  /** Delay before it wakes up, in milliseconds. */
  readonly delay: number
}

interface Running {
  points: readonly Point[]
  box: Rect
  path: Path2D
  color: string
  /** Speed, distance between two charges and strength, as they are and as they are becoming. */
  speed: number
  toSpeed: number
  gap: number
  toGap: number
  alpha: number
  toAlpha: number
  phase: number
  /** Time at which it wakes up. */
  from: number
}
/** The streams of one pass of the drawing. */
interface Pass {
  readonly streams: Map<string, Running>
  /** What lies over these wires, and hides their charges too. */
  covers: readonly Rect[]
  /** 1, or the opacity of the faint layers. */
  strength: number
}

/**
 * They have a canvas of their own, over the sheet. In the drawing itself, each step makes the browser paint the whole sheet
 * again: 50 ms with Firefox, against 1 ms here.
 */
let canvas: HTMLCanvasElement | null = null
const passes = new Map<SVGGElement, Pass>()
let frame = 0, last = 0, wait = 0
/** Time constant of every change, in milliseconds: a third of a second to be there. */
const EASE = 110

function draw(): void {
  const { view, size } = useEditor.getState()
  if (!canvas || !size.width) return
  const dpr = devicePixelRatio, w = Math.round(size.width * dpr), h = Math.round(size.height * dpr)
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
  const c = canvas.getContext('2d')!
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, w, h)
  const k = view.zoom * dpr
  c.setTransform(k, 0, 0, k, view.x * dpr, view.y * dpr)
  c.lineCap = 'round'
  const seen = { x1: -view.x / (U * view.zoom), y1: -view.y / (U * view.zoom), x2: (size.width - view.x) / (U * view.zoom), y2: (size.height - view.y) / (U * view.zoom) }
  const dark = document.documentElement.dataset.theme === 'dark'
  // Seen from afar, half as many charges twice as large: they stay visible, and cost less where wires are many.
  const far = view.zoom < 0.4 ? 2 : 1
  let drawn = 0, fastest = 1
  // The faint layers are drawn first, as on the sheet.
  for (const { streams, covers, strength } of [...passes.values()].sort((a, b) => a.strength - b.strength)) {
    for (const s of streams.values()) {
      if (s.alpha < 0.01 || s.box.x2 < seen.x1 || s.box.x1 > seen.x2 || s.box.y2 < seen.y1 || s.box.y1 > seen.y2) continue
      drawn++
      fastest = Math.max(fastest, Math.abs(s.speed))
      c.globalAlpha = s.alpha * strength
      // On the schematic, a charge is wider than its thin wire. On the breadboard it runs inside, dark in the light wires.
      c.strokeStyle = !s.color ? (dark ? 'rgb(201 255 240 / 0.85)' : '#00c389') : s.color === 'white' || s.color === 'yellow' ? 'rgb(60 45 0 / 0.55)' : 'rgb(255 255 255 / 0.85)'
      c.lineWidth = (s.color ? 3 : 4.6) * far
      c.setLineDash([0, s.gap * far])
      c.lineDashOffset = -s.phase
      c.stroke(s.path)
    }
    for (const r of covers) c.clearRect(r.x1 * U, r.y1 * U, (r.x2 - r.x1) * U, (r.y2 - r.y1) * U)
  }
  // No need to draw again before something has moved by most of a pixel, nor so often when there is a lot to draw.
  wait = Math.min(100, Math.max(drawn > 60 ? 50 : 0, 700 / (fastest * view.zoom)))
}

function step(now: number): void {
  frame = requestAnimationFrame(step)
  if (now - last < wait - 4) return // half a frame early is on time
  const dt = Math.min(now - last, 100) // back from another tab: go on from there
  last = now
  const k = 1 - Math.exp(-dt / EASE)
  for (const [group, { streams }] of passes) {
    for (const [key, s] of streams) {
      s.alpha += ((now < s.from ? 0 : s.toAlpha) - s.alpha) * k
      s.speed += (s.toSpeed - s.speed) * k
      s.gap += (s.toGap - s.gap) * k
      s.phase = (s.phase + (s.speed * dt) / 1000) % (s.gap * 2e4)
      if (s.toAlpha === 0 && s.alpha < 0.02) streams.delete(key)
    }
    if (!streams.size) passes.delete(group)
  }
  draw()
  if (!passes.size) rest()
}
/** Nothing flows any more: nothing runs either. */
function rest(): void {
  cancelAnimationFrame(frame)
  frame = 0
  canvas?.remove()
  canvas = null
}
// The charges stay on their wires while the view moves, whoever moves it.
useEditor.subscribe((s, before) => { if (canvas && (s.view !== before.view || s.size !== before.size)) draw() })

/** Gives a pass the streams it must show. Those that are there already go on, at their new pace. `pathOf` draws the wires. */
export function setStreams(group: SVGGElement, list: readonly Stream[], covers: readonly Rect[], strength: number, pathOf: (points: readonly Point[]) => string): void {
  let pass = passes.get(group)
  if (!pass) {
    if (!list.length) return
    passes.set(group, (pass = { streams: new Map(), covers, strength }))
  }
  Object.assign(pass, { covers, strength })
  const { streams } = pass
  const now = performance.now()
  const asked = new Set<string>()
  let changed = false
  for (const { key, points, amps, color, delay } of list) {
    asked.add(key)
    const { speed, gap } = paceOf(amps)
    let s = streams.get(key)
    if (!s) streams.set(key, (s = { points: [], box: { x1: 0, y1: 0, x2: 0, y2: 0 }, path: new Path2D(), color, speed: 0, toSpeed: 0, gap, toGap: gap, alpha: 0, toAlpha: 1, phase: 0, from: now + delay }))
    if (s.points !== points) {
      s.points = points
      s.box = rectOf(points)
      s.path = new Path2D(pathOf(points))
      changed = true
    }
    const toSpeed = Math.sign(amps) * speed
    if (s.toSpeed !== toSpeed || s.toAlpha !== 1) changed = true
    Object.assign(s, { color, toSpeed, toGap: gap, toAlpha: 1 })
  }
  for (const [key, s] of streams) if (!asked.has(key) && s.toAlpha) { s.toAlpha = 0; s.toSpeed = 0; changed = true }
  if (!canvas) {
    canvas = document.createElement('canvas')
    canvas.className = 'charges-canvas'
    canvas.setAttribute('aria-hidden', 'true')
  }
  const svg = group.ownerSVGElement!
  if (canvas.previousSibling !== svg) svg.after(canvas) // the other view has come to the front
  if (changed) wait = 0 // a change shows at once
  if (!frame) {
    last = now
    frame = requestAnimationFrame(step)
  } else if (changed) draw()
}

/** The simulation stops: the charges slow down and fade. When their sheet goes behind the other one, they are gone at once. */
export function stopStreams(group: SVGGElement): void {
  const pass = passes.get(group)
  if (!pass) return
  const svg = group.ownerSVGElement!
  for (const s of pass.streams.values()) { s.toAlpha = 0; s.toSpeed = 0 }
  queueMicrotask(() => {
    if (svg.isConnected && svg.classList.contains('canvas') && motionOn()) return
    passes.delete(group)
    if (!passes.size) rest()
  })
}

/**
 * To call when React is about to remove an element: a copy of it, that nothing reaches any more, fades in its place. When what
 * holds it goes too, or when the element was only mounted twice, as React does while developing, nothing is left.
 */
export function leaveBehind(el: Element, ms: number): void {
  if (!motionOn() || !el.childElementCount) return
  const parent = el.parentNode!, next = el.nextSibling, copy = el.cloneNode(true) as Element
  queueMicrotask(() => {
    if (el.isConnected || !parent.isConnected) return
    copy.classList.add('left-behind')
    for (const e of [copy, ...copy.querySelectorAll('*')]) for (const a of ['data-glow', 'data-contact', 'data-id']) e.removeAttribute(a)
    parent.insertBefore(copy, next?.parentNode === parent ? next : null)
    void copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-out', fill: 'forwards' }).finished.finally(() => copy.remove())
  })
}
