import type { ReactNode } from 'react'
import type { Id } from '../core/types.ts'
import type { Seen } from './seen.ts'

const NONE: ReadonlySet<Id> = new Set()

/** Draws what the layers make faint, then the rest over it. What is selected is never faint. */
export const passes = (
  { faint }: Seen, faintness: number, draw: (on: (id: Id) => boolean, faint: boolean) => ReactNode, selection: ReadonlySet<Id> = NONE,
): ReactNode => {
  const pass = (dim: boolean) => draw((id) => (faint.has(id) && !selection.has(id)) === dim, dim)
  return (
    <>
      {faint.size > 0 && <g className="faint" opacity={faintness}>{pass(true)}</g>}
      {pass(false)}
    </>
  )
}
