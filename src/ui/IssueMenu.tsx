import { useEffect, useMemo, useRef } from 'react'
import { flushSync } from 'react-dom'
import { findIssues, ignoreIssue, restoreIssue } from '../checks/issues.ts'
import type { Issue, Level } from '../checks/issue.ts'
import { showIssue } from '../editor/actions.ts'
import { SHAKE } from '../motion/acts.ts'
import { useLeaving } from '../motion/lists.ts'
import { play } from '../motion/motion.ts'
import { commit, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'
import { growFromButton, useClosingGap } from './menu.ts'

const LEVELS: readonly (readonly [Level, string])[] = [['error', 'À corriger'], ['warning', 'À vérifier'], ['info', 'Bon à savoir']]

/** Alerts in the list. Nobody reads more, and a file made to harm can have a hundred thousand. */
const SHOWN = 200

/** What looks wrong in the circuit, always up to date. */
export function IssueMenu() {
  const menu = useRef<HTMLDivElement>(null)
  const doc = useEditor((s) => s.doc)
  const all = useMemo(() => findIssues(doc), [doc])
  const [issues, ignored] = useMemo(() => {
    const left = new Set(doc.ignoredIssues)
    return [all.filter((i) => !left.has(i.id)), all.filter((i) => left.has(i.id))]
  }, [all, doc.ignoredIssues])
  const noun = issues.length > 1 ? 'alertes' : 'alerte'

  // A new alert shakes the button once. Those of a schematic that has just been opened are not news.
  const button = useRef<HTMLButtonElement>(null)
  const known = useRef<{ readonly doc: string; readonly ids: ReadonlySet<string> } | null>(null)
  useEffect(() => {
    const ids = new Set(issues.map((i) => i.id)), last = known.current
    if (last?.doc === doc.id && issues.some((i) => !last.ids.has(i.id))) play(button.current!.querySelector('.icon')!, 'alert', SHAKE, 'base', { easing: 'ease-out' })
    known.current = { doc: doc.id, ids }
  })

  // An ignored alert fades, then the others close the gap.
  const list = useRef<HTMLDivElement>(null)
  const listed = useLeaving(useMemo(() => issues.slice(0, SHOWN), [issues]), (i) => i.id)
  const holdPlaces = useClosingGap(list, 'li, .menu-title, details', listed.length)

  /** The row that is used goes away with the keyboard on it: the next one takes it, or the one before. */
  const alter = (used: HTMLElement, change: typeof ignoreIssue, id: string) => {
    const stops = () => [...list.current!.querySelectorAll<HTMLElement>('.issue, summary')]
    const here = (el: HTMLElement) => el.isConnected && !el.closest('[inert]')
    const before = stops(), at = before.indexOf(used)
    holdPlaces()
    flushSync(() => commit(change(useEditor.getState().doc, id)))
    ;([...before.slice(at + 1), ...before.slice(0, at).reverse()].find(here) ?? stops().find(here))?.focus()
  }
  const row = (issue: Issue, action: string, change: typeof ignoreIssue, leaving = false) => (
    <li key={issue.id} className={`${issue.level}${leaving ? ' leaving' : ''}`} inert={leaving}>
      <button type="button" className="menu-item issue" onClick={() => { menu.current?.hidePopover(); showIssue(issue) }}>
        <strong>{issue.title}</strong><small>{issue.detail}</small>
      </button>
      <button type="button" className="menu-item aside" aria-label={`${action} : ${issue.title}`} onClick={(e) => alter(e.currentTarget.previousElementSibling as HTMLElement, change, issue.id)}>{action}</button>
    </li>
  )
  return (
    <>
      <button ref={button} type="button" className={`bar-button text alerts ${issues[0]?.level ?? 'none'}`} popoverTarget="issue-menu" title={`Contrôle du circuit : ${issues.length || 'aucune'} ${noun}`}>
        <Icon name={issues.length ? 'alert' : 'check'} size={17} />{issues.length ? <span>{issues.length}<span className="long"> {noun}</span></span> : <span className="long">Aucune alerte</span>}
      </button>
      <div id="issue-menu" className="menu right issues" popover="auto" ref={menu} onBeforeToggle={growFromButton} role="group" aria-label="Alertes">
        <div className="menu-list" ref={list}>
          {!issues.length && <p className="empty">Rien à signaler sur ce circuit.</p>}
          {LEVELS.map(([level, title]) => {
            const found = listed.filter((s) => s.item.level === level)
            return found.length > 0 && <section key={level}><p className="menu-title">{title}</p><ul>{found.map((s) => row(s.item, 'Ignorer', ignoreIssue, s.leaving))}</ul></section>
          })}
          {issues.length > SHOWN && <p className="empty">Et {issues.length - SHOWN} autres, après celles-ci.</p>}
          {ignored.length > 0 && <details><summary>{ignored.length > 1 ? `${ignored.length} alertes ignorées` : '1 alerte ignorée'}</summary><ul>{ignored.slice(0, SHOWN).map((i) => row(i, 'Rétablir', restoreIssue))}</ul></details>}
        </div>
        <p className="note">Ces contrôles ne voient pas tout&nbsp;: relis ton montage avant de le brancher.</p>
      </div>
    </>
  )
}
