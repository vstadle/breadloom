import { useSyncExternalStore } from 'react'
import { motionOn } from '../motion/motion.ts'
import { setting } from '../motion/setting.ts'

const dark = setting('theme', '(prefers-color-scheme: dark)', 'dark', 'light')
const root = document.documentElement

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

export const toggleTheme = (from: Element): void => dark.choose(!dark.is(), (change) => spread(from, change))

export const useDark = (): boolean => useSyncExternalStore(dark.listen, dark.is)
