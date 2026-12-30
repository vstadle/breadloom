import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { findIssues, ignoreIssue, restoreIssue, type Issue, type Level } from '../checks/issues.ts'
import { showIssue } from '../editor/actions.ts'
import { SHAKE } from '../motion/acts.ts'
import { useLeaving } from '../motion/lists.ts'
import { play } from '../motion/motion.ts'
import { commit, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'
import { growFromButton } from './menu.ts'

const LEVELS: readonly (readonly [Level, string])[] = [['error', 'À corriger'], ['warning', 'À vérifier'], ['info', 'Bon à savoir']]

/** What looks wrong in the circuit, always up to date. */
export function IssueMenu() {
  const menu = useRef<HTMLDivElement>(null)
  const doc = useEditor((s) => s.doc)
  const all = useMemo(() => findIssues(doc), [doc])
  const issues = all.filter((i) => !doc.ignoredIssues.includes(i.id))
  const ignored = all.filter((i) => doc.ignoredIssues.includes(i.id))
  const count = issues.length ? `${issues.length} alerte${issues.length > 1 ? 's' : ''}` : 'Aucune alerte'

  // A new alert shakes the button once. Those of a schematic that has just been opened are not news.
  const button = useRef<HTMLButtonElement>(null)
  const known = useRef<{ readonly doc: string; readonly ids: ReadonlySet<string> } | null>(null)
  useEffect(() => {
    const ids = new Set(issues.map((i) => i.id)), last = known.current
    if (last?.doc === doc.id && issues.some((i) => !last.ids.has(i.id))) play(button.current!.querySelector('.icon')!, 'alert', SHAKE, 'base', { easing: 'ease-out' })
    known.current = { doc: doc.id, ids }
  })

  // An ignored alert fades, then the others close the gap. Where they were is read at the click: the menu grows and scrolls.
  const list = useRef<HTMLDivElement>(null)
  const places = useRef<ReadonlyMap<Element, number> | null>(null)
  const listed = useLeaving(issues, (i) => i.id)
  const rowTops = () => new Map([...list.current!.querySelectorAll('li, .menu-title, details')].map((r) => [r, r.getBoundingClientRect().top] as const))
  useLayoutEffect(() => {
    if (places.current) for (const [r, top] of rowTops()) {
      const before = places.current.get(r)
      if (before !== undefined && before !== top) play(r, 'glide', { translate: `0 ${before - top}px` }, 'quick')
    }
    places.current = null
  }, [listed.length])

  const row = (issue: Issue, action: string, change: typeof ignoreIssue, leaving = false) => (
    <li key={issue.id} className={`${issue.level}${leaving ? ' leaving' : ''}`} inert={leaving}>
      <button type="button" className="issue" onClick={() => { menu.current?.hidePopover(); showIssue(issue) }}>
        <strong>{issue.title}</strong><small>{issue.detail}</small>
      </button>
      <button type="button" className="aside" aria-label={`${action} : ${issue.title}`} onClick={() => {
        places.current = rowTops()
        commit(change(useEditor.getState().doc, issue.id))
      }}>{action}</button>
    </li>
  )
  return (
    <>
      <button ref={button} type="button" className={`bar-button text alerts ${issues[0]?.level ?? 'none'}`} popoverTarget="issue-menu" title="Contrôle du circuit">
        <Icon name={issues.length ? 'alert' : 'check'} size={17} /> {count}
      </button>
      <div id="issue-menu" className="menu right issues" popover="auto" ref={menu} onBeforeToggle={growFromButton} role="group" aria-label="Alertes">
        <div className="menu-list" ref={list}>
          {!issues.length && <p className="empty">Rien à signaler sur ce circuit.</p>}
          {LEVELS.map(([level, title]) => {
            const found = listed.filter((s) => s.item.level === level)
            return found.length > 0 && <section key={level}><p className="menu-title">{title}</p><ul>{found.map((s) => row(s.item, 'Ignorer', ignoreIssue, s.leaving))}</ul></section>
          })}
          {ignored.length > 0 && <details><summary>{ignored.length > 1 ? `${ignored.length} alertes ignorées` : '1 alerte ignorée'}</summary><ul>{ignored.map((i) => row(i, 'Rétablir', restoreIssue))}</ul></details>}
        </div>
        <p className="note">Ces contrôles ne voient pas tout : relis ton montage avant de le brancher.</p>
      </div>
    </>
  )
}
