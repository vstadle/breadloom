import { arrangePins } from '../catalog/module.ts'
import { cleanText } from '../core/text.ts'
import type { ModuleDef, RealPart, Rect } from '../core/types.ts'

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

/** The file can't be used. The message is meant for the user. */
export class PartError extends Error {}

export const MAX_PINS = 120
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
/**
 * Refuses the few lines that stand for billions of shapes, by naming each other: the page would never end drawing them.
 * `styleOf` gives the names that come from a style sheet.
 */
function refuseEndless(root: Element, styleOf?: (el: Element) => CSSStyleDeclaration): void {
  const byId = new Map<string, Element>(), known = new Map<Element, number>()
  for (const el of root.querySelectorAll('[id]')) if (!byId.has(el.id)) byId.set(el.id, el)
  const named = (el: Element): (string | undefined)[] => {
    const style = styleOf?.(el), values = [el.getAttribute('style'), ...DRAWN_BY.flatMap((p) => [el.getAttribute(p), style?.getPropertyValue(p)])]
    return [/^\s*#(.+)/.exec(el.getAttributeNS(XLINK_NS, 'href') ?? '')?.[1], ...values.flatMap((v) => [...(v ?? '').matchAll(/url\(\s*["']?#([^"')]+)/g)].map((m) => m[1]))]
  }
  const count = (el: Element): number => {
    const found = known.get(el)
    if (found !== undefined) return found
    known.set(el, 0) // met again before the end: a loop, which draws nothing
    let sum = 1
    for (const child of el.children) sum += count(child)
    for (const name of new Set(named(el))) {
      const target = name === undefined ? undefined : byId.get(name)
      if (target && !/gradient$/i.test(target.localName)) sum += count(target)
    }
    if (sum > MAX_SHAPES) throw new PartError(TOO_DETAILED)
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
  page.write('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body>')
  page.close()
  return frame
}
/** From another page: `instanceof` doesn't know its elements. */
const isDrawn = (el: Element): el is SVGGraphicsElement => 'getBBox' in el
const isLine = (el: Element): el is SVGLineElement => el.localName === 'line'

function parseXml(text: string, what: string): Document {
  if (text.split('<').length > MAX_TAGS) throw new PartError(TOO_DETAILED)
  const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, '').trimStart(), 'text/xml')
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

interface RawPin {
  readonly id: string
  readonly name: string
  x: number
  y: number
}

/** Shift of the drawing that brings the pins closest to the grid, and how far the worst one stays from it. */
function fitToGrid(points: readonly { x: number; y: number }[], scale: number): { dx: number; dy: number; drift: number } {
  const axis = (values: readonly number[]) => {
    let best = { shift: 0, drift: Infinity }
    for (const v of values) {
      const shift = Math.round(v) - v
      const off = values.map((o) => o + shift - Math.round(o + shift))
      const middle = (Math.min(...off) + Math.max(...off)) / 2
      const drift = (Math.max(...off) - Math.min(...off)) / 2
      if (drift < best.drift - 1e-6) best = { shift: shift - middle, drift }
    }
    return best
  }
  const x = axis(points.map((p) => p.x * scale)), y = axis(points.map((p) => p.y * scale))
  return { dx: x.shift, dy: y.shift, drift: Math.max(x.drift, y.drift) }
}

const at = (p: { x: number; y: number }): string => `${p.x},${p.y}`
const GENERIC = /^((pin|connector|con|no name yet)?[\s._-]*\d*)$/i
const UNUSED = /^(null|nc|n\/c|n\.c\.?|not connected|no connect|unused)$/i
const textOf = (root: Element, tag: string): string => cleanText(root.getElementsByTagName(tag)[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '')

/** Some parts call their pins "pin3" and give the signal in the description: "22, GPIO1, TXD0", "3.3 Volts (1)". */
function pinName(name: string, description: string): string {
  if (UNUSED.test(name)) return 'NC'
  if (name && !GENERIC.test(name)) return name
  const words = description.replace(/\(\d+\)\s*$/, '').split(',').map((w) => w.trim()).filter((w) => w && !GENERIC.test(w))
  const volts = /^([\d.]+) ?v(olts?)?$/i.exec(words[0] ?? '')
  if (volts) return `${volts[1]}V`
  if (/^ground$/i.test(words[0] ?? '')) return 'GND'
  const label = [words.slice(0, 2).join(' '), words[0] ?? ''].find((w) => w.length <= 16) ?? ''
  return label || (/\d+$/.exec(name)?.[0] ?? '')
}

/** Pins on the same 2.54 mm grid: the headers of a board, without the small connectors it may also have. */
function mainPins<T extends { x: number; y: number }>(pins: readonly T[], scale: number): T[] {
  let best: T[] = []
  for (const o of pins) {
    const near = (d: number) => Math.abs(d / 2 - Math.round(d / 2)) * 2 < 0.16
    const group = pins.filter((p) => near((p.x - o.x) * scale) && near((p.y - o.y) * scale))
    if (group.length > best.length) best = group
  }
  return best
}

/** From row a to row j of a breadboard. */
const BOARD_SPAN = 22
/** Holes less than three rows apart are on the same strip, whichever side of the breadboard the part is on. */
function canPlug(legs: readonly { net: string; x: number; y: number; socket?: boolean }[]): boolean {
  const plugged = legs.filter((l) => !l.socket)
  if (plugged.length === 0) return false
  const clear = (along: 'x' | 'y', across: 'x' | 'y') => {
    const span = plugged.map((l) => l[across])
    if (Math.max(...span) - Math.min(...span) > BOARD_SPAN) return false
    const columns = new Map<number, typeof plugged>()
    for (const l of plugged) columns.set(l[along], [...(columns.get(l[along]) ?? []), l])
    return [...columns.values()].every((c) => c.every((a, i) => c.slice(i + 1).every((b) => a.net === b.net || Math.abs(a[across] - b[across]) > 4)))
  }
  return clear('x', 'y') || clear('y', 'x')
}

/**
 * Pins that go into the holes. A programming header in the middle of a board faces up: when it is what keeps the board
 * from being plugged, only the long rows on the edges count.
 */
function pluggedPins<T extends { net: string; x: number; y: number; socket: boolean }>(pins: readonly T[]): readonly T[] {
  if (canPlug(pins)) return pins.filter((p) => !p.socket)
  const all = pins.filter((p) => !p.socket)
  let best: T[] = []
  for (const across of ['x', 'y'] as const) {
    const rows = [...new Set(all.map((p) => p[across]))].map((v) => all.filter((p) => p[across] === v)).filter((row) => row.length >= 4)
    for (const [i, one] of rows.entries()) {
      for (const other of [[], ...rows.slice(i + 1)]) {
        const both = [...one, ...other]
        if (both.length > best.length && canPlug(both)) best = both
      }
    }
  }
  return best.length >= all.length * 0.6 ? best : []
}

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
    // A style sheet inside the drawing would otherwise reach what holds it.
    host.attachShadow({ mode: 'open' }).append(svg)
    page.body.append(host)
    if ([...svg.querySelectorAll('style')].some((s) => s.textContent?.includes('url('))) refuseEndless(svg, (el) => page.defaultView!.getComputedStyle(el))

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

    // Pins joined inside the part.
    const netOf = new Map(raw.map((p) => [p.id, p.id]))
    const buses = [...part.querySelectorAll('buses > bus')].map((b) => [...b.querySelectorAll('nodeMember')].map((m) => m.getAttribute('connectorId') ?? '').filter((id) => netOf.has(id)))
    for (const bus of buses) {
      const joined = new Set(bus.map((id) => netOf.get(id)!))
      if (joined.size > 1) for (const [id, net] of netOf) if (joined.has(net)) netOf.set(id, [...joined][0]!)
    }

    // The headers set the grid. Small connectors on the side follow, or are left out when they carry the same signals.
    const groups = sizes.map((size) => mainPins(raw, (size.w / sizes[0]!.w) * UNITS))
    const largest = groups.reduce((x, y) => (y.length > x.length ? y : x))
    const regular = sizes.some((size) => fitToGrid(raw, (size.w / sizes[0]!.w) * UNITS).drift < 0.3) // a chip drawn a little too wide
    const main = regular ? raw : largest.length >= Math.max(2, raw.length * 0.4) || largest.length >= Math.max(3, raw.length * 0.25) ? largest : raw
    let fit = { scale: 1, dx: 0, dy: 0, drift: Infinity }
    for (const size of sizes) {
      const k = (size.w / sizes[0]!.w) * UNITS
      for (const stretch of [1, 1.0066, 1.016, 0.96, 1.04, 0.92, 1.08, 1.12, 1.16, 1.2, 1.25, 1.27, 1.33]) {
        const f = fitToGrid(main, k * stretch)
        const collide = new Set(main.map((p) => `${Math.round(p.x * k * stretch + f.dx)},${Math.round(p.y * k * stretch + f.dy)}`)).size < new Set(main.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)).size
        if (collide || (stretch !== 1 && f.drift > 0.2)) continue
        if (f.drift < 0.2 ? fit.drift >= 0.2 : f.drift < fit.drift) fit = { scale: k * stretch, dx: f.dx, dy: f.dy, drift: f.drift }
      }
    }
    if (!Number.isFinite(fit.drift)) throw new PartError('Les broches de ce composant sont trop serrées pour un câblage à la main.')

    const kept: { id: string; name: string; net: string; x: number; y: number; socket: boolean }[] = []
    const seen = new Map<string, (typeof kept)[number]>()
    let drift = 0
    for (const p of [...main, ...raw.filter((q) => !main.includes(q))]) {
      const exact = { x: p.x * fit.scale + fit.dx, y: p.y * fit.scale + fit.dy }
      const spot = { x: Math.round(exact.x), y: Math.round(exact.y) }
      const off = Math.max(Math.abs(exact.x - spot.x), Math.abs(exact.y - spot.y))
      const net = netOf.get(p.id)!
      if (!main.includes(p)) {
        const twin = kept.some((k) => k.net === net || (k.name.toLowerCase() === p.name.toLowerCase() && !GENERIC.test(p.name)))
        if (twin) continue // already within reach on the main row
      }
      if (seen.has(at(spot))) {
        const same = seen.get(at(spot))!
        if (Math.hypot(exact.x - spot.x, exact.y - spot.y) < 0.35 && (same.net === net || same.name === p.name || p.id.startsWith(`${same.id} `))) continue // one hole described twice
        throw new PartError('Les broches de ce composant sont trop serrées pour un câblage à la main.')
      }
      const pin = { id: p.id, name: p.name.slice(0, 24) || String(kept.length + 1), net, ...spot, socket: !main.includes(p) }
      if (main.includes(p)) drift = Math.max(drift, off)
      seen.set(at(spot), pin)
      kept.push(pin)
    }
    if (kept.length > MAX_PINS) throw new PartError(`Ce composant a plus de ${MAX_PINS} broches.`)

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
    const order = new Map(raw.map((p, i) => [p.id, i]))
    kept.sort((p, q) => order.get(p.id)! - order.get(q.id)!)
    const origin = kept.find((p) => !p.socket) ?? kept[0]!
    const place = (p: { x: number; y: number }) => ({ x: p.x * fit.scale + fit.dx - origin.x, y: p.y * fit.scale + fit.dy - origin.y })
    const round = (n: number) => Math.round(n * 1000) / 1000
    const [p1, p2, corner] = [place(a), place(b), place({ x: left, y: top })]
    const body: Rect = { x1: round(p1.x), y1: round(p1.y), x2: round(p2.x), y2: round(p2.y) }

    const ids = new Map(kept.map((p, i) => [p.id, String(i + 1)]))
    const plugged = drift <= 0.25 ? pluggedPins(kept) : []
    if (plugged.length) for (const p of kept) p.socket = !plugged.includes(p)
    const legs = kept.map((p) => ({ pin: ids.get(p.id)!, x: p.x - origin.x, y: p.y - origin.y, ...(p.socket && { socket: true }) }))
    const ties = [...new Set(kept.map((p) => p.net))].map((net) => kept.filter((p) => p.net === net).map((p) => ids.get(p.id)!)).filter((g) => g.length > 1)
    const properties = [...part.querySelectorAll('properties > property')].map((p) => [p.getAttribute('name')?.toLowerCase() ?? '', p.textContent?.trim() ?? ''] as const)
    const property = (name: string) => properties.find(([n]) => n === name)?.[1] ?? ''
    const name = (textOf(part, 'title') || 'Composant').slice(0, 80)

    svg.setAttribute('xmlns:xlink', XLINK_NS)
    return {
      module: {
        name, pins: arrangePins(kept.map((p) => ({ id: ids.get(p.id)!, name: p.name }))), ...(ties.length > 0 && { ties }),
        real: { legs, body, plugs: plugged.length > 0 },
      },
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
