import type { SchematicDoc } from '../core/types.ts'
import type { Sheet } from '../wiring/sync.ts'
import { takeDrawing, type LayerView } from './drawing.tsx'
import { load } from './load.ts'
import { fileName } from './page.ts'
import { toPngFile, toSvg } from './picture.ts'

export type Format = 'pdf' | 'png' | 'svg'

export interface Exported {
  readonly file: string
  readonly blob: Blob
  /** References of the library parts whose image couldn't be read. */
  readonly missing: readonly string[]
}

/** Draws a view into a file, as the layers show it. Returns null when there is nothing to draw. */
export async function exportView(doc: SchematicDoc, sheet: Sheet, format: Format, layers: LayerView): Promise<Exported | null> {
  const drawing = await takeDrawing(doc, sheet, layers)
  if (!drawing) return null
  const view = sheet === 'wiring' ? 'Câblage' : 'Schéma'
  const blob = format === 'svg' ? new Blob([(await toSvg(drawing, doc.name)).text], { type: 'image/svg+xml' })
    : format === 'png' ? await toPngFile(drawing, doc.name)
    : await (await load(import('./pdf.ts'))).toPdf(drawing, doc.name, view, new Date().toLocaleDateString('fr', { dateStyle: 'long' }))
  return { file: fileName(doc.name, view.toLowerCase(), format), blob, missing: drawing.missing }
}
