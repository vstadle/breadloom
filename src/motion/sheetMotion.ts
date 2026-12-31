import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { bodyOf, pinsOf } from '../catalog/index.ts'
import { key, U } from '../core/geometry.ts'
import type { Id, Point, Rect, SchematicDoc } from '../core/types.ts'
import { pathOf } from '../editor/WireView.tsx'
import type { Seen } from '../layers/seen.ts'
import { useEditor, type Sheet } from '../store/editor.ts'
import { boardRect, isStrip } from '../wiring/boards.ts'
import { legsOf, partRect } from '../wiring/footprints.ts'
import { contactsOf } from '../wiring/nets.ts'
import { jumperPathData } from '../wiring/views.tsx'
import { endsOf } from '../core/wires.ts'
import { endPassage } from './morph.ts'
import { motionOn, play, type Rhythm } from './motion.ts'
import { alongWith, coverOf, moveBack, movingKeys, nowOf, pairUp, softPath, stopMoving } from './mover.ts'

/**
 * What moves on a sheet when the document changes. React has already drawn the result: this compares it with what was there,
 * and shows the way from one to the other. BreadLoom is a loom: its wires weave themselves, and run back when they are cut.
 */

/** Items that move at the same time. Beyond, the eye follows nothing any more, and the browser neither. */
const MOST = 60
const SVG = 'http://www.w3.org/2000/svg'
const EASE = 'cubic-bezier(0.33, 0, 0.2, 1)'
const AWAY = 'cubic-bezier(0.4, 0, 1, 1)'

type Leaving = 'gone' | 'hidden'
/** What the user has just done, for what the document alone doesn't tell. */
interface Cause {
  readonly type: 'placed' | 'added' | 'back' | 'other'
  /** Where the box that adds a part was open. */
  readonly at?: Point
  /** Where the wire being drawn started. */
  readonly from?: Point
}
let cause: Cause = { type: 'other' }

/** Schematic whose parts were shown last: the other view of the same one is a passage, not an opening. See morph.ts. */
let opened = ''

interface Memory {
  readonly seen: Seen
  readonly shown: SchematicDoc
  readonly selection: ReadonlySet<Id>
  readonly draft: boolean
  readonly ghost: Id | null
  readonly notice: string | null
  readonly items: ReadonlyMap<Id, SVGElement>
  /** Outlines of the selected parts, to fade them once React has taken them away. */
  readonly outlines: ReadonlyMap<Id, SVGElement>
  readonly ghostItem: SVGElement | null
}

/** One call of the hook: everything it needs, so that the functions below stay plain. */
interface Scene {
  readonly sheet: Sheet
  readonly doc: SchematicDoc
  /** Over everything, and under everything, for what is about to disappear. */
  readonly over: SVGGElement
  readonly under: SVGGElement
  readonly items: ReadonlyMap<Id, SVGElement>
  readonly zoom: number
}

// ------------------------------------------------------------------------------------------------------ geometry

interface Place { readonly x: number; readonly y: number; readonly rot: number; readonly mirror: boolean }

const itemOn = (sheet: Sheet, doc: SchematicDoc, id: Id) => (sheet === 'wiring' ? doc.wiring.parts[id] ?? doc.wiring.boards[id] : doc.components[id])
function placeOf(sheet: Sheet, doc: SchematicDoc, id: Id): Place | null {
  const c = itemOn(sheet, doc, id)
  return c ? { x: c.pos.x * U, y: c.pos.y * U, rot: c.rot, mirror: 'mirror' in c && c.mirror } : null
}
function rectOn(sheet: Sheet, doc: SchematicDoc, id: Id): Rect | null {
  if (sheet !== 'wiring') return doc.components[id] ? bodyOf(doc, doc.components[id]) : null
  const at = doc.wiring.parts[id], board = doc.wiring.boards[id], c = doc.components[id]
  return at && c ? partRect(doc, c.kind, at) : board ? boardRect(board) : null
}
const pinsOn = (sheet: Sheet, doc: SchematicDoc, id: Id): readonly Point[] => {
  const c = doc.components[id], at = doc.wiring.parts[id]
  return !c ? [] : sheet !== 'wiring' ? pinsOf(doc, c).map((p) => p.pos) : at ? legsOf(doc, c, at).map((l) => l.pos) : []
}
const middleOf = (r: Rect | null, p: Place): Point => (r ? { x: ((r.x1 + r.x2) / 2) * U, y: ((r.y1 + r.y2) / 2) * U } : p)
const partsOn = (sheet: Sheet, doc: SchematicDoc): Id[] => (sheet === 'wiring' ? [...Object.keys(doc.wiring.boards), ...Object.keys(doc.wiring.parts)] : Object.keys(doc.components))
const wiresOn = (sheet: Sheet, doc: SchematicDoc) => (sheet === 'wiring' ? doc.wiring.wires : doc.wires)
const inPixels = (points: readonly Point[]): Point[] => points.map((p) => ({ x: p.x * U, y: p.y * U }))

