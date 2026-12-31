import { useLayoutEffect, useRef } from 'react'
import { play } from '../motion/motion.ts'
import { useEditor } from '../store/editor.ts'
import { U } from '../core/geometry.ts'

/** Shows where the keyboard acts. Always the same size on screen. It glides from place to place, for the eye to follow. */
export function KeyCursor() {
  const cursor = useEditor((s) => s.cursor)
  return cursor && <Cross x={cursor.x * U} y={cursor.y * U} />
}

function Cross({ x, y }: { x: number; y: number }) {
  const zoom = useEditor((s) => s.view.zoom)
  const mark = useRef<SVGGElement>(null)
  useLayoutEffect(() => { play(mark.current!, 'appear', { opacity: 0, scale: '2.2' }, 'quick') }, [])
  return (
    <g className="key-cursor" style={{ transform: `translate(${x}px, ${y}px)`, transition: 'transform var(--press)' }}>
      <g transform={`scale(${1 / zoom})`}><g ref={mark}><circle r={9} /><path d="M-20 0h11M9 0h11M0 -20v11M0 9v11" /></g></g>
    </g>
  )
}
