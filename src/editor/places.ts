import { bodyOf, pinsOf } from '../catalog/index.ts'
import { U } from '../core/geometry.ts'
import type { Id, Point, Rect, SchematicDoc } from '../core/types.ts'
import { useEditor, type Sheet } from '../store/editor.ts'
import { boardRect } from '../wiring/boards.ts'
import { legsOf, partRect } from '../wiring/footprints.ts'

/** Where things are on either sheet, for what moves between two of these places. In pixels at zoom 1, unless it says a rectangle. */

export interface Place { readonly x: number; readonly y: number; readonly rot: number; readonly mirror: boolean }

export const itemOn = (sheet: Sheet, doc: SchematicDoc, id: Id) => (sheet === 'wiring' ? doc.wiring.parts[id] ?? doc.wiring.boards[id] : doc.components[id])
export function placeOf(sheet: Sheet, doc: SchematicDoc, id: Id): Place | null {
  const c = itemOn(sheet, doc, id)
  return c ? { x: c.pos.x * U, y: c.pos.y * U, rot: c.rot, mirror: 'mirror' in c && c.mirror } : null
}
export function rectOn(sheet: Sheet, doc: SchematicDoc, id: Id): Rect | null {
  if (sheet !== 'wiring') return doc.components[id] ? bodyOf(doc, doc.components[id]) : null
  const at = doc.wiring.parts[id], board = doc.wiring.boards[id], c = doc.components[id]
  return at && c ? partRect(doc, c.kind, at) : board ? boardRect(board) : null
}
export const pinsOn = (sheet: Sheet, doc: SchematicDoc, id: Id): readonly Point[] => {
  const c = doc.components[id], at = doc.wiring.parts[id]
  return !c ? [] : sheet !== 'wiring' ? pinsOf(doc, c).map((p) => p.pos) : at ? legsOf(doc, c, at).map((l) => l.pos) : []
}
export const middleOf = (r: Rect | null, p: Place): Point => (r ? { x: ((r.x1 + r.x2) / 2) * U, y: ((r.y1 + r.y2) / 2) * U } : p)
export const partsOn = (sheet: Sheet, doc: SchematicDoc): Id[] => (sheet === 'wiring' ? [...Object.keys(doc.wiring.boards), ...Object.keys(doc.wiring.parts)] : Object.keys(doc.components))
export const wiresOn = (sheet: Sheet, doc: SchematicDoc) => (sheet === 'wiring' ? doc.wiring.wires : doc.wires)
export const inPixels = (points: readonly Point[]): Point[] => points.map((p) => ({ x: p.x * U, y: p.y * U }))

/** Length of a wire, from its points: asking the page for it would make it lay out everything again for each wire. */
export const lengthOf = (points: readonly Point[]): number => points.reduce((d, p, i) => (i ? d + Math.abs(p.x - points[i - 1]!.x) + Math.abs(p.y - points[i - 1]!.y) : 0), 0) * U

/** What can be seen of the sheet, with some room around. */
export function inSight(): (points: readonly Point[]) => boolean {
  const { view, size } = useEditor.getState()
  const room = 80
  const x1 = (-room - view.x) / view.zoom, y1 = (-room - view.y) / view.zoom
  const x2 = (size.width + room - view.x) / view.zoom, y2 = (size.height + room - view.y) / view.zoom
  return (points) => Math.min(...points.map((p) => p.x)) < x2 && Math.max(...points.map((p) => p.x)) > x1 && Math.min(...points.map((p) => p.y)) < y2 && Math.max(...points.map((p) => p.y)) > y1
}
