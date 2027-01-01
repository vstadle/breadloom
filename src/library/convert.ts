import { cleanText } from '../core/text.ts'
import { trusted } from '../core/trusted.ts'
import type { ModuleDef, RealPart, Rect } from '../core/types.ts'
import { PartError } from './partError.ts'
import { fitPins, netsOfPins, MAX_PINS, modulePins, pinName, placePins, type RawPin } from './pins.ts'


/**
 * Turns a part in the Fritzing format (a description and a drawing) into a module of this editor. Runs in the browser:
 * once to prepare the library shipped with the application, then for each file the user imports.
 */

export interface Converted {
  readonly module: Omit<ModuleDef, 'id' | 'real'> & { readonly real: Omit<RealPart, 'art' | 'credit'> }
  readonly svg: string
  readonly art: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly author: string
  readonly url: string
  readonly keywords: string
  readonly family: string
  readonly variant: string
  /** Largest distance between a main pin of the drawing and the grid point it was given, in grid units. */
  readonly drift: number
}

/** Well above the most detailed part known. Beyond, the page would stop answering while it reads the file. */
const MAX_TAGS = 100_000, MAX_ATTRIBUTES = 200, MAX_CONNECTORS = 500, MAX_SHAPES = 100_000
const TOO_DETAILED = 'Ce composant est trop détaillé pour être importé.'
/** Grid units per inch: one unit is 50 mil. */
const UNITS = 20
const PX = 100 // pixels per inch while measuring

const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'
const ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'use', 'symbol', 'style', 'image',
  'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'filter', 'fegaussianblur', 'feoffset', 'feblend', 'femerge',
  'femergenode', 'fecolormatrix', 'fecomposite', 'feflood',
])
/** A link inside the file, or a picture it contains. Anything else would load something from elsewhere. */
const SAFE_LINK = /^\s*(#|data:image\/(png|jpeg|gif|webp);base64,)/i
/** What a value may call, next to url() of something in the same drawing. '' is a plain parenthesis. */
const CALLS = new Set(['', 'rgb', 'rgba', 'hsl', 'hsla', 'var', 'calc', 'matrix', 'translate', 'scale', 'rotate', 'skewx', 'skewy'])
const INSIDE = /^["']?#[^"']*["']?$/

/**
 * A value of an attribute or a style that names no other address. That takes a function, url() being only one of them: those
 * that aren't known go, and so do the escapes, which can spell any name.
 */
export function cleanValue(value: string): string {
  if (!/[(\\]/.test(value)) return value
  const [first, ...rest] = value.replaceAll('\\', '').split('(')
  const kept = [first!]
  for (const piece of rest) {
    const before = kept.at(-1)!
    const name = /[\w-]*$/.exec((kept.at(-2) ?? '').slice(-24) + before.slice(-24))![0].toLowerCase()
    const end = piece.indexOf(')')
    if (CALLS.has(name) || (name === 'url' && end >= 0 && INSIDE.test(piece.slice(0, end).trim()))) kept.push('(', piece)
    else kept.splice(-1, 1, before.slice(0, Math.max(0, before.length - name.length)), 'none', end < 0 ? '' : piece.slice(end + 1))
  }
  return kept.join('')
}

/** OCR A has the same width as any monospaced font. Fonts of the page don't reach a drawing shown as an image. */
const fontOf = (family: string): string => (/ocr|mono|courier|consol/i.test(family) ? "'DejaVu Sans Mono', Menlo, Consolas, monospace" : "'Noto Sans', 'Segoe UI', Roboto, Arial, sans-serif")
/** The rules that start with @ can name an address too, and none is of use here. */
export const cleanCss = (css: string): string => cleanValue(css.replace(/@import[^;]*;?/gi, '').replaceAll('@', ''))
  .replace(/font-family\s*:\s*([^;}]+)/gi, (_, f: string) => `font-family:${fontOf(f)}`)

/** Copies what a drawing needs and nothing else: no script, no event, no link to the outside. */
function cleanCopy(from: Element, digits: number, page: Document): Element | null {
  const tag = from.localName.toLowerCase()
  if ((from.namespaceURI !== null && from.namespaceURI !== SVG_NS) || !ELEMENTS.has(tag)) return null
  if (from.attributes.length > MAX_ATTRIBUTES) throw new PartError(TOO_DETAILED)
  const to = page.createElementNS(SVG_NS, from.localName)
  const shorten = new RegExp(`(\\.\\d{${digits}})\\d+`, 'g')
  for (const a of from.attributes) {
    const name = a.localName
    if (/^on/i.test(name) || name === 'xmlns' || a.prefix === 'xmlns') continue
    if (name === 'href') {
      if (SAFE_LINK.test(a.value)) to.setAttributeNS(XLINK_NS, 'xlink:href', a.value)
      continue
    }
    if (a.prefix && a.prefix !== 'xml') continue // data of the drawing software
    let value = a.value
    if (name === 'style') value = cleanCss(value)
    else if (name === 'font-family') value = fontOf(value)
    else if (name !== 'id' && name !== 'class') value = cleanValue(value)
    if (/^(d|points|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|stroke-width)$/.test(name)) value = value.replace(shorten, '$1').replace(/\s+/g, ' ').trim()
    to.setAttribute(name, value)
  }
  if (tag === 'image' && !to.hasAttributeNS(XLINK_NS, 'href')) return null
  if (tag === 'style') {
    if (from.textContent) to.append(cleanCss(from.textContent)) // as a whole: a word could be cut in two by a comment
    return to
  }
  for (const child of from.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const copy = cleanCopy(child as Element, digits, page)
      if (copy) to.append(copy)
    } else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
      if (tag === 'text' || tag === 'tspan') to.append(child.textContent ?? '')
    }
  }
  return tag === 'g' && to.childNodes.length === 0 && !to.id ? null : to
}

