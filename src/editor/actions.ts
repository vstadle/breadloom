import { boundsOf, defOf, describePart, fieldsOf, pinsOf, textRect } from '../catalog/index.ts'
import { addPart, connect, connectToNewPart, deleteSelection, isLongName, mirrorSelection, moveSelection, rotateSelection, setLabel, settle, snapPart, toggleNoConnect, updateComponent } from '../core/commands.ts'
import { clearOf, clipBounds, copySelection, paste as pasteClip, type Clip } from '../core/clipboard.ts'
import { isTangled } from '../core/untangle.ts'
import { pinNear, wireNear } from '../core/hit.ts'
import { withModule } from '../core/doc.ts'
import type { Issue } from '../checks/issue.ts'
import { add, key, rectOf, rectToSheet, same, snapPoint, union } from '../core/geometry.ts'
import { cleanText, MAX_TEXT } from '../core/text.ts'
import { parseQuantity } from '../core/units.ts'
import type { Id, ModuleDef, Point, Rot, SchematicDoc } from '../core/types.ts'
import { withActions, type Action } from '../simulation/trials.ts'
import { isClosed } from '../simulation/models.ts'
import { loadPart } from '../library/library.ts'
import { commit, commitMove, commitWiring, editInline, NO_ROOM, openQuickAdd, seenDoc, select, setMode, startPlacing, useEditor, type PartToPlace, type QuickAdd } from '../store/editor.ts'
import { intoSight, showRect, showSheet, toWorld } from '../store/view.ts'
import { groupWires, leaveGroup, wireOf } from '../layers/groups.ts'
import { boardRect, isBoardKind } from '../wiring/boards.ts'
import { copyInWiring, deleteFromWiring, setFront } from '../wiring/edit.ts'
import { addBoard, addToWiring, wiringBounds } from '../wiring/place.ts'
import { connectPoints } from '../wiring/connect.ts'
import { terminalNear } from '../wiring/hit.ts'
import { coverRect, footprintOf, legsOf, plugRotation } from '../wiring/footprints.ts'
import { slideInWiring, slideWires, turnInWiring } from './moves.ts'

const get = useEditor.getState
let clipboard: Clip | null = null
/** The wiring view copies by reference: documents never change once made. */
let wiringClipboard: { doc: SchematicDoc; ids: ReadonlySet<Id> } | null = null
const onWiring = (): boolean => get().sheet === 'wiring'

/** Last known pointer position on the sheet. Kept out of the store: it changes too often to re-render anything. */
export const pointer: { world: Point | null } = { world: null }

/** Where the pointer was last on the sheet, or the edge of the palette when it has not come yet. */
export const handAt = (): Point => pointer.world ?? toWorld(get().view, 0, get().size.height / 2)

/** Reach of the pointer, in grid units: constant on screen, but never larger than the space between two pins. The keyboard has no use for precision. */
export const reachOf = (zoom: number, pixels = 11): number => (get().cursor ? 1.1 : Math.min(pixels / (10 * zoom), 1.1))

export function rotate(): void {
  const s = get()
  if (s.mode.type === 'place') {
    useEditor.setState({ mode: { ...s.mode, part: { ...s.mode.part, rot: ((s.mode.part.rot + 90) % 360) as Rot } } })
  } else if (onWiring()) turnInWiring()
  else commitMove(s.doc, rotateSelection(s.doc, s.selection))
}

/** Only for symbols: a real part can't be turned into its mirror image. */
export function mirror(): void {
  const s = get()
  if (onWiring()) return
  if (s.mode.type === 'place') useEditor.setState({ mode: { ...s.mode, part: { ...s.mode.part, mirror: !s.mode.part.mirror } } })
  else commitMove(s.doc, mirrorSelection(s.doc, s.selection))
}

/** Wiring view: puts the selected parts in front of the wires, or behind them. */
export const bringToFront = (front: boolean): void => commit(setFront(get().doc, get().selection, front))

