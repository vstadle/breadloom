import { motionOn, SPRINGS, springEasing } from './motion.ts'

/**
 * Icons that act out what their button does: undo turns back, the bin lifts its lid. One gesture per icon, played when the
 * button is used, by a click or by the keyboard, wherever the button is.
 */

const back = springEasing(SPRINGS.lively)
/** Goes there quickly, then comes back like a spring. */
const nudge = (there: Keyframe, offset = 0.26): Keyframe[] => [{ easing: 'cubic-bezier(0.3, 0, 0.3, 1)' }, { ...there, offset, easing: back }, {}]

interface Act {
  /** Named part of the icon that moves. The whole icon when left out. */
  readonly part?: string
  readonly frames: Keyframe[]
  readonly ms?: number
}
const ACTS: Readonly<Record<string, readonly Act[]>> = {
  undo: [{ frames: nudge({ rotate: '-62deg' }) }],
  redo: [{ frames: nudge({ rotate: '62deg' }) }],
  plus: [{ frames: nudge({ scale: '1.38' }) }],
  minus: [{ frames: nudge({ scale: '0.6 1' }) }],
  fit: [
    { part: 'tl', frames: nudge({ translate: '-3px -3px' }) }, { part: 'tr', frames: nudge({ translate: '3px -3px' }) },
    { part: 'bl', frames: nudge({ translate: '-3px 3px' }) }, { part: 'br', frames: nudge({ translate: '3px 3px' }) },
  ],
  export: [{ part: 'arrow', frames: [{ easing: 'cubic-bezier(0.5, 0, 0.9, 0.5)' }, { translate: '0 -9px', opacity: 0, offset: 0.3 }, { translate: '0 9px', opacity: 0, offset: 0.301, easing: back }, {}] }],
  help: [{ frames: [{}, { rotate: '-16deg', offset: 0.22 }, { rotate: '13deg', offset: 0.5 }, { rotate: '-6deg', offset: 0.76 }, {}] }],
  trash: [{ part: 'lid', frames: nudge({ rotate: '-26deg', translate: '-1px -2.5px' }) }],
  rotate: [{ frames: [{ rotate: '-90deg', easing: back }, {}] }],
  mirror: [{ frames: [{ scale: '-1 1', easing: back }, {}] }],
  copy: [{ part: 'front', frames: nudge({ translate: '2.6px 2.6px' }) }, { part: 'behind', frames: nudge({ translate: '-1.6px -1.6px' }) }],
  layers: [{ part: 'top', frames: nudge({ translate: '0 -3.4px' }) }],
  pencil: [{ frames: nudge({ rotate: '-14deg', translate: '-1.5px 1.5px' }) }],
  close: [{ frames: [{ rotate: '-90deg', easing: back }, {}] }],
  bundle: [{ frames: nudge({ scale: '1 0.6' }) }],
  ungroup: [{ frames: nudge({ scale: '1.3 1' }) }],
  open: [{ frames: nudge({ rotate: '-9deg' }) }],
}

/** Shakes: for what calls for attention, once. */
export const SHAKE: Keyframe[] = [{ translate: '0' }, { translate: '-6px' }, { translate: '5px' }, { translate: '-3px' }, { translate: '2px' }, { translate: '0' }]

/** Plays the gesture of the icon inside an element. */
export function act(within: Element | null | undefined): void {
  const icon = within?.querySelector<SVGElement>('svg[data-icon]')
  if (!icon || !motionOn()) return
  for (const { part, frames, ms = 460 } of ACTS[icon.dataset.icon!] ?? []) {
    const moving = part ? icon.querySelector(`.${part}`) : icon
    if (!moving) continue
    for (const a of moving.getAnimations()) if (a.id === 'act') a.cancel()
    moving.animate(frames, { duration: ms, id: 'act' })
  }
}

/** Every button that is used plays its icon. The Enter key presses a button without `:active`: it gets its own small press. */
export function followButtons(): () => void {
  const onClick = (e: MouseEvent) => {
    const button = (e.target as Element).closest?.('button')
    if (!button) return
    act(button)
    if (e.detail === 0 && motionOn()) button.animate([{ scale: '0.95', easing: springEasing(SPRINGS.press) }, {}], { duration: 230, id: 'press' })
  }
  window.addEventListener('click', onClick, true)
  return () => window.removeEventListener('click', onClick, true)
}
