import { useSyncExternalStore } from 'react'

/** The theme is on the root element, set by index.html before anything is drawn. It follows the system until the button is used. */
const system = matchMedia('(prefers-color-scheme: dark)')
const root = document.documentElement
const listeners = new Set<() => void>()

const isDark = (): boolean => root.dataset.theme === 'dark'
function apply(dark: boolean): void {
  root.dataset.theme = dark ? 'dark' : 'light'
  for (const tell of listeners) tell()
}

let chosen = isDark() !== system.matches
system.addEventListener('change', () => { if (!chosen) apply(system.matches) })

export function toggleTheme(): void {
  const dark = !isDark()
  chosen = dark !== system.matches // back to what the system says: follow it again
  apply(dark)
  try {
    if (chosen) localStorage.setItem('theme', dark ? 'dark' : 'light')
    else localStorage.removeItem('theme')
  } catch { /* storage is blocked: the choice lasts until the page is closed */ }
}

export const useDark = (): boolean => useSyncExternalStore((tell) => {
  listeners.add(tell)
  return () => { listeners.delete(tell) }
}, isDark)
