import { create } from 'zustand'
import type { Id, ModuleDef, Point, Rect, Rot, SchematicDoc } from '../core/types.ts'
import { docBounds } from '../core/hit.ts'
import { dropUnusedModules, emptyDoc } from '../core/doc.ts'
import { isTangled } from '../core/untangle.ts'
import { describePart } from '../catalog/index.ts'
import { dropEmptyGroups } from '../layers/groups.ts'
import { ALL_SHOWN, around, joinLayer, layerOf, levelOf, NO_LAYER, othersLevel, type Level, type Levels } from '../layers/layers.ts'
import { seenOf } from '../layers/seen.ts'
import { createCamera, NOTCH, zoomed, type View } from '../motion/camera.ts'
import { beginPassage, fadeSheet, morphing } from '../motion/morph.ts'
import { SPRINGS, type Spring } from '../motion/motion.ts'
import { wiringBounds } from '../wiring/place.ts'
import { newContacts, selfShorts } from '../wiring/nets.ts'
import { syncViews, type Sheet } from '../wiring/sync.ts'
import { U } from '../core/geometry.ts'

export type { Sheet }

export const MIN_ZOOM = 0.15
export const MAX_ZOOM = 5
/** Strip at the bottom of the sheet covered by the hint line. */
const HINT_HEIGHT = 52

export type { View }

export interface PartToPlace {
  readonly kind: string
  readonly value: string
  readonly rot: Rot
  readonly mirror: boolean
  /** Definition of a part of the library: it joins the document with its first component. */
  readonly module?: ModuleDef
}

export type Mode =
  | { readonly type: 'idle' }
  | { readonly type: 'place'; readonly part: PartToPlace }
  | { readonly type: 'wire'; readonly from: Point | null; readonly via: readonly Point[] }

/** Search box opened on the sheet. With `wire`, the chosen part is connected to the wire being drawn. */
export interface QuickAdd {
  readonly at: Point
  readonly wire?: { readonly from: Point; readonly via: readonly Point[] }
}

export type InlineEdit =
  | { readonly type: 'value' | 'ref'; readonly id: Id; readonly at: Point }
  | { readonly type: 'label'; readonly at: Point }

interface EditorState {
  doc: SchematicDoc
  /** Document shown while a gesture is in progress. Never saved. */
  draft: SchematicDoc | null
  /** Part that follows the pointer, inside the draft. */
  ghost: Id | null
  past: readonly SchematicDoc[]
  future: readonly SchematicDoc[]
  selection: ReadonlySet<Id>
  /** Where the keyboard acts on the sheet. Null as long as the mouse is used. */
  cursor: Point | null
  /** The view on screen: symbols, or real parts on a breadboard. Both show the same document. */
  sheet: Sheet
  view: View
  /** Position of the sheet that is not on screen, to find it again as it was. */
  otherView: View | null
  size: { readonly width: number; readonly height: number }
  mode: Mode
  quickAdd: QuickAdd | null
  inline: InlineEdit | null
  /** Short message shown in place of the hint, until the next action. */
  notice: string | null
  /** Same place, for what is worth knowing but needs no correction. */
  info: string | null
  /** Places the message is about, circled on the sheet as long as it is shown. */
  marks: readonly Point[]
  /** Layer that receives the new parts. It may be gone after an undo: see currentLayer. */
  layer: string
  /** What the layers show. Neither saved nor undone: a schematic always opens in full. */
  levels: Levels
  /** Opacity of what is drawn faintly. */
  faintness: number
  moduleDialog: boolean
  helpDialog: boolean
  /** The sheet shows voltages and currents. It can still be edited: the results follow. */
  simulating: boolean
  /** Push buttons held down in the simulation. */
  pressed: ReadonlySet<Id>
  /** Document with the setting being dragged in the simulation, applied as one undo step on release. */
  tuned: SchematicDoc | null
}

const IDLE: Mode = { type: 'idle' }
const NONE: ReadonlySet<Id> = new Set()
/** No message. */
export const QUIET = { notice: null, info: null, marks: [] as readonly Point[] } as const

export const useEditor = create<EditorState>()(() => ({
  doc: emptyDoc(),
  draft: null,
  ghost: null,
  past: [],
  future: [],
  selection: NONE,
  cursor: null,
  sheet: 'schematic',
  view: { x: 0, y: 0, zoom: 1 },
  otherView: null,
  size: { width: 0, height: 0 },
  mode: IDLE,
  quickAdd: null,
  inline: null,
  ...QUIET,
  layer: NO_LAYER,
  levels: ALL_SHOWN,
  faintness: 0.25,
  moduleDialog: false,
  helpDialog: false,
  simulating: false,
  pressed: NONE,
  tuned: null,
}))

