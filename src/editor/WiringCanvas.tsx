import { useMemo, useRef } from 'react'
import { defOf } from '../catalog/index.ts'
import { closestOnPolyline, key, same, snapPoint, U } from '../core/geometry.ts'
import type { Id, Jumper, Point, SchematicDoc } from '../core/types.ts'
import { endsOf } from '../core/wires.ts'
import { seenOf } from '../layers/seen.ts'
import { afterPointer, useSheetMotion } from '../motion/sheetMotion.ts'
import { partWords, pinVolts, useSimulation } from '../simulation/readings.ts'
import type { Simulation } from '../simulation/simulate.ts'
import { Contacts, Current, Glow, isContact } from '../simulation/SimulationLayer.tsx'
import { commit, commitWiring, editInline, openQuickAdd, seenDoc, select, setMode, useEditor } from '../store/editor.ts'
import { toScreen } from '../store/view.ts'
import { isStrip, stripHoles } from '../wiring/boards.ts'
import { connectPoints, jumperBetween, replug } from '../wiring/connect.ts'
import { bendTogether } from '../wiring/edit.ts'
import { hitWiring, inWiringRect, type WiringHit } from '../wiring/hit.ts'
import { contactsOf, wiringNets } from '../wiring/nets.ts'
import { jumperPathData } from '../wiring/views.tsx'
import { WiringDrawing } from '../wiring/WiringDrawing.tsx'
import { nameOf } from '../wiring/words.ts'
import { holdInWiring, reachOf, targetAt } from './actions.ts'
import { currentSeries, dragged, drop } from './moves.ts'
import { Marks, SheetFrame } from './SheetFrame.tsx'
import { gesturesOf, show, taken, type Drag, type Rules } from './useGestures.ts'
import { useSheet } from './useSheet.ts'
import { besidePoint } from './useViewport.ts'

/** Beyond this time for one step, in milliseconds, wires are only stretched while the pointer moves. */
const SLOW = 25
const PAUSE = 120

/** Its voltage or its current. */
function readingOf(sim: Simulation, doc: SchematicDoc, hit: WiringHit): string {
  if (sim.problem || hit.type === 'board') return ''
  if (hit.type === 'part') return partWords(sim, doc, hit.id)
  const nets = wiringNets(doc)
  const leg = hit.type === 'leg' ? hit : hit.type === 'wire' ? nets.pinsOf.get(nets.ofWire.get(hit.id)!)?.[0] : contactsOf(doc).legsAtNode.get(hit.strip)?.[0]
  return leg ? pinVolts(sim, doc, leg.component, leg.pin) : ''
}

const hitAt = (p: Point): WiringHit | null => hitWiring(seenDoc(), p, reachOf(useEditor.getState().view.zoom))
/** End of a wire that the pointer catches. -1 when it is too far from both. */
const endNear = (w: Jumper, p: Point): number => endsOf(w).findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.95)

/** The selected parts and breadboards, with what is plugged into them. */
function moveParts(start: Point, holds: (drag: Drag) => boolean): Drag {
  let from = currentSeries(), delta: Point = { x: 0, y: 0 }, slow = false, pause: number | undefined
  /** Shows the parts at their new place. With many wires, their real path waits until the pointer pauses. */
  const moveTo = (by: Point) => {
    delta = by
    clearTimeout(pause)
    if (slow) {
      show(drag, dragged(from, by, true))
      pause = window.setTimeout(() => { if (holds(drag) && useEditor.getState().draft) show(drag, dragged(from, by)) }, PAUSE)
      return
    }
    const began = performance.now()
    show(drag, dragged(from, by))
    slow = performance.now() - began > SLOW
  }
  const drag: Drag = {
    base: useEditor.getState().doc, shown: null,
    to: (p) => {
      const by = snapPoint({ x: p.x - start.x, y: p.y - start.y }, 2)
      if (!same(by, delta)) moveTo(by) // otherwise still in the same holes
    },
    goOn: () => {
      from = currentSeries()
      if (drag.shown) moveTo(delta)
    },
    drop: () => { if (useEditor.getState().draft) drop(from, delta) },
  }
  return drag
}

/** What is shown is kept as it is: no part has moved, so that the breadboard joins nothing new. */
const keep = (): void => {
  const { doc, draft } = useEditor.getState()
  commit(draft ?? doc)
}