export const remove = (): void => commit((onWiring() ? deleteFromWiring : deleteSelection)(get().doc, get().selection), [])

/** True when the selection holds wires and nothing else. */
export const onlyWires = (doc: SchematicDoc, selection: ReadonlySet<Id>): boolean => selection.size > 0 && [...selection].every((id) => wireOf(doc, id))

export function nudge(dx: number, dy: number): void {
  const { doc, selection } = get()
  if (!selection.size) return
  if (onlyWires(doc, selection)) {
    slideWires({ x: dx, y: dy })
    return
  }
  if (onWiring()) {
    slideInWiring({ x: dx, y: dy })
    return
  }
  const moved = moveSelection(doc, selection, { x: dx, y: dy })
  if (isTangled(doc, moved)) useEditor.setState({ notice: NO_ROOM })
  else commit(settle(moved, selection))
}

export function copy(): void {
  if (onWiring()) {
    if (get().selection.size) wiringClipboard = { doc: get().doc, ids: get().selection }
    return
  }
  clipboard = copySelection(get().doc, get().selection) ?? clipboard
}

export function cut(): void {
  copy()
  remove()
}

function pasteWiring(source: { doc: SchematicDoc; ids: ReadonlySet<Id> }, at: Point | null): void {
  const only = { ...source.doc, wiring: {
    parts: Object.fromEntries(Object.entries(source.doc.wiring.parts).filter(([id]) => source.ids.has(id))),
    boards: Object.fromEntries(Object.entries(source.doc.wiring.boards).filter(([id]) => source.ids.has(id))), wires: {},
  } }
  const r = wiringBounds(only)
  if (!r) return
  const by = at ? snapPoint({ x: at.x - (r.x1 + r.x2) / 2, y: at.y - (r.y1 + r.y2) / 2 }, 2) : { x: 0, y: Math.ceil((r.y2 - r.y1 + 2) / 2) * 2 }
  const result = copyInWiring(source.doc, source.ids, get().doc, by)
  commitWiring(result.doc, result.ids)
}

/** Places to try for a copy when its own is taken, the nearest first: two units at a time, as parts go. */
const NEARBY: readonly Point[] = Array.from({ length: 21 * 21 }, (_, i) => ({ x: 2 * (i % 21) - 20, y: 2 * Math.floor(i / 21) - 20 }))
  .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))

/** On the schematic, a copy never connects to what is already there: it goes beside, and is refused when there is no room. */
export function paste(at: Point | null = pointer.world): void {
  if (onWiring()) {
    if (wiringClipboard) pasteWiring(wiringClipboard, at)
    return
  }
  if (!clipboard) return
  const r = clipBounds(clipboard)
  const center = { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 }
  const offset = at ? snapPoint({ x: at.x - center.x, y: at.y - center.y }, 2) : { x: 4, y: 4 }
  const isClear = clearOf(get().doc, clipboard)
  const place = NEARBY.map((p) => add(offset, p)).find(isClear)
  if (!place) {
    useEditor.setState({ notice: NO_ROOM })
    return
  }
  const result = pasteClip(get().doc, clipboard, place)
  commit(result.doc, result.ids)
}

export function duplicate(): void {
  const { doc, selection } = get()
  if (onWiring()) {
    pasteWiring({ doc, ids: selection }, null)
    return
  }
  const clip = copySelection(doc, selection)
  if (!clip) return
  const r = clipBounds(clip), isClear = clearOf(doc, clip)
  let y = Math.ceil((r.y2 - r.y1 + 4) / 2) * 2
  while (!isClear({ x: 0, y })) y += 2 // ends below the schematic at the latest
  const result = pasteClip(doc, clip, { x: 0, y })
  commit(result.doc, result.ids)
}

export const selectAll = (): void => {
  const doc = seenDoc()
  const { parts, boards, wires } = doc.wiring
  if (onWiring()) useEditor.setState({ selection: new Set([parts, boards, wires].flatMap((r) => Object.keys(r))) })
  else useEditor.setState({ selection: new Set([doc.components, doc.wires, doc.labels, doc.noConnects].flatMap((r) => Object.keys(r))) })
}

