import type { Id, SchematicDoc } from '../core/types.ts'
import { onlyWires } from '../editor/actions.ts'
import { underCursor } from '../editor/cursor.ts'
import { withGroups, wireOf } from '../layers/groups.ts'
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
  return <p className={`hint-bar${notice ? ' notice' : ''}`} role="status">{hint}</p>
}
