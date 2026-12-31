import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { U } from '../core/geometry.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import type { Seen } from '../layers/seen.ts'
import { endPassage } from '../motion/morph.ts'
import { motionOn, play } from '../motion/motion.ts'
import { useEditor, type Sheet } from '../store/editor.ts'
import { fadesAway, flash, OUT, shape, weave } from './passing.ts'
import { itemOn, lengthOf, partsOn, placeOf, rectOn, wiresOn } from './places.ts'
import { change, MOST, pulseTexts, type Cause, type Memory } from './sheetChange.ts'
import { FADE, offsetsWith, SheetMover, SIZE, type Scene } from './sheetMover.ts'

/**
 * What moves on a sheet when the document changes. React has already drawn the result: this compares it with what was there,
 * and shows the way from one to the other. BreadLoom is a loom: its wires weave themselves, and run back when they are cut.
 */

let cause: Cause = { type: 'other' }

/** Schematic whose parts were shown last: the other view of the same one is a passage, not an opening. See morph.ts. */
let opened = ''

/** Everything of a schematic that opens: the parts from left to right, then the wires between them. */
function open(mover: SheetMover, { sheet, doc, items, over }: Scene): void {
  const parts = partsOn(sheet, doc)
  const x = (id: Id) => placeOf(sheet, doc, id)?.x ?? 0
  const wires = Object.values(wiresOn(sheet, doc))
  const some = parts.slice(0, MOST / 2).sort((a, b) => x(a) - x(b)), threadsIn = wires.slice(0, MOST - some.length)
  // A large circuit: the rest comes with the sheet.
  if (parts.length > some.length || wires.length > threadsIn.length) play(over.parentElement!, 'open', { opacity: 0 }, 'quick', { easing: 'ease-out' })
  some.forEach((id, i) => mover.movePart(id, 'quick', offsetsWith({ [SIZE]: -0.18, [FADE]: -1 }), null, (i / some.length) * 200))
  const start = (w: { points: readonly Point[] }) => w.points[0]!.x
  threadsIn.sort((a, b) => start(a) - start(b)).forEach((w, i) => { const el = items.get(w.id); if (el) weave(el, lengthOf(w.points), { delay: 90 + (i / threadsIn.length) * 230, ms: 280 }) })
  for (const knot of [...over.parentElement!.querySelectorAll('.junction, .open-end')].slice(0, 40)) play(knot, 'open', { opacity: 0 }, 'press', { delay: 420, fill: 'backwards' })
  for (const l of sheet === 'schematic' ? Object.values(doc.labels).slice(0, 20) : []) { const el = items.get(l.id); if (el) play(el, 'open', { opacity: 0 }, 'quick', { delay: 280, fill: 'backwards', easing: 'ease-out' }) }
}

/** Items that go from the drawing in full to the faint one, or back: React draws them again in another group. */
function crossFade(was: Memory, is: Memory, { items, over, under }: Scene): void {
  if (!was.seen.faint.size && !is.seen.faint.size) return
  const faint = (m: Memory, id: Id) => m.seen.faint.has(id) && !m.selection.has(id)
  const { faintness } = useEditor.getState()
  let left = MOST
  for (const [id, el] of items) {
    const old = was.items.get(id)
    if (!old || old === el || left <= 0) continue
    const now = faint(is, id)
    if (faint(was, id) === now) continue
    left--
    if (now) fadesAway(old, el.classList.contains('board') ? under : over, OUT.faint)
    else play(el, 'pass', { opacity: faintness }, 'quick', { duration: OUT.faint, easing: 'ease-out' })
  }
}

