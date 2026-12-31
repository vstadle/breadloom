import { startTransition, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Id } from '../core/types.ts'
import { useEditor, type Mode, type Sheet } from '../store/editor.ts'
import { viewFor } from '../store/view.ts'

type Store = ReturnType<typeof useEditor.getState>
type Shown = Pick<Store, 'doc' | 'draft' | 'ghost' | 'selection' | 'view' | 'mode' | 'quickAdd' | 'marks' | 'levels' | 'faintness' | 'size'>

const NONE: ReadonlySet<Id> = new Set()
const IDLE: Mode = { type: 'idle' }

const live = ({ doc, draft, ghost, selection, view, mode, quickAdd, marks, levels, faintness, size }: Store): Shown =>
  ({ doc, draft, ghost, selection, view, mode, quickAdd, marks, levels, faintness, size })
/** Nothing selected, nothing under way. */
const NO_MARKS: Shown['marks'] = []
const atRest = (s: Shown): Shown => ({ ...s, draft: null, ghost: null, selection: NONE, mode: IDLE, quickAdd: null, marks: NO_MARKS })
/** The sheet as it will be when it comes to the front. */
const ready = (sheet: Sheet): Shown => {
  const s = useEditor.getState()
  return atRest({ ...live(s), view: s.otherView ?? viewFor(sheet) ?? s.view })
}

/** Left to what has just been done, and to its animations, in milliseconds. */
const CALM = 350
const whenIdle = (work: () => void): (() => void) => {
  let idle = 0
  const timer = setTimeout(() => { if ('requestIdleCallback' in window) idle = requestIdleCallback(work, { timeout: 1000 }); else work() }, CALM)
  return () => {
    clearTimeout(timer)
    if (idle) cancelIdleCallback(idle)
  }
}

/**
 * What a sheet shows. Both sheets are always in the page, one behind the other, so that changing view has nothing to build:
 * that took up to 150 ms. The one on screen follows the store at once. The one that waits follows the document only, when
 * nothing else happens.
 */
export function useSheet(sheet: Sheet): Shown & { readonly active: boolean } {
  const now = useEditor(useShallow((s) => (s.sheet === sheet ? live(s) : null)))
  const active = now !== null
  // Going behind changes nothing to it: it stays as it was, until there is time to follow the document again.
  const last = useRef<Shown | null>(null)
  useLayoutEffect(() => { if (now) last.current = now })
  const [kept, setKept] = useState<Shown | null>(null)
  if (active && kept) setKept(null)
  useEffect(() => {
    if (active) return
    let cancel: (() => void) | null = null
    const follow = () => {
      cancel?.()
      cancel = whenIdle(() => startTransition(() => setKept(ready(sheet))))
    }
    follow()
    const forget = useEditor.subscribe((s, was) => {
      if (s.doc !== was.doc || s.levels !== was.levels || s.faintness !== was.faintness || s.size !== was.size || s.otherView !== was.otherView) follow()
    })
    return () => {
      forget()
      cancel?.()
    }
  }, [active, sheet])
  // oxlint-disable-next-line react/refs -- what was on screen just before is exactly what is wanted
  const before = now || kept ? null : last.current
  return { ...(now ?? kept ?? (before ? atRest(before) : ready(sheet))), active }
}
