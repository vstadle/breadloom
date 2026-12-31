import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { boundsOf } from '../catalog/index.ts'
import { toSheet, U } from '../core/geometry.ts'
import type { Component, Id, Jumper, Point, SchematicDoc, Wire } from '../core/types.ts'
import { LEAST, leaveBehind, setStreams, stopStreams, type Stream } from '../motion/current.ts'
import { useLeaving } from '../motion/lists.ts'
import { useMotion } from '../motion/motion.ts'
import { pathOf } from '../editor/WireView.tsx'
import { useEditor } from '../store/editor.ts'
import { partRect } from '../wiring/footprints.ts'
import { drawingOrder } from '../wiring/nets.ts'
import { jumperPathData } from '../wiring/views.tsx'
import { flowOf } from './flow.ts'
import { isClosed } from './models.ts'
import type { Simulation } from './simulate.ts'

type Rgb = readonly [number, number, number]
const LIGHT: Readonly<Record<string, Rgb>> = {
  rouge: [255, 45, 40], verte: [40, 215, 90], bleue: [50, 115, 255], jaune: [255, 200, 0], blanche: [186, 212, 255],
}
const MIX: Readonly<Record<string, Rgb>> = { R: [255, 40, 40], G: [40, 235, 80], B: [50, 90, 255] }

/** Color and strength of a LED. The colors of a RGB one add up as they do for the eye. */
export function lightOf(c: Component, levels: Readonly<Record<string, number>>): { color: string; level: number } {
  const level = Math.max(0, ...Object.values(levels))
  if (c.kind === 'led' || level === 0) return { color: `rgb(${LIGHT[Object.hasOwn(LIGHT, c.value) ? c.value : 'rouge']!.join(' ')})`, level }
  const sum = [0, 1, 2].map((i) => Object.entries(levels).reduce((s, [name, l]) => s + l * l * MIX[name]![i]!, 0))
  const top = Math.max(...sum)
  // White light would not show on a light sheet: the closer to white, the colder, like the white LEDs.
  const white = Math.min(...sum) / top
  return { color: `rgb(${sum.map((v, i) => Math.round((v / top) * 255 * (1 - white) + LIGHT.blanche![i]! * white)).join(' ')})`, level }
}

const always = (): boolean => true

interface LayerProps {
  readonly doc: SchematicDoc
  readonly wiring?: boolean
  /** Tells what to deal with: one pass of the drawing. */
  readonly on?: (id: Id) => boolean
}

/** Group whose content fades instead of vanishing when the simulation stops. */
function Fading({ className, children }: { className: string; children: ReactNode }) {
  const g = useRef<SVGGElement>(null)
  useLayoutEffect(() => {
    const el = g.current!
    return () => leaveBehind(el, 220)
  }, [])
  return <g ref={g} className={className}>{children}</g>
}

/** Time a LED takes to go out: the eye keeps the light longer than the wire keeps the current. */
const GOES_OUT = 320

/** Halo around the LEDs that are lit, over the sheet. The exports don't have it. */
export function Glow({ doc, sim, wiring = false, on = always }: LayerProps & { sim: Simulation }) {
  const lit = [...sim.lights].flatMap(([id, levels]) => {
    const c = doc.components[id]
    const at = wiring ? doc.wiring.parts[id] : c
    if (!c || !at || !on(id)) return []
    const { color, level } = lightOf(c, levels)
    if (level === 0) return []
    const rgb = c.kind !== 'led'
    const center = wiring ? toSheet({ x: 1, y: rgb ? -6.2 : -5.6 }, { ...at, mirror: false }) : toSheet({ x: 0, y: 0 }, c)
    return [{ id, name: c.ref, color, level, x: center.x * U, y: center.y * U, r: wiring ? 58 : rgb ? 62 : 36 }]
  })
  const shown = useLeaving(lit, (l) => l.id, GOES_OUT)
  return (
    <>
      <Fading className="glows">
        {shown.map(({ item: { id, name, color, level, x, y, r }, leaving }) => (
          <g key={id} className={`glow${leaving ? ' leaving' : ''}`} data-glow={leaving ? undefined : name} opacity={0.45 + 0.55 * level}>
            <radialGradient id={`glow-${id}`}>
              {wiring && <stop offset="0" stopColor="#fff" stopOpacity={0.95} />}
              <stop offset={wiring ? 0.22 : 0} stopColor={color} stopOpacity={1} />
              <stop offset="0.5" stopColor={color} stopOpacity={0.62} /><stop offset="1" stopColor={color} stopOpacity={0} />
            </radialGradient>
            <circle className="glow-spread" cx={x} cy={y} r={r * 2.3} fill={`url(#glow-${id})`} />
            <circle cx={x} cy={y} r={r} fill={`url(#glow-${id})`} />
          </g>
        ))}
      </Fading>
      <Alarms doc={doc} sim={sim} wiring={wiring} on={on} />
    </>
  )
}

