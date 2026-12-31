import { moveTogether } from '../core/slide.ts'
import { add } from '../core/geometry.ts'
import { sameNets as sameDrawnNets } from '../core/nets.ts'
import type { Id, Point, SchematicDoc, Wire } from '../core/types.ts'
import { normalizeWires } from '../core/wires.ts'
import { commit, commitWiring, NO_ROOM, QUIET, useEditor } from '../store/editor.ts'
import { bendTogether, moveInWiring, rotateInWiring } from '../wiring/edit.ts'
import { isPlugged, selfShorts } from '../wiring/nets.ts'
import { sameCircuit } from '../wiring/sync.ts'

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
const sameIds = (a: ReadonlySet<Id>, b: ReadonlySet<Id>): boolean => a.size === b.size && [...a].every((id) => b.has(id))

export function currentSeries(): Series {
  const { doc, selection } = useEditor.getState()
  return series?.shown === doc && sameIds(series.ids, selection) ? series : { base: doc, ids: selection, turns: 0, inPlace: false, by: { x: 0, y: 0 }, shown: doc }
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
        useEditor.setState({ info: `Tourné de ${90 * quarters}° : à ${90 * (quarters - 1)}°, la breadboard relierait des broches qui ne doivent pas l’être.` })
      }
      return
    }
  }
  useEditor.setState({ ...QUIET, notice: 'Impossible de tourner ici : la breadboard relierait des broches qui ne doivent pas l’être. Déplace d’abord le composant.' })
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

// ------------------------------------------------------------------------------------------- wires, with the arrows

/** Presses of the same two arrows on the same wires, also one gesture: the same segments slide, from where they were. */
interface Slide {
  readonly base: SchematicDoc
  readonly ids: ReadonlySet<Id>
  readonly horizontal: boolean
  /** Segment that leads, the others follow it as if it had been grabbed. */
  readonly wire: Id
  readonly segment: number
  readonly by: number
  readonly shown: SchematicDoc
  /** What is still selected: on the schematic, wires that come to touch may become one. */
  readonly selection: ReadonlySet<Id>
}
let slide: Slide | null = null

/** The longest segment that can slide this way: the vertical ones go left and right. */
function leading(wires: readonly Wire[], horizontal: boolean): { wire: Id; segment: number } | null {
  let best: { wire: Id; segment: number } | null = null, longest = 0
  for (const w of wires) {
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1]!, b = w.points[i]!
      const length = horizontal ? Math.abs(a.y - b.y) : Math.abs(a.x - b.x)
      if (length > longest) [best, longest] = [{ wire: w.id, segment: i - 1 }, length]
    }
  }
  return best
}

/** Slides the selected wires sideways, in either view. Their ends stay where they are attached. */
export function slideWires(by: Point): void {
  const { doc, selection, sheet } = useEditor.getState()
  const horizontal = by.x !== 0
  const step = horizontal ? by.x : by.y
  if (!step) return
  const wiring = sheet === 'wiring'
  const goesOn = slide?.shown === doc && slide.horizontal === horizontal && sameIds(slide.selection, selection)
  const lead = goesOn ? slide! : leading([...selection].flatMap((id) => (wiring ? doc.wiring.wires : doc.wires)[id] ?? []), horizontal)
  if (!lead) {
    useEditor.setState({ ...QUIET, info: `Rien à déplacer ${horizontal ? 'vers le côté' : 'vers le haut ou le bas'} : ${selection.size > 1 ? 'ces fils sont droits' : 'ce fil est droit'}. Essaie les deux autres flèches.` })
    return
  }
  const { base, ids, wire, segment, by: from } = goesOn ? slide! : { base: doc, ids: selection, ...lead, by: 0 }
  // On the schematic, a place where the wires would touch something is stepped over.
  for (let n = 0; n <= LEAP; n++) {
    const to = from + step + n * Math.sign(step)
    const next = wiring ? bendTogether(base, ids, wire, segment, to) : normalizeWires(moveTogether(base, ids, wire, segment, to))
    if (!wiring && !sameDrawnNets(base, next)) continue
    commit(next, ids)
    const now = useEditor.getState()
    slide = { base, ids, horizontal, wire, segment, by: to, shown: now.doc, selection: now.selection }
    return
  }
  useEditor.setState({ ...QUIET, notice: NO_ROOM })
}
