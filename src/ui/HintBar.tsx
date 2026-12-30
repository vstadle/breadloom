import { useLayoutEffect, useRef } from 'react'
import type { Id, SchematicDoc } from '../core/types.ts'
import { onlyWires } from '../editor/actions.ts'
import { underCursor } from '../editor/cursor.ts'
import { withGroups, wireOf } from '../layers/groups.ts'
import { SHAKE } from '../motion/acts.ts'
import { motionOn, play } from '../motion/motion.ts'
import { seenDoc, useEditor, type Mode } from '../store/editor.ts'

function keyboardHint(mode: Mode, selected: boolean, under: string): string {
  if (mode.type === 'place') return 'Flèches : déplacer · Entrée : poser (Maj + Entrée : plusieurs) · R tourner · Échap annuler'
  const at = under && `${under} — `
  if (mode.type === 'wire') return `${at}${mode.from ? 'Entrée : relier, ou faire un coude dans le vide' : 'Entrée : partir d’ici'} · Flèches, N ou P : viser · Échap annuler`
  if (selected) return 'Flèches : déplacer · Entrée : modifier · P : aller à ses broches · R tourner · Suppr effacer · Échap : retrouver le curseur'
  return `${at}Entrée : ${under ? 'choisir ou tracer un fil' : 'ajouter un composant'} · Flèches : bouger · N : composant suivant · P : broche suivante`
}

/** Only wires are selected. Their hint depends on whether they are one, several, or a group. */
function wireHint(doc: SchematicDoc, selection: ReadonlySet<Id>, wiring: boolean, keyboard: boolean): string {
  const [first] = selection
  const group = wireOf(doc, first!)?.group
  const whole = group !== undefined && withGroups(doc, [first!]).size === selection.size && [...selection].every((id) => wireOf(doc, id)!.group === group)
  const one = selection.size === 1
  if (keyboard) return `Flèches : déplacer ${one ? 'le fil' : 'les fils ensemble'} (Maj : plus loin) · ${whole || one ? '' : 'Ctrl + G : grouper · '}Suppr effacer · Échap : retrouver le curseur`
  if (one) return `Glisse le fil pour le déplacer${wiring ? ', ou un de ses bouts pour le brancher ailleurs' : ' · Double-clic : le nommer'} · ${group !== undefined && !whole ? 'Clic : reprendre son groupe · ' : 'Maj + clic : en ajouter un · '}Suppr effacer`
  if (whole) return `Glisse pour déplacer le groupe · ${wiring ? 'Double-clic' : 'Alt + clic'} : prendre un seul fil · Ctrl + Maj + G : dégrouper · Suppr effacer`
  return 'Glisse un de ces fils pour les déplacer ensemble · Ctrl + G : grouper · Suppr effacer'
}

function wiringHint(mode: Mode, selected: boolean, empty: boolean): string {
  if (mode.type === 'place') return 'Clique pour poser : les pattes dans la même colonne de trous sont reliées · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'
  if (mode.type === 'wire') return 'Clique sur un trou ou une broche pour finir · dans le vide pour un coude · Échap annuler'
  if (selected) return 'Glisse pour déplacer, les fils suivent · R tourner · Suppr effacer'
  if (empty) return 'Glisse une breadboard et des composants depuis la gauche, ou double-clique sur la feuille'
  return 'Glisse d’un trou à un autre : poser un fil · Double-clic : ajouter un composant · V : revenir au schéma'
}

/** Below this time between two texts, in milliseconds, they just follow each other: what changes fast must stay readable. */
const CALM = 220

/**
 * The new words slide in while the bar that held the old ones fades over them. Nothing is measured: the browser would lay out
 * the whole page at each change. An error shakes, a piece of news rises.
 */
function useWords(text: string, kind: 'notice' | 'info' | 'hint') {
  const bar = useRef<HTMLParagraphElement>(null), words = useRef<HTMLSpanElement>(null), past = useRef<HTMLParagraphElement>(null)
  const last = useRef({ text, kind, at: -Infinity })
  useLayoutEffect(() => {
    const el = bar.current!, before = last.current
    if (before.text === text) return
    const now = performance.now()
    last.current = { text, kind, at: now }
    if (!motionOn()) return
    if (kind === 'notice') play(el, 'arrive', SHAKE, 'base', { easing: 'ease-out' })
    if (now - before.at < CALM) {
      past.current!.textContent = ''
      return
    }
    if (kind === 'info') play(el, 'arrive', { translate: '0 12px' }, 'lively')
    past.current!.textContent = before.text
    past.current!.classList.toggle('notice', before.kind === 'notice')
    const leaving = play(past.current!, 'leave', [{ opacity: 1 }, { opacity: 0 }], 'press', { duration: 130, easing: 'ease-in', fill: 'forwards' })
    if (leaving) leaving.onfinish = () => { past.current!.textContent = '' }
    play(el, 'appear', { opacity: 0 }, 'press', { duration: 90, easing: 'ease-out' })
    play(words.current!, 'enter', { opacity: 0, translate: '0 9px' }, 'quick', { delay: 60, fill: 'backwards' }) // once the old ones have faded
  }, [text, kind])
  return { bar, words, past }
}

/** One line that always says what can be done now. */
export function HintBar() {
  const mode = useEditor((s) => s.mode)
  const selected = useEditor((s) => s.selection.size)
  const empty = useEditor((s) => Object.keys(s.doc.components).length === 0)
  const notice = useEditor((s) => s.notice)
  const wiring = useEditor((s) => s.sheet === 'wiring')
  const info = useEditor((s) => s.info)
  const simulating = useEditor((s) => s.simulating)
  const cursor = useEditor((s) => s.cursor)
  const under = useEditor((s) => (s.cursor ? underCursor(seenDoc(), s.cursor) : ''))
  const wires = useEditor((s) => (s.mode.type === 'idle' && onlyWires(s.doc, s.selection) ? wireHint(s.doc, s.selection, s.sheet === 'wiring', s.cursor !== null) : null))
  const hint = notice ?? info ?? wires ?? (cursor && keyboardHint(mode, selected > 0, under)) ?? (simulating && mode.type === 'idle' && !selected ? 'Survole un fil ou un composant pour lire ses valeurs · Clique sur un bouton pour l’actionner · S : arrêter' : null) ?? (wiring ? wiringHint(mode, selected > 0, empty) : null) ?? (mode.type === 'place' ? 'Clique pour poser, ou sur un fil pour insérer en série · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'
    : mode.type === 'wire' ? (mode.from ? 'Clique sur une broche ou un fil pour finir · dans le vide pour un coude · double-clic pour ajouter un composant · Échap annuler' : 'Clique où le fil commence · Échap annuler')
    : selected ? 'Glisse pour déplacer, les fils suivent · R tourner · M miroir · Suppr effacer'
    : empty ? 'Double-clique sur la feuille pour ajouter ton premier composant'
    : 'Double-clic : ajouter un composant · Glisse depuis une broche : tracer un fil')
  const { bar, words, past } = useWords(hint, notice ? 'notice' : info ? 'info' : 'hint')
  return (
    <>
      <p ref={bar} className={`hint-bar${notice ? ' notice' : ''}`} role="status"><span ref={words}>{hint}</span></p>
      <p ref={past} className="hint-past" aria-hidden="true" />
    </>
  )
}
