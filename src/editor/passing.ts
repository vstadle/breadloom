import type { Point } from '../core/types.ts'
import { motionOn, play } from '../motion/motion.ts'
import { lengthOf } from './places.ts'

/** What only passes: a line that draws itself, a ring, and what React has removed, for the time it takes to leave. */

const SVG = 'http://www.w3.org/2000/svg'
const EASE = 'cubic-bezier(0.33, 0, 0.2, 1)'
const AWAY = 'cubic-bezier(0.4, 0, 1, 1)'
/** How long things take to leave a sheet, in milliseconds. `faint`: for the pass of what the layers make faint. */
export const OUT = { gone: 170, hidden: 200, wire: 200, mark: 180, outline: 140, faint: 220 } as const

export type Leaving = 'gone' | 'hidden'

export const linesOf = (el: Element): readonly SVGPathElement[] => (el instanceof SVGPathElement ? [el] : [...el.querySelectorAll('path')])

interface Weave { readonly delay?: number; readonly ms?: number; readonly backwards?: boolean; readonly out?: boolean }

/** Draws a line from one of its ends, or takes it back. Null when motion is reduced. */
export function weave(el: SVGElement, length: number, { delay = 0, ms, backwards = false, out = false }: Weave = {}): { readonly ms: number; readonly last: Animation } | null {
  if (!motionOn() || !length) return null
  let last: Animation | null = null
  const time = ms ?? Math.min(420, 160 + length * 0.5)
  for (const line of linesOf(el)) {
    const hidden = { strokeDasharray: `${length} ${length}`, strokeDashoffset: backwards ? -length : length }, whole = { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 }
    for (const a of line.getAnimations()) if (a.id === 'weave') a.cancel()
    last = line.animate(out ? [whole, hidden] : [hidden, whole], { duration: time, delay, easing: out ? AWAY : EASE, fill: out ? 'both' : 'backwards', id: 'weave' })
  }
  const ends = [...el.querySelectorAll('circle')]
  ends.forEach((c, i) => {
    const first = (i === 0) !== backwards
    if (out) c.animate([{}, { opacity: 0 }], { duration: time * 0.6, fill: 'forwards' })
    else play(c, 'weave', { opacity: 0 }, 'press', { delay: first ? delay : delay + time * 0.8, fill: 'backwards' })
  })
  return last && { ms: time, last }
}

export function shape(name: 'circle' | 'rect' | 'path', attributes: Readonly<Record<string, string | number>>): SVGElement {
  const el = document.createElementNS(SVG, name)
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v))
  return el
}

/** Shows something for the time of its animation, over the drawing. */
export function flash(over: SVGGElement, el: SVGElement, frames: Keyframe[], options: KeyframeAnimationOptions): void {
  if (!motionOn()) return
  over.append(el)
  const a = el.animate(frames, { fill: 'both', ...options })
  a.onfinish = a.oncancel = () => el.remove()
}

/** A ring that spreads from a point: a leg that enters its hole, a wire that connects. */
export function ripple(over: SVGGElement, p: Point, { delay = 0, size = 9, spark = false }: { delay?: number; size?: number; spark?: boolean } = {}): void {
  const at = `translate(${p.x}px, ${p.y}px)`
  flash(over, shape('circle', { r: size, class: spark ? 'spark' : 'ripple' }), [{ transform: `${at} scale(0.35)`, opacity: 0.95 }, { transform: `${at} scale(1.9)`, opacity: 0 }], { duration: spark ? 420 : 460, delay, easing: 'cubic-bezier(0.16, 0.8, 0.3, 1)', fill: 'backwards' })
}

/** Takes back the node that React has just removed, for the time it takes to leave. */
function takeBack(node: SVGElement | null | undefined, layer: SVGGElement): SVGGElement | null {
  if (!node || !motionOn()) return null
  const el = node.isConnected ? (node.cloneNode(true) as SVGElement) : node
  for (const n of [el, ...el.querySelectorAll('[data-id], [data-ref], [id]')]) for (const a of ['data-id', 'data-ref', 'data-plug', 'id']) n.removeAttribute(a)
  const g = document.createElementNS(SVG, 'g')
  g.append(el)
  layer.append(g)
  return g
}

const removeAfter = (g: SVGGElement, a: Animation): void => { a.onfinish = a.oncancel = () => g.remove() }

export function partLeaves(node: SVGElement | null | undefined, layer: SVGGElement, middle: Point, how: Leaving): void {
  const g = takeBack(node, layer)
  if (!g) return
  const about = (s: number) => `translate(${middle.x}px, ${middle.y}px) scale(${s}) translate(${-middle.x}px, ${-middle.y}px)`
  removeAfter(g, g.animate([{ transform: about(1), opacity: 1 }, { transform: about(how === 'gone' ? 0.6 : 0.96), opacity: 0 }], { duration: OUT[how], easing: AWAY, fill: 'both' }))
}

export function fadesAway(node: SVGElement | null | undefined, layer: SVGGElement, ms: number = OUT.mark): void {
  const g = takeBack(node, layer)
  if (g) removeAfter(g, g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-out', fill: 'both' }))
}

export function wireLeaves(node: SVGElement | null | undefined, points: readonly Point[], layer: SVGGElement, how: Leaving): void {
  if (how === 'hidden') { fadesAway(node, layer); return }
  const g = takeBack(node, layer)
  if (!g) return
  const w = weave(g, lengthOf(points), { out: true, ms: OUT.wire })
  if (w) removeAfter(g, w.last)
  else g.remove()
}
