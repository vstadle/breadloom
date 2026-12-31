import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motionOn, play, stop, useMotion, type Rhythm } from './motion.ts'

/** Time left on screen to what leaves, in milliseconds: as long as its way out in the style sheets. */
export const LEAVES = {
  usual: 130, // --leave in tokens.css
  dialog: 170, // chrome.css
  contact: 200, // current.css
  dragLabel: 260, // .drag-label in panels.css
  fold: 300, // .fold.closing in panels.css
  light: 320, // of a LED: the eye keeps the light longer than the wire keeps the current
} as const

interface Shown<T> {
  readonly item: T
  readonly key: string
  /** Already gone for the application: only its way out is left to show. Give it `inert` and no handler that matters. */
  readonly leaving: boolean
}

/**
 * Keeps what has just been removed for the time it takes to leave, at the place it had. React removes at once, which leaves
 * nothing to animate. When motion is reduced, or for something that comes back, nothing is kept.
 */
export function useLeaving<T>(items: readonly T[], keyOf: (item: T) => string, ms: number = LEAVES.usual): readonly Shown<T>[] {
  const keys = items.map(keyOf), id = JSON.stringify(keys)
  const last = useRef(items) // as they were on screen just before
  const [state, setState] = useState<{ readonly id: string; readonly leaving: readonly { readonly item: T; readonly key: string; readonly at: number }[] }>({ id, leaving: [] })
  let { leaving } = state
  if (state.id !== id) {
    const here = new Set(keys)
    // oxlint-disable-next-line react/refs -- the list of the last render on screen is exactly what is needed
    const gone = motionOn() ? last.current.map((item, at) => ({ item, key: keyOf(item), at })).filter((g) => !here.has(g.key)) : []
    leaving = [...leaving.filter((g) => !here.has(g.key) && !gone.some((o) => o.key === g.key)), ...gone]
    setState({ id, leaving }) // while rendering: React starts over with it, before anything reaches the screen
  }
  useLayoutEffect(() => { last.current = items })
  useEffect(() => {
    if (!leaving.length) return
    const timer = setTimeout(() => setState((s) => (s.leaving === leaving ? { ...s, leaving: [] } : s)), ms)
    return () => clearTimeout(timer)
  }, [leaving, ms])
  const out: Shown<T>[] = items.map((item, i) => ({ item, key: keys[i]!, leaving: false }))
  for (const g of leaving) out.splice(Math.min(g.at, out.length), 0, { item: g.item, key: g.key, leaving: true })
  return out
}

/** The same for one thing that is there or not: a dialog, a box over the sheet. */
export function useLeavingOne<T>(item: T | null | undefined, ms: number = LEAVES.usual): { readonly item: T; readonly leaving: boolean } | null {
  const [one] = useLeaving(item === null || item === undefined ? [] : [item], () => 'one', ms)
  return one ?? null
}

/**
 * The last value once the change it comes with is on screen: for what is long to draw and can follow a moment later, without
 * holding back the first image. The page keeps answering in the meantime. When motion is reduced, the value itself.
 */
export function useNextFrame<T>(value: T): T {
  const now = !useMotion()
  const [late, setLate] = useState(value)
  useEffect(() => {
    if (late === value) return
    let timer = 0
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => startTransition(() => setLate(() => value))) })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [late, value])
  return now ? value : late
}

/** Rows followed at once. The others are out of sight, or too many to be watched. */
const FOLLOWED = 60
const STEP = 14 // milliseconds between two rows that come together
const STEPS = 10

interface Place {
  readonly el: HTMLElement
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}
interface Ways {
  readonly rhythm?: Rhythm
  /** What a new row comes from, one after the other in short steps. Left out, it is just there. */
  readonly enter?: Keyframe
  /** What a removed row goes to, where it was, over the others that already take its place. */
  readonly leave?: Keyframe
}

