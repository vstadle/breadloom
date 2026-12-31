import { useMemo, useRef } from 'react'
import { defOf, describePart } from '../catalog/index.ts'
import { connect, moveSelection, settle, wirePath } from '../core/commands.ts'
import { key, same, snapPoint, U } from '../core/geometry.ts'
import { hitTest, inRect, type Hit } from '../core/hit.ts'
import { computeNets, sameNets } from '../core/nets.ts'
import { moveTogether } from '../core/slide.ts'
import type { Id, Point, SchematicDoc } from '../core/types.ts'
import { isTangled } from '../core/untangle.ts'
import { normalizeWires } from '../core/wires.ts'
import { seenOf } from '../layers/seen.ts'
import { afterPointer, useSheetMotion } from '../motion/sheetMotion.ts'
import { netVolts, partWords, useSimulation } from '../simulation/readings.ts'
import { Contacts, Current, Glow, isContact } from '../simulation/SimulationLayer.tsx'
import { commit, commitMove, editInline, NO_ROOM, openQuickAdd, seenDoc, select, useEditor } from '../store/editor.ts'
import { toScreen } from '../store/view.ts'
import { holdOnSheet, reachOf, targetAt } from './actions.ts'
import { SchematicDrawing } from './SchematicDrawing.tsx'
import { Marks, SheetFrame } from './SheetFrame.tsx'
import { gesturesOf, show, taken, type Drag, type Rules } from './useGestures.ts'
import { useSheet } from './useSheet.ts'
import { besidePoint } from './useViewport.ts'
import { pathOf } from './WireView.tsx'

/** A click on the reference or the value of a part edits it. */
type Found = Hit | { readonly type: 'component'; readonly id: Id; readonly field: 'ref' | 'value' }

interface Look {
  readonly net: number | null
  readonly pin: Point | null
  readonly component: Id | null
  readonly cursor: string
}

const hitAt = (p: Point): Hit | null => hitTest(seenDoc(), p, reachOf(useEditor.getState().view.zoom))
const isLevel = (doc: SchematicDoc, wire: Id, segment: number): boolean => {
  const { points } = doc.wires[wire]!
  return points[segment]!.y === points[segment + 1]!.y
}

/** Selected parts connected together bring the wires that run between them. */
function movingSet(doc: SchematicDoc, clicked: Id, selection: ReadonlySet<Id>): ReadonlySet<Id> {
  return selection.has(clicked) ? selection : new Set(doc.components[clicked] || doc.labels[clicked] ? [clicked] : [])
}

function moveParts(start: Point, held: ReadonlySet<Id>): Drag {
  let ids = held, delta: Point = { x: 0, y: 0 }
  const drag: Drag = {
    base: useEditor.getState().doc, shown: null,
    to: (p) => {
      const { doc } = useEditor.getState()
      const by = snapPoint({ x: p.x - start.x, y: p.y - start.y }, [...ids].some((id) => doc.components[id]) ? 2 : 1)
      if (same(by, delta)) return // still in the same grid cell
      delta = by
      show(drag, moveSelection(drag.base, ids, delta))
    },
    goOn: () => {
      ids = useEditor.getState().selection
      if (drag.shown) show(drag, moveSelection(drag.base, ids, delta))
    },
    drop: () => {
      const { doc, draft } = useEditor.getState()
      if (draft && isTangled(drag.base, draft)) commitMove(drag.base, draft)
      else commit(draft ? settle(draft, ids) : doc)
    },
  }
  return drag
}

/** Slides a segment of a wire, and what runs beside it in the other selected ones. */
function slideSegment(start: Point, wire: Id, segment: number): Drag {
  const { doc: base, selection: ids } = useEditor.getState()
  const level = isLevel(base, wire, segment)
  let delta = 0
  const drag: Drag = {
    base, shown: null,
    to: (p) => {
      const by = Math.round(level ? p.y - start.y : p.x - start.x)
      if (by === delta) return
      delta = by
      const moved = moveTogether(base, ids, wire, segment, delta)
      // A segment dragged over a pin or another wire would connect to it: stay where it was.
      if (sameNets(base, normalizeWires(moved))) show(drag, moved)
    },
    drop: () => {
      const { doc, draft } = useEditor.getState()
      commit(draft ? normalizeWires(draft) : doc)
      if (delta && !draft) useEditor.setState({ notice: NO_ROOM }) // one blocked wire holds back the whole bundle
    },
  }
  return drag
}

