import { defOf } from '../catalog/index.ts'
import { cleanText } from '../core/text.ts'
import type { SchematicDoc } from '../core/types.ts'
import { placedParts, realPart } from '../wiring/footprints.ts'

/** What Windows keeps for itself, whatever the extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i
/** Bytes: most file systems refuse names over 255, and a letter takes up to four. */
const LONGEST = 200
/** Name of an exported file: the name of the schematic, without what file systems refuse. */
export function fileName(name: string, view: string | null, extension: string): string {
  let clean = cleanText(name).replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).trim()
  while (new TextEncoder().encode(clean).length > LONGEST) clean = [...clean].slice(0, -1).join('')
  if (RESERVED.test(clean.split('.')[0]!)) clean = `Schéma ${clean}`
  return `${clean || 'Schéma'}${view ? ` - ${view}` : ''}.${extension}`
}

/** Splits a text into lines no wider than `width`. A word longer than a line keeps its own line. */
export function wrap(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word
    if (line && measure(longer) > width) {
      lines.push(line)
      line = word
    } else line = longer
  }
  return line ? [...lines, line] : lines
}

const LICENSE_PAGE: ReadonlyMap<string, string> = new Map([['CC BY-SA 3.0', 'creativecommons.org/licenses/by-sa/3.0']])

/** Authors of the library drawings visible in the wiring view. Their license asks for it wherever the drawing is shown. */
export function creditsOf(doc: SchematicDoc): string[] {
  const byLicense = new Map<string, Set<string>>()
  for (const [c] of placedParts(doc)) {
    const credit = realPart(doc, c.kind)?.credit
    if (!credit) continue
    const by = [credit.author, credit.license ? credit.source : ''].filter((t, i, all) => t && all.indexOf(t) === i).join(', ')
    const part = cleanText(defOf(doc, c.kind).name) + (by && ` (${cleanText(by)})`)
    byLicense.set(credit.license, (byLicense.get(credit.license) ?? new Set()).add(part))
  }
  return [...byLicense].map(([license, parts]) => license
    ? `Dessins de composants\u00a0: ${[...parts].join(', ')}. Adaptés, sous licence ${license}${LICENSE_PAGE.has(license) ? `\u00a0: ${LICENSE_PAGE.get(license)}` : ''}`
    : `Dessins importés\u00a0: ${[...parts].join(', ')}`)
}

/** Millimeters. */
export const MARGIN = 12
const A4 = { short: 210, long: 297 }
/** Largest size of a drawing, in millimeters per pixel of the sheet: twice the real size of the parts. */
const MAX_SCALE = 0.254

export interface Page {
  readonly landscape: boolean
  readonly w: number
  readonly h: number
  /** Millimeters per pixel of the sheet. */
  readonly scale: number
  /** Top left corner of the drawing. */
  readonly x: number
  readonly y: number
}

/** Places a drawing on an A4 page, on the side where it is the largest. `footer` gives the height kept below it, for a page width. */
export function layoutPage(drawing: { readonly w: number; readonly h: number }, footer: (width: number) => number): Page {
  const place = (landscape: boolean): Page => {
    const w = landscape ? A4.long : A4.short, h = landscape ? A4.short : A4.long
    const width = w - 2 * MARGIN, height = h - 2 * MARGIN - footer(w - 2 * MARGIN)
    const scale = Math.min(width / drawing.w, height / drawing.h, MAX_SCALE)
    return { landscape, w, h, scale, x: MARGIN + (width - drawing.w * scale) / 2, y: MARGIN + (height - drawing.h * scale) / 2 }
  }
  const upright = place(false), wide = place(true)
  return wide.scale > upright.scale * 1.001 ? wide : upright
}
