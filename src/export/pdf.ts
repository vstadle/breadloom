import { jsPDF } from 'jspdf'
import { svg2pdf } from 'svg2pdf.js'
import { cleanText } from '../core/text.ts'
import { faceOf, FACES, type Drawing } from './drawing.tsx'
import medium from './fonts/Barlow-Medium.ttf?url'
import bold from './fonts/Barlow-SemiBold.ttf?url'
import semiMedium from './fonts/BarlowSemiCondensed-Medium.ttf?url'
import semiBold from './fonts/BarlowSemiCondensed-SemiBold.ttf?url'
import { canvasOf, dataUrl, read, toPng } from './images.ts'
import { load } from './load.ts'
import { layoutPage, MARGIN, wrap } from './page.ts'
import { measurer, svg, textElement } from './svg.ts'

/** The PDF format needs complete fonts, in the order of FACES. They also hold the Ω sign, which the fonts of the page lack. */
const FILES = [medium, bold, semiMedium, semiBold]
const DPI = 300

const NAME = FACES[1], SMALL = FACES[2]
const NAME_SIZE = 3.6, SMALL_SIZE = 2.6 // millimeters
const LINE = 3.5
const GAP = 5

/** A text with characters that our fonts don't have becomes a picture, drawn with the fonts of the computer. */
function pictureOf(text: Element): SVGImageElement {
  const face = faceOf(text), size = Number(text.getAttribute('font-size')), content = text.textContent ?? ''
  const w = measurer(face, size)(content) + size * 0.2, h = size * 1.5, zoom = 48 / size
  const [canvas, context] = canvasOf(w * zoom, h * zoom)
  context.font = `${face.weight} ${size * zoom}px "${face.family}", sans-serif`
  context.fillStyle = text.getAttribute('fill') ?? '#000'
  context.fillText(content, 0, size * 1.1 * zoom)
  const anchor = text.getAttribute('text-anchor')
  const x = Number(text.getAttribute('x') ?? 0) - (anchor === 'middle' ? w / 2 : anchor === 'end' ? w : 0)
  const image = svg('image', { x, y: Number(text.getAttribute('y') ?? 0) - size * 1.1, width: w, height: h, href: canvas.toDataURL('image/png'), preserveAspectRatio: 'none' })
  const turn = text.getAttribute('transform')
  if (turn) image.setAttribute('transform', turn)
  return image
}

/**
 * A PDF made by svg2pdf fades shapes one by one: white names vanish on a faint board, and wires show through it. The faint
 * layers are drawn on white paper, so mix their colors with white instead: it looks the same as fading them as a whole.
 */
function fade(group: Element): void {
  const share = Number(group.getAttribute('opacity'))
  group.removeAttribute('opacity')
  const mixed = (color: string): string => color.replace(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i, (_, ...c: string[]) =>
    `#${c.slice(0, 3).map((v) => Math.round(255 + (parseInt(v, 16) - 255) * share).toString(16).padStart(2, '0')).join('')}`)
  for (const e of group.querySelectorAll('*')) {
    if (e.localName === 'image') e.setAttribute('opacity', String(share * Number(e.getAttribute('opacity') ?? 1)))
    if (e.localName === 'image' || e.localName === 'g') continue
    e.setAttribute('fill', mixed(e.getAttribute('fill') ?? '#000000')) // black is the usual color, left out of the drawing
    if (e.hasAttribute('stroke')) e.setAttribute('stroke', mixed(e.getAttribute('stroke')!))
  }
}

/** jsPDF gives its fonts a character collection that doesn't exist, which strict readers report. Same length: the file keeps its index. */
function named(file: ArrayBuffer): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(file)
  const [wrong, right] = ['/Ordering (Identity-H)', '/Ordering (Identity)  '].map((s) => new TextEncoder().encode(s)) as [Uint8Array, Uint8Array]
  for (let at = bytes.indexOf(wrong[0]!); at >= 0; at = bytes.indexOf(wrong[0]!, at + 1)) if (wrong.every((b, i) => bytes[at + i] === b)) bytes.set(right, at)
  return bytes
}

