import { memo } from 'react'
import type { SchematicDoc } from '../core/types.ts'
import { Thumb } from '../editor/Thumb.tsx'
import type { Sheet } from '../store/editor.ts'
import { PartThumb } from '../wiring/PartThumb.tsx'

/**
 * A part as a view draws it: its symbol, or the real part. The drawing is most of the work of a tile or of a row, and almost
 * never changes: it is kept as long as these values stay the same. So give it the list of modules of the document, which
 * stays the same object from one change to the next, and not the document.
 */
export const PartDrawing = memo(function PartDrawing({ sheet, modules, kind, value }: { sheet: Sheet; modules: SchematicDoc['customModules']; kind: string; value: string }) {
  const View = sheet === 'wiring' ? PartThumb : Thumb
  return <View doc={{ customModules: modules }} kind={kind} value={value} />
})
