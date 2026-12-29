import { isHorizontal } from './geometry.ts'
import type { NetLabel, Rect } from './types.ts'

/** Average width of a character of a net label, in grid units. */
export const LABEL_CHAR = 0.72
export function labelRect(l: NetLabel): Rect {
  const w = l.name.length * LABEL_CHAR + 1.6
  if (isHorizontal(l.dir)) return l.dir === 0 ? { x1: l.pos.x, y1: l.pos.y - 0.9, x2: l.pos.x + w, y2: l.pos.y + 0.9 } : { x1: l.pos.x - w, y1: l.pos.y - 0.9, x2: l.pos.x, y2: l.pos.y + 0.9 }
  return l.dir === 1 ? { x1: l.pos.x - 0.9, y1: l.pos.y, x2: l.pos.x + 0.9, y2: l.pos.y + w } : { x1: l.pos.x - 0.9, y1: l.pos.y - w, x2: l.pos.x + 0.9, y2: l.pos.y }
}
