import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { defOf, describePart } from '../catalog/index.ts'
import { closestOnPolyline, key, rectOf, same, snapPoint } from '../core/geometry.ts'
import type { Breadboard, Component, Id, Jumper, Point, Rect, SchematicDoc, WiringPart } from '../core/types.ts'
import { placeInWiring, pointer, reachOf, targetAt } from '../editor/actions.ts'
import { usePlacing, useViewport } from '../editor/useViewport.ts'
import { commit, commitWiring, editInline, openQuickAdd, panBy, select, setDraft, setMode, toScreen, U, useEditor } from '../store/editor.ts'
import { BoardArt, PartArt } from './art.tsx'
import { boardRect, BOARDS, stripHoles } from './boards.ts'
import { WIRE_COLORS } from './colors.ts'
import { bendJumper, connectPoints, hitWiring, inWiringRect, jumperBetween, moveInWiring, replug, type WiringHit } from './edit.ts'
import { partRect } from './footprints.ts'
import { contactsOf, isFront, isPlugged, wiringNets } from './nets.ts'

const DRAG_THRESHOLD = 4 // pixels

type Gesture =
  | { type: 'pan'; x: number; y: number }
  | { type: 'press'; x: number; y: number; start: Point; hit: WiringHit | null; add: boolean }
  | { type: 'move'; start: Point; base: SchematicDoc; ids: ReadonlySet<Id>; delta: Point }
  | { type: 'bend'; start: Point; base: SchematicDoc; wire: Id; segment: number; horizontal: boolean; delta: number }
  | { type: 'replug'; wire: Id; end: 0 | 1; base: SchematicDoc }
  | { type: 'select'; start: Point; before: ReadonlySet<Id> }
  | { type: 'wire' }

interface Hover {
  readonly hit: WiringHit | null
  readonly at: Point
}

/** Right angles softened by a small radius, as wires bend. */
export function jumperPathData(points: readonly Point[], radius = 7): string {
  let d = `M${points[0]!.x * U} ${points[0]!.y * U}`
  for (let i = 1; i < points.length - 1; i++) {
    const [a, p, b] = [points[i - 1]!, points[i]!, points[i + 1]!]
    const cut = (q: Point): [number, number] => {
      const length = (Math.abs(q.x - p.x) + Math.abs(q.y - p.y)) * U
      const r = Math.min(radius, length / 2) / length
      return [(p.x + (q.x - p.x) * r) * U, (p.y + (q.y - p.y) * r) * U]
    }
    d += `L${cut(a).join(' ')}Q${p.x * U} ${p.y * U} ${cut(b).join(' ')}`
  }
  const last = points.at(-1)!
  return `${d}L${last.x * U} ${last.y * U}`
}

const JumperView = memo(function JumperView({ wire, lit, selected }: { wire: Jumper; lit: boolean; selected: boolean }) {
  const c = WIRE_COLORS[wire.color] ?? WIRE_COLORS.green!
  const d = jumperPathData(wire.points)
  return (
    <g className="jumper" data-id={wire.id}>
      {(selected || lit) && <path className={selected ? 'halo selected' : 'halo'} d={d} />}
      <path d={d} fill="none" stroke={c.edge} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" />
      <path d={d} fill="none" stroke={c.core} strokeWidth={4.6} strokeLinecap="round" strokeLinejoin="round" />
      {[wire.points[0]!, wire.points.at(-1)!].map((p, i) => <circle key={i} cx={p.x * U} cy={p.y * U} r={3.1} fill={c.edge} />)}
    </g>
  )
})

const Outline = ({ rect, className }: { rect: Rect; className: string }) =>
  <rect className={className} x={rect.x1 * U - 5} y={rect.y1 * U - 5} width={(rect.x2 - rect.x1) * U + 10} height={(rect.y2 - rect.y1) * U + 10} rx={6} />

const PartView = memo(function PartView({ component: c, at, modules, selected, ghost }: { component: Component; at: WiringPart; modules: SchematicDoc['customModules']; selected: boolean; ghost: boolean }) {
  const doc = { customModules: modules }
  return (
    <g className={`part${ghost ? ' ghost' : ''}`} data-id={c.id} data-ref={c.ref}>
      <g transform={`translate(${at.pos.x * U} ${at.pos.y * U}) rotate(${at.rot})`}><PartArt doc={doc} kind={c.kind} value={c.value} /></g>
      {selected && <Outline className="outline" rect={partRect(doc, c.kind, at)} />}
    </g>
  )
})

