import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { cleanText } from '../core/text.ts'
import type { SchematicDoc } from '../core/types.ts'
import { SchematicDrawing } from '../editor/SchematicDrawing.tsx'
import type { Levels } from '../layers/layers.ts'
import { seenOf } from '../layers/seen.ts'
import { libraryFile } from '../library/library.ts'
import { ArtSource } from '../wiring/art.tsx'
import { placedParts, realPart } from '../wiring/footprints.ts'
import type { Sheet } from '../wiring/sync.ts'
import { WiringDrawing } from '../wiring/WiringDrawing.tsx'
import { dataUrl, loadImage, read, toPng } from './images.ts'
import { load } from './load.ts'
import { creditsOf } from './page.ts'

/** A view of the document, on its own: colors, fonts and images are written in it, nothing depends on the page any more. */
export interface Drawing {
  readonly content: SVGGElement
  /** Extent, in pixels of the sheet at zoom 1, with some space around. */
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly credits: readonly string[]
  /** References of the parts whose image couldn't be read. They are drawn as plain boards. */
  readonly missing: readonly string[]
}

const SPACE = 20

/** What the layers show on the screen: the exports show the same. */
export interface LayerView {
  readonly levels: Levels
  readonly faintness: number
}

const SHAPE = [['fill', 'rgb(0, 0, 0)'], ['stroke', 'none']] as const
const LINE = [['stroke-width', '1px'], ['stroke-linejoin', 'miter'], ['stroke-linecap', 'butt']] as const
const TEXT = [['font-family', ''], ['font-size', ''], ['font-weight', '400'], ['text-anchor', 'start']] as const

const plain = (value: string): string => {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)
  if (rgb) return `#${rgb.slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
  return value.replace(/^([\d.]+)px$/, '$1').replace(/"/g, "'")
}

/** Copies a drawing of the page, with the colors and fonts it gets from the style sheet written on each shape. */
function standalone(source: SVGGElement): SVGGElement {
  const copy = source.cloneNode(true) as SVGGElement
  const from = [source, ...source.querySelectorAll('*')], to = [copy, ...copy.querySelectorAll('*')]
  from.forEach((element, i) => {
    const target = to[i]!
    const style = getComputedStyle(element)
    const write = (list: readonly (readonly [string, string])[], keep = true) => {
      for (const [name, usual] of list) {
        const value = style.getPropertyValue(name)
        if (keep && value !== usual) target.setAttribute(name, plain(value))
        else target.removeAttribute(name)
      }
    }
    const group = element.localName === 'g', image = element.localName === 'image'
    for (const n of target.childNodes) if (n.nodeType === Node.TEXT_NODE) n.nodeValue = cleanText(n.nodeValue ?? '')
    for (const a of [...target.attributes]) if (/^(class|style|pointer-events|vector-effect|data-.*)$/.test(a.name)) target.removeAttribute(a.name)
    write(SHAPE, !group && !image)
    write(LINE, !group && !image && style.stroke !== 'none')
    write(TEXT, element.localName === 'text')
    write([['opacity', '1']])
  })
  return copy
}

/** Draws off screen, in the page, so that the style sheet and the fonts apply. */
function render(view: ReactNode): Pick<Drawing, 'content' | 'box'> | null {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.className = 'paper'
  host.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden'
  document.body.append(host)
  const root = createRoot(host)
  try {
    flushSync(() => root.render(<svg><g>{view}</g></svg>))
    const g = host.querySelector('g')!
    const b = g.getBBox()
    if (!b.width && !b.height) return null
    const x = Math.floor(b.x - SPACE), y = Math.floor(b.y - SPACE)
    return { content: standalone(g), box: { x, y, w: Math.ceil(b.x + b.width + SPACE) - x, h: Math.ceil(b.y + b.height + SPACE) - y } }
  } finally {
    root.unmount()
    host.remove()
  }
}

/** Images of the library parts, held in the drawing instead of being links. */
async function readArt(doc: SchematicDoc): Promise<Map<string, string | null>> {
  const art = new Map<string, string | null>()
  for (const [c] of placedParts(doc)) {
    const src = realPart(doc, c.kind)?.art.src
    if (src) art.set(src, null)
  }
  await Promise.all([...art.keys()].map(async (src) => {
    try {
      let url = src.startsWith('data:') ? src : await dataUrl(await read(libraryFile(src)), src.endsWith('.webp') ? 'image/webp' : 'image/svg+xml')
      const image = await loadImage(url) // a damaged image counts as missing
      if (url.startsWith('data:image/webp')) url = await toPng(url, image.naturalWidth, image.naturalHeight)
      art.set(src, url)
    } catch { /* stays null */ }
  }))
  return art
}

/** Takes the drawing of a view out of the page, as the layers show it. Returns null when there is nothing to see. */
export async function takeDrawing(whole: SchematicDoc, sheet: Sheet, { levels, faintness }: LayerView): Promise<Drawing | null> {
  const seen = seenOf(whole, levels), { doc } = seen
  await load(Promise.all(FACES.map((f) => document.fonts.load(`${f.weight} 12px "${f.family}"`))))
  if (sheet === 'schematic') {
    const drawn = render(<SchematicDrawing seen={seen} faintness={faintness} />)
    return drawn && { ...drawn, credits: [], missing: [] }
  }
  const art = await readArt(doc)
  const drawn = render(<ArtSource value={(src) => art.get(src) ?? null}><WiringDrawing seen={seen} faintness={faintness} /></ArtSource>)
  if (!drawn) return null
  const missing = Object.values(doc.components).filter((c) => {
    const src = doc.wiring.parts[c.id] && realPart(doc, c.kind)?.art.src
    return src && !art.get(src)
  }).map((c) => c.ref)
  return { ...drawn, credits: creditsOf(doc), missing }
}

/** The fonts of the drawings. */
export const FACES = [
  { family: 'Barlow', weight: 500 }, { family: 'Barlow', weight: 600 },
  { family: 'Barlow Semi Condensed', weight: 500 }, { family: 'Barlow Semi Condensed', weight: 600 },
] as const
export type Face = (typeof FACES)[number]

/** The font a text asks for, among those above. */
export function faceOf(text: Element): Face {
  const semi = /^['"]?Barlow Semi Condensed/.test(text.getAttribute('font-family') ?? '')
  const bold = Number(text.getAttribute('font-weight') ?? 400) >= 600
  return FACES.find((f) => (f.family !== 'Barlow') === semi && (f.weight === 600) === bold)!
}