/** One A4 page: the drawing as large as it fits, then its name, the view, the date and the credits. Lines and texts stay sharp. */
export async function toPdf(drawing: Drawing, title: string, view: string, date: string): Promise<Blob> {
  const fonts = await Promise.all(FILES.map(async (f) => (await dataUrl(await load(read(f)), 'font/ttf')).split(',')[1]!))
  const measure = measurer(SMALL, SMALL_SIZE)
  const creditLines = (width: number) => drawing.credits.flatMap((c) => wrap(c, width, measure))
  const { x, y, w, h } = drawing.box
  const page = layoutPage({ w, h }, (width) => GAP + NAME_SIZE + creditLines(width).length * LINE)
  const width = page.w - 2 * MARGIN
  const credits = creditLines(width)

  const root = svg('svg', { viewBox: `0 0 ${page.w} ${page.h}`, width: page.w, height: page.h })
  const place = svg('g', { transform: `translate(${page.x} ${page.y}) scale(${page.scale}) translate(${-x} ${-y})` })
  const content = drawing.content.cloneNode(true) as SVGGElement
  for (const pass of content.children) if (pass.hasAttribute('opacity')) fade(pass)
  place.append(content)
  const bottom = page.h - MARGIN, base = bottom - credits.length * LINE
  const about = `${view} · ${date}`
  const nameWidth = width - measure(about) - GAP
  let name = cleanText(title)
  while (name.length > 1 && measurer(NAME, NAME_SIZE)(name) > nameWidth) name = `${name.replace(/…$/, '').slice(0, -1)}…`
  root.append(place, textElement(name, MARGIN, base, NAME, NAME_SIZE, '#15272e'), textElement(about, page.w - MARGIN, base, SMALL, SMALL_SIZE, '#5b6f77', 'end'),
    ...credits.map((l, i) => textElement(l, MARGIN, base + (i + 1) * LINE, SMALL, SMALL_SIZE, '#5b6f77')))

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: page.landscape ? 'landscape' : 'portrait', compress: true, putOnlyUsedFonts: true })
  pdf.setProperties({ title: cleanText(title), creator: 'BreadLoom' })
  const glyphs = FACES.map((f, i) => {
    const file = `${f.family.replace(/ /g, '')}-${f.weight}.ttf`
    pdf.addFileToVFS(file, fonts[i]!)
    pdf.addFont(file, f.family, 'normal', f.weight)
    pdf.setFont(f.family, 'normal', f.weight)
    return (pdf.getFont() as unknown as { metadata: { characterToGlyph(code: number): number } }).metadata
  })
  pdf.setFont('times', 'normal') // where svg2pdf starts from
  // The usual compression of images takes four times as long, for files hardly smaller.
  const addImage = pdf.addImage.bind(pdf) as (...a: unknown[]) => jsPDF
  pdf.addImage = ((data: string, format: string, x: number, y: number, w: number, h: number) => addImage(data, format, x, y, w, h, undefined, 'FAST')) as typeof pdf.addImage
  for (const t of [...root.querySelectorAll('text')]) {
    const font = glyphs[FACES.indexOf(faceOf(t))]!
    if ([...(t.textContent ?? '')].some((c) => c.codePointAt(0)! > 0xffff || !font.characterToGlyph(c.charCodeAt(0)))) t.replaceWith(pictureOf(t))
    else t.setAttribute('font-family', `'${faceOf(t).family}'`)
  }
  const dots = Math.max((page.scale / 25.4) * DPI, 1) // per pixel of the sheet
  for (const image of place.querySelectorAll('image')) {
    const href = image.getAttribute('href')!
    if (href.startsWith('data:image/svg')) image.setAttribute('href', await toPng(href, Number(image.getAttribute('width')) * dots, Number(image.getAttribute('height')) * dots))
  }
  await svg2pdf(root, pdf, { x: 0, y: 0, width: page.w, height: page.h })
  return new Blob([named(pdf.output('arraybuffer'))], { type: 'application/pdf' })
}
