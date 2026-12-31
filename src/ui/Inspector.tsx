import { useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { defOf, MAX_CONNECTOR_PINS } from '../catalog/index.ts'
import { computeNets, pinKey, type Net, type Netlist } from '../core/nets.ts'
import { MAX_TEXT } from '../core/text.ts'
import type { Component, Id, SchematicDoc, Wire, WireGroup } from '../core/types.ts'
import { bringToFront, describe, duplicate, groupSelection, labelAt, mirror, remove, renameNet, rotate, setRef, setValue, ungroupSelection } from '../editor/actions.ts'
import { groupOf, membersOf, renameGroup, wireOf } from '../layers/groups.ts'
import { chosenLayer, followerOf, layerOf, MAX_LAYER_NAME, movable, moveToLayer, NO_LAYER } from '../layers/layers.ts'
import { modelsOf } from '../parts/index.ts'
import { commit, select, useEditor } from '../store/editor.ts'
import { WIRE_COLORS } from '../wiring/colors.ts'
import { BOARDS } from '../wiring/boards.ts'
import { recolor } from '../wiring/edit.ts'
import { realPart } from '../wiring/footprints.ts'
import { changeKind } from '../wiring/model.ts'
import { isFront, wiringNets } from '../wiring/nets.ts'
import { boardWords } from '../wiring/words.ts'
import { netVolts, pinVolts, useSimulation } from '../simulation/readings.ts'
import type { Simulation } from '../simulation/simulate.ts'
import { endsOf } from '../core/wires.ts'
import { Icon } from './Icon.tsx'
import { Live, Pill, useTurn } from './Moving.tsx'
import { Controls, Measures, SimulationPanel } from './SimulationPanel.tsx'

function TextField({ label, value, onApply, hint, max }: {
  label: string; value: string; onApply: (v: string) => string | null; hint?: string
  /** Longest text. None for the name of a wire, which is refused whole: cut, two long ones could become the same, and join. */
  max?: number
}) {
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
      <input value={text ?? value} placeholder={hint} maxLength={max} aria-invalid={error !== null} onChange={(e) => { setText(e.target.value); setError(null) }} onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply()
          if (e.key === 'Escape') {
            flushSync(() => { setText(null); setError(null) }) // before the field is left, which applies what it holds
            e.currentTarget.blur()
          }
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

/** Changes the model of a part. Its connections stay as they are. */
function setKind(doc: SchematicDoc, id: Id, kind: string): void {
  const next = changeKind(doc, id, kind)
  if (next) commit(next)
  else useEditor.setState({ info: null, notice: 'Pas assez de place à côté de ce composant sur la breadboard. Éloigne d’abord son voisin, puis recommence.' })
}

/**
 * Number of pins. The arrows apply at once. What is typed waits for Enter or for the field to be left: on the way to 12,
 * a connector of 1 pin would lose the wires of all the others.
 */
function PinCount({ count, onApply }: { count: number; onApply: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const typing = useRef(false)
  const apply = (value: string) => {
    const n = Number(value)
    setText(null)
    if (value && n !== count && Number.isInteger(n) && n >= 1 && n <= MAX_CONNECTOR_PINS) onApply(n)
  }
  return (
    <input type="number" min={1} max={MAX_CONNECTOR_PINS} value={text ?? count}
      onPointerDown={() => { typing.current = false }} onBlur={() => { if (text !== null) apply(text) }}
      onKeyDown={(e) => {
        typing.current = !e.key.startsWith('Arrow')
        if (e.key === 'Enter' && text !== null) apply(text)
        if (e.key === 'Escape') setText(null)
      }}
      onChange={(e) => (typing.current ? setText(e.target.value) : apply(e.target.value))} />
  )
}

function ComponentPanel({ doc, c, nets, sim }: { doc: SchematicDoc; c: Component; nets: Netlist; sim: Simulation | null }) {
  const def = defOf(doc, c.kind)
  const connector = c.kind.startsWith('conn:')
  const models = modelsOf(c.kind)
  const credit = realPart(doc, c.kind)?.credit
  return (
    <>
      <h2>{def.name}</h2>
      {sim && !def.netName && <><Measures doc={doc} sim={sim} c={c} /><Controls doc={doc} sim={sim} only={c.id} /></>}
      {!def.netName && <TextField key={`ref-${c.id}`} label="Repère" value={c.ref} max={MAX_TEXT} onApply={(v) => setRef(c.id, v)} />}
      {def.value.type === 'choice' ? (
        <label className="form-row"><span>Couleur</span>
          <select value={c.value} onChange={(e) => setValue(c.id, e.target.value)}>{def.value.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        </label>
      ) : def.value.type !== 'none' && (
        <TextField key={`value-${c.id}`} label={def.netName ? 'Nom' : def.value.type === 'quantity' ? `Valeur (${def.value.unit})` : 'Valeur'} value={c.value} max={def.netName ? undefined : MAX_TEXT} onApply={(v) => setValue(c.id, v)} />
      )}
      {connector && (
        <label className="form-row"><span>Broches</span>
          <PinCount key={c.id} count={def.pins.length} onApply={(n) => setKind(doc, c.id, `conn:${n}`)} />
        </label>
      )}
      {models.length > 0 && (
        <label className="form-row"><span>Broches</span>
          <select value={c.kind} onChange={(e) => setKind(doc, c.id, e.target.value)}>{models.map((m) => <option key={m.kind} value={m.kind}>{m.label}</option>)}</select>
        </label>
      )}
      {!def.netName && (
        <table>
          <tbody>
            {def.pins.map((p) => {
              const net = nets.nets[nets.ofPin.get(pinKey(c.id, p.id))!]!
              const to = netSummary(net, c.id)
              return <tr key={`${c.id}/${p.id}`}><th scope="row">{p.name}{p.number && p.number !== p.name && p.number !== p.id ? ` (${p.number})` : ''}</th><td className={to ? '' : 'muted'}>{to || 'libre'}</td>{sim && !sim.problem && <td className="volts">{to && <Live>{pinVolts(sim, doc, c.id, p.id)}</Live>}</td>}</tr>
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
const Volts = ({ sim, net, of }: { sim: Simulation | null; net: number | undefined; of: Id }) =>
  sim && !sim.problem && <dl className="measures"><div><dt>Tension</dt><dd><Live key={of}>{netVolts(sim, net)}</Live></dd></div></dl>

function WirePanel({ wire, nets, sim }: { wire: Wire; nets: Netlist; sim: Simulation | null }) {
  const net = nets.nets[nets.ofWire.get(wire.id)!]!
  const ends = endsOf(wire)
  const labelled = ends.find((p) => labelAt(p))
  const at = labelled ?? ends[0]!
  return (
    <>
      <h2>Fil {net.named ? net.name : ''}</h2>
      <Volts sim={sim} net={net.index} of={wire.id} />
      <TextField key={wire.id} label="Nom du fil" value={labelAt(at)} hint="ex. SDA" onApply={(v) => { renameNet(at, v); return null }} />
      <p className="note">Deux fils qui portent le même nom sont reliés.</p>
      <ul className="net-pins">
        {net.pins.map((p) => <li key={`${p.component}/${p.pin.id}`}><button type="button" onClick={() => select([p.component])}>{describe(p.component)}</button> {p.pin.name}</li>)}
      </ul>
    </>
  )
}

/** Wires of the wiring view: their color, and what they connect. */
function JumperPanel({ doc, ids, title, sim }: { doc: SchematicDoc; ids: ReadonlySet<Id>; title: string; sim: Simulation | null }) {
  const wires = [...ids].map((id) => doc.wiring.wires[id]!)
  const nets = wiringNets(doc)
  const legs = wires.length === 1 ? nets.pinsOf.get(nets.ofWire.get(wires[0]!.id)!) ?? [] : []
  const pins = [...new Map(legs.map((l) => [pinKey(l.component, l.pin), l])).values()]
  return (
    <>
      <h2>{title}</h2>
      {legs[0] && <Volts sim={sim} of={wires[0]!.id} net={computeNets(doc).ofPin.get(pinKey(legs[0].component, legs[0].pin))} />}
      <div className="swatches" role="group" aria-label="Couleur du fil">
        {Object.entries(WIRE_COLORS).map(([name, c]) => (
          <button key={name} type="button" title={c.label} aria-label={c.label} aria-pressed={wires.every((w) => w.color === name)}
            style={{ background: c.core, borderColor: c.edge }} onClick={() => commit(recolor(doc, ids, name))} />
        ))}
        <Pill at="[aria-pressed='true']" when={wires.map((w) => w.color).join()} className="ring" />
      </div>
      {pins.length > 0 && (
        <ul className="net-pins">
          {pins.map((l) => <li key={pinKey(l.component, l.pin)}><button type="button" onClick={() => select([l.component])}>{describe(l.component)}</button> {defOf(doc, doc.components[l.component]!.kind).pins.find((p) => p.id === l.pin)!.name}</li>)}
        </ul>
      )}
    </>
  )
}

/** Group that the selected wires make up, all of it and nothing else. */
function wholeGroup(doc: SchematicDoc, wires: readonly Wire[]): WireGroup | undefined {
  const group = wires[0] && groupOf(doc, wires[0])
  return group && wires.every((w) => w.group === group.id) && membersOf(doc, group.id).length === wires.length ? group : undefined
}

/** No layer chosen: the wires follow the parts they join, a breadboard those it holds. */
const FOLLOWS = 'follows'

/** Layer of the selected parts, or of the selected wires and breadboards when there is no part among them. */
function LayerField({ doc, ids }: { doc: SchematicDoc; ids: readonly Id[] }) {
  const free = ids.every((id) => followerOf(doc, id))
  const layers = [...new Set(ids.map((id) => (free ? chosenLayer(doc, followerOf(doc, id)!) ?? FOLLOWS : layerOf(doc, id))))]
  return (
    <label className="form-row"><span>Calque</span>
      <select value={layers.length > 1 ? 'several' : layers[0]} onChange={(e) => commit(moveToLayer(doc, ids, e.target.value === FOLLOWS ? null : e.target.value))}>
        {layers.length > 1 && <option value="several" disabled>Plusieurs</option>}
        {free && <option value={FOLLOWS}>Suit les composants</option>}
        <option value={NO_LAYER}>Sans calque</option>
        {doc.layers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
    </label>
  )
}

/** Upper part of the right column: what is selected, or the simulation. */
export function Inspector() {
  const doc = useEditor((s) => s.doc)
  const selection = useEditor((s) => s.selection)
  const wiring = useEditor((s) => s.sheet === 'wiring')
  const nets = useMemo(() => computeNets(doc), [doc])
  const sim = useSimulation()
  const box = useRef<HTMLElement>(null)
  useTurn(box, [...selection].join(), selection.size ? 1 : -1)
  if (selection.size === 0) {
    return sim ? <SimulationPanel sim={sim} />
      : <aside ref={box} className="inspector" aria-label="Sélection"><p className="note">Clique sur un composant ou un fil pour voir ses réglages.</p></aside>
  }
  const only = selection.size === 1 ? [...selection][0]! : null
  const component = only ? doc.components[only] : undefined
  const wire = only ? doc.wires[only] : undefined
  const label = only ? doc.labels[only] : undefined
  const board = only ? doc.wiring.boards[only] : undefined
  const parts = wiring ? [...selection].filter((id) => doc.wiring.parts[id]) : []
  const inFront = parts.every((id) => isFront(doc, id))
  const allJumpers = [...selection].every((id) => doc.wiring.wires[id])
  const hasParts = [...selection].some((id) => doc.components[id] || doc.wiring.boards[id])
  const wires = [...selection].flatMap((id) => wireOf(doc, id) ?? [])
  const onlyWires = wires.length === selection.size
  const group = onlyWires ? wholeGroup(doc, wires) : undefined
  const grouped = onlyWires ? wires.filter((w) => groupOf(doc, w)) : []
  const wireTitle = wires.length === 1 ? 'Fil' : group?.name ?? `${wires.length} fils`
  const layered = doc.layers.length ? movable(doc, selection) : []
  return (
    <aside ref={box} className="inspector" aria-label="Sélection">
      {component ? <ComponentPanel doc={doc} c={component} nets={nets} sim={sim} />
        : allJumpers ? <JumperPanel doc={doc} ids={selection} title={wireTitle} sim={sim} />
        : board ? <><h2>{boardWords(doc, board.id)}</h2><p className="note">Les cinq trous d’une même colonne sont reliés.{BOARDS[board.kind].rails.length > 0 && ' Les rails + et − le sont sur toute la longueur.'}</p></>
        : wire ? <WirePanel wire={wire} nets={nets} sim={sim} />
        : onlyWires ? <h2>{wireTitle}</h2>
        : label ? <><h2>Étiquette</h2><TextField key={label.id} label="Nom du fil" value={label.name} onApply={(v) => { renameNet(label.pos, v); return null }} /></>
        : <h2>{selection.size > 1 ? `${selection.size} éléments` : 'Broche non utilisée'}</h2>}
      {group && (
        <TextField key={group.id} label="Groupe" value={group.name} max={MAX_LAYER_NAME} onApply={(v) => {
          if (!v.trim()) return 'Donne un nom au groupe'
          commit(renameGroup(doc, group.id, v))
          return null
        }} />
      )}
      {layered.length > 0 && <LayerField doc={doc} ids={layered} />}
      <div className="actions">
        {hasParts && <button type="button" onClick={rotate} title="Tourner (R)"><Icon name="rotate" /> Tourner</button>}
        {hasParts && !wiring && <button type="button" onClick={mirror} title="Miroir (M)"><Icon name="mirror" /> Miroir</button>}
        {hasParts && <button type="button" onClick={duplicate} title="Dupliquer (Ctrl + D)"><Icon name="copy" /> Dupliquer</button>}
        {parts.length > 0 && (
          <button type="button" className="wide" onClick={() => bringToFront(!inFront)} title={inFront ? 'Les fils passeront devant' : 'Les fils passeront derrière'}>
            <Icon name="layers" /> {inFront ? 'Mettre à l’arrière-plan' : 'Mettre au premier plan'}
          </button>
        )}
        {onlyWires && wires.length > 1 && !group && <button type="button" className="wide" onClick={groupSelection} title="Un clic les prendra ensuite tous (Ctrl + G)"><Icon name="wire" /> Grouper les fils</button>}
        {grouped.length > 0 && (
          <button type="button" className="wide" onClick={ungroupSelection} title={`${group ? 'Les fils restent en place' : 'Les autres fils restent groupés'} (Ctrl + Maj + G)`}>
            <Icon name="ungroup" /> {group ? 'Dissocier le groupe' : 'Retirer du groupe'}
          </button>
        )}
        <button type="button" className="danger" onClick={remove} title="Supprimer (Suppr)"><Icon name="trash" /> Supprimer</button>
      </div>
    </aside>
  )
}
