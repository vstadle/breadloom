import { useEditor, type Mode } from '../store/editor.ts'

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
  const hint = notice ?? info ?? (simulating && mode.type === 'idle' && !selected ? 'Survole un fil ou un composant pour lire ses valeurs · Clique sur un bouton pour l’actionner · S : arrêter' : null) ?? (wiring ? wiringHint(mode, selected > 0, empty) : null) ?? (mode.type === 'place' ? 'Clique pour poser, ou sur un fil pour insérer en série · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'
    : mode.type === 'wire' ? (mode.from ? 'Clique sur une broche ou un fil pour finir · dans le vide pour un coude · double-clic pour ajouter un composant · Échap annuler' : 'Clique où le fil commence · Échap annuler')
    : selected ? 'Glisse pour déplacer, les fils suivent · R tourner · M miroir · Suppr effacer'
    : empty ? 'Double-clique sur la feuille pour ajouter ton premier composant'
    : 'Double-clic : ajouter un composant · Glisse depuis une broche : tracer un fil')
  return <p className={`hint-bar${notice ? ' notice' : ''}`} role="status">{hint}</p>
}