/** What can be seen of the sheet, with some room around. */
function inSight(): (points: readonly Point[]) => boolean {
  const { view, size } = useEditor.getState()
  const room = 80
  const x1 = (-room - view.x) / view.zoom, y1 = (-room - view.y) / view.zoom
  const x2 = (size.width + room - view.x) / view.zoom, y2 = (size.height + room - view.y) / view.zoom
  return (points) => Math.min(...points.map((p) => p.x)) < x2 && Math.max(...points.map((p) => p.x)) > x1 && Math.min(...points.map((p) => p.y)) < y2 && Math.max(...points.map((p) => p.y)) > y1
}

// ----------------------------------------------------------------------------------------- parts, by their distances

/** Distances of a part from its place: shift, turn in degrees, flip (-2 is its mirror image), size and opacity. */
const [X, Y, TURN, FLIP, SIZE, FADE] = [0, 1, 2, 3, 4, 5]
const STILL = [0, 0, 0, 0, 0, 0]
type Offsets = readonly number[]

/** Parts held by the pointer, a little larger than they are. */
const lifted = new Map<Id, number>()
let scene: Scene | null = null

function elementOf(id: Id): SVGElement | null {
  if (!scene) return null
  const el = scene.items.get(id)
  // Moved to the pass of the faint items, or back: React has drawn it again.
  return el?.isConnected ? el : scene.over.parentElement?.querySelector<SVGElement>(`[data-id="${CSS.escape(id)}"]`) ?? null
}

function writePart(id: Id, o: Offsets): void {
  const el = elementOf(id)
  if (!el || !scene) return
  const fade = 1 + o[FADE]!
  el.style.opacity = fade < 0.995 ? String(Math.max(0, fade)) : ''
  if (el.classList.contains('net-label')) { // its own transform places it
    el.style.translate = o[X] || o[Y] ? `${o[X]!.toFixed(2)}px ${o[Y]!.toFixed(2)}px` : ''
    return
  }
  const p = placeOf(scene.sheet, scene.doc, id)
  if (!p) return
  const c = middleOf(rectOn(scene.sheet, scene.doc, id), p)
  const size = 1 + o[SIZE]! + (lifted.get(id) ?? 0), flip = 1 + o[FLIP]!
  const px = (x: number, y: number) => `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`
  const moves = [
    ...(o[X] || o[Y] ? [px(o[X]!, o[Y]!)] : []),
    ...(size !== 1 ? [px(c.x, c.y), `scale(${Math.max(0, size).toFixed(4)})`, px(-c.x, -c.y)] : []),
    ...(o[TURN] || flip !== 1 ? [px(p.x, p.y), `rotate(${o[TURN]!.toFixed(2)}deg) scale(${flip.toFixed(4)}, 1)`, px(-p.x, -p.y)] : []),
  ]
  el.style.transform = moves.join(' ')
}
function movePart(id: Id, rhythm: Rhythm, offsets: Offsets, speeds: Offsets | null = null, delay = 0): void {
  moveBack(id, rhythm, offsets, speeds, (o) => writePart(id, o), () => writePart(id, STILL), delay)
}
const with_ = (changes: Readonly<Record<number, number>>): number[] => STILL.map((v, i) => changes[i] ?? v)

/** From the place it had, by the shortest turn, clockwise for a half one: R turns clockwise. */
function glidePart(id: Id, was: Place, is: Place, rhythm: Rhythm): void {
  const now = nowOf(id)
  const offsets = now?.offsets ?? [...STILL], speeds = now?.speeds ?? [...STILL]
  const flipped = was.mirror !== is.mirror
  const turn = ((is.rot - (flipped ? 360 - was.rot : was.rot) + 720 + 179) % 360) - 179
  offsets[X]! += was.x - is.x
  offsets[Y]! += was.y - is.y
  offsets[TURN]! -= turn
  if (flipped) {
    offsets[FLIP] = -2 - offsets[FLIP]!
    speeds[FLIP] = -speeds[FLIP]!
  }
  movePart(id, rhythm, offsets, speeds)
  if (turn || flipped) uprightTexts(id)
}
/** The names of a symbol stay upright in its final drawing: they come once it has nearly finished turning. */
function uprightTexts(id: Id): void {
  if (scene?.sheet !== 'schematic') return
  for (const t of elementOf(id)?.querySelectorAll('text') ?? []) play(t, 'upright', [{ opacity: 0 }, { opacity: 0, offset: 0.35 }, {}], 'base', { easing: 'ease-out' })
}

function setLift(id: Id, size: number): void {
  const was = lifted.get(id) ?? 0
  if (was === size) return
  const now = nowOf(id)
  const offsets = now?.offsets ?? [...STILL]
  offsets[SIZE]! += was - size
  if (size) lifted.set(id, size)
  else lifted.delete(id)
  elementOf(id)?.toggleAttribute('data-lifted', size > 0)
  movePart(id, size ? 'quick' : 'lively', offsets, now?.speeds)
}

// ------------------------------------------------------------------------------------------------ wires, by their points

/** Points a wire is on its way to, the same number as in its distances. */
const threads = new Map<Id, readonly Point[]>()
const wireKey = (id: Id): string => `wire ${id}`
const isWireKey = (key: string): boolean => key.startsWith('wire ')