/** One soft pulse around a part that suffers, or that the refused calculation names. The words are in the panel. */
function Alarms({ doc, sim, wiring = false, on = always }: LayerProps & { sim: Simulation }) {
  if (!useMotion()) return null
  const named = new Set(sim.problem?.match(/[\p{L}\p{N}]+/gu))
  const ids = new Set([...sim.warnings.map((w) => w.component), ...Object.values(doc.components).filter((c) => named.has(c.ref)).map((c) => c.id)])
  return [...ids].map((id) => {
    const c = doc.components[id], at = wiring ? doc.wiring.parts[id] : c
    if (!c || !at || !on(id)) return null
    const r = wiring ? partRect(doc, c.kind, doc.wiring.parts[id]!) : boundsOf(doc, c)
    return <rect key={id} className="overload" x={r.x1 * U - 8} y={r.y1 * U - 8} width={(r.x2 - r.x1) * U + 16} height={(r.y2 - r.y1) * U + 16} rx={12} />
  })
}

/** Buttons and switches that let the current through, which their usual drawing doesn't show. */
export function Contacts({ doc, wiring = false, on = always }: LayerProps) {
  const pressed = useEditor((s) => s.pressed)
  const moving = useMotion()
  const closed = (c: Component) => (c.kind === 'button' ? pressed.has(c.id) : c.kind === 'switch' && isClosed(c))
  // On the breadboard the cap and the lever are drawn again over the part, open ones too, since they are what moves.
  const live = moving && wiring
  const drawn = Object.values(doc.components).flatMap((c) => {
    const at = wiring ? doc.wiring.parts[c.id] : c
    return at && on(c.id) && (closed(c) || (live && isContact(doc, c.id))) ? [{ c, at, shut: closed(c) }] : []
  })
  const shown = useLeaving(drawn, ({ c }) => c.id, 200)
  return (
    <Fading className="contacts">
      {shown.map(({ item: { c, at, shut }, leaving }) => (
        <g key={c.id} className={`contact ${c.kind}${shut && !leaving ? ' shut' : ''}`} data-contact={shut && !leaving ? c.ref : undefined}
          transform={`translate(${at.pos.x * U} ${at.pos.y * U}) rotate(${at.rot})${wiring || !c.mirror ? '' : ' scale(-1 1)'}`}>
          {!wiring ? <path className="contact-bar" d="M-15 0H15" />
            : c.kind === 'button' ? <>{live && <Cap />}<circle className="contact-ring" cx={20} cy={30} r={14} /></>
            : <><rect className="contact-slot" x={-18} y={-38} width={20} height={22} /><rect className="contact-lever" x={-1} y={-39} width={18} height={24} rx={2} /></>}
          {moving && shut && !leaving && <circle className="contact-spark" cx={!wiring ? 0 : c.kind === 'button' ? 20 : 8} cy={!wiring ? 0 : c.kind === 'button' ? 30 : -27} r={!wiring ? 7 : 15} />}
        </g>
      ))}
    </Fading>
  )
}
/** Cap of a push button, over the one of wiring/art.tsx, and the hole it goes down into. */
const Cap = () => (
  <>
    <circle className="contact-well" cx={20} cy={30} r={13.6} />
    <g className="contact-cap"><circle cx={20} cy={30} r={13} fill="#2b2f32" stroke="#111" strokeWidth={1} /><circle cx={16} cy={26} r={4} fill="#fff" stroke="none" opacity={0.18} /></g>
  </>
)

