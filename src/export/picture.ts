import medium from '@fontsource/barlow/files/barlow-latin-500-normal.woff2?url'
import bold from '@fontsource/barlow/files/barlow-latin-600-normal.woff2?url'
import semiMedium from '@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-500-normal.woff2?url'
import semiBold from '@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-600-normal.woff2?url'
import { cleanText } from '../core/text.ts'
import { faceOf, type Drawing, type Face } from './drawing.tsx'
import { canvasOf, dataUrl, loadImage, read } from './images.ts'
import { load } from './load.ts'
import { wrap } from './page.ts'
import { measurer, svg, textElement } from './svg.ts'

const FONT_FILES: Readonly<Record<string, string>> = { 'Barlow 500': medium, 'Barlow 600': bold, 'Barlow Semi Condensed 500': semiMedium, 'Barlow Semi Condensed 600': semiBold }
const CREDIT = { family: 'Barlow Semi Condensed', weight: 500 } as const
const CREDIT_SIZE = 11
const CREDIT_WIDTH = 460

/** The drawing as an SVG file that needs nothing else: fonts, images and credits are inside. */
export async function toSvg(drawing: Drawing, title: string): Promise<{ text: string; w: number; h: number }> {
  const { x, y, h } = drawing.box
  const w = drawing.credits.length ? Math.max(drawing.box.w, CREDIT_WIDTH) : drawing.box.w
  const measure = measurer(CREDIT, CREDIT_SIZE)
  const lines = drawing.credits.flatMap((c) => wrap(c, w - 40, measure))
  const height = h + (lines.length ? lines.length * CREDIT_SIZE * 1.35 + 12 : 0)
  const left = x - (w - drawing.box.w) / 2
  const root = svg('svg', { viewBox: `${left} ${y} ${w} ${height}`, width: w, height })
  const name = svg('title', {})
  name.textContent = cleanText(title)
  root.append(name, svg('rect', { x: left, y, width: w, height, fill: '#ffffff' }), drawing.content.cloneNode(true),
    ...lines.map((l, i) => textElement(l, left + 20, y + h + CREDIT_SIZE + i * CREDIT_SIZE * 1.35, CREDIT, CREDIT_SIZE, '#5b6f77')))
  const faces = new Map<string, Face>()
  for (const t of root.querySelectorAll('text')) faces.set(`${faceOf(t).family} ${faceOf(t).weight}`, faceOf(t))
  const rules = await Promise.all([...faces].map(async ([id, f]) =>
    `@font-face{font-family:'${f.family}';font-weight:${f.weight};src:url(${await dataUrl(await load(read(FONT_FILES[id]!)), 'font/woff2')}) format('woff2')}`))
  if (rules.length) {
    const style = svg('style', {})
    style.textContent = rules.join('\n')
    name.after(style)
  }
  return { text: new XMLSerializer().serializeToString(root), w, h: height }
}

const PNG_SCALE = 3
const MAX_SIDE = 10_000
const MAX_PIXELS = 48_000_000

export async function toPngFile(drawing: Drawing, title: string): Promise<Blob> {
  const { text, w, h } = await toSvg(drawing, title)
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }))
  try {
    const image = await loadImage(url)
    const scale = Math.min(PNG_SCALE, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)))
    const [canvas, context] = canvasOf(w * scale, h * scale)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No image'))), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}
