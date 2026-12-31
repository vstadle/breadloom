import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { defOf } from '../catalog/index.ts'
import { closestOnPolyline, key, rectOf, same, snapPoint, U } from '../core/geometry.ts'
import type { Id, Jumper, Point, Rect, SchematicDoc } from '../core/types.ts'
import { withGroups } from '../layers/groups.ts'
import { seenOf } from '../layers/seen.ts'
import { useLeavingOne } from '../motion/lists.ts'
import { useMotion } from '../motion/motion.ts'
import { afterPointer, useSheetMotion } from '../motion/sheetMotion.ts'
import { commit, commitWiring, editInline, openQuickAdd, panBy, seenDoc, select, setDraft, setMode, toScreen, useEditor } from '../store/editor.ts'
import { partWords, pinVolts, useSimulation } from '../simulation/readings.ts'
import type { Simulation } from '../simulation/simulate.ts'
import { Contacts, Current, Glow, isContact } from '../simulation/SimulationLayer.tsx'
import { isStrip, stripHoles } from '../wiring/boards.ts'
import { bendTogether } from '../wiring/edit.ts'
import { connectPoints, jumperBetween, replug } from '../wiring/connect.ts'
import { hitWiring, inWiringRect, type WiringHit } from '../wiring/hit.ts'
import { contactsOf, drawingOrder, wiringNets } from '../wiring/nets.ts'
import { nameOf } from '../wiring/words.ts'
import { BoardView, jumperPathData, JumperView, PartView, PlugView } from '../wiring/views.tsx'
import { endsOf } from '../core/wires.ts'
import { handAt, holdInWiring, pointer, reachOf, targetAt, toggleContact } from './actions.ts'
import { showCursor, useSheetKeys } from './cursor.ts'
import { KeyCursor } from './KeyCursor.tsx'
import { useSheet } from './useSheet.ts'
import { besidePoint, stayed, useGivingUp, usePlacing, useViewport } from './useViewport.ts'
import { currentSeries, dragged, drop, type Series } from './moves.ts'

const DRAG_THRESHOLD = 4 // pixels
/** Beyond this time for one step, in milliseconds, wires are only stretched while the pointer moves. */
const SLOW = 25
const PAUSE = 120

/** A drag starts from the circuit `base`, and has last shown `shown`. */
type Gesture =
  | { type: 'pan'; x: number; y: number }
  | { type: 'press'; base: SchematicDoc; x: number; y: number; start: Point; hit: WiringHit | null; add: boolean; alone: boolean }
  | { type: 'move'; start: Point; base: SchematicDoc; shown: SchematicDoc | null; from: Series; delta: Point; slow: boolean; pause?: number }
  | { type: 'bend'; start: Point; base: SchematicDoc; shown: SchematicDoc | null; ids: ReadonlySet<Id>; wire: Id; segment: number; horizontal: boolean; delta: number }
  | { type: 'replug'; wire: Id; end: 0 | 1; base: SchematicDoc; shown: SchematicDoc | null }
  | { type: 'select'; start: Point; before: ReadonlySet<Id> }
  | { type: 'wire' }

interface Hover {
  /** The circuit it was found in: it may be gone from another one. */
  readonly doc: SchematicDoc
  readonly hit: WiringHit | null
  readonly at: Point
}

/** Its voltage or its current. */
function readingOf(sim: Simulation, doc: SchematicDoc, hit: WiringHit): string {
  if (sim.problem || hit.type === 'board') return ''
  if (hit.type === 'part') return partWords(sim, doc, hit.id)
  const nets = wiringNets(doc)
  const leg = hit.type === 'leg' ? hit : hit.type === 'wire' ? nets.pinsOf.get(nets.ofWire.get(hit.id)!)?.[0] : contactsOf(doc).legsAtNode.get(hit.strip)?.[0]
  return leg ? pinVolts(sim, doc, leg.component, leg.pin) : ''
}

