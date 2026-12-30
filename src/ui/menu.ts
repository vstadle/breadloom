import { useLayoutEffect, useRef, type RefObject, type ToggleEvent } from 'react'
import { play } from '../motion/motion.ts'

/** Makes a menu grow from the button that opens it, wherever the button is. Called before the menu is on screen. */
export function growFromButton(e: ToggleEvent<HTMLElement>): void {
  const menu = e.currentTarget
  const button = document.querySelector(`[popovertarget="${menu.id}"]`)
  if (e.newState !== 'open' || !button) return
  const r = button.getBoundingClientRect(), { left, right } = getComputedStyle(menu)
  const x = r.left + r.width / 2
  // The menu holds on to one side of the window, and has no size yet.
  menu.style.transformOrigin = `${left === 'auto' ? `calc(100% - ${innerWidth - parseFloat(right) - x}px)` : `${x - parseFloat(left)}px`} -8px`
}

const topsOf = (list: RefObject<HTMLElement | null>, rows: string): Map<Element, number> =>
  new Map([...list.current!.querySelectorAll(rows)].map((r) => [r, r.getBoundingClientRect().top]))

/**
 * Lets the rows of a menu close the gap that one of them leaves, or make room for one that comes back. Call what it returns
 * at the click: where the rows are can only be read then, since a menu grows and scrolls. `count` is the number of rows.
 */
export function useClosingGap(list: RefObject<HTMLElement | null>, rows: string, count: number): () => void {
  const places = useRef<ReadonlyMap<Element, number> | null>(null)
  useLayoutEffect(() => {
    if (places.current) for (const [r, top] of topsOf(list, rows)) {
      const before = places.current.get(r)
      if (before !== undefined && before !== top) play(r, 'glide', { translate: `0 ${before - top}px` }, 'quick')
    }
    places.current = null
  }, [list, rows, count])
  return () => { places.current = topsOf(list, rows) }
}
