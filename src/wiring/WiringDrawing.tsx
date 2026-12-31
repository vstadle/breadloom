import { useMemo, type ReactNode } from 'react'
import type { Id } from '../core/types.ts'
import { passes } from '../layers/passes.tsx'
import type { Seen } from '../layers/seen.ts'
import { drawingOrder, type WiringNets } from './nets.ts'
import { BoardView, JumperView, PartView, PlugView } from './views.tsx'

/** What only helps while editing. */
interface Editing {
  readonly selection: ReadonlySet<Id>
  readonly ghost: Id | null
  /** Of the whole circuit. */
  readonly nets: WiringNets
  /** Nets under the pointer. */
  readonly lit: ReadonlySet<string>
  /** Between the breadboards and what is plugged into them. */
  readonly holes: ReactNode
  /** The simulation, just over the wires and over everything. */
  readonly current: (on: (id: Id) => boolean) => ReactNode
  readonly above: (on: (id: Id) => boolean) => ReactNode
}

/** The real parts, on the screen and in the exports: the order in which things lie over each other is written here only. */
export function WiringDrawing({ seen, faintness, editing }: { seen: Seen; faintness: number; editing?: Editing }) {
  const { doc } = seen
  const { selection, ghost = null, nets, lit } = editing ?? {}
  const order = useMemo(() => drawingOrder(doc, ghost), [doc, ghost])
  const part = (id: Id) => (
    <PartView key={id === ghost ? 'ghost' : id} component={doc.components[id]!} at={doc.wiring.parts[id]!} modules={doc.customModules} selected={selection?.has(id)} ghost={id === ghost} />
  )
  return (
    <>
      {passes(seen, faintness, (on) => Object.values(doc.wiring.boards).filter((b) => on(b.id))
        .map((b) => <BoardView key={b.id === ghost ? 'ghost' : b.id} board={b} selected={selection?.has(b.id)} ghost={b.id === ghost} />), selection)}
      {editing?.holes}
      {passes(seen, faintness, (on) => (
        <>
          {order.back.filter(on).map(part)}
          {Object.values(doc.wiring.wires).filter((w) => on(w.id)).map((w) => <JumperView key={w.id} wire={w} selected={selection?.has(w.id)} lit={lit?.has(nets!.ofWire.get(w.id)!)} />)}
          {editing?.current(on)}
          {order.front.filter(on).map(part)}
          {order.plugs.filter(({ wire }) => on(wire.id)).map(({ wire, at }, i) => <PlugView key={`${wire.id}/${i}`} wire={wire} at={at} />)}
          {editing?.above(on)}
        </>
      ), selection)}
    </>
  )
}
