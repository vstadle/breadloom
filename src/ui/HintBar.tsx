import { useLayoutEffect, useRef } from 'react'
import { isBlank } from '../core/doc.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { onlyWires } from '../editor/actions.ts'
import { underCursor } from '../editor/cursor.ts'
import { withGroups, wireOf } from '../layers/groups.ts'
import { SHAKE } from '../motion/acts.ts'
import { motionOn, play } from '../motion/motion.ts'
import { seenDoc, useEditor } from '../store/editor.ts'
import { hintFor, type HeldWires } from './hints.ts'

type Kind = 'notice' | 'info' | 'hint'

/** What there is to say about a selection of wires. Null when it holds something else. */
function heldWires(doc: SchematicDoc, selection: ReadonlySet<Id>): HeldWires | null {
  if (!onlyWires(doc, selection)) return null
  const [first] = selection
  const group = wireOf(doc, first!)?.group
  const whole = group !== undefined && withGroups(doc, [first!]).size === selection.size && [...selection].every((id) => wireOf(doc, id)!.group === group)
  return { one: selection.size === 1, whole, grouped: group !== undefined }
}

/** Below this time between two texts, in milliseconds, they just follow each other: what changes fast must stay readable. */
const CALM = 220

/**
 * The new words slide in while the bar that held the old ones fades over them. Nothing is measured: the browser would lay out
 * the whole page at each change. An error shakes, a piece of news rises.
 */
function useWords(text: string, kind: Kind) {
  const bar = useRef<HTMLParagraphElement>(null), words = useRef<HTMLSpanElement>(null), past = useRef<HTMLParagraphElement>(null)
  const last = useRef({ text, kind, at: -Infinity })
  useLayoutEffect(() => {
    const el = bar.current!, before = last.current
    if (before.text === text) return
    const now = performance.now()
    last.current = { text, kind, at: now }
    if (!motionOn()) return
    if (kind === 'notice') play(el, 'arrive', SHAKE, 'base', { easing: 'ease-out' })
    if (now - before.at < CALM) {
      past.current!.textContent = ''
      return
    }
    if (kind === 'info') play(el, 'arrive', { translate: '0 12px' }, 'lively')
    past.current!.textContent = before.text
    past.current!.classList.toggle('notice', before.kind === 'notice')
    const leaving = play(past.current!, 'leave', [{ opacity: 1 }, { opacity: 0 }], 'press', { duration: 130, easing: 'ease-in', fill: 'forwards' })
    if (leaving) leaving.onfinish = () => { past.current!.textContent = '' }
    play(el, 'appear', { opacity: 0 }, 'press', { duration: 90, easing: 'ease-out' })
    play(words.current!, 'enter', { opacity: 0, translate: '0 9px' }, 'quick', { delay: 60, fill: 'backwards' }) // once the old ones have faded
  }, [text, kind])
  return { bar, words, past }
}

/** One line that always says what can be done now. */
export function HintBar() {
  // Only the sentence is taken out of the store, which changes all the time: the bar is drawn again when its words change.
  const hint = useEditor((s) => hintFor({
    notice: s.notice,
    info: s.info,
    mode: s.mode.type,
    started: s.mode.type === 'wire' && s.mode.from !== null,
    selected: s.selection.size > 0,
    wires: heldWires(s.doc, s.selection),
    keyboard: s.cursor !== null,
    under: s.cursor ? underCursor(seenDoc(), s.cursor) : '',
    simulating: s.simulating,
    wiring: s.sheet === 'wiring',
    empty: Object.keys(s.doc.components).length === 0,
    blank: isBlank(s.doc, s.sheet),
  }))
  const kind = useEditor((s): Kind => (s.notice ? 'notice' : s.info ? 'info' : 'hint'))
  const { bar, words, past } = useWords(hint, kind)
  return (
    <>
      <p ref={bar} className={`hint-bar${kind === 'notice' ? ' notice' : ''}`} role="status"><span ref={words}>{hint}</span></p>
      <p ref={past} className="hint-past" aria-hidden="true" />
    </>
  )
}
