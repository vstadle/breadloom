import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { emptyDoc } from '../core/doc.ts'
import { fileName } from '../export/page.ts'
import { undo, useEditor, type Sheet } from '../store/editor.ts'
import { loadDoc } from '../store/view.ts'
import { noteCrash } from '../store/storage.ts'

interface Props {
  /** What is shown instead. `again` tries to draw the rest again. */
  readonly instead: (again: () => void) => ReactNode
  /** When one of these changes, it is worth another try. */
  readonly on?: readonly unknown[]
  readonly onCrash?: () => void
  readonly children: ReactNode
}
interface State {
  readonly crashed: boolean
  readonly on: readonly unknown[]
}

/** Without it, an error in the drawing of anything empties the whole page. Only a class can do this in React. */
class Boundary extends Component<Props, State> {
  override state: State = { crashed: false, on: this.props.on ?? [] }
  static getDerivedStateFromError = (): Partial<State> => ({ crashed: true })
  static getDerivedStateFromProps = ({ on = [] }: Props, state: State): State | null => (on.some((v, i) => v !== state.on[i]) ? { crashed: false, on } : null)
  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(error, info.componentStack)
    this.props.onCrash?.()
  }
  override render(): ReactNode {
    return this.state.crashed ? this.props.instead(() => this.setState({ crashed: false })) : this.props.children
  }
}

const MIDDLE: CSSProperties = { display: 'grid', placeContent: 'center', height: '100%', background: 'var(--sheet)' }
const TEXT: CSSProperties = { maxWidth: 460, marginBottom: 20, lineHeight: 1.5 }

/** Around one view: the menus, the exports and the other view go on working, and so does Ctrl + Z, which often repairs it. */
export function SafeSheet({ sheet, children }: { sheet: Sheet; children: ReactNode }) {
  const shown = useEditor((s) => s.draft ?? s.doc)
  const front = useEditor((s) => s.sheet === sheet)
  const canUndo = useEditor((s) => s.past.length > 0)
  return (
    <Boundary on={[shown, front]} instead={(again) => (
      <div role="alert" inert={!front} style={MIDDLE}>
        <div className="dialog-body">
          <h2>Cette vue n’a pas pu être dessinée.</h2>
          <p style={TEXT}>Ton schéma est toujours là. {canUndo ? 'Annule ta dernière action, ou passe' : 'Réessaie, ou passe'} à l’autre vue.</p>
          <div className="dialog-actions">
            <button type="button" onClick={again}>Réessayer</button>
            {canUndo && <button type="button" className="primary" onClick={undo}>Annuler la dernière action</button>}
          </div>
        </div>
      </div>
    )}>{children}</Boundary>
  )
}

function download(): void {
  const { doc } = useEditor.getState()
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' }))
  Object.assign(document.createElement('a'), { href: url, download: fileName(doc.name, null, 'json') }).click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000) // the browser may still be reading it
}

/** Around the whole application. */
export function SafeApp({ children }: { children: ReactNode }) {
  const startOver = (again: () => void) => () => {
    loadDoc(emptyDoc('Nouveau schéma'))
    useEditor.setState({ moduleDialog: false, helpDialog: false }) // it may have stopped in one of them
    again()
  }
  return (
    <Boundary onCrash={() => void noteCrash().catch(() => undefined)} instead={(again) => (
      <div role="alert" style={MIDDLE}>
        <div className="dialog-body">
          <h2>BreadLoom s’est arrêté.</h2>
          <p style={TEXT}>Recharge la page pour continuer. Si ça recommence, télécharge ce schéma pour en garder une copie, puis ouvres-en un nouveau : celui-ci restera dans « Mes schémas ».</p>
          <div className="dialog-actions" style={{ flexWrap: 'wrap' }}>
            <button type="button" onClick={startOver(again)}>Ouvrir un nouveau schéma</button>
            <button type="button" onClick={download}>Télécharger ce schéma (.json)</button>
            <button type="button" className="primary" onClick={() => location.reload()}>Recharger la page</button>
          </div>
        </div>
      </div>
    )}>{children}</Boundary>
  )
}
