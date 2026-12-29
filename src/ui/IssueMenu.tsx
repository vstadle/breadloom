import { useMemo, useRef } from 'react'
import { findIssues, ignoreIssue, restoreIssue, type Issue, type Level } from '../checks/issues.ts'
import { showIssue } from '../editor/actions.ts'
import { commit, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'

const LEVELS: readonly (readonly [Level, string])[] = [['error', 'À corriger'], ['warning', 'À vérifier'], ['info', 'Bon à savoir']]

/** What looks wrong in the circuit, always up to date. */
export function IssueMenu() {
  const menu = useRef<HTMLDivElement>(null)
  const doc = useEditor((s) => s.doc)
  const all = useMemo(() => findIssues(doc), [doc])
  const issues = all.filter((i) => !doc.ignoredIssues.includes(i.id))
  const ignored = all.filter((i) => doc.ignoredIssues.includes(i.id))
  const count = issues.length ? `${issues.length} alerte${issues.length > 1 ? 's' : ''}` : 'Aucune alerte'

  const row = (issue: Issue, action: string, change: typeof ignoreIssue) => (
    <li key={issue.id} className={issue.level}>
      <button type="button" className="issue" onClick={() => { menu.current?.hidePopover(); showIssue(issue) }}>
        <strong>{issue.title}</strong><small>{issue.detail}</small>
      </button>
      <button type="button" className="aside" aria-label={`${action} : ${issue.title}`} onClick={() => commit(change(useEditor.getState().doc, issue.id))}>{action}</button>
    </li>
  )
  return (
    <>
      <button type="button" className={`bar-button text alerts ${issues[0]?.level ?? 'none'}`} popoverTarget="issue-menu" title="Contrôle du circuit">
        <Icon name={issues.length ? 'alert' : 'check'} size={17} /> {count}
      </button>
      <div id="issue-menu" className="menu right issues" popover="auto" ref={menu} role="group" aria-label="Alertes">
        <div className="menu-list">
          {!issues.length && <p className="empty">Rien à signaler sur ce circuit.</p>}
          {LEVELS.map(([level, title]) => {
            const found = issues.filter((i) => i.level === level)
            return found.length > 0 && <section key={level}><p className="menu-title">{title}</p><ul>{found.map((i) => row(i, 'Ignorer', ignoreIssue))}</ul></section>
          })}
          {ignored.length > 0 && <details><summary>{ignored.length > 1 ? `${ignored.length} alertes ignorées` : '1 alerte ignorée'}</summary><ul>{ignored.map((i) => row(i, 'Rétablir', restoreIssue))}</ul></details>}
        </div>
        <p className="note">Ces contrôles ne voient pas tout : relis ton montage avant de le brancher.</p>
      </div>
    </>
  )
}
