import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { rectOf, same, snapPoint } from '../core/geometry.ts'
import type { Id, Point, Rect, SchematicDoc } from '../core/types.ts'
import { withGroups } from '../layers/groups.ts'
import { commit, editInline, openQuickAdd, seenDoc, select, setDraft, setMode, useEditor, type PartToPlace } from '../store/editor.ts'
import { panBy } from '../store/view.ts'
import { handAt, pointer, targetAt, toggleContact } from './actions.ts'
import { useSheetKeys } from './cursor.ts'
import type { useSheet } from './useSheet.ts'
import { stayed, useGivingUp, usePlacing, useViewport } from './useViewport.ts'

const DRAG_THRESHOLD = 4 // pixels

/** What is at a point. Without an id, it is a place where a wire starts: a pin, a leg, a hole. */
export type Target = { readonly id: Id; readonly field?: 'ref' | 'value' } | { readonly pos: Point }
type Item<H> = Extract<H, { readonly id: Id }>

/** The button is held, the pointer hasn't really moved yet: a click, or the start of something. */
interface Press<H> {
  readonly base: SchematicDoc
  /** On the screen, then on the sheet. */
  readonly x: number
  readonly y: number
  readonly start: Point
  readonly hit: H | null
  /** With Shift or Ctrl: added to the selection. */
  readonly add: boolean
  /** With Alt: a wire without its group. */
  readonly alone: boolean
}

/** Something in the hand. It starts from the circuit `base`, and has last shown `shown`. */
export interface Drag {
  base: SchematicDoc
  shown: SchematicDoc | null
  readonly to: (p: Point) => void
  readonly drop: () => void
  /** A key has changed the circuit meanwhile, and `base` with it: goes on from there. Without it, the drag ends. */
  readonly goOn?: () => void
}
export function show(drag: Drag, shown: SchematicDoc): void {
  drag.shown = shown
  setDraft(shown)
}

type Gesture<H> =
  | { readonly type: 'pan'; x: number; y: number }
  | { readonly type: 'press' } & Press<H>
  | { readonly type: 'drag'; readonly drag: Drag }
  | { readonly type: 'select'; readonly start: Point; readonly before: ReadonlySet<Id> }
  | { readonly type: 'wire' }

/** What each sheet does in its own way. */
export interface Rules<H extends Target, L> {
  /** `on` is the element of the page under the pointer, when there is a pointer. */
  readonly hit: (p: Point, on?: Element) => H | null
  /** What the sheet shows about the place where the pointer is. The same content is the same thing. */
  readonly look: (p: Point) => L
  /** Everything that lies entirely inside a rectangle. */
  readonly inRect: (doc: SchematicDoc, r: Rect) => Id[]
  /** The circuit with a part in hand. */
  readonly hold: (doc: SchematicDoc, part: PartToPlace, at: Point) => { readonly doc: SchematicDoc; readonly id: Id }
  /** Puts it down. False when it can't stay there: it goes on following the pointer. */
  readonly put: (doc: SchematicDoc, selection: Id[]) => boolean
  readonly wire: {
    /** Where a wire starts from a click. */
    readonly start: (p: Point) => Point | null
    /** True when a second click on the start gives it up. */
    readonly endsOnStart: boolean
    readonly path: (doc: SchematicDoc, from: Point, to: Point, via: readonly Point[]) => Point[]
    readonly join: (doc: SchematicDoc, from: Point, to: Point, via: readonly Point[]) => SchematicDoc
    /** Said when joining changes nothing. */
    readonly refused: string
    /** Where the search box opens for a wire released on nothing. */
    readonly box: (p: Point) => Point
  }
  /** What is in the hand as soon as the button is pressed, before the pointer moves. */
  readonly seize?: (p: Point) => Drag | null
  /** What the pointer takes with it. `holds` tells whether it still does. */
  readonly drag: (press: Press<Item<H>> & { readonly hit: Item<H> }, holds: (drag: Drag) => boolean) => Drag
  readonly doubleClick: (p: Point) => void
}

/** What a click takes: a wire comes with its group, unless it is wanted alone. */
export const taken = (id: Id, alone: boolean): Id[] => (alone ? [id] : [...withGroups(seenDoc(), [id])])

/**
 * The gestures of a sheet, the same on both: a part in hand, a wire drawn click by click, a selection, a drag, the sheet that
 * moves under the hand. What differs is in the rules, given once for all. It is all in one place on purpose, rather than in a
 * general machine of states: each line answers to something a hand does.
 */