/** Time the current takes to spread through the whole circuit when the simulation starts, in milliseconds. */
const SPREAD = 480
let started = -Infinity
useEditor.subscribe((s, before) => { if (s.simulating && !before.simulating) started = performance.now() })

/**
 * The current that runs in the wires, right after them in the drawing. It goes from + to −, the way of the arrows in the
 * books: the electrons go the other way, but nobody draws them. When motion is reduced, a still arrow says the same.
 */
export function Current({ doc, sim, wiring = false, on = always }: LayerProps & { sim: Simulation }) {
  // With the hidden layers: what their parts take counts too.
  const whole = useEditor((s) => s.draft ?? s.doc)
  const faintness = useEditor((s) => s.faintness)
  const moving = useMotion()
  const flow = useMemo(() => flowOf(whole, sim, wiring), [whole, sim, wiring])
  const front = useMemo(() => (wiring ? drawingOrder(doc).front : []), [doc, wiring])
  const g = useRef<SVGGElement>(null)
  const wires: Readonly<Record<Id, Wire | Jumper>> = wiring ? doc.wiring.wires : doc.wires
  const running = [...flow].flatMap(([id, stretches]) => (wires[id] && on(id) ? stretches.flatMap((s, i) => (Math.abs(s.amps) >= LEAST ? [{ ...s, key: `${id}/${i}`, color: 'color' in wires[id]! ? wires[id].color : '' }] : [])) : []))
  useLayoutEffect(() => {
    if (!moving) return
    const waking = performance.now() - started < 400
    const list = running.map(({ key, points, amps, wake, color }): Stream => ({ key, points, amps, color, delay: waking ? wake * SPREAD : 0 }))
    const faint = g.current!.closest('.faint') !== null
    // The parts drawn over the wires. Those of the faint pass lie under all the others.
    const covers = list.length ? front.filter((id) => faint || on(id)).map((id) => partRect(doc, doc.components[id]!.kind, doc.wiring.parts[id]!)) : []
    setStreams(g.current!, list, covers, faint ? faintness : 1, wiring ? jumperPathData : pathOf)
  })
  useLayoutEffect(() => {
    const el = g.current
    if (!moving || !el) return
    return () => stopStreams(el)
  }, [moving])
  if (moving) return <g ref={g} className="charges" />
  return <g className="charges still">{running.map(({ key, points, amps, color }) => <Arrow key={key} points={points} amps={amps} color={color} />)}</g>
}

/** Way of the current, in the middle of the longest straight part. */
function Arrow({ points, amps, color }: { points: readonly Point[]; amps: number; color: string }) {
  let best = 0, at = 1
  for (let i = 1; i < points.length; i++) {
    const length = Math.abs(points[i]!.x - points[i - 1]!.x) + Math.abs(points[i]!.y - points[i - 1]!.y)
    if (length > best) [best, at] = [length, i]
  }
  if (best < 2) return null
  const [a, b] = amps > 0 ? [points[at - 1]!, points[at]!] : [points[at]!, points[at - 1]!]
  const turn = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  return <path className={color} d="M-3 -4L3.5 0L-3 4" transform={`translate(${((a.x + b.x) / 2) * U} ${((a.y + b.y) / 2) * U}) rotate(${turn})`} />
}

/** Parts that a click acts on during the simulation. */
export const isContact = (doc: SchematicDoc, id: Id): boolean => ['button', 'switch'].includes(doc.components[id]?.kind ?? '')