const rules: Rules<Found, Look> = {
  hit: (p, on) => {
    const field = on?.closest('[data-field]')
    const owner = field?.closest('[data-id]')?.getAttribute('data-id')
    return field && owner ? { type: 'component', id: owner, field: field.getAttribute('data-field') as 'ref' | 'value' } : hitAt(p)
  },
  look: (p) => {
    const { doc, simulating } = useEditor.getState()
    const hit = hitAt(p), nets = computeNets(doc)
    const net = hit?.type === 'pin' ? nets.ofPoint.get(key(hit.pos))
      : hit?.type === 'wire' ? nets.ofWire.get(hit.id)
      : hit?.type === 'label' ? nets.ofPoint.get(key(doc.labels[hit.id]!.pos)) : null
    const cursor = !hit ? 'default' : hit.type === 'pin' ? 'crosshair'
      : hit.type === 'wire' ? (isLevel(doc, hit.id, hit.segment) ? 'ns-resize' : 'ew-resize')
      : simulating && isContact(doc, hit.id) ? 'pointer' : 'move'
    return { net: net ?? null, pin: hit?.type === 'pin' ? hit.pos : null, component: hit?.type === 'component' ? hit.id : null, cursor }
  },
  inRect,
  hold: holdOnSheet,
  put: (doc, selection) => {
    commit(doc, selection)
    return true
  },
  wire: { start: (p) => targetAt(p)?.pos ?? snapPoint(p), endsOnStart: false, path: wirePath, join: connect, refused: NO_ROOM, box: (p) => p },
  drag: ({ hit, start, alone }) => {
    const { doc, selection } = useEditor.getState()
    if (hit.type === 'wire' && (alone || !selection.has(hit.id) || [...selection].every((id) => doc.wires[id]))) {
      if (alone || !selection.has(hit.id)) select(taken(hit.id, alone))
      return slideSegment(start, hit.id, hit.segment)
    }
    const ids = hit.type === 'wire' ? selection : movingSet(doc, hit.id, selection)
    if (ids !== selection) select(ids)
    return moveParts(start, ids)
  },
  doubleClick: (p) => {
    const { doc, mode, inline } = useEditor.getState()
    if (mode.type === 'wire') {
      const { from, via } = mode
      if (from) openQuickAdd({ at: via.at(-1) ?? p, wire: { from, via: via.slice(0, -1) } })
      return
    }
    if (mode.type !== 'idle' || inline) return
    const hit = hitAt(p)
    if (!hit) openQuickAdd({ at: p })
    else if (hit.type === 'component' && defOf(doc, doc.components[hit.id]!.kind).value.type !== 'none') editInline({ type: 'value', id: hit.id, at: p })
    else if (hit.type === 'wire') editInline({ type: 'label', at: hit.pos })
    else if (hit.type === 'label') editInline({ type: 'label', at: doc.labels[hit.id]!.pos })
  },
}
const useGestures = gesturesOf(rules)

export function Canvas() {
  const sheet = useSheet('schematic')
  const { active, doc, draft, ghost, selection, view, mode, quickAdd, marks, levels, faintness, size } = sheet
  const shown = draft ?? doc
  const nets = useMemo(() => computeNets(shown), [shown])
  const seen = useMemo(() => seenOf(shown, levels, ghost), [shown, levels, ghost])
  const sim = useSimulation(active)
  const svg = useRef<SVGSVGElement>(null)
  const over = useRef<SVGGElement>(null), under = useRef<SVGGElement>(null)
  const gestures = useGestures(svg, sheet)
  const { hover, preview } = gestures, what = hover?.what

  // The wire waits, visible, while its other end is being chosen in the search box.
  const pending = useMemo(() => (quickAdd?.wire ? wirePath(doc, quickAdd.wire.from, snapPoint(quickAdd.at), quickAdd.wire.via) : null), [doc, quickAdd])

  useSheetMotion('schematic', seen, shown, over, under, active)

  // During a gesture the document changes under the pointer: don't light up a net from the previous one.
  const lit = draft ? null : what?.net ?? null
  const litNet = lit === null ? undefined : nets.nets[lit]
  const reading = !sim || sim.problem || draft || mode.type !== 'idle' ? ''
    : what?.component && doc.components[what.component] ? [describePart(doc, what.component), partWords(sim, doc, what.component)].filter(Boolean).join(' · ')
    : litNet ? [litNet.named && litNet.name, netVolts(sim, lit)].filter(Boolean).join(' · ') : ''

  return (
    <>
      <SheetFrame sheet="schematic" svg={svg} active={active} view={view} mode={mode} gestures={gestures} cursor={what?.cursor ?? 'default'}>
        <g ref={under} className="passing" />
        <SchematicDrawing seen={seen} faintness={faintness} editing={{
          selection, ghost, nets, lit,
          current: (on) => sim && <Current doc={seen.doc} sim={sim} on={on} />,
          above: (on) => sim && <><Contacts doc={seen.doc} on={on} /><Glow doc={seen.doc} sim={sim} on={on} /></>,
        }} />
        <g ref={over} className="passing" />
        {/* Pins of the net under the pointer, to see at a glance what is connected. */}
        {litNet?.pins.filter((p) => seen.doc.components[p.component]).map((p) => <circle key={`${p.component}/${p.pin.id}`} className="pin-lit" style={afterPointer(p.pos, hover?.at)} cx={p.pos.x * U} cy={p.pos.y * U} r={4.5} />)}
        {!draft && <Marks marks={marks} r={11} />}
        {what?.pin && !draft && <circle key={`at ${key(what.pin)}`} className="pin-target" cx={what.pin.x * U} cy={what.pin.y * U} r={7} />}
        {pending && pending.length > 1 && <path className="wire preview" d={pathOf(pending)} />}
        {mode.type === 'wire' && preview && preview.points.length > 1 && <path className="wire preview" d={pathOf(preview.points)} />}
        {mode.type === 'wire' && preview?.target && <circle key={`to ${key(preview.target)}`} className="pin-target caught" cx={preview.target.x * U} cy={preview.target.y * U} r={7} />}
      </SheetFrame>
      {reading && hover && <p className="pin-hint" style={besidePoint(toScreen(view, hover.at), size.width)}>{reading}</p>}
    </>
  )
}
