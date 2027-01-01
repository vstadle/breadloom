import { useSyncExternalStore } from 'react'

/**
 * Where the bar and the two columns leave no room for a sheet. A phone held sideways is wide enough, but too low, and nothing
 * on it can move the sheet. Computers only, on purpose: the sheet is drawn on with a mouse or a touchpad.
 */
const query = matchMedia('(width < 680px), (width < 960px) and (height < 480px) and (hover: none)')
const listen = (told: () => void) => {
  query.addEventListener('change', told)
  return () => query.removeEventListener('change', told)
}

/** True when the message of ui/TooSmall.tsx covers the application. */
export const isTooSmall = (): boolean => query.matches
export const useTooSmall = (): boolean => useSyncExternalStore(listen, isTooSmall)