/** Connection point under the pointer: a pin first, then a wire. */
export function targetAt(p: Point, from?: Point | null): { pos: Point; kind: 'pin' | 'wire' } | null {
  const { view } = get(), doc = seenDoc()
  const reach = reachOf(view.zoom)
  if (onWiring()) {
    const t = terminalNear(doc, p, Math.max(reach, 0.95))
    return t && !(from && same(t.pos, from)) ? { pos: t.pos, kind: 'pin' } : null
  }
  const pin = pinNear(doc, p, reach)
  if (pin && !(from && same(pin.pos, from))) return { pos: pin.pos, kind: 'pin' }
  const wire = wireNear(doc, p, reach)
  return wire && !(from && same(wire.pos, from)) ? { pos: wire.pos, kind: 'wire' } : null
}

/** W key: starts a wire on what is under the pointer, or waits for the first click. */
export function startWire(): void {
  const target = pointer.world && targetAt(pointer.world)
  setMode({ type: 'wire', from: target?.pos ?? null, via: [] })
}

/** L key: names the net under the pointer, or the selected wire. */
export function nameNet(): void {
  if (onWiring()) return
  const { doc, selection } = get()
  const under = pointer.world && targetAt(pointer.world)
  const wire = [...selection].map((id) => doc.wires[id]).find(Boolean)
  const at = under?.pos ?? wire?.points[0]
  if (at) editInline({ type: 'label', at })
}

/** X key: marks the pin under the pointer as unused on purpose. */
export function markUnused(): void {
  if (onWiring()) return
  const { doc, view } = get()
  const pin = pointer.world && pinNear(seenDoc(), pointer.world, reachOf(view.zoom))
  if (pin) commit(toggleNoConnect(doc, pin.pos))
}

export const addHere = (): void => {
  const { size, view } = get()
  const center = { x: (size.width / 2 - view.x) / (10 * view.zoom), y: (size.height / 2 - view.y) / (10 * view.zoom) }
  openQuickAdd({ at: pointer.world ?? center })
}

/** Puts a part or a breadboard on the wiring view. */
interface Chosen { kind: string; value: string; rot?: Rot; module?: ModuleDef }
export function placeInWiring(doc: SchematicDoc, part: Chosen, at: Point): { doc: SchematicDoc; id: Id } {
  if (isBoardKind(part.kind)) return addBoard(doc, part.kind, at, part.rot)
  const base = withModule(doc, part.module), footprint = footprintOf(base, part.kind)
  // A part that plugs in is held by its first leg, to aim at a hole. A large board is held by its middle.
  const r = rectToSheet(footprint.body, { pos: { x: 0, y: 0 }, rot: part.rot ?? 0, mirror: false })
  return addToWiring(base, part, footprint.plugs ? at : { x: at.x - (r.x1 + r.x2) / 2, y: at.y - (r.y1 + r.y2) / 2 })
}
/** The same for a part in hand, which stays wholly in sight: next to the palette, half of it would be under it. */
export function holdInWiring(doc: SchematicDoc, part: Chosen, at: Point): { doc: SchematicDoc; id: Id } {
  const held = placeInWiring(doc, part, at)
  const board = held.doc.wiring.boards[held.id], c = held.doc.components[held.id]
  const by = intoSight(board ? boardRect(board) : coverRect(held.doc, c!, held.doc.wiring.parts[held.id]!))
  return by.x || by.y ? placeInWiring(doc, part, { x: at.x + by.x, y: at.y + by.y }) : held
}
/** On the schematic. */
export function holdOnSheet(doc: SchematicDoc, part: PartToPlace, at: Point): { doc: SchematicDoc; id: Id } {
  const base = withModule(doc, part.module), hold = (pos: Point) => addPart(base, snapPart(base, { ...part, pos }))
  const held = hold(at)
  const c = held.doc.components[held.id]!, { ref, value } = fieldsOf(held.doc, c)
  const by = intoSight([ref, value].flatMap((f) => (f ? textRect(f) : [])).reduce(union, boundsOf(held.doc, c)))
  return by.x || by.y ? hold({ x: at.x + by.x, y: at.y + by.y }) : held
}

