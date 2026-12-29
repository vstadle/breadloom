import { add } from '../core/geometry.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { commitWiring, QUIET, useEditor } from '../store/editor.ts'
import { moveInWiring, rotateInWiring, selfShorts } from './edit.ts'
import { isPlugged } from './nets.ts'
import { sameCircuit } from './sync.ts'

/**
 * Moves and turns of the same parts, one after the other, are one gesture: each step is computed from where the parts
 * were at first. What the board connects on the way leaves no trace, and going back gives back the same wires.
 */
export interface Series {
  readonly base: SchematicDoc
  readonly ids: ReadonlySet<Id>
  readonly turns: number
  /** Turned around the middle of its legs. */
  readonly inPlace: boolean
  readonly by: Point
  /** What the last step gave. After any other change, a new series starts. */
  readonly shown: SchematicDoc
}

let series: Series | null = null

export function currentSeries(): Series {
  const { doc, selection } = useEditor.getState()
  const goesOn = series?.shown === doc && series.ids.size === selection.size && [...selection].every((id) => series!.ids.has(id))
  return goesOn ? series! : { base: doc, ids: selection, turns: 0, inPlace: false, by: { x: 0, y: 0 }, shown: doc }
}

const arranged = ({ base, ids, turns, by, inPlace }: Series, rough = false): SchematicDoc =>
  turns ? rotateInWiring(base, ids, { turns, by, inPlace, rough }) : moveInWiring(base, ids, by, rough)

function show(next: Series, doc: SchematicDoc): boolean {
  if (!commitWiring(doc)) return false
  series = { ...next, shown: useEditor.getState().doc }
  return true
}

const shifted = (s: Series, by: Point): Series => ({ ...s, by: add(s.by, by) })

/** The parts, moved from where they are shown. */
export const dragged = (s: Series, by: Point, rough = false): SchematicDoc => (by.x || by.y ? arranged(shifted(s, by), rough) : s.shown)
export const drop = (s: Series, by: Point): boolean => show(shifted(s, by), dragged(s, by))

/** Next quarter turn that changes nothing to the circuit: the board must not connect the legs to each other, nor to another part. */
export function turnInWiring(): void {
  const s = currentSeries()
  if (!s.ids.size) return
  const checked = sameCircuit(s.base)
  const plugged = [...s.ids].some((id) => s.base.wiring.parts[id] && isPlugged(s.base, id))
  for (let quarters = 1; quarters < 4; quarters++) {
    const turns = (s.turns + quarters) % 4
    for (const inPlace of turns === 2 && plugged ? [true, false] : [false]) {
      const turned = { ...s, turns, inPlace }, next = arranged(turned)
      if (selfShorts(s.base, next).length || (checked && !sameCircuit(next))) continue
      if (show(turned, next) && quarters > 1) {
        useEditor.setState({ info: `Tourné de ${90 * quarters}° : à ${90 * (quarters - 1)}°, la plaque relierait des broches qui ne doivent pas l’être.` })
      }
      return
    }
  }
  useEditor.setState({ ...QUIET, notice: 'Impossible de tourner ici : la plaque relierait des broches qui ne doivent pas l’être. Déplace d’abord la pièce.' })
}

/** Enough steps to get over the rails or a column, where a row of pins can't stop. */
const LEAP = 12

export function slideInWiring(by: Point): void {
  const s = currentSeries()
  for (let n = 1; n <= LEAP; n++) {
    const to = { x: n * by.x, y: n * by.y }
    if (n < LEAP && selfShorts(s.base, dragged(s, to)).length) continue
    drop(s, to)
    return
  }
}
