import type { ReactNode } from 'react'
import { defOf } from '../catalog/index.ts'
import { key, U } from '../core/geometry.ts'
import { computeNets, type Netlist } from '../core/nets.ts'
import type { Id, Point } from '../core/types.ts'
import { passes } from '../layers/passes.tsx'
import type { Seen } from '../layers/seen.ts'
import { ComponentView } from './SymbolView.tsx'
import { LabelView, WireView } from './WireView.tsx'

/** What only helps while editing. */
interface Editing {
  readonly selection: ReadonlySet<Id>
  readonly ghost: Id | null
  /** Of the whole circuit: a wire isn't loose because its neighbour is hidden. */
  readonly nets: Netlist
  /** Net under the pointer. */
  readonly lit: number | null
  /** The simulation, just over the wires and over everything. */
  readonly current: (on: (id: Id) => boolean) => ReactNode
  readonly above: (on: (id: Id) => boolean) => ReactNode
}

/** The schematic, on the screen and in the exports: the order in which things lie over each other is written here only. */
export function SchematicDrawing({ seen, faintness, editing }: { seen: Seen; faintness: number; editing?: Editing }) {
  const { doc } = seen
  const { selection, ghost, nets, lit = null } = editing ?? {}
  const names = lit === null ? undefined : nets?.nets[lit]?.names
  const isLit = (net: number | undefined) => lit !== null && net === lit
  return passes(seen, faintness, (on, faint) => {
    const at = (p: Point) => (seen.rankAt(p) === 1) === faint
    return (
      <>
        {Object.values(doc.wires).filter((w) => on(w.id)).map((w) => <WireView key={w.id} wire={w} selected={selection?.has(w.id) ?? false} lit={isLit(nets?.ofWire.get(w.id))} />)}
        {editing?.current(on)}
        {computeNets(doc).junctions.filter(at).map((p) => (
          <circle key={key(p)} className={`junction${isLit(nets?.ofPoint.get(key(p))) ? ' lit' : ''}`} cx={p.x * U} cy={p.y * U} r={3.4} />
        ))}
        {Object.values(doc.components).filter((c) => on(c.id)).map((c) => (
          <ComponentView key={c.id === ghost ? 'ghost' : c.id} modules={doc.customModules} component={c} def={defOf(doc, c.kind)} selected={selection?.has(c.id)} ghost={c.id === ghost} />
        ))}
        {Object.values(doc.labels).filter((l) => on(l.id)).map((l) => <LabelView key={l.id} label={l} selected={selection?.has(l.id) ?? false} lit={names?.includes(l.name) ?? false} />)}
        {nets?.openWireEnds.filter((p) => seen.rankAt(p) > 0 && at(p)).map((p) => <rect key={key(p)} className="open-end" x={p.x * U - 3} y={p.y * U - 3} width={6} height={6} />)}
        {Object.entries(doc.noConnects).filter(([id]) => on(id)).map(([id, p]) => (
          <path key={id} data-id={id} className={`no-connect${selection?.has(id) ? ' selected' : ''}`} d={`M${p.x * U - 5} ${p.y * U - 5}l10 10m0 -10l-10 10`} />
        ))}
        {editing?.above(on)}
      </>
    )
  }, selection)
}
