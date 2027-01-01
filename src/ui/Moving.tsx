import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { LEAVES, useLeavingOne } from '../motion/lists.ts'
import { motionOn, play } from '../motion/motion.ts'

/** Small moving pieces shared by the two columns and the boxes over the sheet. Their looks are in motion/panels.css. */


/** Something that opens and closes by its height. It is closed for the application at once, whatever is still seen of it. */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const shown = useLeavingOne(open ? children : null, LEAVES.fold)
  return shown && <div className={`fold${shown.leaving ? ' closing' : ''}`} inert={shown.leaving} aria-hidden={shown.leaving || undefined}><div>{shown.item}</div></div>
}

/**
 * What marks the chosen item of a box, and slides to the next one instead of jumping. The box needs `position: relative`.
 * `at` finds the item, `when` is what may change it.
 */
export function Pill({ at, when, as: Tag = 'span', className = '' }: { at: string; when: unknown; as?: 'span' | 'li'; className?: string }) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const pill = ref.current!, item = pill.parentElement!.querySelector<HTMLElement>(at)
    if (!item) {
      pill.classList.remove('on')
      return
    }
    const place = () => {
      // Offsets, not what is seen: the item may be on the move itself.
      Object.assign(pill.style, { translate: `${item.offsetLeft}px ${item.offsetTop}px`, width: `${item.offsetWidth}px`, height: `${item.offsetHeight}px` })
    }
    if (!pill.classList.contains('on')) { // it appears in place, it doesn't come from the corner
      pill.style.transition = 'none'
      place()
      void pill.offsetWidth
      pill.style.transition = ''
      pill.classList.add('on')
    }
    place()
    const watch = new ResizeObserver(place) // the font comes late, a name changes
    watch.observe(item)
    return () => watch.disconnect()
  }, [at, when])
  return <Tag ref={ref as RefObject<never>} className={`pill ${className}`} aria-hidden="true" {...(Tag === 'li' && { role: 'presentation' })} />
}

/** Colored part of a slider, from 0 to 1. */
export const fill = (share: number): CSSProperties => ({ '--fill': `${Math.round(share * 100)}%` }) as CSSProperties

const CALM = 500
/** A value that lights up softly when it changes. Once: not at each step of a slider. Give it the key of what it belongs to. */
export function Live({ children }: { children: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const last = useRef({ text: children, at: -Infinity })
  useLayoutEffect(() => {
    if (last.current.text === children) return
    const now = performance.now()
    if (now - last.current.at > CALM) play(ref.current!, 'live', { color: 'var(--accent)', textShadow: '0 0 6px color-mix(in srgb, var(--accent) 60%, transparent)' }, 'base', { duration: 700, easing: 'ease-out' })
    last.current = { text: children, at: now }
  }, [children])
  return <span ref={ref} className="live">{children}</span>
}

/** What makes two blocks the same for the eye. For a field: its name, since its frame stays when only the value changes. */
const lookOf = (el: Element): string => el.tagName + el.className + (el.matches('.form-row') ? el.firstElementChild!.textContent : el.textContent)
const TURNED = 8, ROWS = 10, FAST = 9 // at most this many blocks, rows, and milliseconds between two of them

/** Slides from the side and appears. It can be read long before it has settled. */
function turn(el: Element, from: Keyframe, delay: number): void {
  play(el, 'turn', from, 'quick', { delay, fill: 'backwards' })
  play(el, 'turn-in', { opacity: 0 }, 'quick', { delay, fill: 'backwards', duration: 140, easing: 'ease-out' })
}

/**
 * Content that is replaced by another in the same box: what is new slides in from the side, block after block, and the rows
 * of its lists right behind. The buttons too come one by one: their bar stays still, since it hides what is under it. What
 * stays the same doesn't move. `what` names the content, `side` the way it comes from.
 */
export function useTurn(box: RefObject<HTMLElement | null>, what: string, side: 1 | -1): void {
  const before = useRef<{ what: string; looks: ReadonlySet<string> }>({ what: '', looks: new Set() })
  /* oxlint-disable react/refs -- looks at what is still on screen, before it is replaced */
  if (before.current.what !== what) before.current = { what, looks: new Set(box.current && motionOn() ? [...box.current.children].map(lookOf) : []) }
  /* oxlint-enable react/refs */
  useLayoutEffect(() => {
    if (!box.current || !motionOn()) return
    const { looks } = before.current
    ;[...box.current.children].slice(0, TURNED).forEach((el, i) => {
      const known = looks.has(lookOf(el))
      if (known && el.matches('.form-row')) {
        for (const field of el.querySelectorAll('input, select')) play(field, 'turn', { color: 'transparent', textIndent: `${side * 8}px` }, 'quick', { duration: 180, easing: 'ease-out' })
      }
      if (known) return
      const rows = [...el.querySelectorAll('tr, :scope.net-pins > li, :scope.actions > button')].slice(0, ROWS)
      if (!rows.length) turn(el, { translate: `${side * 12}px 0` }, i * FAST)
      rows.forEach((row, j) => turn(row, { translate: `${side * 10}px 0` }, (i + j) * FAST))
    })
  }, [box, what, side])
}
