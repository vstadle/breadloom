import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Point } from '../core/types.ts'
import { panBy, toWorld, useEditor, zoomAt } from '../store/editor.ts'

const last = { x: NaN, y: NaN }
/**
 * True when the sheet moved under a pointer that didn't, which browsers also report as a move: the keyboard keeps the
 * lead. A real move gives it back to the pointer.
 */
export function stayed(e: { clientX: number; clientY: number }): boolean {
  const still = e.clientX === last.x && e.clientY === last.y
  last.x = e.clientX
  last.y = e.clientY
  if (!useEditor.getState().cursor) return false
  if (!still) useEditor.setState({ cursor: null })
  return still
}

/** Size, zoom and panning, shared by the two sheets. */
export function useViewport(svg: RefObject<SVGSVGElement | null>) {
  const spaceHeld = useRef(false)
  const [panning, setPanning] = useState(false)

  const at = (e: { clientX: number; clientY: number }): Point => {
    const box = svg.current!.getBoundingClientRect()
    return toWorld(useEditor.getState().view, e.clientX - box.left, e.clientY - box.top)
  }

  // Size of the sheet on screen. The first measure also centers the document.
  useEffect(() => {
    const el = svg.current!
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      useEditor.setState({ size: { width, height } })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [svg])

  // The wheel listener must be able to cancel the browser zoom, which React's passive listener can't.
  useEffect(() => {
    const el = svg.current!
    let kind: 'zoom' | 'pan' = 'zoom'
    let last = 0
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const box = el.getBoundingClientRect()
      if (e.ctrlKey) { // pinch on a touchpad, or Ctrl + wheel
        zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * 0.01))
        return
      }
      // A mouse wheel moves by large vertical steps, a touchpad by small ones in both directions.
      if (e.timeStamp - last > 200) kind = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50) ? 'zoom' : 'pan'
      last = e.timeStamp
      if (kind === 'zoom') zoomAt(e.clientX - box.left, e.clientY - box.top, e.deltaY < 0 ? 1.15 : 1 / 1.15)
      else panBy(-e.deltaX, -e.deltaY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [svg])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target as HTMLElement).closest?.('input, textarea, select, button, dialog')) {
        spaceHeld.current = e.type === 'keydown'
        setPanning(spaceHeld.current)
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [])

  return { at, panning, setPanning, spaceHeld }
}

/** Room a label needs on the right of the pointer, in pixels. */
const LABEL_ROOM = 260
/** Place of the label shown beside a point of the screen: on its left near the right edge, where it would be cut. */
export const besidePoint = (p: Point, width: number): { left?: number; right?: number; top: number } =>
  ({ top: p.y - 34, ...(p.x > width - LABEL_ROOM ? { right: width - p.x + 14 } : { left: p.x + 14 }) })

/** Follows a part picked in the palette, and drops it when the button is released over the sheet. */
export function usePlacing(svg: RefObject<SVGSVGElement | null>, active: boolean, handlers: { move: (e: PointerEvent) => void; leave: () => void; drop: (e: PointerEvent) => void }) {
  const latest = useRef(handlers)
  useEffect(() => { latest.current = handlers })
  useEffect(() => {
    if (!active) return
    // Not under a panel nor an open menu: choosing an export there must not put the part down.
    const inside = (e: PointerEvent) => svg.current!.contains(document.elementFromPoint(e.clientX, e.clientY))
    const onMove = (e: PointerEvent) => stayed(e) || (inside(e) ? latest.current.move(e) : latest.current.leave())
    const onUp = (e: PointerEvent) => { if (e.button === 0 && inside(e)) latest.current.drop(e) }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [svg, active])
}
