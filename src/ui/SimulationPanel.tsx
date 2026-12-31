import { useId, useRef, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { describePart } from '../catalog/index.ts'
import { updateComponent } from '../core/commands.ts'
import { pinKey } from '../core/nets.ts'
import { formatAmps, formatQuantity, formatVolts } from '../core/units.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { lightUp, toggleContact } from '../editor/actions.ts'
import { focusSheet } from '../editor/cursor.ts'
import { warningId, type GpioPin } from '../simulation/bench.ts'
import type { Advice, Drive, Explanation } from '../simulation/explain.ts'
import { GPIO, isClosed, PIN_STATES, wiper, type PinState } from '../simulation/models.ts'
import { actionWords, COLORS, colorWords, driveWords, lightWords, measureOf, settingWords, useExplanation } from '../simulation/readings.ts'
import type { Simulation } from '../simulation/simulate.ts'
import { lightOf } from '../simulation/SimulationLayer.tsx'
import type { Action } from '../simulation/trials.ts'
import { LEAVES, useLeaving } from '../motion/lists.ts'
import { commit, select, useEditor } from '../store/editor.ts'
import { fill, Fold, Live, useTurn } from './Moving.tsx'

const READS: Readonly<Record<NonNullable<GpioPin['reads']>, readonly [string, string]>> = {
  0: ['lit 0', 'Tension basse'], 1: ['lit 1', 'Tension haute'],
  between: ['0 ou 1 ?', 'Tension entre les deux niveaux : la lecture n’est pas sûre'],
  floating: ['en l’air', 'Rien ne fixe la tension : la lecture change au hasard. Ajoute une résistance pull-up ou pull-down.'],
}

function Gpio({ doc, gpio: g, label, drives }: { doc: SchematicDoc; gpio: GpioPin; label: string; drives: readonly Drive[] | undefined }) {
  const id = useId()
  const states = Object.entries(PIN_STATES).filter(([s]) => s !== 'pulldown' || GPIO[doc.components[g.component]!.kind]!.pulldown)
  const reads = g.reads && READS[g.reads]
  const role = drives?.length ? driveWords(doc, drives) : ''
  return (
    <div>
      <label className="control"><span>{label}{reads && <small title={reads[1]}>{reads[0]}</small>}</span>
        <select value={g.state} aria-describedby={role ? id : undefined} onChange={(e) => commit(updateComponent(doc, g.component, { props: { [`pin:${g.pin}`]: e.target.value as PinState } }))}>
          {states.map(([state, name]) => <option key={state} value={state}>{name}</option>)}
        </select>
      </label>
      {role && <small id={id} className="drives">{role}</small>}
    </div>
  )
}

function Contact({ c }: { c: Component }) {
  const pressed = useEditor((s) => s.pressed)
  const push = c.kind === 'button'
  const on = push ? pressed.has(c.id) : isClosed(c)
  return (
    <div className="control"><span>{c.ref}</span>
      <button type="button" aria-pressed={on} aria-label={`${push ? 'Appuyer sur' : 'Fermer'} ${c.ref}`} onClick={() => toggleContact(c.id)}>{push ? (on ? 'Appuyé' : 'Relâché') : on ? 'Fermé' : 'Ouvert'}</button>
    </div>
  )
}

function Slider({ c }: { c: Component }) {
  const id = useId()
  // The setting being dragged isn't in the document yet.
  const at = Math.round(wiper(useEditor((s) => s.tuned?.components[c.id]) ?? c) * 100)
  const apply = () => {
    const { tuned } = useEditor.getState()
    if (tuned) commit(tuned)
  }
  return (
    <div className="control slider"><label htmlFor={id}>{c.ref}<small>{at} %</small></label>
      <input id={id} type="range" min={0} max={100} value={at} style={fill(at / 100)} onPointerUp={apply} onKeyUp={apply} onBlur={apply}
        onChange={(e) => useEditor.setState({ tuned: updateComponent(useEditor.getState().doc, c.id, { props: { position: e.target.valueAsNumber / 100 } }) })} />
    </div>
  )
}

/** What the user acts on: GPIO, switches, potentiometers. Those of one part, or all of them. */
export function Controls({ doc, sim, only }: { doc: SchematicDoc; sim: Simulation; only?: Id }) {
  const { drives } = useExplanation(sim)
  const mine = (id: Id) => only === undefined || id === only
  const parts = Object.values(doc.components).filter((c) => mine(c.id))
  const gpios = sim.gpios.filter((g) => mine(g.component))
  const boards = new Set(gpios.map((g) => g.component)).size
  const contacts = parts.filter((c) => c.kind === 'button' || c.kind === 'switch')
  const pots = parts.filter((c) => c.kind === 'potentiometer')
  if (!gpios.length && !contacts.length && !pots.length) return null
  return (
    <div className="controls">
      {gpios.map((g) => <Gpio key={`${g.component}/${g.pin}`} doc={doc} gpio={g} drives={drives.get(pinKey(g.component, g.pin))} label={boards > 1 ? `${doc.components[g.component]!.ref} ${g.name}` : g.name} />)}
      {contacts.map((c) => <Contact key={c.id} c={c} />)}
      {pots.map((c) => <Slider key={c.id} c={c} />)}
    </div>
  )
}

/** Changes the settings that light a LED. The button goes away with the reason: the keyboard stays with this LED. */
function Fix({ doc, sim, actions }: { doc: SchematicDoc; sim: Simulation; actions: readonly Action[] }) {
  const press = (e: MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget, block = button.closest<HTMLElement>('.light')!, row = button.closest('li')
    flushSync(() => lightUp(actions))
    const there = (el: Element) => el.isConnected && !el.closest('[inert]') // not on its way out
    if (there(button)) return
    const next = there(block) ? [...block.querySelectorAll<HTMLElement>('.fix')].find(there) ?? block : row?.querySelector('button')
    if (next) next.focus()
    else focusSheet() // the LED is the selected one: back to it
  }
  return <button type="button" className="fix" onClick={press}>{actionWords(doc, sim, actions)}</button>
}

/** One color of a RGB LED: its current, or the setting that keeps it off and the way to light it. */
function ColorRow({ doc, sim, c, color, advice }: { doc: SchematicDoc; sim: Simulation; c: Component; color: string; advice: Advice | undefined }) {
  const lit = (sim.lights.get(c.id)?.[color] ?? 0) > 0
  const paint = lightOf(c, { [color]: 1 }).color
  const actions = !lit && advice ? advice.actions : []
  return (
    <div className="color">
      <i data-lit={lit || undefined} style={{ color: paint, borderColor: paint, ...(lit && { background: paint, boxShadow: `0 0 8px ${paint}` }) }} />
      <span>{COLORS[color]}</span>
      <span className="value" title={actions.length ? advice!.reason : undefined}><Live>{lit ? colorWords(sim, c.id, color) : actions.length ? settingWords(doc, sim, actions) : 'éteint'}</Live></span>
      <Fold open={actions.length > 0}><Fix doc={doc} sim={sim} actions={actions} /></Fold>
      {!actions.length && !lit && advice && <p>{advice.reason}</p>}
    </div>
  )
}

const COMMON: Readonly<Record<string, readonly [Drive['on'], string]>> = {
  led_rgb_ca: ['low', 'Anode commune\u00a0: une couleur s’allume quand sa broche est sur Bas.'],
  led_rgb_cc: ['high', 'Cathode commune\u00a0: une couleur s’allume quand sa broche est sur Haut.'],
}

/** What keeps a LED off and what lights it, color by color for a RGB one. */
function LightHelp({ doc, sim, c, why }: { doc: SchematicDoc; sim: Simulation; c: Component; why: Explanation }) {
  const advice = why.dark.filter((a) => a.component === c.id)
  const common = COMMON[c.kind]
  if (!common) {
    const [a] = advice
    return <Fold open={a !== undefined}>{a && <div className="light" tabIndex={-1}><p>{a.reason}</p>{a.actions.length > 0 && <Fix doc={doc} sim={sim} actions={a.actions} />}</div>}</Fold>
  }
  const colors = Object.keys(sim.lights.get(c.id) ?? {})
  // The same reason for the three colors, and no setting for it: once is enough.
  const shared = advice.length === colors.length && advice.every((a) => !a.actions.length && a.reason === advice[0]!.reason) ? advice[0]!.reason : ''
  const drives = [...why.drives.values()].flat().filter((d) => d.component === c.id)
  return (
    <div className="light" tabIndex={-1}>
      {shared && <p>{shared}</p>}
      {colors.map((color) => <ColorRow key={color} doc={doc} sim={sim} c={c} color={color} advice={shared ? undefined : advice.find((a) => a.color === color)} />)}
      {drives.length > 0 && drives.every((d) => d.on === common[0]) && <p className="note">{common[1]}</p>}
    </div>
  )
}

/** Voltage, current and power of the selected part. */
export function Measures({ doc, sim, c }: { doc: SchematicDoc; sim: Simulation; c: Component }) {
  const why = useExplanation(sim)
  if (sim.problem) return <p className="note">{sim.problem}</p>
  if (sim.skipped.includes(c.id)) return <p className="note">Pas de modèle électrique&nbsp;: ce composant est ignoré par la simulation.</p>
  const m = measureOf(sim, doc, c)
  const rows: [string, string][] = m
    ? [['Tension', m.volts === null ? 'en l’air' : formatVolts(Math.abs(m.volts))], ['Courant', formatAmps(m.amps)],
      ...(m.volts === null ? [] : [['Puissance', formatQuantity(Math.round(Math.abs(m.volts * m.amps) * 1e6) / 1e6, 'W')] as [string, string]])]
    : []
  return (
    <>
      {rows.length > 0 && <dl className="measures">{rows.map(([name, value]) => <div key={`${c.id}/${name}`}><dt>{name}</dt><dd><Live>{value}</Live></dd></div>)}</dl>}
      {sim.lights.has(c.id) && <LightHelp doc={doc} sim={sim} c={c} why={why} />}
    </>
  )
}

/** Shown in place of the selection when nothing is selected. */
export function SimulationPanel({ sim }: { sim: Simulation }) {
  const doc = useEditor((s) => s.doc)
  const why = useExplanation(sim)
  const lights = [...sim.lights].flatMap(([id, levels]) => (doc.components[id] ? [{ c: doc.components[id], ...lightOf(doc.components[id], levels) }] : []))
  const skipped = sim.skipped.filter((id) => doc.components[id])
  const box = useRef<HTMLElement>(null)
  useTurn(box, 'simulation', 1)
  // The same warning with another current is not a new one.
  const warnings = useLeaving(sim.warnings, warningId, LEAVES.fold)
  return (
    <aside ref={box} className="inspector simulation" aria-label="Simulation">
      <h2>Simulation</h2>
      {sim.problem && <p className="problem" role="alert">{sim.problem}</p>}
      {warnings.length > 0 && (
        <div className="warnings">
          {warnings.map(({ item: w, key, leaving }) => <Fold key={key} open={!leaving}><button type="button" className="problem" onClick={() => select([w.component])}>{w.text}</button></Fold>)}
        </div>
      )}
      <Controls doc={doc} sim={sim} />
      {lights.length > 0 && (
        <ul className="lights">
          {lights.map(({ c, color, level }) => (
            <li key={c.id}>
              <div className="led"><i data-lit={level > 0 || undefined} style={level ? { color, background: color, boxShadow: `0 0 8px ${color}` } : undefined} />
                <button type="button" onClick={() => select([c.id])}>{c.ref}</button><span>{level && COMMON[c.kind] ? 'allumée' : lightWords(sim, c.id)}</span></div>
              <LightHelp doc={doc} sim={sim} c={c} why={why} />
            </li>
          ))}
        </ul>
      )}
      {skipped.length > 0 && (
        <details><summary>{skipped.length > 1 ? `${skipped.length} composants non simulés` : '1 composant non simulé'}</summary>
          <ul className="net-pins">{skipped.map((id) => <li key={id}><button type="button" onClick={() => select([id])}>{describePart(doc, id)}</button></li>)}</ul>
          <p className="note">Ils n’ont pas de modèle électrique&nbsp;: leurs sorties restent coupées et leur consommation n’est pas comptée.</p>
        </details>
      )}
      {!sim.problem && <p className="note">Circuit stabilisé, avec des valeurs typiques&nbsp;: un vrai montage peut s’en écarter un peu.</p>}
    </aside>
  )
}
