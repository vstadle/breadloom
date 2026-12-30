import type { ToggleEvent } from 'react'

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
