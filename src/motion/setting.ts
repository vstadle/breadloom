/** False in the unit tests, which have no page. */
export const inPage = typeof document !== 'undefined'

export interface Setting {
  /** Whether the first of the two words is the one that applies. Only in a page. */
  readonly is: () => boolean
  /** For useSyncExternalStore: `tell` is called at each change, until the function it returns is. */
  readonly listen: (tell: () => void) => () => void
  /** `show` makes the change, and whatever goes with it on screen. */
  readonly choose: (yes: boolean, show?: (change: () => void) => void) => void
}

/**
 * One of two words, on the root element, set by index.html before anything is drawn. It follows the system until it is
 * chosen: `yes` is the word when the system answers to `query`. The name is the one of the attribute and of what is stored.
 */
export function setting(name: 'theme' | 'motion', query: string, yes: string, no: string): Setting {
  const system = inPage ? matchMedia(query) : null
  const listeners = new Set<() => void>()
  const apply = (to: boolean): void => {
    document.documentElement.dataset[name] = to ? yes : no
    for (const tell of listeners) tell()
  }
  /** A choice holds as long as it is stored, also while the system happens to say the same. */
  const isStored = (): boolean => { try { return localStorage.getItem(name) !== null } catch { return false } }
  let chosen = inPage && isStored()
  system?.addEventListener('change', () => { if (!chosen) apply(system.matches) })
  return {
    is: () => document.documentElement.dataset[name] === yes,
    listen(tell) {
      listeners.add(tell)
      return () => { listeners.delete(tell) }
    },
    choose(to, show = (change) => change()) {
      chosen = to !== system!.matches // the same as the system says: follow it again
      show(() => apply(to))
      try {
        if (chosen) localStorage.setItem(name, to ? yes : no)
        else localStorage.removeItem(name)
      } catch { /* storage is blocked: the choice lasts until the page is closed */ }
    },
  }
}
