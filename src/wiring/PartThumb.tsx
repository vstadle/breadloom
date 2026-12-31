import type { SchematicDoc } from '../core/types.ts'
import { rectOf, U, union } from '../core/geometry.ts'
import { BoardArt, PartArt } from './art.tsx'
import { BOARDS, isBoardKind } from './boards.ts'
import { footprintOf } from './footprints.ts'

/** Small drawing of a real part, for the palette and the search results. */
export function PartThumb({ doc, kind, value }: { doc: Pick<SchematicDoc, 'customModules'>; kind: string; value: string }) {
  const board = isBoardKind(kind)
  const footprint = board ? null : footprintOf(doc, kind)
  const r = board ? BOARDS[kind].rect : union(footprint!.body, rectOf(footprint!.legs))
  const pad = 0.6
  return (
    <svg className="thumb real" viewBox={`${(r.x1 - pad) * U} ${(r.y1 - pad) * U} ${(r.x2 - r.x1 + 2 * pad) * U} ${(r.y2 - r.y1 + 2 * pad) * U}`} aria-hidden="true">
      {board ? <BoardArt kind={kind} /> : <PartArt doc={doc} kind={kind} value={value} />}
    </svg>
  )
}