/** The outline closes in on what was just chosen, one after the other, and fades from the rest. */
function choose(was: Memory, is: Memory, { sheet, doc, items, over }: Scene): void {
  if (was.selection === is.selection) return
  const news = [...is.selection].filter((id) => !was.selection.has(id) && items.has(id)).slice(0, MOST)
  const step = Math.min(14, 100 / Math.max(1, news.length))
  news.forEach((id, i) => {
    const el = items.get(id)!, delay = i * step
    const r = rectOn(sheet, doc, id)
    if (r) {
      const middle = { x: ((r.x1 + r.x2) / 2) * U, y: ((r.y1 + r.y2) / 2) * U }
      // The same few pixels around a small part and around a large board.
      const width = Math.max(r.x2 - r.x1, r.y2 - r.y1) * U, wide = 1 + Math.min(0.35, 16 / width)
      const about = (s: number) => `translate(${middle.x}px, ${middle.y}px) scale(${s}) translate(${-middle.x}px, ${-middle.y}px)`
      const outline = el.querySelector<SVGElement>('.outline')
      if (outline) play(outline, 'choose', [{ transform: about(wide), opacity: 0 }, { transform: about(1), opacity: 1 }], 'quick', { delay, fill: 'backwards' })
      else if (was.items.has(id)) flash(over, shape('rect', { x: r.x1 * U - 5, y: r.y1 * U - 5, width: (r.x2 - r.x1) * U + 10, height: (r.y2 - r.y1) * U + 10, rx: 6, class: 'ring' }),
        [{ transform: about(wide), opacity: 0 }, { transform: about(1), opacity: 0.9, offset: 0.45 }, { transform: about(1), opacity: 0 }], { duration: 420, delay, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' })
      return
    }
    const w = wiresOn(sheet, doc)[id]
    if (!w) return
    const length = lengthOf(w.points), halo = sheet === 'wiring' ? el.querySelector<SVGElement>('.halo') : null
    if (halo) weave(halo, length, { delay, ms: 260 })
    else {
      const sweep = shape('path', { d: el.getAttribute('d')!, class: 'sweep' })
      flash(over, sweep, [{ strokeDasharray: `${length} ${length}`, strokeDashoffset: length, opacity: 0.6 }, { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0, opacity: 0.6, offset: 0.55 }, { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0, opacity: 0 }], { duration: 440, delay, easing: 'ease-out' })
    }
  })
  let left = MOST
  for (const [id, outline] of was.outlines) if (!is.selection.has(id) && items.has(id) && !outline.isConnected && left-- > 0) fadesAway(outline, over, OUT.outline)
}

/** The parts under the pointer: lifted, and exactly where they are held. */
function hold(was: Memory, is: Memory, { sheet, doc }: Scene, mover: SheetMover): void {
  if (!was.draft && !is.ghost) {
    const ids = [...is.selection].filter((id) => itemOn(sheet, doc, id))
    for (const id of ids) mover.finishPart(id)
    if (ids.length <= 12) {
      for (const id of ids) {
        // Two pixels at most around a large board, whose wires would come apart.
        const r = rectOn(sheet, doc, id)
        mover.setLift(id, r ? Math.min(0.02, 4 / (Math.max(r.x2 - r.x1, r.y2 - r.y1) * U)) : 0)
      }
    }
  }
  const changed = (id: Id) => itemOn(sheet, was.seen.doc, id) !== itemOn(sheet, doc, id)
  for (const id of mover.lifted.keys()) if (changed(id)) mover.follow(id)
  const wires = wiresOn(sheet, doc), before = wiresOn(sheet, was.seen.doc)
  mover.finishWhere({ wire: (id) => wires[id] !== before[id], part: (id) => changed(id) && !mover.lifted.has(id) })
}

const outlinesOf = (items: ReadonlyMap<Id, SVGElement>, selection: ReadonlySet<Id>): Map<Id, SVGElement> => new Map([...selection].flatMap((id) => {
  const el = items.get(id)?.querySelector<SVGElement>('.outline, .halo.selected')
  return el ? [[id, el] as const] : []
}))

/** `over` and `under` are two empty groups at both ends of the drawing, for what passes or goes. React never fills them. */
export function useSheetMotion(sheet: Sheet, seen: Seen, shown: SchematicDoc, over: RefObject<SVGGElement | null>, under: RefObject<SVGGElement | null>, active: boolean): void {
  const selection = useEditor((s) => s.selection), notice = useEditor((s) => s.notice)
  // Told apart from the document: what is dropped may be exactly what was shown, or have come back to its place.
  const dragged = useEditor((s) => s.sheet === sheet && s.draft !== null)
  const memory = useRef<Memory | null>(null)
  const [mover] = useState(() => new SheetMover())

  useEffect(() => useEditor.subscribe((s, was) => {
    if (s.doc === was.doc || s.sheet !== sheet) return
    const from = was.mode.type === 'wire' ? was.mode.from : was.quickAdd?.wire?.from
    cause = {
      type: s.doc === was.past.at(-1) || s.doc === was.future[0] ? 'back' : was.ghost ? 'placed' : was.quickAdd ? 'added' : 'other',
      ...(was.quickAdd && { at: was.quickAdd.at }), ...(from && { from }),
    }
  }), [sheet])

  // Before anything is drawn on the other sheet: this one goes behind it, with everything in its place.
  useLayoutEffect(() => {
    if (!active) return
    return () => {
      mover.leave()
      memory.current = null
    }
  }, [active, mover])

  useLayoutEffect(() => {
    if (!active) return
    const was = memory.current, { ghost, view } = useEditor.getState()
    const world = over.current?.parentElement
    if (!world || !under.current) return
    const start = opened !== shown.id && was?.shown.components !== shown.components // the same one may go on under another name
    opened = shown.id
    const on = motionOn()
    // While something is dragged, a step only costs what is under the pointer.
    const dragging = dragged && was !== null
    const items = !on || dragging ? was?.items ?? new Map<Id, SVGElement>() : new Map([...world.querySelectorAll<SVGElement>('[data-id]')].map((el) => [el.dataset.id!, el]))
    const is: Memory = {
      seen, shown, selection, draft: dragged, ghost, notice, items,
      outlines: on ? dragging ? was.outlines : outlinesOf(items, selection) : new Map(), ghostItem: on && ghost ? world.querySelector<SVGElement>('.ghost') : null,
    }
    memory.current = is
    const scene: Scene = { sheet, doc: seen.doc, over: over.current!, under: under.current, items, zoom: view.zoom }
    mover.show(scene)
    if (!on || !was) {
      mover.finishAll()
      if (on && start) open(mover, scene)
      return
    }
    if (start) {
      mover.finishAll()
      open(mover, scene)
    } else if (dragging) hold(was, is, scene, mover)
    else {
      for (const id of [...mover.lifted.keys()]) mover.setLift(id, 0)
      if (was.seen !== seen) {
        endPassage() // each one moves the parts from the place it finds them at
        change(was, is, cause, scene, mover)
        pulseTexts(was.shown, shown, scene, mover)
      } else if (notice !== was.notice && /^(Impossible|Pas assez de place)/.test(notice ?? '')) mover.shake([...selection].filter((id) => itemOn(sheet, shown, id)))
      crossFade(was, is, scene)
      choose(was, is, scene)
    }
  }, [sheet, seen, shown, selection, notice, dragged, over, under, active, mover])
}

/** What lights up with the net under the pointer does so from the pointer outwards. */
export const afterPointer = (p: Point, from: Point | null | undefined): { animationDelay: string } | undefined =>
  (from ? { animationDelay: `${Math.round(Math.min(150, Math.hypot(p.x - from.x, p.y - from.y) * 2.5))}ms` } : undefined)