export const gesturesOf = <H extends Target, L>(rules: Rules<H, L>) =>
  function useGestures(svg: RefObject<SVGSVGElement | null>, { active, doc, draft, mode, quickAdd }: Pick<ReturnType<typeof useSheet>, 'active' | 'doc' | 'draft' | 'mode' | 'quickAdd'>) {
    const gesture = useRef<Gesture<H> | null>(null)
    const { at, panning, setPanning, spaceHeld } = useViewport(svg, active)
    /** With the circuit it was found in, it may be gone from another one, and with the place where the pointer came upon it. */
    const [found, setFound] = useState<{ readonly doc: SchematicDoc; readonly what: L; readonly at: Point } | null>(null)
    const [band, setBand] = useState<Rect | null>(null)
    const [preview, setPreview] = useState<{ readonly points: readonly Point[]; readonly target: Point | null } | null>(null)
    // What the pointer had started ends with the view: this sheet comes back as new.
    const [last, setLast] = useState(active)
    if (last !== active) {
      setLast(active)
      setFound(null)
      setBand(null)
      setPreview(null)
    }
    useEffect(() => { if (!active) gesture.current = null }, [active])

    const showGhost = (p: Point) => {
      const s = useEditor.getState()
      if (s.mode.type !== 'place') return
      const held = rules.hold(s.doc, s.mode.part, p)
      setDraft(held.doc, held.id)
    }

    const showWire = (p: Point) => {
      const s = useEditor.getState()
      if (s.mode.type !== 'wire') return
      const { from, via } = s.mode
      const target = targetAt(p, from)?.pos ?? null, to = target ?? snapPoint(p)
      setPreview({ points: !from || same(from, to) ? [] : rules.wire.path(s.doc, from, to, via), target })
    }

    const place = (p: Point, again: boolean) => {
      const s = useEditor.getState()
      if (s.mode.type !== 'place') return
      const held = rules.hold(s.doc, s.mode.part, p)
      if (!rules.put(held.doc, again ? [] : [held.id])) showGhost(p)
      else if (!again) useEditor.setState({ mode: { type: 'idle' } })
    }

    // Rotating with the keyboard while a part follows the pointer must show at once.
    useEffect(() => {
      // Chosen in the palette: it waits beside it, where the pointer left the sheet, until the pointer comes for it.
      if (mode.type === 'place') showGhost(handAt())
      // oxlint-disable-next-line react/set-state-in-effect -- W starts a wire without any pointer move: show its first point
      if (mode.type === 'wire' && pointer.world) showWire(pointer.world)
    }, [mode])

    usePlacing(svg, mode.type === 'place', {
      move: (e) => {
        pointer.world = at(e)
        showGhost(pointer.world)
      },
      drop: (e) => place(at(e), e.shiftKey),
    })

    /** Click or release while drawing a wire. */
    const wireTo = (p: Point, released: boolean) => {
      const s = useEditor.getState()
      if (s.mode.type !== 'wire') return
      const { from, via } = s.mode
      if (!from) {
        const start = rules.wire.start(p)
        if (start) setMode({ type: 'wire', from: start, via: [] })
        return
      }
      const under = targetAt(p)
      if (under && same(under.pos, from)) {
        if (released) return // the hand shook during a click: the wire has started, as after any click
        if (rules.wire.endsOnStart) {
          setMode({ type: 'idle' })
          return
        }
      }
      const target = targetAt(p, from)
      if (target) {
        const wired = rules.wire.join(s.doc, from, target.pos, via)
        commit(wired, [])
        setMode({ type: 'idle' })
        if (wired === s.doc) useEditor.setState({ notice: rules.wire.refused })
      } else if (released) openQuickAdd({ at: rules.wire.box(p), wire: { from, via } })
      else if (!same(snapPoint(p), via.at(-1) ?? from)) useEditor.setState({ mode: { type: 'wire', from, via: [...via, snapPoint(p)] } })
    }

    // A key has acted during a drag, or had nothing to do: both take away what was shown. The drag goes on from the circuit as it
    // is now, so that R turns the part in hand. It ends when what was held is gone, or when something else has started.
    useLayoutEffect(() => {
      const g = gesture.current, s = useEditor.getState()
      if (!active || (g?.type !== 'press' && g?.type !== 'drag')) return
      const { base, goOn } = g.type === 'drag' ? g.drag : { base: g.base, goOn: undefined }
      const changed = s.doc !== base
      if (s.mode.type !== 'idle' || s.quickAdd || (changed && (!goOn || !s.selection.size))) {
        gesture.current = null
        if (s.draft) setDraft(null)
      } else if (g.type === 'press') return
      else if (changed) {
        g.drag.base = s.doc
        goOn!()
      } else if (g.drag.shown && !s.draft) setDraft(g.drag.shown)
    }, [active, doc, draft, mode, quickAdd])
    useGivingUp(active, () => {
      const g = gesture.current
      if (g?.type !== 'drag' && g?.type !== 'select') return false
      gesture.current = null
      setBand(null)
      setDraft(null)
      if (g.type === 'select') select(g.before)
      return true
    })

    const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
      const p = at(e)
      pointer.world = p
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur() // first: a field that is left applies what it holds
      const s = useEditor.getState()
      if (s.quickAdd || s.inline) useEditor.setState({ quickAdd: null, inline: null })
      if (e.button === 1 || e.button === 2 || spaceHeld.current) {
        gesture.current = { type: 'pan', x: e.clientX, y: e.clientY }
        svg.current!.setPointerCapture(e.pointerId)
        setPanning(true)
        return
      }
      if (e.button !== 0 || s.mode.type === 'place') return
      if (s.mode.type === 'wire') {
        wireTo(p, false)
        return
      }
      svg.current!.setPointerCapture(e.pointerId)
      const seized = rules.seize?.(p)
      gesture.current = seized ? { type: 'drag', drag: seized } : {
        type: 'press', base: s.doc, x: e.clientX, y: e.clientY, start: p, hit: rules.hit(p, e.target as Element),
        add: e.shiftKey || e.ctrlKey || e.metaKey, alone: e.altKey,
      }
    }

    const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
      if (stayed(e)) return
      const p = at(e)
      pointer.world = p
      const g = gesture.current
      const s = useEditor.getState()
      if (g?.type === 'pan') {
        panBy(e.clientX - g.x, e.clientY - g.y)
        g.x = e.clientX
        g.y = e.clientY
      } else if (s.mode.type === 'wire') showWire(p)
      else if (!g) {
        if (s.mode.type === 'idle') hoverAt(p)
      } else if (g.type === 'press') {
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < DRAG_THRESHOLD) return
        begin(g)
        onPointerMove(e)
      } else if (g.type === 'drag') g.drag.to(p)
      else if (g.type === 'select') {
        const r = rectOf([g.start, p])
        setBand(r)
        select([...g.before, ...rules.inRect(seenDoc(), r)])
      }
    }

    /** The button is held and the pointer has moved: decide what is being dragged. */
    const begin = (press: Press<H>) => {
      const { hit } = press
      setFound(null)
      if (!hit) gesture.current = { type: 'select', start: press.start, before: press.add ? useEditor.getState().selection : new Set() }
      else if ('id' in hit) gesture.current = { type: 'drag', drag: rules.drag(press as Parameters<typeof rules.drag>[0], (d) => gesture.current?.type === 'drag' && gesture.current.drag === d) }
      else {
        gesture.current = { type: 'wire' }
        setMode({ type: 'wire', from: hit.pos, via: [] })
      }
    }

    const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
      const g = gesture.current
      gesture.current = null
      if (!g) return
      if (g.type === 'pan') setPanning(spaceHeld.current)
      else if (g.type === 'wire') wireTo(at(e), true)
      else if (g.type === 'drag') g.drag.drop()
      else if (g.type === 'select') setBand(null)
      else click(g)
    }

    const click = ({ hit, start, add, alone }: Pick<Press<H>, 'hit' | 'start' | 'add' | 'alone'>) => {
      const s = useEditor.getState()
      if (!hit) {
        if (!add) select([])
      } else if (!('id' in hit)) setMode({ type: 'wire', from: hit.pos, via: [] })
      else if (add) {
        const next = new Set(s.selection), out = next.has(hit.id)
        for (const id of taken(hit.id, alone)) if (out) next.delete(id); else next.add(id)
        select(next)
      } else if (hit.field || !s.simulating || !toggleContact(hit.id)) {
        select(taken(hit.id, alone))
        if (hit.field) editInline({ type: hit.field, id: hit.id, at: start })
      }
    }

    const hoverAt = (p: Point) => {
      const s = useEditor.getState()
      const what = rules.look(p)
      setFound((f) => (f?.doc === s.doc && JSON.stringify(f.what) === JSON.stringify(what) ? f : { doc: s.doc, what, at: p }))
    }

    // The circuit has changed under a pointer that rests: what is there now?
    useLayoutEffect(() => {
      // oxlint-disable-next-line react/set-state-in-effect -- no pointer move tells it
      if (active && found && found.doc !== doc && mode.type === 'idle' && !gesture.current && pointer.world) hoverAt(pointer.world)
    }, [active, doc, found, mode.type])

    useSheetKeys({
      point: (p) => {
        const { mode: m } = useEditor.getState()
        if (m.type === 'place') showGhost(p)
        else if (m.type === 'wire') showWire(p)
        else hoverAt(p)
      },
      press: (p, add) => {
        const s = useEditor.getState()
        if (s.mode.type === 'place') place(p, add)
        else if (s.mode.type === 'wire') {
          const { from, via } = s.mode
          if (from && via.length && same(via.at(-1)!, p)) openQuickAdd({ at: p, wire: { from, via: via.slice(0, -1) } })
          else wireTo(p, false)
        } else {
          const hit = rules.hit(p)
          if (hit) click({ start: p, hit, add, alone: false })
          else openQuickAdd({ at: p })
        }
      },
    }, active)

    return {
      hover: found?.doc === doc ? found : null, band, preview, panning,
      handlers: {
        onPointerDown, onPointerMove, onPointerUp,
        onDoubleClick: (e: MouseEvent<SVGSVGElement>) => rules.doubleClick(at(e)),
        onPointerCancel: () => { gesture.current = null; setBand(null); setDraft(null); setPanning(false) },
        onPointerLeave: () => { if (!gesture.current) setFound(null) },
        onContextMenu: (e: MouseEvent) => e.preventDefault(),
      },
    }
  }

export type Gestures = ReturnType<ReturnType<typeof gesturesOf>>