const BoardView = memo(function BoardView({ board: b, selected, ghost }: { board: Breadboard; selected: boolean; ghost: boolean }) {
  return (
    <g className={`board${ghost ? ' ghost' : ''}`} data-id={b.id}>
      <g transform={`translate(${b.pos.x * U} ${b.pos.y * U}) rotate(${b.rot})`}><BoardArt kind={b.kind} /></g>
      {selected && <Outline className="outline" rect={boardRect(b)} />}
    </g>
  )
})

/** What is under the pointer, in words. */
function nameOf(doc: SchematicDoc, hit: WiringHit): string {
  if (hit.type === 'leg') {
    const c = doc.components[hit.component]!
    const pin = defOf(doc, c.kind).pins.find((p) => p.id === hit.pin)!
    const number = pin.number && pin.number !== pin.name ? `, broche ${pin.number}` : ''
    return `${c.ref} · ${pin.name}${number}`
  }
  if (hit.type === 'part') return describePart(doc, hit.id)
  if (hit.type === 'board') return BOARDS[doc.wiring.boards[hit.id]!.kind].name
  if (hit.type === 'wire') {
    const nets = wiringNets(doc)
    const legs = nets.pinsOf.get(nets.ofWire.get(hit.id)!) ?? []
    return [...new Set(legs.map((l) => doc.components[l.component]!.ref))].join(' – ')
  }
  const legs = contactsOf(doc).legsAtNode.get(hit.strip) ?? []
  return legs.map((l) => {
    const c = doc.components[l.component]!
    return `${c.ref} ${defOf(doc, c.kind).pins.find((p) => p.id === l.pin)?.name ?? l.pin}`
  }).join(' – ')
}

