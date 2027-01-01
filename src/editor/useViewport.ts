import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { Point } from '../core/types.ts'
import { arriveOnSheet } from '../motion/morph.ts'
import { useEditor } from '../store/editor.ts'
import { camera, toWorld, zoomAt, zoomToward } from '../store/view.ts'
import { pointer } from './actions.ts'
import { isTooSmall } from './room.ts'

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
export function useViewport(svg: RefObject<SVGSVGElement | null>, active: boolean) {
  const spaceHeld = useRef(false)
  const [panning, setPanning] = useState(false)

  const at = (e: { clientX: number; clientY: number }): Point => {
    const box = svg.current!.getBoundingClientRect()
    return toWorld(useEditor.getState().view, e.clientX - box.left, e.clientY - box.top)
  }

  // Size of the sheet on screen. The first measure also centers the document: not one taken where nobody sees the sheet.
  useEffect(() => {
    if (!active) return
    const el = svg.current!
    const observer = new ResizeObserver(([entry]) => {
      if (isTooSmall()) return
      const { width, height } = entry!.contentRect
      useEditor.setState({ size: { width, height } })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [svg, active])

  // The other view was on screen: its parts come to their place on this one.
  useLayoutEffect(() => { if (active) arriveOnSheet(svg.current!) }, [svg, active])

  // A hand on the sheet stops it where it is, and lets go of it with its speed. Before React hears of the press, so that
  // the gesture starts from what is on screen.
  useEffect(() => {
    if (!active) return
    const el = svg.current!
    const release = () => camera.release()
    el.addEventListener('pointerdown', camera.hold, true)
    window.addEventListener('pointerup', release)
    return () => {
      el.removeEventListener('pointerdown', camera.hold, true)
      window.removeEventListener('pointerup', release)
    }
  }, [svg, active])

  // The sheet can move under a pointer that rests: the keys that act where the pointer is follow what is under it now.
  useEffect(() => {
    if (!active) return
    let at: { x: number; y: number } | null = null
    const el = svg.current!
    const onMove = (e: PointerEvent) => {
      const box = el.getBoundingClientRect()
      at = { x: e.clientX - box.left, y: e.clientY - box.top }
    }
    el.addEventListener('pointermove', onMove)
    const forget = useEditor.subscribe((s, before) => { if (at && s.view !== before.view && !s.cursor && pointer.world) pointer.world = toWorld(s.view, at.x, at.y) })
    return () => {
      el.removeEventListener('pointermove', onMove)
      forget()
    }
  }, [svg, active])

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
      if (kind === 'zoom') zoomToward(e.clientX - box.left, e.clientY - box.top, e.deltaY < 0 ? 1.15 : 1 / 1.15)
      else { // stuck to the fingers: the touchpad has its own way to slow down
        const { view } = useEditor.getState()
        camera.jump({ ...view, x: view.x - e.deltaX, y: view.y - e.deltaY })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [svg])

  useEffect(() => {
    if (!active) return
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
      spaceHeld.current = false
      setPanning(false)
    }
  }, [active])

  return { at, panning, setPanning, spaceHeld }
}

/**
 * Escape gives up what the pointer has started on the sheet. It is heard before the shortcuts, which would let it go on at
 * the next move. `giveUp` answers false when there is nothing to give up: Escape then does what it does elsewhere.
 */
export function useGivingUp(active: boolean, giveUp: () => boolean): void {
  const latest = useRef(giveUp)
  useEffect(() => { latest.current = giveUp })
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !latest.current()) return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active])
}

/** Room a label needs on the right of the pointer, in pixels. */
const LABEL_ROOM = 260
/** Place of the label shown beside a point of the screen: on its left near the right edge, where it would be cut. */
export const besidePoint = (p: Point, width: number): { left?: number; right?: number; top: number } =>
  ({ top: p.y - 34, ...(p.x > width - LABEL_ROOM ? { right: width - p.x + 14 } : { left: p.x + 14 }) })

/** Follows a part picked in the palette, and drops it when the button is released over the sheet. */
export function usePlacing(svg: RefObject<SVGSVGElement | null>, active: boolean, handlers: { move: (e: PointerEvent) => void; drop: (e: PointerEvent) => void }) {
  const latest = useRef(handlers)
  useEffect(() => { latest.current = handlers })
  useEffect(() => {
    if (!active) return
    // Not under a panel nor an open menu: choosing an export there must not put the part down.
    const inside = (e: PointerEvent) => svg.current!.contains(document.elementFromPoint(e.clientX, e.clientY))
    const onMove = (e: PointerEvent) => { if (!stayed(e) && inside(e)) latest.current.move(e) }
    const onUp = (e: PointerEvent) => { if (e.button === 0 && inside(e)) latest.current.drop(e) }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [svg, active])
}
