import type { SchematicDoc } from '../core/types.ts'
import { fromBase64, toBase64 } from './base64.ts'
import { cleanDrawing } from './convert.ts'

const SVG = 'data:image/svg+xml;base64,'

/**
 * A schematic read from a file, which somebody else may have made: the drawings it holds get the same treatment as those of
 * an imported part. Throws a PartError when one of them would stop the page.
 */
export function withCleanDrawings(doc: SchematicDoc): SchematicDoc {
  let changed = false
  const customModules = doc.customModules.map((m) => {
    if (!m.real?.art.src.startsWith(SVG)) return m
    const text = fromBase64(m.real.art.src.slice(SVG.length)), clean = cleanDrawing(text)
    if (clean === text) return m
    changed = true
    return { ...m, real: { ...m.real, art: { ...m.real.art, src: SVG + toBase64(clean) } } }
  })
  return changed ? { ...doc, customModules } : doc
}
