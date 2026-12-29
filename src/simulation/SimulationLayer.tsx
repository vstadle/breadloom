import { toSheet } from '../core/geometry.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { U, useEditor } from '../store/editor.ts'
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
  if (c.kind === 'led' || level === 0) return { color: `rgb(${(LIGHT[c.value] ?? LIGHT.rouge!).join(' ')})`, level }
  const sum = [0, 1, 2].map((i) => Object.entries(levels).reduce((s, [name, l]) => s + l * l * MIX[name]![i]!, 0))
  const top = Math.max(...sum)
  // White light would not show on a light sheet: the closer to white, the colder, like the white LEDs.
  const white = Math.min(...sum) / top
  return { color: `rgb(${sum.map((v, i) => Math.round((v / top) * 255 * (1 - white) + LIGHT.blanche![i]! * white)).join(' ')})`, level }
}

const always = (): boolean => true

/** Halo around the LEDs that are lit, over the sheet. The exports don't have it. `on` tells the parts to deal with. */
export function Glow({ doc, sim, wiring = false, on = always }: { doc: SchematicDoc; sim: Simulation; wiring?: boolean; on?: (id: Id) => boolean }) {
  return [...sim.lights].map(([id, levels]) => {
    const c = doc.components[id]
    const at = wiring ? doc.wiring.parts[id] : c
    if (!c || !at || !on(id)) return null
    const { color, level } = lightOf(c, levels)
    if (level === 0) return null
    const rgb = c.kind !== 'led'
    const center = wiring ? toSheet({ x: 1, y: rgb ? -6.2 : -5.6 }, { ...at, mirror: false }) : toSheet({ x: 0, y: 0 }, c)
    return (
      <g key={id} className="glow" data-glow={c.ref} opacity={0.45 + 0.55 * level}>
        <radialGradient id={`glow-${id}`}>
          {wiring && <stop offset="0" stopColor="#fff" stopOpacity={0.95} />}
          <stop offset={wiring ? 0.22 : 0} stopColor={color} stopOpacity={1} />
          <stop offset="0.5" stopColor={color} stopOpacity={0.62} /><stop offset="1" stopColor={color} stopOpacity={0} />
        </radialGradient>
        <circle cx={center.x * U} cy={center.y * U} r={wiring ? 58 : rgb ? 62 : 36} fill={`url(#glow-${id})`} />
      </g>
    )
  })
}

/** Buttons and switches that let the current through, which their usual drawing doesn't show. */
export function Contacts({ doc, wiring = false, on = always }: { doc: SchematicDoc; wiring?: boolean; on?: (id: Id) => boolean }) {
  const pressed = useEditor((s) => s.pressed)
  const closed = (c: Component) => (c.kind === 'button' ? pressed.has(c.id) : c.kind === 'switch' && isClosed(c))
  return Object.values(doc.components).filter(closed).map((c) => {
    const at = wiring ? doc.wiring.parts[c.id] : c
    if (!at || !on(c.id)) return null
    return (
      <g key={c.id} className="contact" data-contact={c.ref} transform={`translate(${at.pos.x * U} ${at.pos.y * U}) rotate(${at.rot})${wiring || !c.mirror ? '' : ' scale(-1 1)'}`}>
        {!wiring ? <path d="M-15 0H15" />
          : c.kind === 'button' ? <circle cx={20} cy={30} r={14} />
          : <><rect className="slot" x={-18} y={-38} width={20} height={22} /><rect x={-1} y={-39} width={18} height={24} rx={2} /></>}
      </g>
    )
  })
}

/** Parts that a click acts on during the simulation. */
export const isContact = (doc: SchematicDoc, id: Id): boolean => ['button', 'switch'].includes(doc.components[id]?.kind ?? '')
