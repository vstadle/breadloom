import { useSyncExternalStore } from 'react'

/**
 * How the interface moves. The rules, taken from Apple's guidelines (Motion, Accessibility):
 * - a motion says something: where a thing comes from, that a click was heard, what is connected to what;
 * - nobody waits for it: the change is made at once, the motion only shows it, and the next action interrupts it;
 * - it is short, and the more often it is seen, the shorter and the smaller;
 * - it can be turned off. Then things fade or are just there, and nothing moves by itself.
 */

// --------------------------------------------------------------------------------------------- full or reduced

const inPage = typeof document !== 'undefined'
const system = inPage ? matchMedia('(prefers-reduced-motion: reduce)') : null
const listeners = new Set<() => void>()

/**
 * False when motion is reduced, and outside a page. The answer is on the root element, set by index.html before anything is
 * drawn. It follows the system until the switch is used.
 */
export const motionOn = (): boolean => inPage && document.documentElement.dataset.motion !== 'reduced'

function apply(on: boolean): void {
  document.documentElement.dataset.motion = on ? 'full' : 'reduced'
  for (const tell of listeners) tell()
}
/** A choice holds as long as it is stored, also while the system happens to say the same. */
const isStored = (): boolean => { try { return localStorage.getItem('motion') !== null } catch { return false } }
let chosen = inPage && isStored()
system?.addEventListener('change', () => { if (!chosen) apply(!system.matches) })

export function setMotion(on: boolean): void {
  chosen = on === system!.matches // the same as the system says: follow it again
  apply(on)
  try {
    if (chosen) localStorage.setItem('motion', on ? 'full' : 'reduced')
    else localStorage.removeItem('motion')
  } catch { /* storage is blocked: the choice lasts until the page is closed */ }
}

export const useMotion = (): boolean => useSyncExternalStore((tell) => {
  listeners.add(tell)
  return () => { listeners.delete(tell) }
}, motionOn)

// ------------------------------------------------------------------------------------------------------ springs

/**
 * A spring as Apple describes them: how long the move seems to take, in seconds, and how much it overshoots, from 0 (not at
 * all) to 1. A spring has no fixed end: it is what makes a move that is interrupted go on naturally.
 */
export interface Spring {
  readonly duration: number
  readonly bounce: number
}

/** The rhythm of the whole interface. The same names exist in tokens.css. */
export const SPRINGS = {
  /** A press, a hover, a check mark. */
  press: { duration: 0.18, bounce: 0.2 },
  /** What is small or seen all the time: a menu, a row, a chosen button. */
  quick: { duration: 0.28, bounce: 0.12 },
  /** A panel, a dialog, a part that moves on the sheet. */
  base: { duration: 0.42, bounce: 0.18 },
  /** A small object that lands: a part put down, a badge. */
  lively: { duration: 0.45, bounce: 0.38 },
  /** The whole scene: the camera, one view that becomes the other. */
  scene: { duration: 0.6, bounce: 0 },
} as const satisfies Record<string, Spring>
export type Rhythm = keyof typeof SPRINGS

/** Position (from 0 to 1) and speed of a spring after `t` seconds, when it starts with the speed `v`. */
export function springAt({ duration, bounce }: Spring, t: number, v = 0): { readonly x: number; readonly v: number } {
  const w = (2 * Math.PI) / duration, z = 1 - bounce
  const x0 = -1 // distance left
  if (z >= 1) {
    const b = v + w * x0, e = Math.exp(-w * t)
    return { x: 1 + (x0 + b * t) * e, v: (b - w * (x0 + b * t)) * e }
  }
  const wd = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * t)
  const b = (v + z * w * x0) / wd
  const cos = Math.cos(wd * t), sin = Math.sin(wd * t)
  return { x: 1 + e * (x0 * cos + b * sin), v: e * ((b * wd - z * w * x0) * cos - (x0 * wd + z * w * b) * sin) }
}

/** Time after which a spring no longer visibly moves, in seconds. */
export function settleTime(spring: Spring): number {
  const step = 1 / 120
  let last = 0
  for (let t = 0; t < 3; t += step) if (Math.abs(springAt(spring, t).x - 1) > 0.002) last = t
  return Math.round((last + step) * 1000) / 1000
}

/** The same spring as a CSS easing, to use over settleTime. */
export function springEasing(spring: Spring, points = 32): string {
  const end = settleTime(spring)
  const values = Array.from({ length: points + 1 }, (_, i) => (i === points ? 1 : springAt(spring, (i / points) * end).x))
  return `linear(${values.map((x) => +x.toFixed(4)).join(', ')})`
}

const timings = new Map<Rhythm, { readonly duration: number; readonly easing: string }>()
/** Timing of a rhythm for Element.animate, in milliseconds. */
export function timing(rhythm: Rhythm): { readonly duration: number; readonly easing: string } {
  let t = timings.get(rhythm)
  if (!t) timings.set(rhythm, (t = { duration: settleTime(SPRINGS[rhythm]) * 1000, easing: springEasing(SPRINGS[rhythm]) }))
  return t
}

/** What play() started, by name. Asking an element for its animations makes the browser work out the styles of the whole page. */
const played = new WeakMap<Element, Map<string, Animation>>()

/** Ends what an element was doing under this name. */
export function stop(el: Element, name: string): void {
  played.get(el)?.get(name)?.cancel()
  played.get(el)?.delete(name)
}

/**
 * Moves an element from somewhere to where it is. Whatever it was doing under the same name stops, and the new move starts
 * from what is on screen. Null when motion is reduced: the element is already in its place.
 */
export function play(el: Element, name: string, from: Keyframe | Keyframe[], rhythm: Rhythm = 'base', options: KeyframeAnimationOptions = {}): Animation | null {
  if (!motionOn()) return null
  stop(el, name)
  const animation = el.animate(Array.isArray(from) ? from : [from, {}], { ...timing(rhythm), ...options, id: name })
  if (!played.has(el)) played.set(el, new Map())
  played.get(el)!.set(name, animation)
  return animation
}
