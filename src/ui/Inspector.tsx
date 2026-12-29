import { useMemo, useState } from 'react'
import { boundsOf, defOf, MAX_CONNECTOR_PINS } from '../catalog/index.ts'
import { updateComponent } from '../core/commands.ts'
import { computeNets, pinKey, type Net, type Netlist } from '../core/nets.ts'
import type { Component, Id, SchematicDoc, Wire } from '../core/types.ts'
import { bringToFront, describe, duplicate, labelAt, mirror, remove, renameNet, rotate, setRef, setValue } from '../editor/actions.ts'
import { commit, select, toScreen, useEditor } from '../store/editor.ts'
import { WIRE_COLORS } from '../wiring/colors.ts'
import { BOARDS } from '../wiring/boards.ts'
import { recolor } from '../wiring/edit.ts'
import { partRect, realPart } from '../wiring/footprints.ts'
import { isFront, wiringNets } from '../wiring/nets.ts'
import { netVolts, pinVolts, useSimulation } from '../simulation/readings.ts'
import type { Simulation } from '../simulation/simulate.ts'
import { Icon } from './Icon.tsx'
import { Controls, Measures, SimulationPanel } from './SimulationPanel.tsx'

function TextField({ label, value, onApply, hint }: { label: string; value: string; onApply: (v: string) => string | null; hint?: string }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const apply = () => {
    if (text !== null && text !== value) {
      const problem = onApply(text)
      setError(problem)
      if (problem) return
    }
    setText(null)
  }
  return (
    <label className="form-row">
      <span>{label}</span>
      <input value={text ?? value} placeholder={hint} aria-invalid={error !== null} onChange={(e) => { setText(e.target.value); setError(null) }} onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply()
          if (e.key === 'Escape') { setText(null); setError(null); e.currentTarget.blur() }
          e.stopPropagation()
        }} />
      {error && <em role="alert">{error}</em>}
    </label>
  )
}

/** Names the other end of a net in a few words. */
function netSummary(net: Net, self: Id): string {
  const others = net.pins.filter((p) => p.component !== self)
  if (net.named) return net.name
  if (others.length === 0) return ''
  return others.length === 1 ? describe(others[0]!.component) : `${others.length} broches`
}