/** Result chosen in the search box. */
export function insert(part: Chosen, box: QuickAdd): void {
  const doc = withModule(get().doc, part.module)
  if (onWiring()) {
    const added = placeInWiring(doc, part, box.at)
    const c = added.doc.components[added.id]
    const lead = c && legsOf(added.doc, c, added.doc.wiring.parts[added.id]!).find((l) => l.pin)
    commitWiring(box.wire && lead ? connectPoints(added.doc, box.wire.from, lead.pos, box.wire.via) : added.doc, [added.id])
    useEditor.setState({ quickAdd: null })
    return
  }
  const added = box.wire
    ? connectToNewPart(doc, box.wire.from, box.at, part, box.wire.via)
    : { ...addPart(doc, snapPart(doc, { ...part, pos: box.at })), blocked: false }
  commit(added.doc, [added.id])
  useEditor.setState({ quickAdd: null, ...(added.blocked && { notice: 'Composant posé sans son fil : ce fil toucherait une autre broche. Éloigne-le un peu, puis relie-le.' }) })
}

/** A schematic that somebody else made may hold another part under the id of this one: it then gets an id of its own. */
function apart(module: ModuleDef): ModuleDef {
  const said = (m: ModuleDef) => JSON.stringify({ ...m, id: '' })
  for (let n = 1; ; n++) {
    const id = n === 1 ? module.id : `${module.id}-${n}`
    const there = get().doc.customModules.find((m) => m.id === id)
    if (!there || said(there) === said(module)) return { ...module, id }
  }
}

/** In the wiring view, a part drawn upright is turned at once the way it fits a breadboard. */
export function chosen(part: ModuleDef): Chosen {
  const module = apart(part)
  const kind = `mod:${module.id}`
  return { kind, value: module.name, module, ...(onWiring() && { rot: plugRotation(footprintOf({ customModules: [module] }, kind)) }) }
}

let request = 0
/** Fetches a part of the library, then does something with it. Another choice made meanwhile wins. */
export async function withLibraryPart(id: string, then: (part: Chosen) => void): Promise<void> {
  const mine = ++request
  try {
    const module = await loadPart(id)
    if (mine === request) then(chosen(module))
  } catch {
    if (mine === request) useEditor.setState({ notice: 'Ce composant n’a pas pu être chargé. Vérifie ta connexion, puis réessaie.' })
  }
}
export const placeFromLibrary = (id: string): Promise<void> => withLibraryPart(id, startPlacing)

const TOO_LONG = `Ce nom est trop long. Raccourcis-le à ${MAX_TEXT} caractères au plus.`

/** Ends the wire being drawn with a net name instead of a part. */
export function insertLabel(name: string, box: QuickAdd): void {
  if (!box.wire) return
  if (isLongName(name)) {
    useEditor.setState({ notice: TOO_LONG })
    return
  }
  const { doc } = get(), { from, via } = box.wire
  const at = snapPoint(box.at), wired = connect(doc, from, at, via)
  const blocked = wired === doc && !same(from, at) // the name would be written beside, on nothing
  commit(blocked ? doc : setLabel(wired, at, name), [])
  useEditor.setState({ quickAdd: null, ...(blocked && { notice: NO_ROOM }) })
}

export function renameNet(at: Point, name: string): void {
  commit(setLabel(get().doc, at, name))
  if (isLongName(name)) useEditor.setState({ notice: TOO_LONG })
}
export const labelAt = (at: Point): string => Object.values(get().doc.labels).find((l) => key(l.pos) === key(at))?.name ?? ''

