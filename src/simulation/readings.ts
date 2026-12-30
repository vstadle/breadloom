import { useDeferredValue, useMemo } from 'react'
import { computeNets, pinKey } from '../core/nets.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { formatAmps, formatVolts } from '../core/units.ts'
import { useEditor } from '../store/editor.ts'
import { explain, type Action, type Advice, type Channel, type Drive, type Explanation } from './explain.ts'
import { isClosed, PIN_STATES, wiper } from './models.ts'
import { simulate, type Simulation } from './simulate.ts'

/** Results for the circuit on screen, or null when the simulation is off. */
export const useSimulation = (on = true): Simulation | null => useEditor((s) => (on && s.simulating ? simulate(s.tuned ?? s.doc, s.pressed) : null))

const isLit = (sim: Simulation, { component, color }: Channel): boolean => (sim.lights.get(component)?.[color] ?? 0) > 0

/** True when nothing but settings of the simulation differs: nothing was drawn, moved or removed. */
const sameDrawing = (a: SchematicDoc, b: SchematicDoc): boolean => a === b || (a.wires === b.wires && a.labels === b.labels
  && Object.keys(a.components).length === Object.keys(b.components).length
  && Object.values(b.components).every((c) => {
    const old = a.components[c.id]
    return old === c || (old !== undefined && old.kind === c.kind && old.ref === c.ref && old.value === c.value && old.pos === c.pos && old.rot === c.rot && old.mirror === c.mirror)
  }))

interface Settings { readonly doc: SchematicDoc; readonly pressed: ReadonlySet<Id> }
/** What a setting is now, to tell whether it has changed. */
const settingOf = (doc: SchematicDoc, pressed: ReadonlySet<Id>, sim: Simulation, a: Action): string | boolean | undefined => {
  if (a.type === 'gpio') return sim.gpios.find((g) => g.component === a.component && g.pin === a.pin)?.state
  const c = doc.components[a.component]
  return c && (pressed.has(c.id) || isClosed(c))
}

const UNKNOWN: Explanation = { dark: [], drives: new Map() }

/**
 * Why the LEDs are off, for the values on screen. It takes many simulations: the values are shown first, then this. In the
 * meantime, and while a slider is dragged, only what still holds is left of the last one, so that the panel doesn't blink.
 */
export function useExplanation(sim: Simulation): Explanation {
  const doc = useEditor((s) => s.doc), pressed = useEditor((s) => s.pressed), tuned = useEditor((s) => s.tuned !== null)
  const now = useMemo((): Settings => ({ doc, pressed }), [doc, pressed])
  const asked = useDeferredValue(now)
  const last = useMemo(() => ({ ...explain(asked.doc, asked.pressed), sim: simulate(asked.doc, asked.pressed) }), [asked])
  return useMemo(() => {
    if (asked === now && !tuned) return last
    if (!sameDrawing(asked.doc, now.doc)) return UNKNOWN
    const holds = (a: Advice) => a.actions.length > 0 && !isLit(sim, a) && a.actions.every((x) => settingOf(asked.doc, asked.pressed, last.sim, x) === settingOf(now.doc, now.pressed, sim, x))
    const stateOf = new Map(sim.gpios.map((g) => [pinKey(g.component, g.pin), g.state]))
    const agrees = (key: string, d: Drive) => { // an output that says otherwise at this very moment
      const state = stateOf.get(key)
      return (state !== 'high' && state !== 'low') || isLit(sim, d) === (state === d.on)
    }
    return { dark: last.dark.filter(holds), drives: new Map([...last.drives].map(([key, list]) => [key, list.filter((d) => agrees(key, d))])) }
  }, [asked, now, tuned, last, sim])
}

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

/** One digit is enough, and the total on the line above uses one too. */
export const colorWords = (sim: Simulation, id: Id, color: string): string => `${milli(amps(sim, id, color))} mA`
const milli = (value: number): string => (Math.abs(value) * 1000).toFixed(1).replace('.', ',')

/** Current of a LED in words: one per color for the RGB ones. */
export function lightWords(sim: Simulation, id: Id): string {
  const levels = Object.entries(sim.lights.get(id) ?? {})
  if (levels.every(([, level]) => level === 0)) return 'éteinte'
  return levels.length === 1 ? formatAmps(amps(sim, id, 'A')) : `${levels.map(([color]) => `${color} ${milli(amps(sim, id, color))}`).join(' · ')} mA`
}

export const COLORS: Readonly<Record<string, string>> = { R: 'Rouge', G: 'Vert', B: 'Bleu' }
const listed = (words: readonly string[]): string => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} et ${words.at(-1)!}`
const lowered = (text: string): string => text[0]!.toLowerCase() + text.slice(1)

const gpioName = (doc: SchematicDoc, sim: Simulation, a: Extract<Action, { type: 'gpio' }>): string => {
  const name = sim.gpios.find((g) => g.component === a.component && g.pin === a.pin)?.name ?? a.pin
  return new Set(sim.gpios.map((g) => g.component)).size > 1 ? `${doc.components[a.component]!.ref} ${name}` : name
}

/** The settings that keep a LED off, as they are now, in a few words: "GPIO27 en entrée, S1 relâché". */
export const settingWords = (doc: SchematicDoc, sim: Simulation, actions: readonly Action[]): string => actions.map((a) => {
  const c = doc.components[a.component]!
  if (a.type === 'close') return `${c.ref} ${c.kind === 'button' ? 'relâché' : 'ouvert'}`
  const state = sim.gpios.find((g) => g.component === a.component && g.pin === a.pin)?.state
  return `${gpioName(doc, sim, a)} ${state === 'high' || state === 'low' ? `sur ${PIN_STATES[state]}` : 'en entrée'}`
}).join(', ')

/** What to do, as written on the button that does it: "Mettre GPIO17 sur Haut et appuyer sur S1". */
export const actionWords = (doc: SchematicDoc, sim: Simulation, actions: readonly Action[]): string => {
  const [first, ...rest] = actions.map((a) => {
    if (a.type === 'gpio') return `Mettre ${gpioName(doc, sim, a)} sur ${PIN_STATES[a.state]}`
    const c = doc.components[a.component]!
    return `${c.kind === 'button' ? 'Appuyer sur' : 'Fermer'} ${c.ref}`
  })
  return first ? listed([first, ...rest.map(lowered)]) : ''
}

/** What a GPIO lights by itself: "Rouge de D1, allumé sur Bas". */
export function driveWords(doc: SchematicDoc, drives: readonly Drive[]): string {
  const byLed = new Map<string, Drive[]>()
  for (const d of drives) {
    const key = `${COLORS[d.color] ? d.component : ''}/${d.on}` // the LEDs of one color are named together
    byLed.set(key, [...(byLed.get(key) ?? []), d])
  }
  const words = [...byLed.values()].map((all) => {
    const { component, color, on } = all[0]!
    const refs = all.map((d) => doc.components[d.component]!.ref), s = all.length > 1 ? 's' : ''
    if (!COLORS[color]) return `${listed(refs)}, allumée${s} sur ${PIN_STATES[on]}`
    return `${listed(all.map((d, i) => (i ? lowered : String)(COLORS[d.color]!)))} de ${doc.components[component]!.ref}, allumé${s} sur ${PIN_STATES[on]}`
  })
  const more = words.length - 3
  return [...words.slice(0, 3), ...(more > 0 ? [`et ${more} autre${more > 1 ? 's' : ''}`] : [])].join(' · ')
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