function bendWires(start: Point, wire: Id, segment: number): Drag {
  const { doc: base, selection: ids } = useEditor.getState()
  const { points } = base.wiring.wires[wire]!
  const level = points[segment]!.y === points[segment + 1]!.y
  let delta = 0
  const drag: Drag = {
    base, shown: null,
    to: (p) => {
      const by = Math.round(level ? p.y - start.y : p.x - start.x)
      if (by === delta) return
      delta = by
      show(drag, bendTogether(base, ids, wire, segment, delta))
    },
    drop: keep,
  }
  return drag
}

const rules: Rules<WiringHit, WiringHit | null> = {
  hit: hitAt,
  look: hitAt,
  inRect: inWiringRect,
  hold: holdInWiring,
  put: commitWiring,
  wire: {
    start: (p) => targetAt(p)?.pos ?? null, endsOnStart: true, path: jumperBetween, join: connectPoints,
    refused: 'Ces deux trous sont déjà reliés sous la breadboard.', box: (p) => snapPoint(p, 2),
  },
  // The ends of the selected wire can be unplugged; anywhere else, a hole or a leg starts a new wire.
  seize: (p) => {
    const { doc: base, selection } = useEditor.getState()
    const wire = selection.size === 1 ? base.wiring.wires[[...selection][0]!] : undefined
    const end = wire ? endNear(wire, p) : -1
    if (!wire || end < 0) return null
    const drag: Drag = {
      base, shown: null,
      to: (q) => {
        const target = targetAt(q)
        show(drag, target ? replug(base, wire.id, end as 0 | 1, target.pos) : base)
      },
      drop: keep,
    }
    return drag
  },
  drag: ({ hit, start, alone }, holds) => {
    const { selection } = useEditor.getState()
    if (hit.type === 'wire') {
      if (alone || !selection.has(hit.id)) select(taken(hit.id, alone))
      return bendWires(start, hit.id, hit.segment)
    }
    if (!selection.has(hit.id)) select([hit.id])
    return moveParts(start, holds)
  },
  doubleClick: (p) => {
    const { doc, mode, inline } = useEditor.getState()
    if (mode.type === 'place' || inline) return
    if (mode.type === 'wire') {
      const { from, via } = mode
      // On nothing, the first click has made a corner: the search box takes its place, and the wire waits for what is chosen.
      if (from && via.length) {
        openQuickAdd({ at: snapPoint(via.at(-1)!, 2), wire: { from, via: via.slice(0, -1) } })
        return
      }
      setMode({ type: 'idle' })
    }
    const hit = hitAt(p)
    if (hit?.type === 'part' && defOf(doc, doc.components[hit.id]!.kind).value.type !== 'none') editInline({ type: 'value', id: hit.id, at: p })
    else if (hit?.type === 'wire') select([hit.id]) // out of its group
    else if (!hit || hit.type === 'hole' || hit.type === 'board') openQuickAdd({ at: hit?.type === 'hole' ? hit.pos : snapPoint(p, 2) })
  },
}
const useGestures = gesturesOf(rules)

