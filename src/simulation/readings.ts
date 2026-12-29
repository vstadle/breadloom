import { computeNets, pinKey } from '../core/nets.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { formatAmps, formatVolts } from '../core/units.ts'
import { useEditor } from '../store/editor.ts'
import { wiper } from './models.ts'
import { simulate, type Simulation } from './simulate.ts'

/** Results for the circuit on screen, or null when the simulation is off. */
export const useSimulation = (): Simulation | null => useEditor((s) => (s.simulating ? simulate(s.tuned ?? s.doc, s.pressed) : null))

/** Parts read as a whole: one voltage across, one current through. */
const TWO_ENDS: Readonly<Record<string, readonly [string, string]>> = {
  resistor: ['1', '2'], capacitor: ['1', '2'], switch: ['1', '2'], button: ['1', '2'], led: ['A', 'K'], diode: ['A', 'K'], battery: ['+', '-'],
}

export const netVolts = (sim: Simulation, net: number | null | undefined): string => {
  const volts = net === null || net === undefined ? undefined : sim.volts.get(net)
  return volts === undefined ? 'en l’air' : formatVolts(volts)
}
export const pinVolts = (sim: Simulation, doc: SchematicDoc, id: Id, pin: string): string => netVolts(sim, computeNets(doc).ofPin.get(pinKey(id, pin)))
const amps = (sim: Simulation, id: Id, pin: string): number => sim.amps.get(pinKey(id, pin)) ?? 0

export interface Measure {
  /** Null when one of the ends is held at no voltage. */
  readonly volts: number | null
  readonly amps: number
}
export function measureOf(sim: Simulation, doc: SchematicDoc, c: Component): Measure | null {
  const ends = TWO_ENDS[c.kind]
  if (!ends || sim.skipped.includes(c.id)) return null
  const { ofPin } = computeNets(doc)
  const [a, b] = ends.map((p) => sim.volts.get(ofPin.get(pinKey(c.id, p))!))
  return { volts: a === undefined || b === undefined ? null : a - b, amps: amps(sim, c.id, ends[0]) }
}

/** Current of a LED in words: one per color for the RGB ones. */
export function lightWords(sim: Simulation, id: Id): string {
  const levels = Object.entries(sim.lights.get(id) ?? {})
  if (levels.every(([, level]) => level === 0)) return 'éteinte'
  return levels.length === 1 ? formatAmps(amps(sim, id, 'A')) : `${levels.map(([color]) => `${color} ${(Math.abs(amps(sim, id, color)) * 1000).toFixed(1).replace('.', ',')}`).join(' · ')} mA`
}

/** What to say of a part under the pointer, after its name. */
export function partWords(sim: Simulation, doc: SchematicDoc, id: Id): string {
  const c = doc.components[id]
  if (!c || sim.problem) return ''
  if (sim.skipped.includes(id)) return 'non simulé'
  if (c.kind.startsWith('led_rgb')) return lightWords(sim, id)
  if (c.kind === 'potentiometer') return `${Math.round(wiper(c) * 100)} %`
  const m = measureOf(sim, doc, c)
  return m ? [m.volts !== null && formatVolts(Math.abs(m.volts)), formatAmps(m.amps)].filter(Boolean).join(', ') : ''
}
