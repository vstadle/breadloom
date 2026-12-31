import { U } from '../core/geometry.ts'
import { docBounds } from '../core/hit.ts'
import type { Point, Rect, SchematicDoc } from '../core/types.ts'
import { ALL_SHOWN, NO_LAYER } from '../layers/layers.ts'
import { createCamera, NOTCH, zoomed, type View } from '../motion/camera.ts'
import { beginPassage, fadeSheet, morphing } from '../motion/morph.ts'
import { SPRINGS, type Spring } from '../motion/motion.ts'
import { wiringBounds } from '../wiring/place.ts'
import { syncViews, type Sheet } from '../wiring/sync.ts'
import { HANDS_FREE, IDLE, NONE, QUIET, seenDoc, useEditor } from './editor.ts'

/** What part of the sheet is on screen, and what changes it: the hand, the wheel, another view, another document. */

const { getState: get, setState: set } = useEditor

export const MIN_ZOOM = 0.15
export const MAX_ZOOM = 5
/** Strip at the bottom of the sheet covered by the hint line. */
const HINT_HEIGHT = 52

export const toWorld = (v: View, sx: number, sy: number): Point => ({ x: (sx - v.x) / (U * v.zoom), y: (sy - v.y) / (U * v.zoom) })
export const toScreen = (v: View, p: Point): Point => ({ x: p.x * U * v.zoom + v.x, y: p.y * U * v.zoom + v.y })

/** Everything that moves the view goes through it. `view` always says what is on screen, even halfway. */
export const camera = createCamera(() => get().view, (view) => set({ view }))
/** While the parts go from one view to the other, they head for the final place: the sheet must not move under them. */
const moveView = (to: View): void => (morphing() ? camera.jump : camera.glide)(to)

/** Pixels left between a part in hand and the edge of the sheet. */
const EDGE = 12
/** Shift that brings a rectangle wholly in sight. None along a side where it is larger than the sheet. */
export function intoSight(r: Rect): Point {
  const { view, size } = get()
  const from = toWorld(view, EDGE, EDGE), to = toWorld(view, size.width - EDGE, size.height - EDGE)
  // By whole steps of two units, away from the edge: a part goes from hole to hole.
  const shift = (a: number, b: number, min: number, max: number) => {
    if (!size.width || b - a > max - min) return 0
    return a < min ? Math.ceil((min - a) / 2) * 2 : b > max ? -Math.ceil((b - max) / 2) * 2 : 0
  }
  return { x: shift(r.x1, r.x2, from.x, to.x), y: shift(r.y1, r.y2, from.y, to.y) }
}

/** Moves with the hand, or under the fingers. */
export const panBy = (dx: number, dy: number): void => camera.pan(dx, dy)

/** Zooms at once while keeping the given screen point still: under the fingers. */
export function zoomAt(sx: number, sy: number, factor: number): void {
  const { view } = get()
  camera.jump(zoomed(view, { x: sx, y: sy }, Math.min(Math.max(view.zoom * factor, MIN_ZOOM), MAX_ZOOM)))
}

/** The same, in one smooth move: for a notch of the wheel, a button or a key. */
export function zoomToward(sx: number, sy: number, factor: number, spring: Spring = NOTCH): void {
  camera.turn({ x: sx, y: sy }, factor, [MIN_ZOOM, MAX_ZOOM], spring)
}

/** Moves the view just enough to show a point. */
export function reveal(p: Point): void {
  const { size } = get()
  const view = camera.aimed()
  const at = toScreen(view, p)
  const shift = (v: number, max: number) => {
    const margin = Math.min(140, max / 3)
    return v < margin ? margin - v : v > max - margin ? max - margin - v : 0
  }
  const dx = shift(at.x, size.width), dy = shift(at.y, size.height)
  if (dx || dy) moveView({ ...view, x: view.x + dx, y: view.y + dy })
}

export function zoomCenter(factor: number): void {
  const { size } = get()
  zoomToward(size.width / 2, size.height / 2, factor, { ...SPRINGS.quick, bounce: 0 })
}

/** View that shows a rectangle as large as it fits. Null as long as the sheet has no size. */
function viewOn(r: Rect, maxZoom = 1.6): View | null {
  const { size } = get()
  if (!size.width || !size.height) return null
  const w = (r.x2 - r.x1 + 6) * U, h = (r.y2 - r.y1 + 6) * U
  const height = size.height - HINT_HEIGHT
  const zoom = Math.min(Math.max(Math.min(size.width / w, height / h), MIN_ZOOM), maxZoom)
  return { zoom, x: size.width / 2 - ((r.x1 + r.x2) / 2) * U * zoom, y: height / 2 - ((r.y1 + r.y2) / 2) * U * zoom }
}

export function showRect(r: Rect, maxZoom = 1.6): void {
  const to = viewOn(r, maxZoom)
  if (!to) return
  if (arriving) {
    arriving = false
    easeIn(to)
  } else moveView(to)
}

/** A schematic was just opened: the first view of it doesn't come from the last one, it comes in. */
let arriving = true
/** Comes in with a small zoom and a fade. */
export function easeIn(to: View = get().view): void {
  const { size } = get()
  camera.enter(to, { x: size.width / 2, y: size.height / 2 })
  fadeSheet()
}

function contentRect(sheet: Sheet): Rect {
  const bounds = sheet === 'wiring' ? wiringBounds : docBounds
  return bounds(seenDoc()) ?? bounds(get().doc) ?? { x1: -30, y1: -20, x2: 30, y2: 20 }
}
/** View that shows everything on a sheet, on screen or not. */
export const viewFor = (sheet: Sheet): View | null => viewOn(contentRect(sheet))

export function fit(): void {
  showRect(contentRect(get().sheet))
}

// ------------------------------------------------------------------------ another view, another document

/** Switches between the schematic and the wiring view. */
export function showSheet(sheet: Sheet): void {
  const s = get()
  if (s.sheet === sheet) return
  // Wires don't exist in the other view; parts do, and stay selected.
  const selection = new Set([...s.selection].filter((id) => s.doc.components[id] && (sheet === 'schematic' || s.doc.wiring.parts[id])))
  beginPassage() // each part will leave from where it is now
  const left = camera.aimed()
  camera.stop()
  set({ sheet, view: s.otherView ?? viewFor(sheet) ?? s.view, otherView: left, selection, cursor: null, mode: IDLE, ...HANDS_FREE, quickAdd: null, inline: null, ...QUIET })
}

/** Replaces the whole document: opening another schematic starts a new history. */
export function loadDoc(loaded: SchematicDoc): void {
  const doc = syncViews(null, loaded, 'schematic')
  set({ doc, layer: NO_LAYER, levels: ALL_SHOWN, otherView: null, ...HANDS_FREE, tuned: null, pressed: NONE, simulating: false, past: [], future: [], selection: NONE, cursor: null, mode: IDLE, quickAdd: null, inline: null, ...QUIET })
  arriving = true
  fit()
}
