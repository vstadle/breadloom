import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { defOf, describePart } from '../catalog/index.ts'
import { connect, moveSelection, settle, wirePath } from '../core/commands.ts'
import { hitTest, inRect, type Hit } from '../core/hit.ts'
import { isTangled } from '../core/untangle.ts'
import { moveTogether } from '../core/slide.ts'
import { key, rectOf, same, snapPoint, U } from '../core/geometry.ts'
import { computeNets, sameNets } from '../core/nets.ts'
import { withGroups } from '../layers/groups.ts'
import { seenOf } from '../layers/seen.ts'
import { useLeavingOne } from '../motion/lists.ts'
import { useMotion } from '../motion/motion.ts'
import { afterPointer, useSheetMotion } from '../motion/sheetMotion.ts'
import type { Id, Point, Rect, SchematicDoc } from '../core/types.ts'
import { normalizeWires } from '../core/wires.ts'
import { commit, commitMove, editInline, NO_ROOM, openQuickAdd, panBy, seenDoc, select, setDraft, setMode, toScreen, useEditor } from '../store/editor.ts'
import { netVolts, partWords, useSimulation } from '../simulation/readings.ts'
import { Contacts, Current, Glow, isContact } from '../simulation/SimulationLayer.tsx'
import { handAt, holdOnSheet, pointer, reachOf, targetAt, toggleContact } from './actions.ts'
import { showCursor, useSheetKeys } from './cursor.ts'
import { KeyCursor } from './KeyCursor.tsx'
import { useSheet } from './useSheet.ts'
import { ComponentView } from './SymbolView.tsx'
import { besidePoint, stayed, useGivingUp, useViewport, usePlacing } from './useViewport.ts'
import { LabelView, pathOf, WireView } from './WireView.tsx'

const DRAG_THRESHOLD = 4 // pixels

/** A drag starts from the circuit `base`, and has last shown `shown`. */
type Gesture =
  | { type: 'pan'; x: number; y: number }
  | { type: 'press'; base: SchematicDoc; x: number; y: number; start: Point; hit: Hit | null; field: 'ref' | 'value' | null; add: boolean; alone: boolean }
  | { type: 'move'; start: Point; base: SchematicDoc; shown: SchematicDoc | null; ids: ReadonlySet<Id>; delta: Point }
  | { type: 'segment'; start: Point; base: SchematicDoc; shown: SchematicDoc | null; ids: ReadonlySet<Id>; wire: Id; segment: number; horizontal: boolean; delta: number }
  | { type: 'select'; start: Point; before: ReadonlySet<Id> }
  | { type: 'wire' }

interface Hover {
  /** The circuit it was found in: in another one, the net may have another number, and the part be gone. */
  readonly doc: SchematicDoc | null
  readonly net: number | null
  readonly pin: Point | null
  readonly component: Id | null
  /** Where the pointer came upon it. */
  readonly at: Point
  readonly cursor: string
}
const NO_HOVER: Hover = { doc: null, net: null, pin: null, component: null, at: { x: 0, y: 0 }, cursor: 'default' }

/** Selected parts connected together bring the wires that run between them. */
function movingSet(doc: SchematicDoc, clicked: Id, selection: ReadonlySet<Id>): ReadonlySet<Id> {
  return selection.has(clicked) ? selection : new Set(doc.components[clicked] || doc.labels[clicked] ? [clicked] : [])
}

