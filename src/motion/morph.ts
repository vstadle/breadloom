import type { Id } from '../core/types.ts'
import { motionOn, settleTime, SPRINGS, springEasing, timing } from './motion.ts'

/**
 * The passage from one view to the other. Both show the same parts: each one leaves from the place and size it had, and goes
 * to its new ones while the symbol fades into the real part. What only exists in one view, like the wires, leaves first or
 * comes last. The new sheet is there and works from the start: only its look is on the way, and the first action ends it.
 *
 * Each part flies as a small drawing of its own, over the sheets, which the browser gives to the graphics card once: from
 * then on, nothing is drawn again and nothing waits for the application. Moving the parts inside a sheet would draw the
 * whole of it at every frame.
 */

/** Beyond this number of parts on screen, the sheets only cross: nobody can follow more. */
const MANY = 40
/** The last part leaves this long after the first, in milliseconds. It spreads from the middle of the screen. */
const SPREAD = 90
/** When the wires come, and how long they take. */
const WIRES_AT = 250, WIRE = 260, WIRES_SPREAD = 110
/** Beyond this number of wires on screen, they appear together. */
const WOVEN = 80
const SVG = 'http://www.w3.org/2000/svg'

/** Center and size on screen. */
interface Box {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** Where the parts were when the view changed, waiting for the other sheet to be drawn. */
let waiting: { readonly svg: Element; readonly parts: ReadonlyMap<Id, Box> } | null = null
let flying: { readonly end: () => void; readonly flyers: ReadonlyMap<Id, Element> } | null = null

/** True from the change of view until its last wire is in place. What else moves on the sheet leaves its items alone. */
export const morphing = (): boolean => waiting !== null || flying !== null

/** Puts everything at once where it is going. */
export const endPassage = (): void => flying?.end()

const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }
}
const touches = (b: Box, s: DOMRect): boolean => b.x + b.w / 2 > s.left && b.x - b.w / 2 < s.right && b.y + b.h / 2 > s.top && b.y - b.h / 2 < s.bottom
const drawingOf = (svg: Element): SVGGElement => svg.querySelector<SVGGElement>(':scope > g')!
const PART = '.component[data-id], .part[data-id]'

/** To call just before the view changes, while the old one is still on screen. */
export function beginPassage(): void {
  if (!motionOn()) return // also outside a page, in the tests
  const svg = document.querySelector('.canvas')
  if (!svg) return
  const screen = svg.getBoundingClientRect()
  // Changed again halfway: from where things are now.
  const now: [Id, Element][] = flying?.flyers.size ? [...flying.flyers] : [...svg.querySelectorAll<SVGElement>(PART)].map((el) => [el.dataset.id!, el])
  const parts = new Map(now.map(([id, el]) => [id, boxOf(el)] as const).filter(([, box]) => touches(box, screen)))
  endPassage()
  waiting = { svg, parts }
  // Changed back before anything was drawn: there is no passage to wait for.
  requestAnimationFrame(() => requestAnimationFrame(() => { waiting = null }))
}

/** Things of a sheet, in the order they are drawn. `dim` is the opacity of the group of the faint ones. */
interface Item {
  readonly el: SVGElement
  readonly dim: number
}
function itemsOf(group: Element, dim = 1): Item[] {
  return [...group.children].flatMap((el): Item[] => {
    if (el.matches('.key-cursor, .band, .passing, .charges')) return []
    if (!el.matches('[data-id]') && el.querySelector('[data-id]')) return itemsOf(el, dim * Number(el.getAttribute('opacity') ?? 1))
    return [{ el: el as SVGElement, dim }]
  })
}

/** Takes copies of things of a sheet out of it, in a drawing of their own that lies exactly over them. */
function lift(els: readonly SVGElement[], sheet: SVGSVGElement, own: Box | null): SVGSVGElement {
  const screen = sheet.getBoundingClientRect()
  const [left, top] = own ? [own.x - own.w / 2 - screen.left, own.y - own.h / 2 - screen.top] : [0, 0]
  const svg = document.createElementNS(SVG, 'svg')
  if (sheet.classList.contains('wiring')) svg.setAttribute('class', 'wiring')
  svg.style.cssText = own ? `left:${left}px;top:${top}px;width:${own.w}px;height:${own.h}px` : 'inset:0;width:100%;height:100%'
  const g = document.createElementNS(SVG, 'g')
  g.setAttribute('transform', `translate(${-left} ${-top}) ${drawingOf(sheet).getAttribute('transform')}`)
  for (const el of els) {
    const copy = el.cloneNode(true) as SVGElement
    copy.setAttribute('data-id', '') // the style sheet looks at it, but it names nothing any more
    copy.removeAttribute('data-ref')
    g.append(copy)
  }
  svg.append(g)
  return svg
}

