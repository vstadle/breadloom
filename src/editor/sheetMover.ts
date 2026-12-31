import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { play, type Rhythm } from '../motion/motion.ts'
import { alongWith, moveBack, movingKeys, nowOf, pairUp, softPath, stopMoving } from '../motion/mover.ts'
import type { Sheet } from '../store/editor.ts'
import { jumperPathData } from '../wiring/views.tsx'
import { linesOf } from './passing.ts'
import { inPixels, middleOf, placeOf, rectOn, wiresOn, type Place } from './places.ts'
import { pathOf } from './WireView.tsx'

/** What is drawn now: where everything that moves is going. */
export interface Scene {
  readonly sheet: Sheet
  readonly doc: SchematicDoc
  /** Over everything, and under everything, for what is about to disappear. */
  readonly over: SVGGElement
  readonly under: SVGGElement
  readonly items: ReadonlyMap<Id, SVGElement>
  readonly zoom: number
}

/** Distances of a part from its place: shift, turn in degrees, flip (-2 is its mirror image), size and opacity. */
export const [X, Y, TURN, FLIP, SIZE, FADE] = [0, 1, 2, 3, 4, 5]
const STILL = [0, 0, 0, 0, 0, 0]
type Offsets = readonly number[]
export const offsetsWith = (changes: Readonly<Record<number, number>>): number[] => STILL.map((v, i) => changes[i] ?? v)

const wireKey = (id: Id): string => `wire ${id}`
const isWireKey = (key: string): boolean => key.startsWith('wire ')

/**
 * Moves the parts and the wires of a sheet: React has already drawn them in their place, and each one comes to it from where it
 * was. A move that is interrupted goes on from there, with its speed. One for each sheet.
 */
export class SheetMover {
  private scene: Scene | null = null
  /** Parts held by the pointer, a little larger than they are. */
  readonly lifted = new Map<Id, number>()
  /** Points a wire is on its way to, the same number as in its distances. */
  private readonly threads = new Map<Id, readonly Point[]>()

  /** Everything goes from now on to its place in this scene. */
  show(scene: Scene): void { this.scene = scene }

  // -------------------------------------------------------------------------------------- parts, by their distances

  private elementOf(id: Id): SVGElement | null {
    if (!this.scene) return null
    const el = this.scene.items.get(id)
    // Moved to the pass of the faint items, or back: React has drawn it again.
    return el?.isConnected ? el : this.scene.over.parentElement?.querySelector<SVGElement>(`[data-id="${CSS.escape(id)}"]`) ?? null
  }

  private writePart(id: Id, o: Offsets): void {
    const el = this.elementOf(id)
    if (!el || !this.scene) return
    const { sheet, doc } = this.scene
    const fade = 1 + o[FADE]!
    el.style.opacity = fade < 0.995 ? String(Math.max(0, fade)) : ''
    if (el.classList.contains('net-label')) { // its own transform places it
      el.style.translate = o[X] || o[Y] ? `${o[X]!.toFixed(2)}px ${o[Y]!.toFixed(2)}px` : ''
      return
    }
    const p = placeOf(sheet, doc, id)
    if (!p) return
    const c = middleOf(rectOn(sheet, doc, id), p)
    const size = 1 + o[SIZE]! + (this.lifted.get(id) ?? 0), flip = 1 + o[FLIP]!
    const px = (x: number, y: number) => `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`
    const moves = [
      ...(o[X] || o[Y] ? [px(o[X]!, o[Y]!)] : []),
      ...(size !== 1 ? [px(c.x, c.y), `scale(${Math.max(0, size).toFixed(4)})`, px(-c.x, -c.y)] : []),
      ...(o[TURN] || flip !== 1 ? [px(p.x, p.y), `rotate(${o[TURN]!.toFixed(2)}deg) scale(${flip.toFixed(4)}, 1)`, px(-p.x, -p.y)] : []),
    ]
    el.style.transform = moves.join(' ')
  }

  movePart(id: Id, rhythm: Rhythm, offsets: Offsets, speeds: Offsets | null = null, delay = 0): void {
    moveBack(id, rhythm, offsets, speeds, (o) => this.writePart(id, o), () => this.writePart(id, STILL), delay)
  }

  /** Shifts a part from its place, on top of the move it is in. */
  shiftPart(id: Id, rhythm: Rhythm, by: Point): void {
    const now = nowOf(id), offsets = now?.offsets ?? [...STILL]
    offsets[X]! += by.x
    offsets[Y]! += by.y
    this.movePart(id, rhythm, offsets, now?.speeds)
  }

  /** From the place it had, by the shortest turn, clockwise for a half one: R turns clockwise. */
  glidePart(id: Id, was: Place, is: Place, rhythm: Rhythm): void {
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
    this.movePart(id, rhythm, offsets, speeds)
    if (turn || flipped) this.uprightTexts(id)
  }

  /** The names of a symbol stay upright in its final drawing: they come once it has nearly finished turning. */
  private uprightTexts(id: Id): void {
    if (this.scene?.sheet !== 'schematic') return
    for (const t of this.elementOf(id)?.querySelectorAll('text') ?? []) play(t, 'upright', [{ opacity: 0 }, { opacity: 0, offset: 0.35 }, {}], 'base', { easing: 'ease-out' })
  }

  setLift(id: Id, size: number): void {
    const was = this.lifted.get(id) ?? 0
    if (was === size) return
    const now = nowOf(id)
    const offsets = now?.offsets ?? [...STILL]
    offsets[SIZE]! += was - size
    if (size) this.lifted.set(id, size)
    else this.lifted.delete(id)
    this.elementOf(id)?.toggleAttribute('data-lifted', size > 0)
    this.movePart(id, size ? 'quick' : 'lively', offsets, now?.speeds)
  }