export function WiringCanvas() {
  const { active, doc, draft, ghost, selection, view, mode, quickAdd, marks, levels, faintness, size } = useSheet('wiring')
  const shown = draft ?? doc
  const seen = useMemo(() => seenOf(shown, levels, ghost), [shown, levels, ghost])
  const svg = useRef<SVGSVGElement>(null)
  const over = useRef<SVGGElement>(null), under = useRef<SVGGElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const { at, panning, setPanning, spaceHeld } = useViewport(svg, active)
  const [found, setHover] = useState<Hover | null>(null)
  const hover = found?.doc === doc ? found : null
  const [band, setBand] = useState<Rect | null>(null)
  const [preview, setPreview] = useState<{ points: readonly Point[]; target: Point | null; at: Point } | null>(null)
  // What the pointer had started ends with the view: this sheet comes back as new.
  const [last, setLast] = useState(active)
  if (last !== active) {
    setLast(active)
    setHover(null)
    setBand(null)
    setPreview(null)
  }
  useEffect(() => { if (!active) gesture.current = null }, [active])
  const nets = useMemo(() => wiringNets(shown), [shown])
  const sim = useSimulation(active)

  const showGhost = (p: Point) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'place') return
    const added = holdInWiring(s.doc, s.mode.part, p)
    setDraft(added.doc, added.id)
  }
  const showWire = (p: Point) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'wire') return
    const target = targetAt(p, s.mode.from)?.pos ?? null
    const to = target ?? snapPoint(p)
    const points = !s.mode.from || same(s.mode.from, to) ? [] : jumperBetween(s.doc, s.mode.from, to, s.mode.via)
    setPreview({ points, target, at: p })
  }
  const place = (p: Point, again: boolean) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'place') return
    const added = holdInWiring(s.doc, s.mode.part, p)
    if (!commitWiring(added.doc, again ? [] : [added.id])) showGhost(p)
    else if (!again) useEditor.setState({ mode: { type: 'idle' } })
  }
  useEffect(() => {
    // Chosen in the palette: it waits beside it, where the pointer left the sheet, until the pointer comes for it.
    if (mode.type === 'place') showGhost(handAt())
    // oxlint-disable-next-line react/set-state-in-effect -- W starts a wire without any pointer move: show its first point
    if (mode.type === 'wire' && pointer.world) showWire(pointer.world)
  }, [mode])
  usePlacing(svg, mode.type === 'place', {
    move: (e) => {
      pointer.world = at(e)
      showGhost(pointer.world)
    },
    drop: (e) => place(at(e), e.shiftKey),
  })

  /** Click or release while drawing a wire. */
  const wireTo = (p: Point, released: boolean) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'wire') return
    const { from, via } = s.mode
    const target = targetAt(p)
    if (!from) {
      if (target) setMode({ type: 'wire', from: target.pos, via: [] })
      return
    }
    if (target && same(target.pos, from)) {
      if (!released) setMode({ type: 'idle' }) // otherwise the hand shook during a click: the wire has started, as after any click
    }
    else if (target) {
      const wired = connectPoints(s.doc, from, target.pos, via)
      commit(wired, [])
      setMode({ type: 'idle' })
      if (wired === s.doc) useEditor.setState({ notice: 'Ces deux trous sont déjà reliés sous la breadboard.' })
    } else if (released) openQuickAdd({ at: snapPoint(p, 2), wire: { from, via } })
    else if (!same(snapPoint(p), via.at(-1) ?? from)) useEditor.setState({ mode: { type: 'wire', from, via: [...via, snapPoint(p)] } })
  }

  const show = (g: Extract<Gesture, { type: 'move' | 'bend' | 'replug' }>, shown: SchematicDoc) => {
    g.shown = shown
    setDraft(shown)
  }

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = at(e)
    pointer.world = p
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur() // first: a field that is left applies what it holds
    const s = useEditor.getState()
    if (s.quickAdd || s.inline) useEditor.setState({ quickAdd: null, inline: null })
    if (e.button === 1 || e.button === 2 || spaceHeld.current) {
      gesture.current = { type: 'pan', x: e.clientX, y: e.clientY }
      svg.current!.setPointerCapture(e.pointerId)
      setPanning(true)
      return
    }
    if (e.button !== 0 || s.mode.type === 'place') return
    if (s.mode.type === 'wire') {
      wireTo(p, false)
      return
    }
    svg.current!.setPointerCapture(e.pointerId)
    // The ends of the selected wire can be unplugged; anywhere else, a hole or a leg starts a new wire.
    const only = s.selection.size === 1 ? s.doc.wiring.wires[[...s.selection][0]!] : undefined
    const end = only ? endsOf(only).findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.95) : -1
    if (only && end >= 0) {
      gesture.current = { type: 'replug', wire: only.id, end: end as 0 | 1, base: s.doc, shown: null }
      return
    }
    gesture.current = { type: 'press', base: s.doc, x: e.clientX, y: e.clientY, start: p, hit: hitWiring(seenDoc(), p, reachOf(s.view.zoom)), add: e.shiftKey || e.ctrlKey || e.metaKey, alone: e.altKey }
  }

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (stayed(e)) return
    const p = at(e)
    pointer.world = p
    const g = gesture.current
    const s = useEditor.getState()
    if (g?.type === 'pan') {
      panBy(e.clientX - g.x, e.clientY - g.y)
      g.x = e.clientX
      g.y = e.clientY
      return
    }
    if (s.mode.type === 'wire') {
      showWire(p)
      return
    }
    if (!g) {
      if (s.mode.type === 'idle') hoverAt(p)
      return
    }
    if (g.type === 'press') {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < DRAG_THRESHOLD) return
      begin(g)
      onPointerMove(e)
    } else if (g.type === 'move') {
      const delta = snapPoint({ x: p.x - g.start.x, y: p.y - g.start.y }, 2)
      if (same(delta, g.delta)) return // still in the same holes
      moveTo(g, delta)
    } else if (g.type === 'bend') {
      const delta = Math.round(g.horizontal ? p.y - g.start.y : p.x - g.start.x)
      if (delta === g.delta) return
      g.delta = delta
      show(g, bendTogether(g.base, g.ids, g.wire, g.segment, delta))
    } else if (g.type === 'replug') {
      const target = targetAt(p)
      show(g, target ? replug(g.base, g.wire, g.end, target.pos) : g.base)
    } else if (g.type === 'select') {
      const r = rectOf([g.start, p])
      setBand(r)
      select([...g.before, ...inWiringRect(seenDoc(), r)])
    }
  }

  /** Shows the parts at their new place. With many wires, their real path waits until the pointer pauses. */
  const moveTo = (g: Extract<Gesture, { type: 'move' }>, delta: Point) => {
    g.delta = delta
    clearTimeout(g.pause)
    if (g.slow) {
      show(g, dragged(g.from, delta, true))
      g.pause = window.setTimeout(() => { if (gesture.current === g && useEditor.getState().draft) show(g, dragged(g.from, delta)) }, PAUSE)
      return
    }
    const start = performance.now()
    show(g, dragged(g.from, delta))
    g.slow = performance.now() - start > SLOW
  }

  // A key has acted during a drag, or had nothing to do: both take away what was shown. The drag goes on from the circuit as it
  // is now, so that R turns the part in hand. It ends when what was held is gone, or when something else has started.
  useLayoutEffect(() => {
    const g = gesture.current, s = useEditor.getState()
    if (!active || !g || !('base' in g)) return
    const changed = s.doc !== g.base
    if (s.mode.type !== 'idle' || s.quickAdd || (changed && (g.type !== 'move' || !s.selection.size))) {
      gesture.current = null
      if (s.draft) setDraft(null)
    } else if (g.type === 'press') return
    else if (changed && g.type === 'move') {
      g.base = s.doc
      g.from = currentSeries()
      if (g.shown) moveTo(g, g.delta)
    } else if (g.shown && !s.draft) setDraft(g.shown)
  }, [active, doc, draft, mode, quickAdd])
  useGivingUp(active, () => {
    const g = gesture.current
    if (!g || g.type === 'pan' || g.type === 'press' || g.type === 'wire') return false
    gesture.current = null
    setBand(null)
    setDraft(null)
    if (g.type === 'select') select(g.before)
    return true
  })

  /** The button is held and the pointer has moved: decide what is being dragged. */
  const begin = (g: Extract<Gesture, { type: 'press' }>) => {
    const s = useEditor.getState()
    const { hit } = g
    setHover(null)
    if (hit?.type === 'leg' || hit?.type === 'hole') {
      gesture.current = { type: 'wire' }
      setMode({ type: 'wire', from: hit.pos, via: [] })
    } else if (hit?.type === 'wire') {
      const w = s.doc.wiring.wires[hit.id]!
      if (g.alone || !s.selection.has(hit.id)) select(taken(g))
      gesture.current = { type: 'bend', start: g.start, base: s.doc, shown: null, ids: useEditor.getState().selection, wire: hit.id, segment: hit.segment, horizontal: w.points[hit.segment]!.y === w.points[hit.segment + 1]!.y, delta: 0 }
    } else if (hit) {
      if (!s.selection.has(hit.id)) select([hit.id])
      gesture.current = { type: 'move', start: g.start, base: s.doc, shown: null, from: currentSeries(), delta: { x: 0, y: 0 }, slow: false }
    } else gesture.current = { type: 'select', start: g.start, before: g.add ? s.selection : new Set() }
  }

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current
    gesture.current = null
    const s = useEditor.getState()
    if (!g) return
    if (g.type === 'pan') setPanning(spaceHeld.current)
    else if (g.type === 'wire') wireTo(at(e), true)
    else if (g.type === 'move') { if (s.draft) drop(g.from, g.delta) }
    else if (g.type === 'bend' || g.type === 'replug') commit(s.draft ?? s.doc) // no part has moved: the breadboard joins nothing new
    else if (g.type === 'select') setBand(null)
    else click(g)
  }

  /** What a click takes: a part, a wire with its group, or the wire alone. */
  const taken = ({ hit, alone }: Pick<Extract<Gesture, { type: 'press' }>, 'hit' | 'alone'>): Id[] =>
    hit && 'id' in hit ? alone ? [hit.id] : [...withGroups(seenDoc(), [hit.id])] : []

  const click = (g: Extract<Gesture, { type: 'press' }>) => {
    const { hit, add } = g
    const s = useEditor.getState()
    if (!hit) {
      if (!add) select([])
    } else if (hit.type === 'leg' || hit.type === 'hole') setMode({ type: 'wire', from: hit.pos, via: [] })
    else if (add) {
      const next = new Set(s.selection), out = next.has(hit.id)
      for (const id of taken(g)) if (out) next.delete(id); else next.add(id)
      select(next)
    } else if (!(s.simulating && toggleContact(hit.id))) select(taken(g))
  }

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const s = useEditor.getState()
    const p = at(e)
    if (s.mode.type === 'place' || s.inline) return
    if (s.mode.type === 'wire') setMode({ type: 'idle' })
    const hit = hitWiring(seenDoc(), p, reachOf(s.view.zoom))
    if (hit?.type === 'part' && defOf(s.doc, s.doc.components[hit.id]!.kind).value.type !== 'none') editInline({ type: 'value', id: hit.id, at: p })
    else if (hit?.type === 'wire') select([hit.id]) // out of its group
    else if (!hit || hit.type === 'hole' || hit.type === 'board') openQuickAdd({ at: hit?.type === 'hole' ? hit.pos : snapPoint(p, 2) })
  }

  const hoverAt = (p: Point) => {
    const s = useEditor.getState()
    const hit = hitWiring(seenDoc(), p, reachOf(s.view.zoom))
    setHover((h) => (h?.doc === s.doc && JSON.stringify(h.hit) === JSON.stringify(hit) ? h : { doc: s.doc, hit, at: p }))
  }

  // The circuit has changed under a pointer that rests: what is there now?
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- no pointer move tells it
    if (active && found && found.doc !== doc && mode.type === 'idle' && !gesture.current && pointer.world) hoverAt(pointer.world)
  }, [active, doc, found, mode.type])

  useSheetKeys({
    point: (p) => {
      const { mode: m } = useEditor.getState()
      if (m.type === 'place') showGhost(p)
      else if (m.type === 'wire') showWire(p)
      else hoverAt(p)
    },
    press: (p, add) => {
      const s = useEditor.getState()
      if (s.mode.type === 'place') place(p, add)
      else if (s.mode.type === 'wire') {
        const { from, via } = s.mode
        if (from && via.length && same(via.at(-1)!, p)) openQuickAdd({ at: p, wire: { from, via: via.slice(0, -1) } })
        else wireTo(p, false)
      } else {
        const under = hitWiring(seenDoc(), p, reachOf(s.view.zoom))
        if (under) click({ type: 'press', base: s.doc, x: 0, y: 0, start: p, hit: under, add, alone: false })
        else openQuickAdd({ at: p })
      }
    },
  }, active)

  useSheetMotion('wiring', seen, shown, over, under, active)
  const lively = useMotion()
  const frame = useLeavingOne(band)

  // During a gesture the document changes under the pointer: don't light up a net from the previous one.
  const hit = draft || mode.type !== 'idle' ? null : hover?.hit ?? null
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

  const order = useMemo(() => drawingOrder(seen.doc, ghost), [seen, ghost])
  const part = (id: Id) => (
    <PartView key={id === ghost ? 'ghost' : id} component={shown.components[id]!} at={shown.wiring.parts[id]!} modules={shown.customModules} selected={selection.has(id)} ghost={id === ghost} />
  )

  const pending = useMemo(() => (quickAdd?.wire ? jumperBetween(doc, quickAdd.wire.from, quickAdd.at, quickAdd.wire.via) : null), [doc, quickAdd])
  const previewPoints = pending ?? (mode.type === 'wire' ? preview?.points : undefined)
  const selectedWire = selection.size === 1 ? shown.wiring.wires[[...selection][0]!] : undefined

  const hintAt = mode.type === 'wire' && preview?.target ? preview.target : hit && hover ? hover.at : null
  const hintHit = mode.type === 'wire' && preview?.target ? hitWiring(seenOf(doc, levels).doc, preview.target, 0.5) : hit
  const hint = hintAt && hintHit ? [nameOf(doc, hintHit), sim && readingOf(sim, doc, hintHit)].filter(Boolean).join(' · ') : ''
  const hintPos = hintAt ? toScreen(view, hintAt) : null

  const cursor = panning ? 'grab' : mode.type === 'wire' ? 'crosshair' : mode.type === 'place' ? 'none'
    : !hit ? 'default' : hit.type === 'leg' || hit.type === 'hole' ? 'crosshair'
    : hit.type === 'wire' ? (selectedWire?.id === hit.id && nearEnd(doc.wiring.wires[hit.id], hover!.at) ? 'grab' : 'pointer')
    : sim && isContact(doc, hit.id) ? 'pointer' : 'move'
  const step = 2 * U * view.zoom

  /** One pass over the sheet: what the layers make faint, or the rest. What is selected is never faint. */
  const inPass = (faint: boolean) => (id: Id) => (seen.faint.has(id) && !selection.has(id)) === faint
  const boards = (faint: boolean) => Object.values(seen.doc.wiring.boards).filter((b) => inPass(faint)(b.id))
    .map((b) => <BoardView key={b.id === ghost ? 'ghost' : b.id} board={b} selected={selection.has(b.id)} ghost={b.id === ghost} />)
  const drawn = (faint: boolean) => {
    const on = inPass(faint)
    return (
      <>
        {order.back.filter(on).map(part)}
        {Object.values(seen.doc.wiring.wires).filter((w) => on(w.id)).map((w) => <JumperView key={w.id} wire={w} selected={selection.has(w.id)} lit={litNets.has(nets.ofWire.get(w.id)!)} />)}
        {sim && <Current doc={seen.doc} sim={sim} wiring on={on} />}
        {order.front.filter(on).map(part)}
        {order.plugs.filter(({ wire }) => on(wire.id)).map(({ wire, at }, i) => <PlugView key={`${wire.id}/${i}`} wire={wire} at={at} />)}
        {sim && <><Contacts doc={seen.doc} wiring on={on} /><Glow doc={seen.doc} sim={sim} wiring on={on} /></>}
      </>
    )
  }

  return (
    <>
      <svg ref={svg} className={`${active ? 'canvas' : 'waiting'} wiring${draft ? ' dragging' : ''}`} style={{ cursor }} tabIndex={active ? 0 : -1} aria-hidden={!active || undefined} role="application" aria-label="Feuille de câblage"
        onKeyUp={(e) => { if (e.key === 'Tab') showCursor() }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onDoubleClick={onDoubleClick}
        onPointerCancel={() => { gesture.current = null; setBand(null); setDraft(null); setPanning(false) }}
        onPointerLeave={() => { if (!gesture.current) setHover(null) }}
        onContextMenu={(e) => e.preventDefault()}>
        <defs>
          <pattern id="wiring-dots" width={step} height={step} x={view.x - step / 2} y={view.y - step / 2} patternUnits="userSpaceOnUse">
            <circle className="dot" cx={step / 2} cy={step / 2} r={Math.min(1.1, 0.5 + view.zoom * 0.5)} />
          </pattern>
        </defs>
        {view.zoom > 0.45 && <rect width="100%" height="100%" fill="url(#wiring-dots)" />}
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          <g ref={under} className="passing" />
          {seen.faint.size > 0 && <g className="faint" opacity={faintness}>{boards(true)}</g>}
          {boards(false)}
          {litPoints.map((p) => <circle key={key(p)} className="hole-lit" style={draft ? undefined : afterPointer(p, hover?.at)} cx={p.x * U} cy={p.y * U} r={6.4} />)}
          {seen.faint.size > 0 && <g className="faint" opacity={faintness}>{drawn(true)}</g>}
          {drawn(false)}
          <g ref={over} className="passing" />
          {/* Pins that belong to the net under the pointer, above the boards that carry them. */}
          {[...litNets].flatMap((n) => nets.pinsOf.get(n) ?? []).filter((l) => seen.doc.wiring.parts[l.component]).map((l, i) => <circle key={`${key(l.pos)}/${i}`} className="leg-lit" style={afterPointer(l.pos, hover?.at)} cx={l.pos.x * U} cy={l.pos.y * U} r={7.5} />)}
          {!draft && marks.map((p, i) => <circle key={i} className="mark" cx={p.x * U} cy={p.y * U} r={13} />)}
          {!draft && lively && marks.flatMap((p) => [0, 1].map((n) => <circle key={`${key(p)}/${n}`} className={`mark-ring r${n}`} cx={p.x * U} cy={p.y * U} r={13} />))}
          {previewPoints && previewPoints.length > 1 && <path className="jumper-preview" d={jumperPathData(previewPoints)} />}
          {mode.type === 'wire' && preview?.target && <circle key={`to ${key(preview.target)}`} className="pin-target caught" cx={preview.target.x * U} cy={preview.target.y * U} r={9} />}
          {(hit?.type === 'leg' || hit?.type === 'hole') && <circle key={`at ${key(hit.pos)}`} className="pin-target" cx={hit.pos.x * U} cy={hit.pos.y * U} r={9} />}
          {selectedWire && !band && endsOf(selectedWire).map((p, i) => <circle key={i} className="handle" cx={p.x * U} cy={p.y * U} r={6} />)}
          {active && <KeyCursor />}
          {frame && <rect className={`band${frame.leaving ? ' leaving' : ''}`} x={frame.item.x1 * U} y={frame.item.y1 * U} width={(frame.item.x2 - frame.item.x1) * U} height={(frame.item.y2 - frame.item.y1) * U} rx={3 / view.zoom} />}
        </g>
      </svg>
      {hint && hintPos && <p className="pin-hint" style={besidePoint(hintPos, size.width)}>{hint}</p>}
    </>
  )
}

const nearEnd = (w: Jumper | undefined, p: Point): boolean =>
  !!w && closestOnPolyline(p, w.points).distance < 1 && endsOf(w).some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.95)