const linesOf = (el: Element): readonly SVGPathElement[] => (el instanceof SVGPathElement ? [el] : [...el.querySelectorAll('path')])
function drawWire(id: Id, d: string, a: Point, b: Point, still: boolean): void {
  const el = elementOf(id)
  if (!el) return
  for (const line of linesOf(el)) line.setAttribute('d', d)
  const ends = el.querySelectorAll('circle')
  ;[a, b].forEach((p, i) => {
    ends[i]?.setAttribute('cx', String(p.x))
    ends[i]?.setAttribute('cy', String(p.y))
  })
  // The dots drawn over the pins of a part wait for the wire.
  for (const plug of scene?.over.parentElement?.querySelectorAll<SVGElement>(`[data-plug="${CSS.escape(id)}"]`) ?? []) plug.style.opacity = still ? '' : '0'
}
/** Exactly what React has drawn: it doesn't write again what has not changed for it. */
function settleWire(id: Id): void {
  threads.delete(id)
  const w = scene && wiresOn(scene.sheet, scene.doc)[id]
  if (!w) return
  const p = inPixels(w.points)
  drawWire(id, scene!.sheet === 'wiring' ? jumperPathData(w.points) : pathOf(w.points), p[0]!, p.at(-1)!, true)
}
/** Ends a move early, where it was going. */
function finish(key: string): void {
  if (!stopMoving(key)) return
  if (isWireKey(key)) settleWire(key.slice(5))
  else writePart(key, STILL)
}
/** Puts everything in its place, and down. */
function finishAll(): void {
  const held = [...lifted.keys()]
  lifted.clear()
  for (const id of held) {
    elementOf(id)?.removeAttribute('data-lifted')
    writePart(id, STILL)
  }
  for (const key of movingKeys()) finish(key)
}
/** Where a pin is drawn while its part turns: a straight way to its new place would come apart from it. */
function pinOnTheWay(part: Id, pin: Point): Point {
  const o = nowOf(part)?.offsets, p = o && scene && placeOf(scene.sheet, scene.doc, part)
  if (!p) return pin
  const a = (o[TURN]! * Math.PI) / 180, x = (pin.x - p.x) * (1 + o[FLIP]!), y = pin.y - p.y
  return { x: p.x + x * Math.cos(a) - y * Math.sin(a) + o[X]!, y: p.y + x * Math.sin(a) + y * Math.cos(a) + o[Y]! }
}
/** Lets a wire glide from the line it was to its new one. `held` tells the turning part that holds each of its ends. */
function glideWire(id: Id, was: readonly Point[], is: readonly Point[], rhythm: Rhythm, held: readonly (Id | undefined)[] = []): void {
  const now = nowOf(wireKey(id)), known = threads.get(id)
  const moving = now && known && known.length * 2 === now.offsets.length
  const line = moving ? known.map((p, i) => ({ x: p.x + now.offsets[2 * i]!, y: p.y + now.offsets[2 * i + 1]! })) : was
  const { from, to, at } = pairUp(line, is)
  const speeds = moving ? alongWith(line, known.map((_, i) => ({ x: now.speeds[2 * i]!, y: now.speeds[2 * i + 1]! })), at) : null
  threads.set(id, to)
  const radius = scene?.sheet === 'wiring' ? 7 : 0
  moveBack(wireKey(id), rhythm, from.flatMap((p, i) => [p.x - to[i]!.x, p.y - to[i]!.y]), speeds?.flatMap((p) => [p.x, p.y]) ?? null, (o) => {
    const points = to.map((p, i) => ({ x: p.x + o[2 * i]!, y: p.y + o[2 * i + 1]! }))
    if (held[0]) points[0] = pinOnTheWay(held[0], to[0]!)
    if (held[1]) points[points.length - 1] = pinOnTheWay(held[1], to.at(-1)!)
    drawWire(id, softPath(points, radius), points[0]!, points.at(-1)!, false)
  }, () => settleWire(id))
}

interface Weave { readonly delay?: number; readonly ms?: number; readonly backwards?: boolean; readonly out?: boolean }
/** Length of a wire, from its points: asking the page for it would make it lay out everything again for each wire. */
const lengthOf = (points: readonly Point[]): number => points.reduce((d, p, i) => (i ? d + Math.abs(p.x - points[i - 1]!.x) + Math.abs(p.y - points[i - 1]!.y) : 0), 0) * U
/** Draws a line from one of its ends, or takes it back. Null when motion is reduced. */
function weave(el: SVGElement, length: number, { delay = 0, ms, backwards = false, out = false }: Weave = {}): { readonly ms: number; readonly last: Animation } | null {
  if (!motionOn() || !length) return null
  let last: Animation | null = null
  const time = ms ?? Math.min(420, 160 + length * 0.5)
  for (const line of linesOf(el)) {
    const hidden = { strokeDasharray: `${length} ${length}`, strokeDashoffset: backwards ? -length : length }, whole = { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 }
    for (const a of line.getAnimations()) if (a.id === 'weave') a.cancel()
    last = line.animate(out ? [whole, hidden] : [hidden, whole], { duration: time, delay, easing: out ? AWAY : EASE, fill: out ? 'both' : 'backwards', id: 'weave' })
  }
  const ends = [...el.querySelectorAll('circle')]
  ends.forEach((c, i) => {
    const first = (i === 0) !== backwards
    if (out) c.animate([{}, { opacity: 0 }], { duration: time * 0.6, fill: 'forwards' })
    else play(c, 'weave', { opacity: 0 }, 'press', { delay: first ? delay : delay + time * 0.8, fill: 'backwards' })
  })
  return last && { ms: time, last }
}

