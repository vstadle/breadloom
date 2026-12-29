import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Point } from '../core/types.ts'
import { panBy, toWorld, useEditor, zoomAt } from '../store/editor.ts'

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

/** Follows a part picked in the palette, and drops it when the button is released over the sheet. */
export function usePlacing(svg: RefObject<SVGSVGElement | null>, active: boolean, handlers: { move: (e: PointerEvent) => void; leave: () => void; drop: (e: PointerEvent) => void }) {
  const latest = useRef(handlers)
  useEffect(() => { latest.current = handlers })
  useEffect(() => {
    if (!active) return
    const inside = (e: PointerEvent) => {
      const box = svg.current!.getBoundingClientRect()
      return e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom
        && !(document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-overlay]'))
    }
    const onMove = (e: PointerEvent) => (inside(e) ? latest.current.move(e) : latest.current.leave())
    const onUp = (e: PointerEvent) => { if (e.button === 0 && inside(e)) latest.current.drop(e) }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [svg, active])
}