/** Checks a value typed by the user. Returns an explanation when it can't be used. */
export function setValue(id: Id, value: string): string | null {
  const { doc } = get()
  const c = doc.components[id]
  if (!c) return null
  const def = defOf(doc, c.kind)
  const clean = cleanText(value).trim()
  if (def.value.type === 'quantity' && parseQuantity(clean) === null) {
    return { Ω: 'Écris par exemple 220, 4k7 ou 10k', F: 'Écris par exemple 100n ou 10u', V: 'Écris par exemple 5 ou 3,3' }[def.value.unit] ?? 'Valeur non reconnue'
  }
  if (def.netName === 'value' && !clean) return 'Donne un nom, par exemple 3V3'
  if (def.netName && isLongName(value)) return TOO_LONG
  commit(updateComponent(doc, id, { value: clean }))
  return null
}

export function setRef(id: Id, ref: string): string | null {
  const { doc } = get()
  const clean = cleanText(ref).trim()
  if (!clean) return 'Le repère ne peut pas être vide'
  if (Object.values(doc.components).some((c) => c.id !== id && c.ref === clean)) return `${clean} est déjà utilisé`
  commit(updateComponent(doc, id, { ref: clean }))
  return null
}

/** Presses or releases a button, opens or closes a switch. False for any other part. */
export function toggleContact(id: Id): boolean {
  const { doc, pressed } = get()
  const c = doc.components[id]
  if (c?.kind === 'switch') commit(updateComponent(doc, id, { props: { closed: !isClosed(c) } }))
  else if (c?.kind === 'button') {
    const next = new Set(pressed)
    if (!next.delete(id)) next.add(id)
    useEditor.setState({ pressed: next })
  } else return false
  return true
}

/** Changes the settings that light a LED, as one undo step. The push buttons held down aren't part of the document. */
export function lightUp(actions: readonly Action[]): void {
  const { doc, pressed } = get()
  const next = withActions(doc, pressed, actions)
  if (Object.values(next.doc.components).some((c) => c !== doc.components[c.id])) commit(next.doc)
  if (next.pressed.size !== pressed.size) useEditor.setState({ pressed: next.pressed })
}

/** Groups the selected wires: from then on, a click takes them all. */
export function groupSelection(): void {
  const { doc, selection } = get()
  const made = groupWires(doc, selection)
  if (made) commit(made.doc)
  else useEditor.setState({ info: 'Sélectionne au moins deux fils pour les grouper (Maj + clic pour en ajouter).' })
}

export const ungroupSelection = (): void => commit(leaveGroup(get().doc, get().selection))

export const describe = (id: Id): string => describePart(get().doc, id)

export const pinPosition = (id: Id, pin: string): Point | undefined => {
  const { doc } = get()
  return pinsOf(doc, doc.components[id]!).find((p) => p.def.id === pin)?.pos
}

/** Selects what an issue is about, zooms on it and says what to do. Changes view only when this one can't show it. */
export function showIssue({ pins, items = [], level, title, detail }: Issue): void {
  const { doc } = get()
  const { parts, wires } = doc.wiring
  setMode({ type: 'idle' })
  if (items.some((id) => wires[id])) showSheet('wiring')
  else if (items.length || !pins.some((p) => parts[p.component])) showSheet('schematic')
  const seen = pins.filter((p) => !onWiring() || parts[p.component])
  const places = seen.flatMap((p) => (onWiring()
    ? legsOf(doc, doc.components[p.component]!, parts[p.component]!).filter((l) => l.pin === p.pin).map((l) => l.pos)
    : pinPosition(p.component, p.pin) ?? []))
  for (const id of items) {
    const line = (wires[id] ?? doc.wires[id])?.points
    places.push(...(line ? [line[0]!, line.at(-1)!] : doc.labels[id] ? [doc.labels[id].pos] : []))
  }
  const marks = [...new Map(places.map((p) => [key(p), p])).values()] // a name sits on its pin
  select(items.length ? items : seen.map((p) => p.component))
  if (marks.length) showRect(rectOf(marks))
  const text = `${title}. ${detail}`
  useEditor.setState({ marks, ...(level === 'error' ? { notice: text } : { info: text }) })
}
