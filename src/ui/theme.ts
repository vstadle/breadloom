import { useSyncExternalStore } from 'react'
import { motionOn } from '../motion/motion.ts'

/** The theme is on the root element, set by index.html before anything is drawn. It follows the system until the button is used. */
const system = matchMedia('(prefers-color-scheme: dark)')
const root = document.documentElement
const listeners = new Set<() => void>()

const isDark = (): boolean => root.dataset.theme === 'dark'
function apply(dark: boolean): void {
  root.dataset.theme = dark ? 'dark' : 'light'
  for (const tell of listeners) tell()
}

/** A choice is stored as long as it stands, even when the system happens to say the same. */
const stored = (): boolean => {
  try {
    return localStorage.getItem('theme') !== null
  } catch { // storage is blocked
    return false
  }
}
let chosen = stored()
system.addEventListener('change', () => { if (!chosen) apply(system.matches) })

/** The new theme spreads from the button: the browser holds a picture of the old one and uncovers the page in a growing circle. */
function spread(from: Element, change: () => void): void {
  if (!motionOn() || !document.startViewTransition) {
    change()
    return
  }
  const r = from.getBoundingClientRect()
  const x = r.left + r.width / 2, y = r.top + r.height / 2
  const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  root.classList.add('spreading') // see chrome.css: no cross-fade meanwhile
  const spreading = document.startViewTransition(change)
  spreading.ready.then(() => {
    root.animate([{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${far}px at ${x}px ${y}px)` }],
      { duration: 460, easing: 'cubic-bezier(0.35, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' })
  }).catch(() => undefined) // skipped, by a second click for instance: the theme has changed all the same
  void spreading.finished.finally(() => root.classList.remove('spreading'))
}

export function toggleTheme(from: Element): void {
  const dark = !isDark()
  chosen = dark !== system.matches // back to what the system says: follow it again
  spread(from, () => apply(dark))
  try {
    if (chosen) localStorage.setItem('theme', dark ? 'dark' : 'light')
    else localStorage.removeItem('theme')
  } catch { /* storage is blocked: the choice lasts until the page is closed */ }
}

export const useDark = (): boolean => useSyncExternalStore((tell) => {
  listeners.add(tell)
  return () => { listeners.delete(tell) }
}, isDark)