const DRAWN_BY = ['filter', 'mask', 'clip-path', 'marker-start', 'marker-mid', 'marker-end', 'fill', 'stroke']
/** A name after #, as a browser reads it: %75 is u, and the spaces around don't count. */
function nameIn(text: string | undefined): string | undefined {
  try { return text && decodeURIComponent(text.trim()) } catch { return text }
}
const NAMES_ELSEWHERE = /url\(/i

/**
 * Refuses the few lines that stand for billions of shapes, by naming each other: the page would never end drawing them.
 * `styleOf` gives the names that come from a style sheet.
 */
function refuseEndless(root: Element, styleOf?: (el: Element) => CSSStyleDeclaration): void {
  const byId = new Map<string, Element>(), known = new Map<Element, number>()
  for (const el of root.querySelectorAll('[id]')) if (!byId.has(el.id)) byId.set(el.id, el)
  const named = (el: Element): (string | undefined)[] => {
    const style = styleOf?.(el), values = [el.getAttribute('style'), ...DRAWN_BY.flatMap((p) => [el.getAttribute(p), style?.getPropertyValue(p)])]
    return [/^\s*#(.+)/.exec(el.getAttributeNS(XLINK_NS, 'href') ?? '')?.[1], ...values.flatMap((v) => [...(v ?? '').matchAll(/url\(\s*["']?\s*#([^"')]+)/gi)].map((m) => m[1]))].map(nameIn)
  }
  const inside = new Set<Element>()
  const count = (el: Element): number => {
    const found = known.get(el)
    if (found !== undefined) return found
    if (inside.has(el)) throw new PartError(TOO_DETAILED) // a loop: it has no end, and no use
    inside.add(el)
    let sum = 1
    for (const child of el.children) sum += count(child)
    for (const name of new Set(named(el))) {
      const target = name === undefined ? undefined : byId.get(name)
      if (target && !/gradient$/i.test(target.localName)) sum += count(target)
    }
    if (sum > MAX_SHAPES) throw new PartError(TOO_DETAILED)
    inside.delete(el)
    known.set(el, sum)
    return sum
  }
  count(root)
}

/** Hidden page of its own, where drawings are measured. Its rule lets nothing be fetched, whatever the drawing asks for. */
function quietPage(): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-same-origin') // no script either
  frame.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;width:1px;height:1px;border:0'
  document.body.append(frame)
  const page = frame.contentDocument!
  page.open()
  page.write(trusted('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src-attr \'unsafe-inline\'"><body>'))
  page.close()
  return frame
}
/**
 * Puts a drawing in a page, where it can be measured, and returns what takes it back as it was. The policy of the page accepts
 * no style sheet written in it, and the hidden page has the same one: those of the drawing are given to the browser as objects.
 */
function show(svg: Element, host: HTMLElement): () => void {
  const page = host.ownerDocument, { CSSStyleSheet } = page.defaultView as unknown as typeof globalThis
  const kept = [...svg.querySelectorAll('style')].map((style) => {
    const mark = page.createComment(''), sheet = new CSSStyleSheet()
    style.replaceWith(mark)
    sheet.replaceSync(style.textContent ?? '')
    return { style, mark, sheet }
  })
  // A style sheet of the drawing would otherwise reach what holds it.
  const root = host.attachShadow({ mode: 'open' })
  root.adoptedStyleSheets = kept.map((k) => k.sheet)
  root.append(svg)
  page.body.append(host)
  return () => {
    svg.remove() // first: back in the page, they would be refused
    for (const { style, mark } of kept) mark.replaceWith(style)
  }
}
const namesInStyles = (svg: Element): boolean => [...svg.querySelectorAll('style')].some((s) => NAMES_ELSEWHERE.test(s.textContent ?? ''))

/** Whether a copy says the same as what it was made from. */
function isSame(from: Element, to: Element): boolean {
  const said = (el: Element) => [...el.attributes].filter((a) => a.name !== 'xmlns' && a.prefix !== 'xmlns').map((a) => `${a.name}=${a.value}`).sort().join('\n')
  return from.localName === to.localName && said(from) === said(to) && from.children.length === to.children.length &&
    (from.children.length > 0 || from.textContent === to.textContent) && [...from.children].every((child, i) => isSame(child, to.children[i]!))
}

/**
 * The drawing of a part that comes inside a schematic made by somebody else, with the same rules as the one of a part that is
 * imported. It is given back as it is when there is nothing to take out. Throws a PartError when it would stop the page.
 */
export function cleanDrawing(text: string): string {
  if (text.split('<').length > MAX_TAGS) throw new PartError(TOO_DETAILED)
  const from = new DOMParser().parseFromString(trusted(text), 'text/xml')
  const root = from.documentElement
  if (from.querySelector('parsererror') || root.localName !== 'svg') return text // no browser draws it
  const copy = cleanCopy(root, 20, document.implementation.createHTMLDocument(''))!
  refuseEndless(copy)
  if (namesInStyles(copy)) {
    const quiet = quietPage(), page = quiet.contentDocument!
    try {
      const host = page.createElement('div')
      const takeBack = show(copy, host)
      refuseEndless(copy, (el) => page.defaultView!.getComputedStyle(el))
      takeBack()
    } finally {
      quiet.remove()
    }
  }
  return /^<svg[\s>]/.test(text) && isSame(root, copy) ? text : new XMLSerializer().serializeToString(copy)
}

/** From another page: `instanceof` doesn't know its elements. */
const isDrawn = (el: Element): el is SVGGraphicsElement => 'getBBox' in el
const isLine = (el: Element): el is SVGLineElement => el.localName === 'line'

function parseXml(text: string, what: string): Document {
  if (text.split('<').length > MAX_TAGS) throw new PartError(TOO_DETAILED)
  const doc = new DOMParser().parseFromString(trusted(text.replace(/^\uFEFF/, '').trimStart()), 'text/xml')
  if (doc.querySelector('parsererror')) throw new PartError(`${what} est illisible.`)
  return doc
}

const LENGTH = /^([\d.]+(?:e-?\d+)?)\s*(in|mm|cm|pt|px)?$/i
/** Real size of the drawing in inches. Without a real unit, pixels per inch depend on the software that saved the file. */
function sizesOf(root: Element, text: string): { w: number; h: number }[] {
  const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  const read = (name: 'width' | 'height', fallback: number | undefined) => {
    const m = LENGTH.exec(root.getAttribute(name)?.trim() ?? '')
    return m ? { value: Number(m[1]), unit: m[2]?.toLowerCase() ?? 'px' } : { value: fallback ?? 0, unit: 'px' }
  }
  const w = read('width', box?.[2]), h = read('height', box?.[3])
  const fixed: Record<string, number> = { in: 1, mm: 25.4, cm: 2.54, pt: 72 }
  const scale = fixed[w.unit]
  if (scale) return [{ w: w.value / scale, h: h.value / (fixed[h.unit] ?? scale) }]
  const illustrator = /Adobe Illustrator/i.test(text.slice(0, 2000))
  return (illustrator ? [72, 90, 96] : [90, 72, 96]).map((dpi) => ({ w: w.value / dpi, h: h.value / dpi }))
}

const textOf = (root: Element, tag: string): string => cleanText(root.getElementsByTagName(tag)[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '')

export function convertPart(fzp: string, drawing: string): Converted {
  const part = parseXml(fzp, 'La description du composant').documentElement
  const source = parseXml(drawing, 'Le dessin du composant').documentElement
  if (source.localName !== 'svg') throw new PartError('Le dessin du composant est illisible.')
  const sizes = sizesOf(source, drawing).filter((s) => s.w > 0.02 && s.h > 0.02 && s.w < 40 && s.h < 40)
  if (!sizes.length) throw new PartError('La taille du composant est inconnue.')
  const connectors = [...part.querySelectorAll('connectors > connector')]
  if (!connectors.length) throw new PartError('Ce composant n’a aucune broche.')
  if (connectors.length > MAX_CONNECTORS) throw new PartError(`Ce composant a plus de ${MAX_PINS} broches.`) // before comparing them two by two

  const box = source.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  const perInch = (box?.[2] ?? sizes[0]!.w * 90) / sizes[0]!.w
  const quiet = quietPage(), page = quiet.contentDocument!
  try {
    const svg = cleanCopy(source, Math.max(2, Math.min(6, Math.ceil(4.6 - Math.log10(perInch)))), page) as SVGSVGElement
    if (!box) svg.setAttribute('viewBox', `0 0 ${parseFloat(source.getAttribute('width')!)} ${parseFloat(source.getAttribute('height')!)}`)
    svg.setAttribute('width', String(sizes[0]!.w * PX))
    svg.setAttribute('height', String(sizes[0]!.h * PX))
    svg.setAttribute('preserveAspectRatio', 'none')
    svg.removeAttribute('x')
    svg.removeAttribute('y')
    svg.removeAttribute('style')
    refuseEndless(svg) // before it is in a page, which would follow every name

    const host = page.createElement('div')
    host.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;contain:strict;width:1px;height:1px;overflow:hidden'
    const styled = namesInStyles(svg)
    const takeBack = show(svg, host)
    if (styled) refuseEndless(svg, (el) => page.defaultView!.getComputedStyle(el))

    const frame = svg.getScreenCTM()!.inverse()
    const view = svg.viewBox.baseVal
    /** From the coordinates of an element to inches from the top left corner of the drawing. */
    const inches = (el: SVGGraphicsElement, x: number, y: number) => {
      const p = new DOMPoint(x, y).matrixTransform(frame.multiply(el.getScreenCTM()!))
      return { x: ((p.x - view.x) / view.width) * sizes[0]!.w, y: ((p.y - view.y) / view.height) * sizes[0]!.h }
    }
    const byId = new Map<string, SVGGraphicsElement>()
    for (const el of svg.querySelectorAll('[id]')) if (isDrawn(el) && !byId.has(el.id)) byId.set(el.id, el)
    const centerOf = (el: SVGGraphicsElement) => {
      const b = el.getBBox()
      return inches(el, b.x + b.width / 2, b.y + b.height / 2)
    }

    const raw: RawPin[] = []
    for (const c of connectors) {
      const p = c.querySelector('breadboardView p')
      const el = byId.get(p?.getAttribute('svgId') ?? '')
      if (!el) throw new PartError('Une broche manque sur le dessin du composant.')
      const leg = byId.get(p!.getAttribute('legId') ?? '')
      const terminal = byId.get(p!.getAttribute('terminalId') ?? '')
      let pos = centerOf(terminal ?? el)
      if (leg && isLine(leg)) { // flexible lead: it ends away from the body
        const ends = [inches(leg, leg.x1.baseVal.value, leg.y1.baseVal.value), inches(leg, leg.x2.baseVal.value, leg.y2.baseVal.value)]
        const away = (q: { x: number; y: number }) => Math.hypot(q.x - sizes[0]!.w / 2, q.y - sizes[0]!.h / 2)
        pos = away(ends[0]!) > away(ends[1]!) ? ends[0]! : ends[1]!
        // The original software draws these leads itself.
        leg.setAttribute('style', `stroke:#9aa1a5;stroke-width:${((leg.ownerSVGElement!.viewBox.baseVal.width / sizes[0]!.w) * 0.028).toFixed(3)};stroke-linecap:round;display:inline;visibility:visible;opacity:1`)
      }
      if (!Number.isFinite(pos.x + pos.y)) throw new PartError('Une broche est mal placée sur le dessin du composant.')
      const id = c.getAttribute('id') ?? '' // a few files give the same one to two pins
      raw.push({ id: raw.some((q) => q.id === id) ? `${id} ${raw.length}` : id, name: pinName(cleanText((c.getAttribute('name') ?? '').trim()), textOf(c, 'description')), ...pos })
    }

    const buses = [...part.querySelectorAll('buses > bus')].map((b) => [...b.querySelectorAll('nodeMember')].map((m) => m.getAttribute('connectorId') ?? ''))
    const netOf = netsOfPins(raw.map((p) => p.id), buses)
    const { main, fit } = fitPins(raw, sizes.map((size) => (size.w / sizes[0]!.w) * UNITS))
    const { kept, drift } = placePins(raw, main, fit, netOf)
    const { origin, pins, ties, legs, plugs } = modulePins(kept, drift)

    // Room taken on the sheet: what is drawn, inside the frame of the drawing.
    const drawn = svg.getBBox()
    const [a, b] = [inches(svg, Math.max(drawn.x, view.x), Math.max(drawn.y, view.y)), inches(svg, Math.min(drawn.x + drawn.width, view.x + view.width), Math.min(drawn.y + drawn.height, view.y + view.height))]
    // Leads that go past the frame would be cut: make the frame larger.
    const reach = raw.filter((p) => p.x < 0 || p.y < 0 || p.x > sizes[0]!.w || p.y > sizes[0]!.h)
    const EDGE = 0.03
    const left = Math.min(0, ...reach.map((p) => p.x - EDGE)), top = Math.min(0, ...reach.map((p) => p.y - EDGE))
    const width = Math.max(sizes[0]!.w, ...reach.map((p) => p.x + EDGE)) - left, height = Math.max(sizes[0]!.h, ...reach.map((p) => p.y + EDGE)) - top
    if (reach.length) {
      const kx = view.width / sizes[0]!.w, ky = view.height / sizes[0]!.h
      svg.setAttribute('viewBox', [view.x + left * kx, view.y + top * ky, width * kx, height * ky].map((n) => n.toFixed(3)).join(' '))
      svg.setAttribute('width', String(width * PX))
      svg.setAttribute('height', String(height * PX))
    }
    const place = (p: { x: number; y: number }) => ({ x: p.x * fit.scale + fit.dx - origin.x, y: p.y * fit.scale + fit.dy - origin.y })
    const round = (n: number) => Math.round(n * 1000) / 1000
    const [p1, p2, corner] = [place(a), place(b), place({ x: left, y: top })]
    const body: Rect = { x1: round(p1.x), y1: round(p1.y), x2: round(p2.x), y2: round(p2.y) }

    const properties = [...part.querySelectorAll('properties > property')].map((p) => [p.getAttribute('name')?.toLowerCase() ?? '', p.textContent?.trim() ?? ''] as const)
    const property = (name: string) => properties.find(([n]) => n === name)?.[1] ?? ''
    const name = (textOf(part, 'title') || 'Composant').slice(0, 80)

    takeBack()
    svg.setAttribute('xmlns:xlink', XLINK_NS)
    return {
      module: { name, pins, ...(ties.length > 0 && { ties }), real: { legs, body, plugs } },
      svg: new XMLSerializer().serializeToString(svg),
      art: { x: round(corner.x), y: round(corner.y), w: round(width * fit.scale), h: round(height * fit.scale) },
      author: textOf(part, 'author').slice(0, 80), url: /^https?:\/\//.test(textOf(part, 'url')) ? textOf(part, 'url').slice(0, 200) : '',
      keywords: [...part.querySelectorAll('tags > tag')].map((t) => t.textContent?.trim()).filter(Boolean).join(' ').slice(0, 200),
      family: property('family').slice(0, 60), variant: (property('variant') || property('package')).slice(0, 40), drift: round(drift),
    }
  } finally {
    quiet.remove()
  }
}