const { getState: get, setState: set } = useEditor

/** Keeps only the selected items that still exist. */
function prune(selection: ReadonlySet<Id>, doc: SchematicDoc): ReadonlySet<Id> {
  const { boards, wires } = doc.wiring
  const kept = [...selection].filter((id) => doc.components[id] || doc.wires[id] || doc.labels[id] || doc.noConnects[id] || boards[id] || wires[id])
  return kept.length === selection.size ? selection : new Set(kept)
}

// ---------------------------------------------------------------------------------------------------------- layers

/** The document without what the layers hide: what can be seen, clicked and selected. */
export const seenDoc = (): SchematicDoc => seenOf(get().doc, get().levels).doc

export const currentLayer = ({ doc, layer }: Pick<EditorState, 'doc' | 'layer'>): string => (doc.layers.some((l) => l.id === layer) ? layer : NO_LAYER)

/** Changes what the layers show. What disappears is no longer selected. */
export function setLevels(levels: Levels): void {
  const { doc, selection } = get()
  set({ levels, selection: prune(selection, seenOf(doc, levels).doc) })
}

export function setLevel(layer: string, level: Level): void {
  setLevels(new Map(get().levels).set(layer, level))
}

/** Shows the current layer in full, and all the others at the given level. */
export const setOthers = (level: Level): void => setLevels(around(get().doc, currentLayer(get()), level))

/** Makes a layer the current one: new parts go there. When the others were set back, they still are, around the new one. */
export function chooseLayer(layer: string): void {
  const { doc, levels } = get()
  const others = othersLevel(doc, currentLayer(get()), levels)
  set({ layer })
  if (others && others !== 'full') setOthers(others)
}

const fullyShown = (levels: Levels, layers: Iterable<string>): Levels => {
  const next = new Map(levels)
  for (const l of layers) next.delete(l)
  return next.size === levels.size ? levels : next
}

export const NO_ROOM = 'Pas assez de place ici : un fil toucherait une autre broche.'

/** Same as commit for moves: a move that would connect things by accident is refused, with an explanation. */
export function commitMove(before: SchematicDoc, next: SchematicDoc, selection?: Iterable<Id>): void {
  if (isTangled(before, next)) {
    commit(before)
    set({ notice: NO_ROOM })
  } else commit(next, selection)
}

/** Applies a change as one undo step. */
export function commit(changed: SchematicDoc, selection?: Iterable<Id>): void {
  const { doc, past, selection: current, sheet, levels: before } = get()
  const next = changed === doc ? doc : dropEmptyGroups(dropUnusedModules(syncViews(doc, joinLayer(doc, changed, currentLayer({ doc: changed, layer: get().layer })), sheet)))
  // What was just added must be visible.
  const added = next.components === doc.components ? [] : Object.keys(next.components).filter((id) => !doc.components[id])
  const levels = fullyShown(before, added.map((id) => layerOf(next, id)))
  if (levels !== before) set({ levels })
  const chosen = prune(selection ? new Set(selection) : current, seenOf(next, levels).doc)
  if (next === doc) set({ draft: null, ghost: null, tuned: null, selection: chosen, ...QUIET })
  else set({ ...QUIET, doc: next, past: [...past, doc], future: [], draft: null, ghost: null, tuned: null, selection: chosen })
}

/**
 * Same as commit for the wiring view, where dropping a part in an occupied strip connects it: say so. A part whose own
 * pins would be joined by the strip is refused: nobody wants that, and once done nothing tells which wire went to which
 * pin. Returns false in that case.
 */
export function commitWiring(next: SchematicDoc, selection?: Iterable<Id>): boolean {
  const { doc } = get()
  const changed = next.wiring !== doc.wiring
  const contacts = changed ? newContacts(doc, next) : []
  const shorts = changed ? selfShorts(doc, next) : []
  if (shorts.length) {
    set({ draft: null, ghost: null, ...QUIET, notice: `Impossible ici : la breadboard relierait entre elles des broches de ${shorts.map((id) => describePart(next, id)).join(', ')}. Tourne le composant ou choisis une autre place.` })
    return false
  }
  commit(next, selection)
  if (!contacts.length) return true
  const names = [...new Set(contacts.map((pair) => pair.map((id) => describePart(next, id)).join(' – ')))]
  set({ info: `Relié par la breadboard : ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}` })
  return true
}