export function WiringCanvas() {
  const { doc, draft, ghost, selection, view, mode, quickAdd } = useEditor()
  const shown = draft ?? doc
  const svg = useRef<SVGSVGElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const { at, panning, setPanning, spaceHeld } = useViewport(svg)
  const [hover, setHover] = useState<Hover | null>(null)
  const [band, setBand] = useState<Rect | null>(null)
  const [preview, setPreview] = useState<{ points: readonly Point[]; target: Point | null; at: Point } | null>(null)
  const nets = useMemo(() => wiringNets(shown), [shown])

  const showGhost = (p: Point) => {
    const s = useEditor.getState()
    if (s.mode.type !== 'place') return
    const added = placeInWiring(s.doc, s.mode.part, p)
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
  useEffect(() => {
    if (mode.type === 'place' && pointer.world) showGhost(pointer.world)
    // oxlint-disable-next-line react/set-state-in-effect -- W starts a wire without any pointer move: show its first point
    if (mode.type === 'wire' && pointer.world) showWire(pointer.world)
  }, [mode])
  usePlacing(svg, mode.type === 'place', {
    move: (e) => {
      pointer.world = at(e)
      showGhost(pointer.world)
    },
    leave: () => setDraft(null),
    drop: (e) => {
      const s = useEditor.getState()
      if (s.mode.type !== 'place') return
      const added = placeInWiring(s.doc, s.mode.part, at(e))
      commitWiring(added.doc, e.shiftKey ? [] : [added.id])
      if (!e.shiftKey) useEditor.setState({ mode: { type: 'idle' } })
    },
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
    if (target && same(target.pos, from)) setMode({ type: 'idle' })
    else if (target) {
      const wired = connectPoints(s.doc, from, target.pos, via)
      commit(wired, [])
      setMode({ type: 'idle' })
      if (wired === s.doc) useEditor.setState({ notice: 'Ces deux trous sont déjà reliés sous la plaque.' })
    } else if (released) openQuickAdd({ at: snapPoint(p, 2), wire: { from, via } })
    else if (!same(snapPoint(p), via.at(-1) ?? from)) useEditor.setState({ mode: { type: 'wire', from, via: [...via, snapPoint(p)] } })
  }

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = at(e)
    pointer.world = p
    const s = useEditor.getState()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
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
    const end = only ? ([only.points[0]!, only.points.at(-1)!] as const).findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.95) : -1
    if (only && end >= 0) {
      gesture.current = { type: 'replug', wire: only.id, end: end as 0 | 1, base: s.doc }
      return
    }
    gesture.current = { type: 'press', x: e.clientX, y: e.clientY, start: p, hit: hitWiring(s.doc, p, reachOf(s.view.zoom)), add: e.shiftKey || e.ctrlKey || e.metaKey }
  }

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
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
      if (s.mode.type !== 'idle') return
      const hit = hitWiring(s.doc, p, reachOf(s.view.zoom))
      setHover((h) => (h && JSON.stringify(h.hit) === JSON.stringify(hit) ? h : { hit, at: p }))
      return
    }
    if (g.type === 'press') {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < DRAG_THRESHOLD) return
      begin(g)
      onPointerMove(e)
    } else if (g.type === 'move') {
      const delta = snapPoint({ x: p.x - g.start.x, y: p.y - g.start.y }, 2)
      if (same(delta, g.delta)) return // still in the same holes
      g.delta = delta
      setDraft(moveInWiring(g.base, g.ids, delta))
    } else if (g.type === 'bend') {
      const delta = Math.round(g.horizontal ? p.y - g.start.y : p.x - g.start.x)
      if (delta === g.delta) return
      g.delta = delta
      setDraft(delta ? bendJumper(g.base, g.wire, g.segment, delta) : g.base)
    } else if (g.type === 'replug') {
      const target = targetAt(p)
      setDraft(target ? replug(g.base, g.wire, g.end, target.pos) : g.base)
    } else if (g.type === 'select') {
      const r = rectOf([g.start, p])
      setBand(r)
      select([...g.before, ...inWiringRect(s.doc, r)])
    }
  }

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
      select([hit.id])
      gesture.current = { type: 'bend', start: g.start, base: s.doc, wire: hit.id, segment: hit.segment, horizontal: w.points[hit.segment]!.y === w.points[hit.segment + 1]!.y, delta: 0 }
    } else if (hit) {
      const ids = s.selection.has(hit.id) ? s.selection : new Set([hit.id])
      if (ids !== s.selection) select(ids)
      gesture.current = { type: 'move', start: g.start, base: s.doc, ids, delta: { x: 0, y: 0 } }
    } else gesture.current = { type: 'select', start: g.start, before: g.add ? s.selection : new Set() }
  }

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current
    gesture.current = null
    const s = useEditor.getState()
    if (!g) return
    if (g.type === 'pan') setPanning(spaceHeld.current)
    else if (g.type === 'wire') wireTo(at(e), true)
    else if (g.type === 'move' || g.type === 'bend' || g.type === 'replug') commitWiring(s.draft ?? s.doc)
    else if (g.type === 'select') setBand(null)
    else click(g)
  }

  const click = ({ hit, add }: Extract<Gesture, { type: 'press' }>) => {
    const s = useEditor.getState()
    if (!hit) {
      if (!add) select([])
    } else if (hit.type === 'leg' || hit.type === 'hole') setMode({ type: 'wire', from: hit.pos, via: [] })
    else if (add) {
      const next = new Set(s.selection)
      if (!next.delete(hit.id)) next.add(hit.id)
      select(next)
    } else select([hit.id])
  }

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const s = useEditor.getState()
    const p = at(e)
    if (s.mode.type === 'place' || s.inline) return
    if (s.mode.type === 'wire') setMode({ type: 'idle' })
    const hit = hitWiring(s.doc, p, reachOf(s.view.zoom))
    if (hit?.type === 'part' && defOf(s.doc, s.doc.components[hit.id]!.kind).value.type !== 'none') editInline({ type: 'value', id: hit.id, at: p })
    else if (!hit || hit.type === 'hole' || hit.type === 'board') openQuickAdd({ at: hit?.type === 'hole' ? hit.pos : snapPoint(p, 2) })
  }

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
    const strip = (node: string) => { if (!node.startsWith('@')) for (const h of stripHoles(shown.wiring, node)) points.set(key(h.pos), h.pos) }
    for (const net of litNets) {
      for (const node of nets.nodesOf.get(net) ?? [net]) strip(node)
      for (const l of nets.pinsOf.get(net) ?? []) points.set(key(l.pos), l.pos)
    }
    // Strips under the part being placed or moved: that is what it will be connected to.
    const moving = ghost ? [ghost] : draft ? [...selection] : []
    if (moving.length) {
      const contacts = contactsOf(shown)
      for (const l of contacts.legs) if (moving.includes(l.component)) strip(contacts.nodeAt(l.pos))
    }
    return [...points.values()]
  }, [litNets, nets, shown, ghost, draft, selection])

  /** Parts behind the wires, then parts in front, then the wire ends attached to the pins of the latter. */
  const layers = useMemo(() => {
    const ids = Object.keys(shown.wiring.parts).filter((id) => shown.components[id])
    const front = ids.filter((id) => id === ghost || isFront(shown, id))
    const wiredByPins = new Set(front.filter((id) => !isPlugged(shown, id)))
    const pins = new Set(contactsOf(shown).legs.filter((l) => wiredByPins.has(l.component)).map((l) => key(l.pos)))
    const plugs = pins.size ? Object.values(shown.wiring.wires).flatMap((w) => [w.points[0]!, w.points.at(-1)!].filter((p) => pins.has(key(p))).map((p) => ({ w, p }))) : []
    return { back: ids.filter((id) => !front.includes(id)), front, plugs }
  }, [shown, ghost])
  const part = (id: Id) => (
    <PartView key={id === ghost ? 'ghost' : id} component={shown.components[id]!} at={shown.wiring.parts[id]!} modules={shown.customModules} selected={selection.has(id)} ghost={id === ghost} />
  )

  const pending = useMemo(() => (quickAdd?.wire ? jumperBetween(doc, quickAdd.wire.from, quickAdd.at, quickAdd.wire.via) : null), [doc, quickAdd])
  const previewPoints = pending ?? (mode.type === 'wire' ? preview?.points : undefined)
  const selectedWire = selection.size === 1 ? shown.wiring.wires[[...selection][0]!] : undefined

  const hintAt = mode.type === 'wire' && preview?.target ? preview.target : hit && hover ? hover.at : null
  const hintHit = mode.type === 'wire' && preview?.target ? hitWiring(doc, preview.target, 0.5) : hit
  const hint = hintAt && hintHit ? nameOf(doc, hintHit) : ''
  const hintPos = hintAt ? toScreen(view, hintAt) : null

  const cursor = panning ? 'grab' : mode.type === 'wire' ? 'crosshair' : mode.type === 'place' ? 'none'
    : !hit ? 'default' : hit.type === 'leg' || hit.type === 'hole' ? 'crosshair'
    : hit.type === 'wire' ? (selection.has(hit.id) && nearEnd(doc.wiring.wires[hit.id], hover!.at) ? 'grab' : 'pointer') : 'move'
  const step = 2 * U * view.zoom

  return (
    <>
      <svg ref={svg} className="canvas wiring" style={{ cursor }} role="application" aria-label="Feuille de câblage"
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
          {Object.values(shown.wiring.boards).map((b) => <BoardView key={b.id === ghost ? 'ghost' : b.id} board={b} selected={selection.has(b.id)} ghost={b.id === ghost} />)}
          {litPoints.map((p) => <circle key={key(p)} className="hole-lit" cx={p.x * U} cy={p.y * U} r={6.4} />)}
          {layers.back.map(part)}
          {Object.values(shown.wiring.wires).map((w) => <JumperView key={w.id} wire={w} selected={selection.has(w.id)} lit={litNets.has(nets.ofWire.get(w.id)!)} />)}
          {layers.front.map(part)}
          {layers.plugs.map(({ w, p }, i) => <circle key={`${w.id}/${i}`} cx={p.x * U} cy={p.y * U} r={3.6} fill={WIRE_COLORS[w.color]?.core} stroke={WIRE_COLORS[w.color]?.edge} strokeWidth={1.4} pointerEvents="none" />)}
          {/* Pins that belong to the net under the pointer, above the boards that carry them. */}
          {[...litNets].flatMap((n) => nets.pinsOf.get(n) ?? []).map((l, i) => <circle key={`${key(l.pos)}/${i}`} className="leg-lit" cx={l.pos.x * U} cy={l.pos.y * U} r={7.5} />)}
          {previewPoints && previewPoints.length > 1 && <path className="jumper-preview" d={jumperPathData(previewPoints)} />}
          {mode.type === 'wire' && preview?.target && <circle className="pin-target" cx={preview.target.x * U} cy={preview.target.y * U} r={9} />}
          {(hit?.type === 'leg' || hit?.type === 'hole') && <circle className="pin-target" cx={hit.pos.x * U} cy={hit.pos.y * U} r={9} />}
          {selectedWire && !band && [selectedWire.points[0]!, selectedWire.points.at(-1)!].map((p, i) => <circle key={i} className="handle" cx={p.x * U} cy={p.y * U} r={6} />)}
          {band && <rect className="band" x={band.x1 * U} y={band.y1 * U} width={(band.x2 - band.x1) * U} height={(band.y2 - band.y1) * U} />}
        </g>
      </svg>
      {hint && hintPos && <p className="pin-hint" style={{ left: hintPos.x + 14, top: hintPos.y - 34 }}>{hint}</p>}
    </>
  )
}

const nearEnd = (w: Jumper | undefined, p: Point): boolean =>
  !!w && closestOnPolyline(p, w.points).distance < 1 && [w.points[0]!, w.points.at(-1)!].some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.95)