/** Where the rows are inside the box, as they are seen: in the middle of a move, not at its end. */
function placesIn(box: HTMLElement): Map<string, Place> {
  const origin = box.getBoundingClientRect()
  const found = new Map<string, Place>()
  for (const el of box.querySelectorAll<HTMLElement>('[data-glide]')) {
    if (el.closest('[inert], .off')) continue // on its way out, or kept aside for the other view
    const r = el.getBoundingClientRect()
    found.set(el.dataset.glide!, { el, x: r.left - origin.left + box.scrollLeft, y: r.top - origin.top + box.scrollTop, w: r.width, h: r.height })
  }
  return found
}

/** Puts a removed row back for the time it takes to leave, out of the way of the others and of the application. */
function letGo(box: HTMLElement, { el, x, y, w, h }: Place, leave: Keyframe): void {
  let ghosts = box.querySelector<HTMLElement>(':scope > .ghosts')
  if (!ghosts) {
    ghosts = document.createElement(box.localName === 'ul' ? 'li' : 'div')
    ghosts.className = 'ghosts'
    ghosts.inert = true
    ghosts.setAttribute('aria-hidden', 'true')
    box.append(ghosts)
  }
  el.removeAttribute('data-glide')
  Object.assign(el.style, { position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, margin: '0', translate: 'none' })
  ghosts.append(el)
  const way = el.animate([{}, leave], { duration: LEAVES.usual, easing: 'ease-out', fill: 'forwards' })
  way.onfinish = way.oncancel = () => {
    el.remove()
    if (!ghosts.childElementCount) ghosts.remove()
  }
}

/**
 * Rows that change place glide to the new one instead of jumping: a list that is sorted, a row that goes to another layer.
 * Give each row a `data-glide` with its own key, and the box `position: relative`. `when` is what may move them: they are
 * only measured when it changes, while the old list is still on screen, so that a move that is interrupted goes on from there.
 */
export function useGlide(list: RefObject<HTMLElement | null>, when: unknown, { rhythm = 'quick', enter, leave }: Ways = {}): void {
  const before = useRef<{ when: unknown; places: Map<string, Place> | null }>({ when, places: null })
  /* oxlint-disable react/refs -- the list still on screen is measured here on purpose: after this render, it is gone */
  if (before.current.when !== when) before.current = { when, places: motionOn() && list.current ? placesIn(list.current) : null }
  /* oxlint-enable react/refs */
  useLayoutEffect(() => {
    const box = list.current, { places: old } = before.current
    before.current.places = null
    if (!box || !old) return
    // Everything is measured first, and moved after: the browser lays the page out once.
    for (const { el } of old.values()) stop(el, 'glide') // where it goes, not where it is
    const now = placesIn(box)
    const [top, bottom] = [box.scrollTop - 40, box.scrollTop + box.clientHeight + 40]
    const seen = (y: number) => y > top && y < bottom
    const moved = new Map<Element, { x: number; y: number }>()
    const moves: (() => void)[] = []
    let followed = 0, come = 0
    for (const [key, { el, x, y }] of now) {
      const from = old.get(key)
      if (!from) {
        const delay = Math.min(come, STEPS) * STEP
        if (enter && seen(y) && followed++ < FOLLOWED) {
          come++
          moves.push(() => play(el, 'glide', enter, rhythm, { delay, fill: 'backwards' }))
        }
        continue
      }
      // Inside something that moves too, only its own share is left to do.
      const up = moved.get(el.parentElement!.closest('[data-glide]') ?? box)
      const by = { x: from.x - x, y: from.y - y }
      moved.set(el, by)
      const [dx, dy] = [by.x - (up?.x ?? 0), by.y - (up?.y ?? 0)]
      if (Math.hypot(dx, dy) > 0.5 && (seen(y) || seen(from.y)) && followed++ < FOLLOWED) moves.push(() => play(el, 'glide', { translate: `${dx}px ${dy}px` }, rhythm))
    }
    let left = 0
    if (leave) for (const [key, place] of old) if (!now.has(key) && !place.el.isConnected && seen(place.y) && left++ < FOLLOWED) moves.push(() => letGo(box, place, leave))
    for (const move of moves) move()
  }, [list, when, rhythm, enter, leave])
}