/** Switches between the schematic and the wiring view. */
export function showSheet(sheet: Sheet): void {
  const s = get()
  if (s.sheet === sheet) return
  // Wires don't exist in the other view; parts do, and stay selected.
  const selection = new Set([...s.selection].filter((id) => s.doc.components[id] && (sheet === 'schematic' || s.doc.wiring.parts[id])))
  beginPassage() // each part will leave from where it is now
  const left = camera.aimed()
  camera.stop()
  set({ sheet, view: s.otherView ?? viewFor(sheet) ?? s.view, otherView: left, selection, cursor: null, mode: IDLE, draft: null, ghost: null, quickAdd: null, inline: null, ...QUIET })
}

export function undo(): void {
  const { doc, past, future, selection, levels } = get()
  const previous = past.at(-1)
  if (previous) set({ doc: previous, past: past.slice(0, -1), future: [doc, ...future], draft: null, ghost: null, tuned: null, selection: prune(selection, seenOf(previous, levels).doc), ...QUIET })
}

export function redo(): void {
  const { doc, past, future, selection, levels } = get()
  const next = future[0]
  if (next) set({ doc: next, past: [...past, doc], future: future.slice(1), draft: null, ghost: null, tuned: null, selection: prune(selection, seenOf(next, levels).doc), ...QUIET })
}

/** Selects items. A list or an alert may name something hidden: its layer is shown again. */
export function select(ids: Iterable<Id>): void {
  const selection = new Set(ids)
  const { doc, levels } = get()
  const lost = (shown: Levels) => prune(selection, seenOf(doc, shown).doc).size < prune(selection, doc).size
  if (lost(levels)) {
    const layers = fullyShown(levels, [...selection].filter((id) => levelOf(levels, layerOf(doc, id)) === 'hidden').map((id) => layerOf(doc, id)))
    set({ levels: lost(layers) ? ALL_SHOWN : layers })
  }
  set({ selection, ...QUIET })
}
export const setDraft = (draft: SchematicDoc | null, ghost: Id | null = null): void => set({ draft, ghost })

export function setMode(mode: Mode): void {
  set({ mode, draft: null, ghost: null, quickAdd: null, inline: null, ...(mode.type === 'idle' ? {} : { ...QUIET, selection: NONE }) })
}

export const startPlacing = (part: Pick<PartToPlace, 'kind' | 'value'> & Partial<PartToPlace>): void =>
  setMode({ type: 'place', part: { rot: 0, mirror: false, ...part } })

export const openQuickAdd = (quickAdd: QuickAdd): void => set({ quickAdd, mode: IDLE, draft: null, ghost: null, inline: null, selection: NONE })
export const editInline = (inline: InlineEdit): void => set({ inline, quickAdd: null })

export const toggleSimulation = (): void => set(({ simulating }) => ({ simulating: !simulating, pressed: NONE, tuned: null, selection: NONE, ...QUIET }))

/** Back to rest: closes the box in the foreground first, then clears the selection. */
export function escape(): void {
  const s = get()
  if (s.quickAdd || s.inline) set({ quickAdd: null, inline: null })
  else if (s.mode.type !== 'idle' || s.draft) setMode(IDLE)
  else if (s.selection.size || s.marks.length) set({ selection: NONE, ...(s.marks.length > 0 && QUIET) })
  else set({ cursor: null })
}

/** Replaces the whole document: opening another schematic starts a new history. */
export function loadDoc(loaded: SchematicDoc): void {
  const doc = syncViews(null, loaded, 'schematic')
  set({ doc, layer: NO_LAYER, levels: ALL_SHOWN, otherView: null, draft: null, ghost: null, tuned: null, pressed: NONE, simulating: false, past: [], future: [], selection: NONE, cursor: null, mode: IDLE, quickAdd: null, inline: null, ...QUIET })
  arriving = true
  fit()
}

/** The schematic on screen goes on as its copy, with its whole history, so that an undo doesn't lead back to the first one. */
export function continueAs(copy: SchematicDoc, original: SchematicDoc): void {
  const renamed = (d: SchematicDoc): SchematicDoc => (d === original ? copy : { ...d, id: copy.id, name: d.name === original.name ? copy.name : d.name })
  set(({ doc, draft, tuned, past, future }) => ({ doc: renamed(doc), draft: draft && renamed(draft), tuned: tuned && renamed(tuned), past: past.map(renamed), future: future.map(renamed) }))
}

// ------------------------------------------------------------------------------------------------------------ view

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