function ComponentPanel({ doc, c, nets, sim }: { doc: SchematicDoc; c: Component; nets: Netlist; sim: Simulation | null }) {
  const def = defOf(doc, c.kind)
  const connector = c.kind.startsWith('conn:')
  const credit = realPart(doc, c.kind)?.credit
  return (
    <>
      <h2>{def.name}</h2>
      {sim && !def.netName && <><Measures doc={doc} sim={sim} c={c} /><Controls doc={doc} sim={sim} only={c.id} /></>}
      {!def.netName && <TextField key={`ref-${c.id}`} label="Repère" value={c.ref} onApply={(v) => setRef(c.id, v)} />}
      {def.value.type === 'choice' ? (
        <label className="form-row"><span>Couleur</span>
          <select value={c.value} onChange={(e) => setValue(c.id, e.target.value)}>{def.value.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        </label>
      ) : def.value.type !== 'none' && (
        <TextField key={`value-${c.id}`} label={def.netName ? 'Nom' : def.value.type === 'quantity' ? `Valeur (${def.value.unit})` : 'Valeur'} value={c.value} onApply={(v) => setValue(c.id, v)} />
      )}
      {connector && (
        <label className="form-row"><span>Broches</span>
          <input type="number" min={1} max={MAX_CONNECTOR_PINS} value={def.pins.length} onChange={(e) => commit(updateComponent(doc, c.id, { kind: `conn:${e.target.valueAsNumber}` }))} />
        </label>
      )}
      {!def.netName && (
        <table>
          <tbody>
            {def.pins.map((p) => {
              const net = nets.nets[nets.ofPin.get(pinKey(c.id, p.id))!]!
              const to = netSummary(net, c.id)
              return <tr key={p.id}><th scope="row">{p.name}{p.number && p.number !== p.name && p.number !== p.id ? ` (${p.number})` : ''}</th><td className={to ? '' : 'muted'}>{to || 'libre'}</td>{sim && !sim.problem && <td className="volts">{to ? pinVolts(sim, doc, c.id, p.id) : ''}</td>}</tr>
            })}
          </tbody>
        </table>
      )}
      {credit && (
        <p className="note credit">
          Dessin : {[credit.author, credit.source].filter((t, i, all) => t && all.indexOf(t) === i).join(', ')}{credit.license && ` · ${credit.license}`}
          {credit.url && <> · <a href={credit.url} target="_blank" rel="noreferrer">source</a></>}
        </p>
      )}
    </>
  )
}

/** Voltage of the selected wire. */
const Volts = ({ sim, net }: { sim: Simulation | null; net: number | undefined }) =>
  sim && !sim.problem && <dl className="measures"><div><dt>Tension</dt><dd>{netVolts(sim, net)}</dd></div></dl>

function WirePanel({ wire, nets, sim }: { wire: Wire; nets: Netlist; sim: Simulation | null }) {
  const net = nets.nets[nets.ofWire.get(wire.id)!]!
  const ends = [wire.points[0]!, wire.points.at(-1)!]
  const labelled = ends.find((p) => labelAt(p))
  const at = labelled ?? ends[0]!
  return (
    <>
      <h2>Fil {net.named ? net.name : ''}</h2>
      <Volts sim={sim} net={net.index} />
      <TextField key={wire.id} label="Nom du fil" value={labelAt(at)} hint="ex. SDA" onApply={(v) => { renameNet(at, v); return null }} />
      <p className="note">Deux fils qui portent le même nom sont reliés.</p>
      <ul className="net-pins">
        {net.pins.map((p) => <li key={`${p.component}/${p.pin.id}`}><button type="button" onClick={() => select([p.component])}>{describe(p.component)}</button> {p.pin.name}</li>)}
      </ul>
    </>
  )
}

/** Wires of the wiring view: their color, and what they connect. */
function JumperPanel({ doc, ids, sim }: { doc: SchematicDoc; ids: ReadonlySet<Id>; sim: Simulation | null }) {
  const wires = [...ids].map((id) => doc.wiring.wires[id]!)
  const nets = wiringNets(doc)
  const legs = wires.length === 1 ? nets.pinsOf.get(nets.ofWire.get(wires[0]!.id)!) ?? [] : []
  const pins = [...new Map(legs.map((l) => [pinKey(l.component, l.pin), l])).values()]
  return (
    <>
      <h2>{wires.length > 1 ? `${wires.length} fils` : 'Fil'}</h2>
      {legs[0] && <Volts sim={sim} net={computeNets(doc).ofPin.get(pinKey(legs[0].component, legs[0].pin))} />}
      <div className="swatches" role="group" aria-label="Couleur du fil">
        {Object.entries(WIRE_COLORS).map(([name, c]) => (
          <button key={name} type="button" title={c.label} aria-label={c.label} aria-pressed={wires.every((w) => w.color === name)}
            style={{ background: c.core, borderColor: c.edge }} onClick={() => commit(recolor(doc, ids, name))} />
        ))}
      </div>
      {pins.length > 0 && (
        <ul className="net-pins">
          {pins.map((l) => <li key={pinKey(l.component, l.pin)}><button type="button" onClick={() => select([l.component])}>{describe(l.component)}</button> {defOf(doc, doc.components[l.component]!.kind).pins.find((p) => p.id === l.pin)!.name}</li>)}
        </ul>
      )}
    </>
  )
}

export function Inspector() {
  const doc = useEditor((s) => s.doc)
  const selection = useEditor((s) => s.selection)
  const busy = useEditor((s) => s.draft !== null)
  const wiring = useEditor((s) => s.sheet === 'wiring')
  const nets = useMemo(() => computeNets(doc), [doc])
  const sim = useSimulation()
  const covered = useEditor((s) => {
    // Move to the other side when the panel would hide a selected part.
    const { view, size } = s
    return [...s.selection].some((id) => {
      const c = s.doc.components[id]
      if (!c) return false
      const at = s.doc.wiring.parts[id]
      const r = s.sheet === 'wiring' && at ? partRect(s.doc, c.kind, at) : boundsOf(s.doc, c)
      const corner = toScreen(view, { x: r.x2, y: r.y1 })
      return corner.x > size.width - 268 && corner.y < 420
    })
  })
  if (selection.size === 0) return sim && <SimulationPanel sim={sim} />
  if (busy) return null
  const only = selection.size === 1 ? [...selection][0]! : null
  const component = only ? doc.components[only] : undefined
  const wire = only ? doc.wires[only] : undefined
  const label = only ? doc.labels[only] : undefined
  const board = only ? doc.wiring.boards[only] : undefined
  const parts = wiring ? [...selection].filter((id) => doc.wiring.parts[id]) : []
  const inFront = parts.every((id) => isFront(doc, id))
  const allJumpers = [...selection].every((id) => doc.wiring.wires[id])
  const hasParts = [...selection].some((id) => doc.components[id] || doc.wiring.boards[id])
  return (
    <aside className={`inspector${covered ? ' left' : ''}`} data-overlay aria-label="Sélection">
      {component ? <ComponentPanel doc={doc} c={component} nets={nets} sim={sim} />
        : allJumpers ? <JumperPanel doc={doc} ids={selection} sim={sim} />
        : board ? <><h2>{BOARDS[board.kind].name}</h2><p className="note">Les cinq trous d’une même colonne sont reliés.{BOARDS[board.kind].rails.length > 0 && ' Les rails + et − le sont sur toute la longueur.'}</p></>
        : wire ? <WirePanel wire={wire} nets={nets} sim={sim} />
        : label ? <><h2>Étiquette</h2><TextField key={label.id} label="Nom du fil" value={label.name} onApply={(v) => { renameNet(label.pos, v); return null }} /></>
        : <h2>{selection.size > 1 ? `${selection.size} éléments` : 'Broche non utilisée'}</h2>}
      <div className="actions">
        {hasParts && <button type="button" onClick={rotate} title="Tourner (R)"><Icon name="rotate" /> Tourner</button>}
        {hasParts && !wiring && <button type="button" onClick={mirror} title="Miroir (M)"><Icon name="mirror" /> Miroir</button>}
        {hasParts && <button type="button" onClick={duplicate} title="Dupliquer (Ctrl+D)"><Icon name="copy" /> Dupliquer</button>}
        {parts.length > 0 && (
          <button type="button" className="wide" onClick={() => bringToFront(!inFront)} title={inFront ? 'Les fils passeront devant' : 'Les fils passeront derrière'}>
            <Icon name="layers" /> {inFront ? 'Mettre à l’arrière-plan' : 'Mettre au premier plan'}
          </button>
        )}
        <button type="button" className="danger" onClick={remove} title="Supprimer (Suppr)"><Icon name="trash" /> Supprimer</button>
      </div>
    </aside>
  )
}