export function Canvas() {
  const { active, doc, draft, ghost, selection, view, mode, quickAdd, marks, levels, faintness, size } = useSheet('schematic')
  const shown = draft ?? doc
  const nets = useMemo(() => computeNets(shown), [shown])
  const seen = useMemo(() => seenOf(shown, levels, ghost), [shown, levels, ghost])
  const sim = useSimulation(active)
  const svg = useRef<SVGSVGElement>(null)
  const over = useRef<SVGGElement>(null), under = useRef<SVGGElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const { at, panning, setPanning, spaceHeld } = useViewport(svg, active)
  const [found, setHover] = useState<Hover>(NO_HOVER)
  const hover = found.doc === doc ? found : NO_HOVER
  const [band, setBand] = useState<Rect | null>(null)
  const [preview, setPreview] = useState<{ points: readonly Point[]; target: Point | null } | null>(null)
  // What the pointer had started ends with the view: this sheet comes back as new.
  const [last, setLast] = useState(active)
  if (last !== active) {
    setLast(active)
    setHover(NO_HOVER)
    setBand(null)
    setPreview(null)
  }
  useEffect(() => { if (!active) gesture.current = null }, [active])

  const showGhost = (p: Point) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'place') return
    const added = holdOnSheet(s.doc, s.mode.part, p)
    setDraft(added.doc, added.id)
  }

  const showWire = (p: Point) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'wire') return
    const target = targetAt(p, s.mode.from)
    if (!s.mode.from) {
      setPreview({ points: [], target: target?.pos ?? null })
      return
    }
    const to = target?.pos ?? snapPoint(p)
    setPreview({ points: same(s.mode.from, to) ? [] : wirePath(s.doc, s.mode.from, to, s.mode.via), target: target?.pos ?? null })
  }

  const place = (p: Point, again: boolean) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'place') return
    const added = holdOnSheet(s.doc, s.mode.part, p)
    commit(added.doc, again ? [] : [added.id])
    if (!again) useEditor.setState({ mode: { type: 'idle' } })
  }

  // Rotating with the keyboard while a part follows the pointer must show at once.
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
    const back = released && from && targetAt(p)
    if (back && same(back.pos, from)) return // the hand shook during a click: the wire has started, as after any click
    const target = targetAt(p, from)
    if (!from) {
      setMode({ type: 'wire', from: target?.pos ?? snapPoint(p), via: [] })
      return
    }
    if (target) {
      const wired = connect(s.doc, from, target.pos, via)
      commit(wired, [])
      setMode({ type: 'idle' })
      if (wired === s.doc) useEditor.setState({ notice: NO_ROOM })
    } else if (released) openQuickAdd({ at: p, wire: { from, via } })
    else if (!same(snapPoint(p), via.at(-1) ?? from)) useEditor.setState({ mode: { type: 'wire', from, via: [...via, snapPoint(p)] } })
  }

  const show = (g: Extract<Gesture, { type: 'move' | 'segment' }>, shown: SchematicDoc) => {
    g.shown = shown
    setDraft(shown)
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
      g.ids = s.selection
      if (g.shown) show(g, moveSelection(g.base, g.ids, g.delta))
    } else if (g.shown && !s.draft) setDraft(g.shown)
  }, [active, doc, draft, mode, quickAdd])
  useGivingUp(active, () => {
    const g = gesture.current
    if (g?.type !== 'move' && g?.type !== 'segment' && g?.type !== 'select') return false
    gesture.current = null
    setBand(null)
    setDraft(null)
    if (g.type === 'select') select(g.before)
    return true
  })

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
    const field = (e.target as Element).closest('[data-field]')
    const owner = field?.closest('[data-id]')?.getAttribute('data-id')
    const hit: Hit | null = field && owner ? { type: 'component', id: owner } : hitTest(seenDoc(), p, reachOf(s.view.zoom))
    const add = e.shiftKey || e.ctrlKey || e.metaKey
    gesture.current = {
      type: 'press', base: s.doc, x: e.clientX, y: e.clientY, start: p, hit, add, alone: e.altKey,
      field: field && owner ? (field.getAttribute('data-field') as 'ref' | 'value') : null,
    }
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
      return
    }
    if (g.type === 'move') {
      const delta = snapPoint({ x: p.x - g.start.x, y: p.y - g.start.y }, [...g.ids].some((id) => s.doc.components[id]) ? 2 : 1)
      if (same(delta, g.delta)) return // still in the same grid cell
      g.delta = delta
      show(g, moveSelection(g.base, g.ids, delta))
      return
    }
    if (g.type === 'segment') {
      const delta = Math.round(g.horizontal ? p.y - g.start.y : p.x - g.start.x)
      if (delta === g.delta) return
      g.delta = delta
      const moved = moveTogether(g.base, g.ids, g.wire, g.segment, delta)
      // A segment dragged over a pin or another wire would connect to it: stay where it was.
      if (sameNets(g.base, normalizeWires(moved))) show(g, moved)
      return
    }
    if (g.type === 'select') {
      const r = rectOf([g.start, p])
      setBand(r)
      select([...g.before, ...inRect(seenDoc(), r)])
    }
  }

  /** The button is held and the pointer has moved: decide what is being dragged. */
  const begin = (g: Extract<Gesture, { type: 'press' }>) => {
    const s = useEditor.getState()
    setHover(NO_HOVER)
    if (g.hit?.type === 'pin') {
      gesture.current = { type: 'wire' }
      setMode({ type: 'wire', from: g.hit.pos, via: [] })
    } else if (g.hit?.type === 'wire' && (g.alone || !s.selection.has(g.hit.id) || [...s.selection].every((id) => s.doc.wires[id]))) {
      const w = s.doc.wires[g.hit.id]!
      if (g.alone || !s.selection.has(w.id)) select(taken(g.hit.id, g.alone))
      gesture.current = {
        type: 'segment', start: g.start, base: s.doc, shown: null, ids: useEditor.getState().selection, wire: w.id, segment: g.hit.segment,
        horizontal: w.points[g.hit.segment]!.y === w.points[g.hit.segment + 1]!.y, delta: 0,
      }
    } else if (g.hit) {
      const ids = g.hit.type === 'wire' ? s.selection : movingSet(s.doc, g.hit.id, s.selection)
      if (ids !== s.selection) select(ids)
      gesture.current = { type: 'move', start: g.start, base: s.doc, shown: null, ids, delta: { x: 0, y: 0 } }
    } else gesture.current = { type: 'select', start: g.start, before: g.add ? s.selection : new Set() }
  }

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current
    gesture.current = null
    const s = useEditor.getState()
    if (!g) return
    if (g.type === 'pan') setPanning(spaceHeld.current)
    else if (g.type === 'wire') wireTo(at(e), true)
    else if (g.type === 'move') {
      if (s.draft && isTangled(g.base, s.draft)) commitMove(g.base, s.draft)
      else commit(s.draft ? settle(s.draft, g.ids) : s.doc)
    }
    else if (g.type === 'segment') {
      commit(s.draft ? normalizeWires(s.draft) : s.doc)
      if (g.delta && !s.draft) useEditor.setState({ notice: NO_ROOM }) // one blocked wire holds back the whole bundle
    }
    else if (g.type === 'select') setBand(null)
    else click(g)
  }

  /** What a click takes: a wire comes with its group, unless it is wanted alone. */
  const taken = (id: Id, alone: boolean): Id[] => (alone ? [id] : [...withGroups(seenDoc(), [id])])

  const click = (g: Extract<Gesture, { type: 'press' }>) => {
    const s = useEditor.getState()
    if (!g.hit) {
      if (!g.add) select([])
      return
    }
    if (g.hit.type === 'pin') {
      setMode({ type: 'wire', from: g.hit.pos, via: [] })
      return
    }
    const { id } = g.hit
    if (g.add) {
      const next = new Set(s.selection), out = next.has(id)
      for (const t of taken(id, g.alone)) if (out) next.delete(t); else next.add(t)
      select(next)
      return
    }
    if (s.simulating && !g.field && toggleContact(id)) return
    select(taken(id, g.alone))
    if (g.field) editInline({ type: g.field, id, at: g.start })
  }

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const s = useEditor.getState()
    const p = at(e)
    if (s.mode.type === 'wire') {
      const { from, via } = s.mode
      if (from) openQuickAdd({ at: via.at(-1) ?? p, wire: { from, via: via.slice(0, -1) } })
      return
    }
    if (s.mode.type !== 'idle' || s.inline) return
    const hit = hitTest(seenDoc(), p, reachOf(s.view.zoom))
    if (!hit) openQuickAdd({ at: p })
    else if (hit.type === 'component' && defOf(s.doc, s.doc.components[hit.id]!.kind).value.type !== 'none') editInline({ type: 'value', id: hit.id, at: p })
    else if (hit.type === 'wire') editInline({ type: 'label', at: hit.pos })
    else if (hit.type === 'label') editInline({ type: 'label', at: s.doc.labels[hit.id]!.pos })
  }

  const hoverAt = (p: Point) => {
    const s = useEditor.getState()
    const hit = hitTest(seenDoc(), p, reachOf(s.view.zoom))
    const list = computeNets(s.doc)
    const net = hit?.type === 'pin' ? list.ofPoint.get(key(hit.pos)) ?? null
      : hit?.type === 'wire' ? list.ofWire.get(hit.id) ?? null
      : hit?.type === 'label' ? list.ofPoint.get(key(s.doc.labels[hit.id]!.pos)) ?? null : null
    let cursor = 'default'
    if (hit?.type === 'pin') cursor = 'crosshair'
    else if (hit?.type === 'wire') {
      const w = s.doc.wires[hit.id]!
      cursor = w.points[hit.segment]!.y === w.points[hit.segment + 1]!.y ? 'ns-resize' : 'ew-resize'
    } else if (hit) cursor = s.simulating && isContact(s.doc, hit.id) ? 'pointer' : 'move'
    const next: Hover = { doc: s.doc, net, pin: hit?.type === 'pin' ? hit.pos : null, component: hit?.type === 'component' ? hit.id : null, at: p, cursor }
    setHover((h) => (h.doc === next.doc && h.net === next.net && h.component === next.component && h.cursor === next.cursor && (h.pin === next.pin || (h.pin && next.pin && same(h.pin, next.pin))) ? h : next))
  }

  // The circuit has changed under a pointer that rests: what is there now?
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- no pointer move tells it
    if (active && found.doc && found.doc !== doc && mode.type === 'idle' && !gesture.current && pointer.world) hoverAt(pointer.world)
  }, [active, doc, found.doc, mode.type])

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
        const hit = hitTest(seenDoc(), p, reachOf(s.view.zoom))
        if (hit) click({ type: 'press', base: s.doc, x: 0, y: 0, start: p, hit, field: null, add, alone: false })
        else openQuickAdd({ at: p })
      }
    },
  }, active)

  // The wire waits, visible, while its other end is being chosen in the search box.
  const pending = useMemo(() => (quickAdd?.wire ? wirePath(doc, quickAdd.wire.from, snapPoint(quickAdd.at), quickAdd.wire.via) : null), [doc, quickAdd])

  useSheetMotion('schematic', seen, shown, over, under, active)
  const lively = useMotion()
  const frame = useLeavingOne(band)

  // During a gesture the document changes under the pointer: don't light up a net from the previous one.
  const lit = draft ? null : hover.net
  const litNet = lit === null ? undefined : nets.nets[lit]
  const cursor = panning ? 'grab' : mode.type === 'wire' ? 'crosshair' : mode.type === 'place' ? 'none' : hover.cursor
  const step = 2 * U * view.zoom
  const reading = !sim || sim.problem || draft || mode.type !== 'idle' ? ''
    : hover.component && doc.components[hover.component] ? [describePart(doc, hover.component), partWords(sim, doc, hover.component)].filter(Boolean).join(' · ')
    : litNet ? [litNet.named && litNet.name, netVolts(sim, lit)].filter(Boolean).join(' · ') : ''

  /** One pass over the sheet: what the layers make faint, or the rest. What is selected is never faint. */
  const drawn = (faint: boolean) => {
    const on = (id: Id) => (seen.faint.has(id) && !selection.has(id)) === faint
    const at = (p: Point) => (seen.rankAt(p) === 1) === faint
    return (
      <>
        {Object.values(seen.doc.wires).filter((w) => on(w.id)).map((w) => (
          <WireView key={w.id} wire={w} selected={selection.has(w.id)} lit={litNet !== undefined && nets.ofWire.get(w.id) === lit} />
        ))}
        {sim && <Current doc={seen.doc} sim={sim} on={on} />}
        {computeNets(seen.doc).junctions.filter(at).map((p) => (
          <circle key={key(p)} className={`junction${lit !== null && nets.ofPoint.get(key(p)) === lit ? ' lit' : ''}`} cx={p.x * U} cy={p.y * U} r={3.4} />
        ))}
        {Object.values(seen.doc.components).filter((c) => on(c.id)).map((c) => (
          <ComponentView key={c.id === ghost ? 'ghost' : c.id} modules={shown.customModules} component={c} def={defOf(shown, c.kind)} selected={selection.has(c.id)} ghost={c.id === ghost} />
        ))}
        {Object.values(seen.doc.labels).filter((l) => on(l.id)).map((l) => (
          <LabelView key={l.id} label={l} selected={selection.has(l.id)} lit={litNet?.names.includes(l.name) ?? false} />
        ))}
        {/* From the whole circuit: a wire isn't loose because its neighbour is hidden. */}
        {nets.openWireEnds.filter((p) => seen.rankAt(p) > 0 && at(p)).map((p) => <rect key={key(p)} className="open-end" x={p.x * U - 3} y={p.y * U - 3} width={6} height={6} />)}
        {Object.entries(seen.doc.noConnects).filter(([id]) => on(id)).map(([id, p]) => (
          <path key={id} data-id={id} className={`no-connect${selection.has(id) ? ' selected' : ''}`} d={`M${p.x * U - 5} ${p.y * U - 5}l10 10m0 -10l-10 10`} />
        ))}
        {sim && <><Contacts doc={seen.doc} on={on} /><Glow doc={seen.doc} sim={sim} on={on} /></>}
      </>
    )
  }

  return (
    <>
      <svg ref={svg} className={active ? 'canvas' : 'waiting'} style={{ cursor }} tabIndex={active ? 0 : -1} aria-hidden={!active || undefined} role="application" aria-label="Feuille du schéma"
        onKeyUp={(e) => { if (e.key === 'Tab') showCursor() }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onDoubleClick={onDoubleClick}
        onPointerCancel={() => { gesture.current = null; setBand(null); setDraft(null); setPanning(false) }}
        onPointerLeave={() => { if (!gesture.current) setHover(NO_HOVER) }}
        onContextMenu={(e) => e.preventDefault()}>
        <defs>
          <pattern id="dots" width={step} height={step} x={view.x - step / 2} y={view.y - step / 2} patternUnits="userSpaceOnUse">
            <circle className="dot" cx={step / 2} cy={step / 2} r={Math.min(1.1, 0.5 + view.zoom * 0.5)} />
          </pattern>
        </defs>
        {view.zoom > 0.45 && <rect width="100%" height="100%" fill="url(#dots)" />}
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          <g ref={under} className="passing" />
          {seen.faint.size > 0 && <g className="faint" opacity={faintness}>{drawn(true)}</g>}
          {drawn(false)}
          <g ref={over} className="passing" />
          {/* Pins of the net under the pointer, to see at a glance what is connected. */}
          {litNet?.pins.filter((p) => seen.doc.components[p.component]).map((p) => <circle key={`${p.component}/${p.pin.id}`} className="pin-lit" style={afterPointer(p.pos, hover.at)} cx={p.pos.x * U} cy={p.pos.y * U} r={4.5} />)}
          {!draft && marks.map((p, i) => <circle key={i} className="mark" cx={p.x * U} cy={p.y * U} r={11} />)}
          {!draft && lively && marks.flatMap((p) => [0, 1].map((n) => <circle key={`${key(p)}/${n}`} className={`mark-ring r${n}`} cx={p.x * U} cy={p.y * U} r={11} />))}
          {(hover.pin && !draft) && <circle key={`at ${key(hover.pin)}`} className="pin-target" cx={hover.pin.x * U} cy={hover.pin.y * U} r={7} />}
          {pending && pending.length > 1 && <path className="wire preview" d={pathOf(pending)} />}
          {mode.type === 'wire' && preview && preview.points.length > 1 && <path className="wire preview" d={pathOf(preview.points)} />}
          {mode.type === 'wire' && preview?.target && <circle key={`to ${key(preview.target)}`} className="pin-target caught" cx={preview.target.x * U} cy={preview.target.y * U} r={7} />}
          {active && <KeyCursor />}
          {frame && <rect className={`band${frame.leaving ? ' leaving' : ''}`} x={frame.item.x1 * U} y={frame.item.y1 * U} width={(frame.item.x2 - frame.item.x1) * U} height={(frame.item.y2 - frame.item.y1) * U} rx={3 / view.zoom} />}
        </g>
      </svg>
      {reading && <p className="pin-hint" style={besidePoint(toScreen(view, hover.at), size.width)}>{reading}</p>}
    </>
  )
}
