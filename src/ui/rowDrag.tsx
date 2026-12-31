import type { PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { create } from 'zustand'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { landed, landingOn, takenWith, type Landing } from '../layers/drop.ts'
import { LEAVES, useLeavingOne } from '../motion/lists.ts'
import { play } from '../motion/motion.ts'
import { commit, useEditor } from '../store/editor.ts'

/** Rows of the layers that are dragged with the pointer. What a drop does to the circuit is in layers/drop.ts. */

/** A row of the view that has just been left, the time that the list follows. */
export function outdated(ids: readonly Id[]): boolean {
  const { doc, sheet } = useEditor.getState()
  const { wires, boards } = doc.wiring
  return ids.some((id) => (sheet === 'wiring' ? doc.wires[id] : wires[id] ?? boards[id]))
}

interface Drag {
  /** What is dragged, in words. Null when nothing is. */
  readonly what: string | null
  readonly at: Point
  readonly over: Landing | null
  /** The drag was given up: the label goes back to the row it came from. */
  readonly back: boolean
}
const STILL: Drag = { what: null, at: { x: 0, y: 0 }, over: null, back: false }
/** From the pointer to the corner of the label. */
const LABEL = { x: 12, y: 10 }
export const useRowDrag = create<Drag>()(() => STILL)

function landingAt(p: Point, ids: readonly Id[]): Landing | null {
  const at = document.elementFromPoint(p.x, p.y)
  const layer = at?.closest<HTMLElement>('[data-layer]')?.dataset.layer
  if (layer === undefined) return null
  return landingOn(useEditor.getState().doc, ids, layer, at!.closest<HTMLElement>('[data-group]')?.dataset.group)
}

/** The document once these items have landed there, or null when they are there already. */
function outcome(ids: readonly Id[], over: Landing): SchematicDoc | null {
  const { doc, sheet } = useEditor.getState()
  return landed(doc, sheet, ids, over)
}

const THRESHOLD = 5 // pixels
/** Near the top and the bottom of the list, the rows scroll by themselves while something is dragged. */
const EDGE = 26

/** The dragged rows land: they come from the pointer to their new place, which lights up once. */
function land(list: Element, rows: readonly HTMLElement[], at: Point, next: SchematicDoc, ids: readonly Id[], { layer, group }: Landing): void {
  for (const row of rows) {
    const r = row.getBoundingClientRect()
    row.style.translate = `${at.x + LABEL.x - r.left}px ${at.y + LABEL.y - r.top}px` // useGlide starts from what is seen
  }
  flushSync(() => commit(next))
  for (const row of rows) row.style.translate = ''
  const there = [...list.querySelectorAll<HTMLElement>('[data-glide]')].filter((el) => ids.includes(el.dataset.glide!) && !el.closest('[inert]'))
  const closed = list.querySelector(group === null ? `[data-layer="${CSS.escape(layer)}"] > .layer-row` : `[data-group="${CSS.escape(group)}"] > .tree-row`)
  for (const el of there.length ? there.slice(0, 20) : closed ? [closed] : []) play(el, 'land', { backgroundColor: 'color-mix(in srgb, var(--accent) 45%, transparent)' }, 'base', { duration: 900, easing: 'ease-out' })
}

/** The button is pressed on a row: follows the pointer from there. Made by hand like in the palette, so that it can be tested in every browser. */
export function lift(e: PointerEvent<HTMLElement>, ids: readonly Id[], name: string): void {
  if (e.button !== 0 || outdated(ids)) return
  const list = e.currentTarget.closest('.layers-list')!, own = e.currentTarget.closest<HTMLElement>('.tree-row')!
  const start = { x: e.clientX, y: e.clientY }
  let at = start, frame = 0, tried = ''
  let items: readonly Id[] | null = null
  let rows: readonly HTMLElement[] = []
  const look = () => {
    const over = landingAt(at, items!)
    const place = JSON.stringify(over)
    useRowDrag.setState(place === tried ? { at } : { at, over: over && outcome(items!, over) ? over : null })
    tried = place
  }
  const scroll = () => {
    const box = list.getBoundingClientRect()
    const by = at.x < box.left || at.x > box.right ? 0 : at.y < box.top + EDGE ? -6 : at.y > box.bottom - EDGE ? 6 : 0
    const before = list.scrollTop
    list.scrollTop += by
    if (list.scrollTop !== before) look()
    frame = requestAnimationFrame(scroll)
  }
  const move = (m: globalThis.PointerEvent) => {
    at = { x: m.clientX, y: m.clientY }
    if (!items) {
      if (Math.hypot(at.x - start.x, at.y - start.y) < THRESHOLD) return
      const { doc, selection } = useEditor.getState()
      items = takenWith(doc, selection, ids)
      rows = [...new Set([own, ...[...list.querySelectorAll<HTMLElement>('.tree-row[data-glide]')].filter((r) => items!.includes(r.dataset.glide!))])]
      for (const r of rows) r.classList.add('lifted')
      useRowDrag.setState({ what: items.length > ids.length ? `${items.length} éléments` : name, back: false })
      frame = requestAnimationFrame(scroll)
    }
    look()
  }
  const end = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', drop)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', cancel, true)
    for (const r of rows) r.classList.remove('lifted')
    if (items) useRowDrag.setState({ what: null, over: null })
  }
  const drop = () => {
    const over = items && landingAt(at, items)
    const next = over && outcome(items!, over)
    end()
    if (next) land(list, rows, at, next, items!, over)
  }
  const cancel = (k: KeyboardEvent) => {
    if (k.key !== 'Escape' || !items) return
    k.stopPropagation()
    const home = own.getBoundingClientRect()
    useRowDrag.setState({ at: { x: home.left - LABEL.x + 18, y: home.top - LABEL.y }, back: true })
    end()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', drop)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', cancel, true)
}

/** Name of what is dragged, beside the pointer. */
export function DragLabel() {
  const { what, at, back } = useRowDrag()
  const label = useLeavingOne(what, LEAVES.dragLabel)
  return label && <p className={`drag-label${label.leaving ? ' gone' : ''}${back ? ' back' : ''}`} aria-hidden={label.leaving || undefined} style={{ translate: `${at.x + LABEL.x}px ${at.y + LABEL.y}px` }}>{label.item}</p>
}