// ------------------------------------------------------------------------------------------------------ passing things

function shape(name: 'circle' | 'rect' | 'path', attributes: Readonly<Record<string, string | number>>): SVGElement {
  const el = document.createElementNS(SVG, name)
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v))
  return el
}
/** Shows something for the time of its animation, over the drawing. */
function flash(el: SVGElement, frames: Keyframe[], options: KeyframeAnimationOptions): void {
  if (!scene || !motionOn()) return
  scene.over.append(el)
  const a = el.animate(frames, { fill: 'both', ...options })
  a.onfinish = a.oncancel = () => el.remove()
}
/** A ring that spreads from a point: a leg that enters its hole, a wire that connects. */
function ripple(p: Point, { delay = 0, size = 9, spark = false }: { delay?: number; size?: number; spark?: boolean } = {}): void {
  const at = `translate(${p.x}px, ${p.y}px)`
  flash(shape('circle', { r: size, class: spark ? 'spark' : 'ripple' }), [{ transform: `${at} scale(0.35)`, opacity: 0.95 }, { transform: `${at} scale(1.9)`, opacity: 0 }], { duration: spark ? 420 : 460, delay, easing: 'cubic-bezier(0.16, 0.8, 0.3, 1)', fill: 'backwards' })
}

/** Takes back the node that React has just removed, for the time it takes to leave. */
function takeBack(node: SVGElement | null | undefined, layer: SVGGElement): SVGGElement | null {
  if (!node || !motionOn()) return null
  const el = node.isConnected ? (node.cloneNode(true) as SVGElement) : node
  for (const n of [el, ...el.querySelectorAll('[data-id], [data-ref], [id]')]) for (const a of ['data-id', 'data-ref', 'data-plug', 'id']) n.removeAttribute(a)
  const g = document.createElementNS(SVG, 'g')
  g.append(el)
  layer.append(g)
  return g
}
const removeAfter = (g: SVGGElement, a: Animation): void => { a.onfinish = a.oncancel = () => g.remove() }