/**
 * The empty sheet, under everything that flies. It hides the real one, which is in place behind it and has nothing to draw
 * when it takes over. Making that one transparent instead costs more at each frame than all the parts together.
 */
function groundOf(sheet: SVGSVGElement): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.style.cssText = 'inset:0;width:100%;height:100%;background:var(--sheet)'
  for (const el of sheet.querySelectorAll(':scope > defs, :scope > rect')) svg.append(el.cloneNode(true))
  svg.querySelector('pattern')?.setAttribute('id', 'passage-dots')
  svg.querySelector(':scope > rect')?.setAttribute('fill', 'url(#passage-dots)')
  return svg
}

/** Drawn around another center, at the size that gives the same area: the two drawings have other proportions. */
const moved = (own: Box, to: Box): string =>
  `translate(${to.x - own.x}px, ${to.y - own.y}px) scale(${Math.min(4, Math.max(0.2, Math.sqrt((to.w * to.h) / Math.max(own.w * own.h, 1))))})`

/** To call when the new view is in front, before it reaches the screen. */
export function arriveOnSheet(sheet: SVGSVGElement): void {
  const from = waiting
  waiting = null
  if (!from || !motionOn()) return
  const stage = sheet.parentElement!, old = from.svg as SVGSVGElement
  const animations: Animation[] = []
  const move = (el: Element, frames: Keyframe[], options: KeyframeAnimationOptions) => { animations.push(el.animate(frames, { fill: 'both', ...options, id: 'passage' })) }
  /** Too many to follow: the new sheet comes over the old one, which hasn't left. */
  const cross = () => move(stage, [{ opacity: 0, transform: 'scale(0.985)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out', fill: 'none' })
  if (from.parts.size > 4 * MANY) {
    cross()
    return
  }

  // Everything is measured before anything changes.
  const screen = sheet.getBoundingClientRect()
  const drawing = drawingOf(sheet)
  const news = itemsOf(drawing).map((i) => ({ ...i, box: boxOf(i.el) })), olds = itemsOf(drawingOf(old)).map((i) => ({ ...i, box: boxOf(i.el) }))
  const lengths = new Map(news.filter(({ el, box }) => el.matches('.jumper, .wire') && touches(box, screen)).map(({ el }) => [el, (el instanceof SVGPathElement ? el : el.querySelector('path'))!.getTotalLength()]))
  const symbols = new Map(olds.filter(({ el }) => el.matches(PART)).map((i) => [i.el.dataset.id!, i]))
  const middle = { x: screen.left + screen.width / 2, y: screen.top + screen.height / 2 }
  const reach = Math.hypot(screen.width, screen.height) / 2
  const delayOf = (b: Box) => Math.min(1, Math.hypot(b.x - middle.x, b.y - middle.y) / reach) * SPREAD
  const spring = timing('base')

  const sky = document.createElement('div')
  sky.className = 'passage'
  sky.setAttribute('aria-hidden', 'true')
  const flyers = new Map<Id, Element>()
  let last = settleTime(SPRINGS.base) * 1000 + SPREAD
  const launches: (() => void)[] = []

  /** Parts that are in both views. The others, like the power symbols, only appear or go, all in one drawing. */
  const both = new Set(news.filter(({ el }) => el.matches(PART)).map(({ el }) => el.dataset.id!).filter((id) => from.parts.has(id) && symbols.has(id)))
  if (both.size > MANY) {
    cross()
    return
  }

  // ---- what only the old view had
  const rest = olds.filter(({ el, box }) => !both.has(el.dataset.id!) && !el.matches('.board') && touches(box, screen))
  if (rest.length) {
    const layer = lift(rest.map((i) => i.el), old, null)
    sky.append(layer)
    launches.push(() => move(layer, [{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: 'ease-in' }))
  }
  for (const { el, box } of olds) {
    if (!el.matches('.board') || !touches(box, screen)) continue
    const layer = lift([el], old, box)
    sky.append(layer)
    launches.push(() => move(layer, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(26px)' }], { duration: 220, easing: 'ease-in' }))
  }

  // ---- the new view, in its order: breadboards, parts behind the wires, wires, parts in front
  let run: Item[] = []
  const threads = lengths.size <= WOVEN
  const boxes = new Map(news.map(({ el, box }) => [el, box]))
  const flush = () => {
    // The wires are drawn again at each frame, so they are apart from the rest, which only appears.
    for (const woven of [true, false]) {
      const items = run.filter(({ el }) => (threads && lengths.has(el)) === woven)
      if (!items.length) continue
      const layer = lift(items.map((i) => i.el), sheet, null), copies = [...layer.firstElementChild!.children]
      items.forEach(({ dim }, i) => { if (dim < 1) copies[i]!.setAttribute('opacity', String(dim)) })
      sky.append(layer)
      if (!woven) {
        launches.push(() => move(layer, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay: WIRES_AT + 60, easing: 'ease-out' }))
        continue
      }
      launches.push(() => items.forEach(({ el }, i) => {
        // Threaded from one end to the other. Hidden until then rather than faded: a fade gives each wire a layer of its own.
        const copy = copies[i]!, length = lengths.get(el)!, delay = WIRES_AT + (delayOf(boxes.get(el)!) / SPREAD) * WIRES_SPREAD
        last = Math.max(last, delay + WIRE)
        move(copy, [{ visibility: 'hidden' }, { visibility: 'visible' }], { duration: WIRE, delay })
        for (const path of copy instanceof SVGPathElement ? [copy] : copy.querySelectorAll('path')) {
          move(path, [{ strokeDasharray: `${length}px ${length}px`, strokeDashoffset: `${length}px` }, { strokeDasharray: `${length}px ${length}px`, strokeDashoffset: '0px' }], { duration: WIRE, delay, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' })
        }
        const end = copy.querySelector('circle:last-of-type')
        if (end) move(end, [{ visibility: 'hidden' }, { visibility: 'visible' }], { duration: 60, delay: delay + WIRE - 60 })
      }))
    }
    run = []
  }
  for (const { el, dim, box } of news) {
    const id = el.dataset.id ?? ''
    if (!both.has(id) && !el.matches('.board')) {
      if (touches(box, screen)) run.push({ el, dim })
      continue
    }
    if (!touches(box, screen) && !both.has(id)) continue
    flush()
    const flyer = lift([el], sheet, box)
    sky.append(flyer)
    if (!both.has(id)) {
      // The ground the parts land on: it comes up to meet them.
      launches.push(() => {
        move(flyer, [{ transform: 'translateY(46px)' }, { transform: 'none' }], { ...spring, easing: springEasing({ duration: 0.42, bounce: 0.1 }), delay: 20 })
        move(flyer, [{ opacity: 0 }, { opacity: dim }], { duration: 200, delay: 20, easing: 'ease-out' })
      })
      continue
    }
    flyers.set(id, flyer)
    const left = from.parts.get(id)!, symbol = symbols.get(id)!
    const twin = lift([symbol.el], old, symbol.box), delay = delayOf(left)
    sky.append(twin)
    launches.push(() => {
      move(flyer, [{ transform: moved(box, left) }, { transform: 'none' }], { ...spring, delay })
      move(twin, [{ transform: moved(symbol.box, left) }, { transform: moved(symbol.box, box) }], { ...spring, delay })
      // The new drawing covers the old one before that goes: nothing shines through on the way.
      move(flyer, [{ opacity: 0 }, { opacity: dim }], { duration: 140, delay: delay + 30, easing: 'ease-out' })
      move(twin, [{ opacity: symbol.dim }, { opacity: 0 }], { duration: 170, delay: delay + 60, easing: 'ease-in-out' })
    })
  }
  flush()

  sky.prepend(groundOf(sheet))
  stage.append(sky)
  for (const launch of launches) launch()

  /** The first action wants the sheet as it is, except the one that goes back to the other view. */
  const interrupt = (e: Event) => {
    if (e instanceof KeyboardEvent ? e.key.toLowerCase() === 'v' && !e.ctrlKey && !e.metaKey : e.target instanceof Element && e.target.closest('.sheets')) return
    endPassage()
  }
  const timer = setTimeout(() => endPassage(), last)
  flying = {
    flyers,
    end() {
      flying = null
      clearTimeout(timer)
      for (const a of animations) a.cancel()
      sky.remove()
      for (const name of EVENTS) window.removeEventListener(name, interrupt, true)
    },
  }
  for (const name of EVENTS) window.addEventListener(name, interrupt, true)
}
const EVENTS = ['pointerdown', 'wheel', 'keydown'] as const

/** The whole sheet appears: another schematic. */
export function fadeSheet(): void {
  if (!motionOn()) return
  const svg = document.querySelector('.canvas')
  for (const a of svg?.getAnimations() ?? []) if (a.id === 'sheet') a.cancel()
  svg?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out', id: 'sheet' })
}