export function WiringCanvas() {
  const sheet = useSheet('wiring')
  const { active, doc, draft, ghost, selection, view, mode, quickAdd, marks, levels, faintness, size } = sheet
  const shown = draft ?? doc
  const nets = useMemo(() => wiringNets(shown), [shown])
  const seen = useMemo(() => seenOf(shown, levels, ghost), [shown, levels, ghost])
  const sim = useSimulation(active)
  const svg = useRef<SVGSVGElement>(null)
  const over = useRef<SVGGElement>(null), under = useRef<SVGGElement>(null)
  const gestures = useGestures(svg, sheet)
  const { hover, preview, band } = gestures

  useSheetMotion('wiring', seen, shown, over, under, active)

  // During a gesture the document changes under the pointer: don't light up a net from the previous one.
  const hit = draft || mode.type !== 'idle' ? null : hover?.what ?? null
  const from = mode.type === 'wire' ? mode.from : null
  const litNets = useMemo(() => {
    const lit = new Set<string>()
    if (hit?.type === 'leg' || hit?.type === 'hole') lit.add(nets.netAt(hit.pos))
    else if (hit?.type === 'wire' && nets.ofWire.has(hit.id)) lit.add(nets.ofWire.get(hit.id)!)
    if (from) lit.add(nets.netAt(from))
    if (mode.type === 'wire' && preview?.target) lit.add(nets.netAt(preview.target))
    return lit
  }, [hit, from, mode, preview, nets])
  const litPoints = useMemo(() => {
    const points = new Map<string, Point>()
    const strip = (node: string) => { if (isStrip(node)) for (const h of stripHoles(seen.doc.wiring, node)) points.set(key(h.pos), h.pos) }
    for (const net of litNets) {
      for (const node of nets.nodesOf.get(net) ?? [net]) strip(node)
      for (const l of nets.pinsOf.get(net) ?? []) if (seen.doc.wiring.parts[l.component]) points.set(key(l.pos), l.pos)
    }
    // Strips under the part being placed or moved: that is what it will be connected to.
    const moving = ghost ? [ghost] : draft ? [...selection] : []
    if (moving.length) {
      const contacts = contactsOf(shown)
      for (const l of contacts.legs) if (moving.includes(l.component)) strip(contacts.nodeAt(l.pos))
    }
    return [...points.values()]
  }, [litNets, nets, shown, seen, ghost, draft, selection])

  // The wire waits, visible, while its other end is being chosen in the search box.
  const pending = useMemo(() => (quickAdd?.wire ? jumperBetween(doc, quickAdd.wire.from, quickAdd.at, quickAdd.wire.via) : null), [doc, quickAdd])
  const previewPoints = pending ?? (mode.type === 'wire' ? preview?.points : undefined)
  const selectedWire = selection.size === 1 ? shown.wiring.wires[[...selection][0]!] : undefined

  const hintAt = mode.type === 'wire' && preview?.target ? preview.target : hit && hover ? hover.at : null
  const hintHit = mode.type === 'wire' && preview?.target ? hitWiring(seenOf(doc, levels).doc, preview.target, 0.5) : hit
  const hint = hintAt && hintHit ? [nameOf(doc, hintHit), sim && readingOf(sim, doc, hintHit)].filter(Boolean).join(' · ') : ''

  const cursor = !hit ? 'default' : hit.type === 'leg' || hit.type === 'hole' ? 'crosshair'
    : hit.type === 'wire' ? (selectedWire?.id === hit.id && nearEnd(doc.wiring.wires[hit.id], hover!.at) ? 'grab' : 'pointer')
    : sim && isContact(doc, hit.id) ? 'pointer' : 'move'

  return (
    <>
      <SheetFrame sheet="wiring" svg={svg} active={active} view={view} mode={mode} gestures={gestures} cursor={cursor} className={draft ? ' dragging' : ''}>
        <g ref={under} className="passing" />
        <WiringDrawing seen={seen} faintness={faintness} editing={{
          selection, ghost, nets, lit: litNets,
          holes: litPoints.map((p) => <circle key={key(p)} className="hole-lit" style={draft ? undefined : afterPointer(p, hover?.at)} cx={p.x * U} cy={p.y * U} r={6.4} />),
          current: (on) => sim && <Current doc={seen.doc} sim={sim} wiring on={on} />,
          above: (on) => sim && <><Contacts doc={seen.doc} wiring on={on} /><Glow doc={seen.doc} sim={sim} wiring on={on} /></>,
        }} />
        <g ref={over} className="passing" />
        {/* Pins that belong to the net under the pointer, above the boards that carry them. */}
        {[...litNets].flatMap((n) => nets.pinsOf.get(n) ?? []).filter((l) => seen.doc.wiring.parts[l.component]).map((l, i) => <circle key={`${key(l.pos)}/${i}`} className="leg-lit" style={afterPointer(l.pos, hover?.at)} cx={l.pos.x * U} cy={l.pos.y * U} r={7.5} />)}
        {!draft && <Marks marks={marks} r={13} />}
        {previewPoints && previewPoints.length > 1 && <path className="jumper-preview" d={jumperPathData(previewPoints)} />}
        {mode.type === 'wire' && preview?.target && <circle key={`to ${key(preview.target)}`} className="pin-target caught" cx={preview.target.x * U} cy={preview.target.y * U} r={9} />}
        {(hit?.type === 'leg' || hit?.type === 'hole') && <circle key={`at ${key(hit.pos)}`} className="pin-target" cx={hit.pos.x * U} cy={hit.pos.y * U} r={9} />}
        {selectedWire && !band && endsOf(selectedWire).map((p, i) => <circle key={i} className="handle" cx={p.x * U} cy={p.y * U} r={6} />)}
      </SheetFrame>
      {hint && hintAt && <p className="pin-hint" style={besidePoint(toScreen(view, hintAt), size.width)}>{hint}</p>}
    </>
  )
}

const nearEnd = (w: Jumper | undefined, p: Point): boolean => !!w && closestOnPolyline(p, w.points).distance < 1 && endNear(w, p) >= 0
