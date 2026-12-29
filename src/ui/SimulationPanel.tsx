import { useId } from 'react'
import { describePart } from '../catalog/index.ts'
import { updateComponent } from '../core/commands.ts'
import { formatAmps, formatQuantity, formatVolts } from '../core/units.ts'
import type { Component, Id, SchematicDoc } from '../core/types.ts'
import { toggleContact } from '../editor/actions.ts'
import { GPIO, isClosed, PIN_STATES, wiper, type PinState } from '../simulation/models.ts'
import { lightWords, measureOf } from '../simulation/readings.ts'
import type { GpioPin, Simulation } from '../simulation/simulate.ts'
import { lightOf } from '../simulation/SimulationLayer.tsx'
import { commit, select, useEditor } from '../store/editor.ts'

const READS: Readonly<Record<NonNullable<GpioPin['reads']>, readonly [string, string]>> = {
  0: ['lit 0', 'Tension basse'], 1: ['lit 1', 'Tension haute'],
  between: ['0 ou 1 ?', 'Tension entre les deux niveaux : la lecture n’est pas sûre'],
  floating: ['en l’air', 'Rien ne fixe la tension : la lecture change au hasard. Ajoute une résistance pull-up ou pull-down.'],
}

function Gpio({ doc, gpio: g, label }: { doc: SchematicDoc; gpio: GpioPin; label: string }) {
  const states = Object.entries(PIN_STATES).filter(([s]) => s !== 'pulldown' || GPIO[doc.components[g.component]!.kind]!.pulldown)
  const reads = g.reads && READS[g.reads]
  return (
    <label className="control"><span>{label}{reads && <small title={reads[1]}>{reads[0]}</small>}</span>
      <select value={g.state} onChange={(e) => commit(updateComponent(doc, g.component, { props: { [`pin:${g.pin}`]: e.target.value as PinState } }))}>
        {states.map(([state, name]) => <option key={state} value={state}>{name}</option>)}
      </select>
    </label>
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
      <input id={id} type="range" min={0} max={100} value={at} onPointerUp={apply} onKeyUp={apply} onBlur={apply}
        onChange={(e) => useEditor.setState({ tuned: updateComponent(useEditor.getState().doc, c.id, { props: { position: e.target.valueAsNumber / 100 } }) })} />
    </div>
  )
}

/** What the user acts on: GPIO, switches, potentiometers. Those of one part, or all of them. */
export function Controls({ doc, sim, only }: { doc: SchematicDoc; sim: Simulation; only?: Id }) {
  const mine = (id: Id) => only === undefined || id === only
  const parts = Object.values(doc.components).filter((c) => mine(c.id))
  const gpios = sim.gpios.filter((g) => mine(g.component))
  const boards = new Set(gpios.map((g) => g.component)).size
  const contacts = parts.filter((c) => c.kind === 'button' || c.kind === 'switch')
  const pots = parts.filter((c) => c.kind === 'potentiometer')
  if (!gpios.length && !contacts.length && !pots.length) return null
  return (
    <div className="controls">
      {gpios.map((g) => <Gpio key={`${g.component}/${g.pin}`} doc={doc} gpio={g} label={boards > 1 ? `${doc.components[g.component]!.ref} ${g.name}` : g.name} />)}
      {contacts.map((c) => <Contact key={c.id} c={c} />)}
      {pots.map((c) => <Slider key={c.id} c={c} />)}
    </div>
  )
}

/** Voltage, current and power of the selected part. */
export function Measures({ doc, sim, c }: { doc: SchematicDoc; sim: Simulation; c: Component }) {
  if (sim.problem) return <p className="note">{sim.problem}</p>
  if (sim.skipped.includes(c.id)) return <p className="note">Pas de modèle électrique : ce composant est ignoré par la simulation.</p>
  const m = measureOf(sim, doc, c)
  const rows: [string, string][] = m
    ? [['Tension', m.volts === null ? 'en l’air' : formatVolts(Math.abs(m.volts))], ['Courant', formatAmps(m.amps)],
      ...(m.volts === null ? [] : [['Puissance', formatQuantity(Math.round(Math.abs(m.volts * m.amps) * 1e6) / 1e6, 'W')] as [string, string]])]
    : sim.lights.has(c.id) ? [['Courant', lightWords(sim, c.id)]] : []
  return rows.length > 0 && <dl className="measures">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
}

/** Shown in place of the selection when nothing is selected. */
export function SimulationPanel({ sim }: { sim: Simulation }) {
  const doc = useEditor((s) => s.doc)
  const lights = [...sim.lights].flatMap(([id, levels]) => (doc.components[id] ? [{ c: doc.components[id], ...lightOf(doc.components[id], levels) }] : []))
  const skipped = sim.skipped.filter((id) => doc.components[id])
  return (
    <aside className="inspector simulation" data-overlay aria-label="Simulation">
      <h2>Simulation</h2>
      {sim.problem && <p className="problem" role="alert">{sim.problem}</p>}
      {sim.warnings.map((w) => <button key={w.text} type="button" className="problem" onClick={() => select([w.component])}>{w.text}</button>)}
      <Controls doc={doc} sim={sim} />
      {lights.length > 0 && (
        <ul className="lights">
          {lights.map(({ c, color, level }) => (
            <li key={c.id}><i style={level ? { background: color, boxShadow: `0 0 8px ${color}` } : undefined} />
              <button type="button" onClick={() => select([c.id])}>{c.ref}</button><span>{lightWords(sim, c.id)}</span></li>
          ))}
        </ul>
      )}
      {skipped.length > 0 && (
        <details><summary>{skipped.length > 1 ? `${skipped.length} composants non simulés` : '1 composant non simulé'}</summary>
          <ul className="net-pins">{skipped.map((id) => <li key={id}><button type="button" onClick={() => select([id])}>{describePart(doc, id)}</button></li>)}</ul>
          <p className="note">Ils n’ont pas de modèle électrique : leurs sorties restent coupées et leur consommation n’est pas comptée.</p>
        </details>
      )}
      {!sim.problem && <p className="note">Circuit stabilisé, avec des valeurs typiques : un vrai montage peut s’en écarter un peu.</p>}
    </aside>
  )
}