function partLeaves(node: SVGElement | null | undefined, layer: SVGGElement, middle: Point, how: Leaving): void {
  const g = takeBack(node, layer)
  if (!g) return
  const about = (s: number) => `translate(${middle.x}px, ${middle.y}px) scale(${s}) translate(${-middle.x}px, ${-middle.y}px)`
  removeAfter(g, g.animate([{ transform: about(1), opacity: 1 }, { transform: about(how === 'gone' ? 0.6 : 0.96), opacity: 0 }], { duration: how === 'gone' ? 170 : 200, easing: AWAY, fill: 'both' }))
}
function fadesAway(node: SVGElement | null | undefined, layer: SVGGElement, ms = 180): void {
  const g = takeBack(node, layer)
  if (g) removeAfter(g, g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-out', fill: 'both' }))
}
function wireLeaves(node: SVGElement | null | undefined, points: readonly Point[], layer: SVGGElement, how: Leaving): void {
  if (how === 'hidden') { fadesAway(node, layer); return }
  const g = takeBack(node, layer)
  if (!g) return
  const w = weave(g, lengthOf(points), { out: true, ms: 200 })
  if (w) removeAfter(g, w.last)
  else g.remove()
}

/** A small "no", on parts that can't go or turn where they were asked to. */
function shake(ids: Iterable<Id>, delay = 0): void {
  const s = 1 / (scene?.zoom ?? 1)
  for (const id of [...ids].slice(0, 12)) {
    const el = elementOf(id)
    if (el) play(el, 'shake', [0, -5, 4.5, -3, 1.5, 0].map((x) => ({ translate: `${x * s}px 0px` })), 'base', { duration: 340, delay, easing: 'ease-in-out' })
  }
}

// -------------------------------------------------------------------------------------------------------- the changes

/** Everything of a schematic that opens: the parts from left to right, then the wires between them. */
function open({ sheet, doc, items, over }: Scene): void {
  const parts = partsOn(sheet, doc)
  const x = (id: Id) => placeOf(sheet, doc, id)?.x ?? 0
  const wires = Object.values(wiresOn(sheet, doc))
  const some = parts.slice(0, MOST / 2).sort((a, b) => x(a) - x(b)), threadsIn = wires.slice(0, MOST - some.length)
  // A large circuit: the rest comes with the sheet.
  if (parts.length > some.length || wires.length > threadsIn.length) play(over.parentElement!, 'open', { opacity: 0 }, 'quick', { easing: 'ease-out' })
  some.forEach((id, i) => movePart(id, 'quick', with_({ [SIZE]: -0.18, [FADE]: -1 }), null, (i / some.length) * 200))
  const start = (w: { points: readonly Point[] }) => w.points[0]!.x
  threadsIn.sort((a, b) => start(a) - start(b)).forEach((w, i) => { const el = items.get(w.id); if (el) weave(el, lengthOf(w.points), { delay: 90 + (i / threadsIn.length) * 230, ms: 280 }) })
  for (const knot of [...over.parentElement!.querySelectorAll('.junction, .open-end')].slice(0, 40)) play(knot, 'open', { opacity: 0 }, 'press', { delay: 420, fill: 'backwards' })
  for (const l of sheet === 'schematic' ? Object.values(doc.labels).slice(0, 20) : []) { const el = items.get(l.id); if (el) play(el, 'open', { opacity: 0 }, 'quick', { delay: 280, fill: 'backwards', easing: 'ease-out' }) }
}

/** Shift between copies and what they were copied from, when all of them have a model at the same distance. */
function shiftOfCopies(sheet: Sheet, was: SchematicDoc, is: SchematicDoc, copies: readonly Id[]): Point | null {
  const look = (doc: SchematicDoc, id: Id): string => {
    const c = doc.components[id]
    return `${c ? `${c.kind} ${c.value}` : doc.wiring.boards[id]?.kind} ${placeOf(sheet, doc, id)?.rot}`
  }
  const models = partsOn(sheet, was).map((id) => ({ look: look(was, id), at: placeOf(sheet, was, id)! }))
  const news = copies.map((id) => ({ look: look(is, id), at: placeOf(sheet, is, id)! }))
  const first = news[0]!
  const shifts = models.filter((m) => m.look === first.look).map((m) => ({ x: m.at.x - first.at.x, y: m.at.y - first.at.y })).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
  return shifts.find((s) => news.every((n) => models.some((m) => m.look === n.look && m.at.x - n.at.x === s.x && m.at.y - n.at.y === s.y))) ?? null
}

/** The legs that have just entered the breadboard. */
function plugIn(doc: SchematicDoc, ids: ReadonlySet<Id>, delay: number): void {
  const { legs, nodeAt } = contactsOf(doc)
  legs.filter((l) => ids.has(l.component) && isStrip(nodeAt(l.pos))).slice(0, 40).forEach((l, i) => ripple({ x: l.pos.x * U, y: l.pos.y * U }, { delay: delay + Math.min(i * 14, 160) }))
}

function change(was: Memory, is: Memory, s: Scene): void {
  const { sheet, items, over, under } = s
  const a = was.seen.doc, b = is.seen.doc
  const layers = was.shown === is.shown // only what the layers let through has changed
  const seen = inSight()
  let left = MOST
  const dropped = was.draft && !is.draft
  const selected = is.selection
  const refused = dropped && is.notice !== null && is.notice !== was.notice

  const before = new Set(partsOn(sheet, a)), after = partsOn(sheet, b)
  const news = after.filter((id) => !before.has(id))
  const copied = !layers && cause.type === 'other' && news.length > 0 && news.every((id) => selected.has(id)) ? shiftOfCopies(sheet, a, b, news) : null
  // A step with the arrows is small and often repeated, undoing is looked at.
  let far = 0
  const moved: { id: Id; from: Place; to: Place }[] = []
  for (const id of after) {
    if (!before.has(id) || itemOn(sheet, a, id) === itemOn(sheet, b, id)) continue
    const from = placeOf(sheet, a, id)!, to = placeOf(sheet, b, id)!
    if (from.x === to.x && from.y === to.y && from.rot === to.rot && from.mirror === to.mirror) continue
    far = Math.max(far, Math.hypot(from.x - to.x, from.y - to.y), from.rot !== to.rot || from.mirror !== to.mirror ? 999 : 0)
    moved.push({ id, from, to })
  }
  const rhythm: Rhythm = far <= 50 ? 'quick' : 'base'

  for (const { id, from, to } of moved) {
    if (left <= 0 || !seen([from, to])) continue
    left--
    glidePart(id, from, to, rhythm)
  }
  if (refused) shake(moved.map((m) => m.id), 130)
  /** Turning part that has a pin at a point. */
  const turning = new Map(moved.filter((m) => m.from.rot !== m.to.rot || m.from.mirror !== m.to.mirror).flatMap(({ id }) => pinsOn(sheet, b, id).map((p) => [key(p), id] as const)))

  // ---- parts that come
  const ghost = was.ghost ? placeOf(sheet, a, was.ghost) : null
  for (const id of news) {
    const at = placeOf(sheet, b, id)!, middle = middleOf(rectOn(sheet, b, id), at)
    if (left <= 0 || !seen([at, middle])) continue
    left--
    if (layers) movePart(id, 'quick', with_({ [SIZE]: -0.05, [FADE]: -1 }))
    else if (cause.type === 'placed') {
      movePart(id, 'lively', with_({ [X]: ghost ? ghost.x - at.x : 0, [Y]: (ghost ? ghost.y - at.y : 0) - 7, [SIZE]: 0.07, [FADE]: -0.3 }))
      const el = items.get(id)
      el?.toggleAttribute('data-lifted', true)
      setTimeout(() => { if (!lifted.has(id)) el?.removeAttribute('data-lifted') }, 60) // the shadow closes under it
    } else if (cause.type === 'added' && cause.at) movePart(id, 'lively', with_({ [X]: (cause.at.x * U - middle.x) * 0.8, [Y]: (cause.at.y * U - middle.y) * 0.8, [SIZE]: -0.75, [FADE]: -1 }))
    else if (copied) movePart(id, 'base', with_({ [X]: copied.x, [Y]: copied.y, [FADE]: -0.6 }))
    else movePart(id, 'base', with_({ [SIZE]: -0.35, [FADE]: -1 }))
  }
  if (sheet === 'wiring' && !layers && !refused) {
    const landed = new Set([...(cause.type === 'placed' || cause.type === 'added' ? news : []), ...(dropped ? moved.map((m) => m.id).concat([...selected]) : [])])
    if (landed.size && landed.size <= 12) plugIn(b, landed, cause.type === 'placed' || dropped ? 40 : 160)
  }

  // ---- parts that go
  const here = new Set(after)
  for (const id of before) {
    if (here.has(id)) continue
    stopMoving(id)
    lifted.delete(id)
    const at = placeOf(sheet, a, id)!
    const placed = id === was.ghost
    if (placed && news.length) continue // it has just been put down
    if (left <= 0 || !seen([at])) continue
    left--
    partLeaves(placed ? was.ghostItem : was.items.get(id), a.wiring.boards[id] ? under : over, middleOf(rectOn(sheet, a, id), at), layers ? 'hidden' : 'gone')
  }

  // ---- wires
  const old = wiresOn(sheet, a), now = wiresOn(sheet, b)
  if (old !== now) {
    // On the schematic a wire is cut in two or joined all the time: what runs over the same line has not moved.
    const drawnBefore = sheet === 'schematic' ? coverOf(Object.values(old).map((w) => w.points)) : () => false
    const drawnAfter = sheet === 'schematic' ? coverOf(Object.values(now).map((w) => w.points)) : () => false
    // Unless a part that moves holds its end: a wire that gets shorter runs over its old line, but must not leave the part.
    const carried = new Set(sheet === 'schematic' ? moved.flatMap(({ id }) => pinsOn(sheet, b, id).map(key)) : [])
    for (const w of Object.values(now)) {
      const o = old[w.id]
      if (o === w) continue
      const points = inPixels(w.points)
      const changed = o ? o.points !== w.points && (o.points.length !== w.points.length || o.points.some((p, i) => p.x !== w.points[i]!.x || p.y !== w.points[i]!.y)) : true
      const follows = o !== undefined && endsOf(w).some((p) => carried.has(key(p)))
      const still = !changed || (!layers && !follows && drawnBefore(w.points))
      if (still || left <= 0 || !seen(points)) {
        finish(wireKey(w.id))
        continue
      }
      left--
      const el = items.get(w.id)
      if (o) glideWire(w.id, inPixels(o.points), points, rhythm, [turning.get(key(w.points[0]!)), turning.get(key(w.points.at(-1)!))])
      else if (!el) continue
      else if (layers) play(el, 'come', { opacity: 0 }, 'quick', { easing: 'ease-out' })
      else if (copied) {
        glideWire(w.id, points.map((p) => ({ x: p.x + copied.x, y: p.y + copied.y })), points, 'base')
        play(el, 'come', { opacity: 0.4 }, 'base', { easing: 'ease-out' })
      } else {
        const [first, last] = [points[0]!, points.at(-1)!], from = cause.from && { x: cause.from.x * U, y: cause.from.y * U }
        const backwards = from !== undefined && Math.hypot(from.x - last.x, from.y - last.y) < Math.hypot(from.x - first.x, from.y - first.y)
        const run = weave(el, lengthOf(w.points), { backwards })
        if (run && from && cause.type !== 'back') {
          ripple(backwards ? last : first, { spark: true, size: 7 })
          ripple(backwards ? first : last, { spark: true, size: 9, delay: run.ms * 0.8 })
        }
      }
    }
    for (const w of Object.values(old)) {
      if (now[w.id]) continue
      stopMoving(wireKey(w.id))
      threads.delete(w.id)
      if (left <= 0 || (!layers && drawnAfter(w.points)) || !seen(inPixels(w.points))) continue
      left--
      wireLeaves(was.items.get(w.id), w.points, over, layers ? 'hidden' : 'gone')
    }
  }

  // ---- names and marks, on the schematic
  if (sheet !== 'schematic') return
  if (a.labels !== b.labels) {
    for (const l of Object.values(b.labels)) {
      const o = a.labels[l.id], el = items.get(l.id)
      if (o === l || !el) continue
      if (o && (o.pos.x !== l.pos.x || o.pos.y !== l.pos.y)) {
        const run = nowOf(l.id), offsets = run?.offsets ?? [...STILL]
        offsets[X]! += (o.pos.x - l.pos.x) * U
        offsets[Y]! += (o.pos.y - l.pos.y) * U
        movePart(l.id, rhythm, offsets, run?.speeds)
      } else if (!o) {
        if (copied) movePart(l.id, 'base', with_({ [X]: copied.x, [Y]: copied.y, [FADE]: -0.6 }))
        else for (const part of el.children) play(part, 'come', { scale: '0.3', opacity: 0 }, 'lively') // out of its tip
      }
      if (o && o.name !== l.name) pulse(el.querySelector('text'))
    }
    for (const l of Object.values(a.labels)) if (!b.labels[l.id]) { stopMoving(l.id); partLeaves(was.items.get(l.id), over, { x: l.pos.x * U, y: l.pos.y * U }, layers ? 'hidden' : 'gone') }
  }
  if (a.noConnects !== b.noConnects) {
    for (const id of Object.keys(b.noConnects)) if (!a.noConnects[id]) { const el = items.get(id); if (el) play(el, 'come', { opacity: 0, scale: '0.3' }, 'lively') }
    for (const id of Object.keys(a.noConnects)) if (!b.noConnects[id]) fadesAway(was.items.get(id), over)
  }
}

/** A text that has just changed. */
const pulse = (el: Element | null | undefined): void => { if (el) play(el, 'pulse', { scale: '1.3' }, 'lively') }

function pulseTexts(was: SchematicDoc, is: SchematicDoc, { sheet, items }: Scene): void {
  if (was.components === is.components) return
  for (const c of Object.values(is.components)) {
    const o = was.components[c.id]
    if (!o || o === c || (o.value === c.value && o.ref === c.ref)) continue
    const el = items.get(c.id)
    if (sheet === 'schematic') for (const f of ['ref', 'value'] as const) { if (o[f] !== c[f]) pulse(el?.querySelector(`[data-field=${f}]`)) }
    else if (o.value !== c.value && el) movePart(c.id, 'lively', with_({ [SIZE]: 0.05 })) // drawn in the part itself: its color bands, its light
  }
}

/** Items that go from the drawing in full to the faint one, or back: React draws them again in another group. */
function crossFade(was: Memory, is: Memory, { items, over, under }: Scene): void {
  if (!was.seen.faint.size && !is.seen.faint.size) return
  const faint = (m: Memory, id: Id) => m.seen.faint.has(id) && !m.selection.has(id)
  const { faintness } = useEditor.getState()
  let left = MOST
  for (const [id, el] of items) {
    const old = was.items.get(id)
    if (!old || old === el || left <= 0) continue
    const now = faint(is, id)
    if (faint(was, id) === now) continue
    left--
    if (now) fadesAway(old, el.classList.contains('board') ? under : over, 220)
    else play(el, 'pass', { opacity: faintness }, 'quick', { duration: 220, easing: 'ease-out' })
  }
}

/** The outline closes in on what was just chosen, one after the other, and fades from the rest. */
function choose(was: Memory, is: Memory, { sheet, doc, items, over }: Scene): void {
  if (was.selection === is.selection) return
  const news = [...is.selection].filter((id) => !was.selection.has(id) && items.has(id)).slice(0, MOST)
  const step = Math.min(14, 100 / Math.max(1, news.length))
  news.forEach((id, i) => {
    const el = items.get(id)!, delay = i * step
    const r = rectOn(sheet, doc, id)
    if (r) {
      const middle = { x: ((r.x1 + r.x2) / 2) * U, y: ((r.y1 + r.y2) / 2) * U }
      // The same few pixels around a small part and around a large board.
      const width = Math.max(r.x2 - r.x1, r.y2 - r.y1) * U, wide = 1 + Math.min(0.35, 16 / width)
      const about = (s: number) => `translate(${middle.x}px, ${middle.y}px) scale(${s}) translate(${-middle.x}px, ${-middle.y}px)`
      const outline = el.querySelector<SVGElement>('.outline')
      if (outline) play(outline, 'choose', [{ transform: about(wide), opacity: 0 }, { transform: about(1), opacity: 1 }], 'quick', { delay, fill: 'backwards' })
      else if (was.items.has(id)) flash(shape('rect', { x: r.x1 * U - 5, y: r.y1 * U - 5, width: (r.x2 - r.x1) * U + 10, height: (r.y2 - r.y1) * U + 10, rx: 6, class: 'ring' }),
        [{ transform: about(wide), opacity: 0 }, { transform: about(1), opacity: 0.9, offset: 0.45 }, { transform: about(1), opacity: 0 }], { duration: 420, delay, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' })
      return
    }
    const w = wiresOn(sheet, doc)[id]
    if (!w) return
    const length = lengthOf(w.points), halo = sheet === 'wiring' ? el.querySelector<SVGElement>('.halo') : null
    if (halo) weave(halo, length, { delay, ms: 260 })
    else {
      const sweep = shape('path', { d: el.getAttribute('d')!, class: 'sweep' })
      flash(sweep, [{ strokeDasharray: `${length} ${length}`, strokeDashoffset: length, opacity: 0.6 }, { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0, opacity: 0.6, offset: 0.55 }, { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0, opacity: 0 }], { duration: 440, delay, easing: 'ease-out' })
    }
  })
  let left = MOST
  for (const [id, outline] of was.outlines) if (!is.selection.has(id) && items.has(id) && !outline.isConnected && left-- > 0) fadesAway(outline, over, 140)
}

/** The parts under the pointer: lifted, and exactly where they are held. */
function hold(was: Memory, is: Memory, s: Scene): void {
  const { sheet, doc } = s
  if (!was.draft && !is.ghost) {
    const ids = [...is.selection].filter((id) => itemOn(sheet, doc, id))
    for (const id of ids) finish(id)
    if (ids.length <= 12) {
      for (const id of ids) {
        // Two pixels at most around a large board, whose wires would come apart.
        const r = rectOn(sheet, doc, id)
        setLift(id, r ? Math.min(0.02, 4 / (Math.max(r.x2 - r.x1, r.y2 - r.y1) * U)) : 0)
      }
    }
  }
  for (const id of lifted.keys()) if (itemOn(sheet, was.seen.doc, id) !== itemOn(sheet, doc, id)) writePart(id, nowOf(id)?.offsets ?? STILL)
  const wires = wiresOn(sheet, doc), before = wiresOn(sheet, was.seen.doc)
  for (const key of movingKeys()) {
    const id = isWireKey(key) ? key.slice(5) : key
    if (isWireKey(key) ? wires[id] === before[id] : itemOn(sheet, doc, id) === itemOn(sheet, was.seen.doc, id) || lifted.has(id)) continue
    finish(key)
  }
}

/** Ends every move where it was going, and clears what passes. */
function putDown(): void {
  finishAll()
  scene?.over.replaceChildren()
  scene?.under.replaceChildren()
  scene = null
}

const outlinesOf = (items: ReadonlyMap<Id, SVGElement>, selection: ReadonlySet<Id>): Map<Id, SVGElement> => new Map([...selection].flatMap((id) => {
  const el = items.get(id)?.querySelector<SVGElement>('.outline, .halo.selected')
  return el ? [[id, el] as const] : []
}))

/** `over` and `under` are two empty groups at both ends of the drawing, for what passes or goes. React never fills them. */
export function useSheetMotion(sheet: Sheet, seen: Seen, shown: SchematicDoc, over: RefObject<SVGGElement | null>, under: RefObject<SVGGElement | null>, active: boolean): void {
  const selection = useEditor((s) => s.selection), notice = useEditor((s) => s.notice)
  // Told apart from the document: what is dropped may be exactly what was shown, or have come back to its place.
  const dragged = useEditor((s) => s.sheet === sheet && s.draft !== null)
  const memory = useRef<Memory | null>(null)

  useEffect(() => useEditor.subscribe((s, was) => {
    if (s.doc === was.doc || s.sheet !== sheet) return
    const from = was.mode.type === 'wire' ? was.mode.from : was.quickAdd?.wire?.from
    cause = {
      type: s.doc === was.past.at(-1) || s.doc === was.future[0] ? 'back' : was.ghost ? 'placed' : was.quickAdd ? 'added' : 'other',
      ...(was.quickAdd && { at: was.quickAdd.at }), ...(from && { from }),
    }
  }), [sheet])

  // Before anything is drawn on the other sheet: this one goes behind it, with everything in its place.
  useLayoutEffect(() => {
    if (!active) return
    return () => {
      putDown()
      memory.current = null
    }
  }, [active])

  useLayoutEffect(() => {
    if (!active) return
    const was = memory.current, { ghost, view } = useEditor.getState()
    const world = over.current?.parentElement
    if (!world || !under.current) return
    const start = opened !== shown.id && was?.shown.components !== shown.components // the same one may go on under another name
    opened = shown.id
    const on = motionOn()
    // While something is dragged, a step only costs what is under the pointer.
    const dragging = dragged && was !== null
    const items = !on || dragging ? was?.items ?? new Map<Id, SVGElement>() : new Map([...world.querySelectorAll<SVGElement>('[data-id]')].map((el) => [el.dataset.id!, el]))
    const is: Memory = {
      seen, shown, selection, draft: dragged, ghost, notice, items,
      outlines: on ? dragging ? was.outlines : outlinesOf(items, selection) : new Map(), ghostItem: on && ghost ? world.querySelector<SVGElement>('.ghost') : null,
    }
    memory.current = is
    scene = { sheet, doc: seen.doc, over: over.current!, under: under.current, items, zoom: view.zoom }
    if (!on || !was) {
      finishAll()
      if (on && start) open(scene)
      return
    }
    if (start) {
      finishAll()
      open(scene)
    } else if (dragging) hold(was, is, scene)
    else {
      for (const id of [...lifted.keys()]) setLift(id, 0)
      if (was.seen !== seen) {
        endPassage() // each one moves the parts from the place it finds them at
        change(was, is, scene)
        pulseTexts(was.shown, shown, scene)
      } else if (notice !== was.notice && /^(Impossible|Pas assez de place)/.test(notice ?? '')) shake([...selection].filter((id) => itemOn(sheet, shown, id)))
      crossFade(was, is, scene)
      choose(was, is, scene)
    }
  }, [sheet, seen, shown, selection, notice, dragged, over, under, active])
}

/** What lights up with the net under the pointer does so from the pointer outwards. */
export const afterPointer = (p: Point, from: Point | null | undefined): { animationDelay: string } | undefined =>
  (from ? { animationDelay: `${Math.round(Math.min(150, Math.hypot(p.x - from.x, p.y - from.y) * 2.5))}ms` } : undefined)