  /** A part in hand has followed the pointer: what is left of its move goes on from its new place. */
  follow(id: Id): void { this.writePart(id, nowOf(id)?.offsets ?? STILL) }

  /** It is no longer there: its element goes away on its own. */
  forgetPart(id: Id): void {
    stopMoving(id)
    this.lifted.delete(id)
  }

  /** A small "no", on parts that can't go or turn where they were asked to. */
  shake(ids: Iterable<Id>, delay = 0): void {
    const s = 1 / (this.scene?.zoom ?? 1)
    for (const id of [...ids].slice(0, 12)) {
      const el = this.elementOf(id)
      if (el) play(el, 'shake', [0, -5, 4.5, -3, 1.5, 0].map((x) => ({ translate: `${x * s}px 0px` })), 'base', { duration: 340, delay, easing: 'ease-in-out' })
    }
  }

  // --------------------------------------------------------------------------------------------- wires, by their points

  private drawWire(id: Id, d: string, a: Point, b: Point, still: boolean): void {
    const el = this.elementOf(id)
    if (!el) return
    for (const line of linesOf(el)) line.setAttribute('d', d)
    const ends = el.querySelectorAll('circle')
    ;[a, b].forEach((p, i) => {
      ends[i]?.setAttribute('cx', String(p.x))
      ends[i]?.setAttribute('cy', String(p.y))
    })
    // The dots drawn over the pins of a part wait for the wire.
    for (const plug of this.scene?.over.parentElement?.querySelectorAll<SVGElement>(`[data-plug="${CSS.escape(id)}"]`) ?? []) plug.style.opacity = still ? '' : '0'
  }

  /** Exactly what React has drawn: it doesn't write again what has not changed for it. */
  private settleWire(id: Id): void {
    this.threads.delete(id)
    const w = this.scene && wiresOn(this.scene.sheet, this.scene.doc)[id]
    if (!w) return
    const p = inPixels(w.points)
    this.drawWire(id, this.scene!.sheet === 'wiring' ? jumperPathData(w.points) : pathOf(w.points), p[0]!, p.at(-1)!, true)
  }

  /** Where a pin is drawn while its part turns: a straight way to its new place would come apart from it. */
  private pinOnTheWay(part: Id, pin: Point): Point {
    const o = nowOf(part)?.offsets, p = o && this.scene && placeOf(this.scene.sheet, this.scene.doc, part)
    if (!p) return pin
    const a = (o[TURN]! * Math.PI) / 180, x = (pin.x - p.x) * (1 + o[FLIP]!), y = pin.y - p.y
    return { x: p.x + x * Math.cos(a) - y * Math.sin(a) + o[X]!, y: p.y + x * Math.sin(a) + y * Math.cos(a) + o[Y]! }
  }

  /** Lets a wire glide from the line it was to its new one. `held` tells the turning part that holds each of its ends. */
  glideWire(id: Id, was: readonly Point[], is: readonly Point[], rhythm: Rhythm, held: readonly (Id | undefined)[] = []): void {
    const now = nowOf(wireKey(id)), known = this.threads.get(id)
    const moving = now && known && known.length * 2 === now.offsets.length
    const line = moving ? known.map((p, i) => ({ x: p.x + now.offsets[2 * i]!, y: p.y + now.offsets[2 * i + 1]! })) : was
    const { from, to, at } = pairUp(line, is)
    const speeds = moving ? alongWith(line, known.map((_, i) => ({ x: now.speeds[2 * i]!, y: now.speeds[2 * i + 1]! })), at) : null
    this.threads.set(id, to)
    const radius = this.scene?.sheet === 'wiring' ? 7 : 0
    moveBack(wireKey(id), rhythm, from.flatMap((p, i) => [p.x - to[i]!.x, p.y - to[i]!.y]), speeds?.flatMap((p) => [p.x, p.y]) ?? null, (o) => {
      const points = to.map((p, i) => ({ x: p.x + o[2 * i]!, y: p.y + o[2 * i + 1]! }))
      if (held[0]) points[0] = this.pinOnTheWay(held[0], to[0]!)
      if (held[1]) points[points.length - 1] = this.pinOnTheWay(held[1], to.at(-1)!)
      this.drawWire(id, softPath(points, radius), points[0]!, points.at(-1)!, false)
    }, () => this.settleWire(id))
  }

  forgetWire(id: Id): void {
    stopMoving(wireKey(id))
    this.threads.delete(id)
  }

  // ------------------------------------------------------------------------------------------------------- the end of it

  /** Ends a move early, where it was going. */
  private finish(key: string): void {
    if (!stopMoving(key)) return
    if (isWireKey(key)) this.settleWire(key.slice(5))
    else this.writePart(key, STILL)
  }
  finishPart(id: Id): void { this.finish(id) }
  finishWire(id: Id): void { this.finish(wireKey(id)) }

  /** Ends the moves of what `changed` says is no longer where it was going. */
  finishWhere(changed: { readonly wire: (id: Id) => boolean; readonly part: (id: Id) => boolean }): void {
    for (const key of movingKeys()) if (isWireKey(key) ? changed.wire(key.slice(5)) : changed.part(key)) this.finish(key)
  }

  /** Puts everything in its place, and down. */
  finishAll(): void {
    const held = [...this.lifted.keys()]
    this.lifted.clear()
    for (const id of held) {
      this.elementOf(id)?.removeAttribute('data-lifted')
      this.writePart(id, STILL)
    }
    for (const key of movingKeys()) this.finish(key)
  }

  /** The sheet goes behind the other one: everything is in its place, and nothing passes any more. */
  leave(): void {
    this.finishAll()
    this.scene?.over.replaceChildren()
    this.scene?.under.replaceChildren()
    this.scene = null
  }
}
