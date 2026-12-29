import { U, useEditor } from '../store/editor.ts'

/** Shows where the keyboard acts. Always the same size on screen. */
export function KeyCursor() {
  const cursor = useEditor((s) => s.cursor)
  const zoom = useEditor((s) => s.view.zoom)
  return cursor && (
    <g className="key-cursor" transform={`translate(${cursor.x * U} ${cursor.y * U}) scale(${1 / zoom})`}>
      <circle r={9} /><path d="M-20 0h11M9 0h11M0 -20v11M0 9v11" />
    </g>
  )
}
