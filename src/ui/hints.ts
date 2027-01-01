import type { Mode } from '../store/editor.ts'

/** What the hint bar needs to know to choose its words. */
export interface Situation {
  /** Messages, that take the place of the hint. */
  readonly notice: string | null
  readonly info: string | null
  readonly mode: Mode['type']
  /** The wire being drawn has its first end. */
  readonly started: boolean
  readonly selected: boolean
  /** Told when the selection holds nothing but wires. */
  readonly wires: HeldWires | null
  /** The keyboard is used on the sheet, and what its cursor is on, in words. */
  readonly keyboard: boolean
  readonly under: string
  readonly simulating: boolean
  /** The wiring view is on screen. */
  readonly wiring: boolean
  /** There is no component yet. */
  readonly empty: boolean
  /** There is nothing at all on this sheet: the middle of the sheet says how to begin (EmptySheet). */
  readonly blank: boolean
}
export interface HeldWires {
  readonly one: boolean
  /** They are all the wires of one group. */
  readonly whole: boolean
  /** The first one belongs to a group. */
  readonly grouped: boolean
}

/** What can be done now, in one line. The first that applies wins. */
export function hintFor(s: Situation): string {
  if (s.notice !== null) return s.notice
  if (s.info !== null) return s.info
  if (s.mode === 'idle' && s.wires) return wireHint(s, s.wires)
  if (s.keyboard) return keyboardHint(s)
  if (s.simulating && s.mode === 'idle' && !s.selected) return 'Survole un fil ou un composant pour lire ses valeurs · Clique sur un bouton pour l’actionner · S : arrêter'
  if (s.blank && s.mode === 'idle') return 'Molette : zoomer · Clic droit + glisser : déplacer la vue · ? : tous les raccourcis'
  if (s.wiring) return wiringHint(s)
  return schematicHint(s)
}

/** Only wires are selected. Their hint depends on whether they are one, several, or a group. */
function wireHint({ keyboard, wiring }: Situation, { one, whole, grouped }: HeldWires): string {
  if (keyboard) return `Flèches : déplacer ${one ? 'le fil' : 'les fils ensemble'} (Maj : plus loin) · ${whole || one ? '' : 'Ctrl + G : grouper · '}Suppr effacer · Échap : retrouver le curseur`
  if (one) return `Glisse le fil pour le déplacer${wiring ? ', ou un de ses bouts pour le brancher ailleurs' : ' · Double-clic : le nommer'} · ${grouped && !whole ? 'Clic : reprendre son groupe · ' : 'Maj + clic : en ajouter un · '}Suppr effacer`
  if (whole) return `Glisse pour déplacer le groupe · ${wiring ? 'Double-clic' : 'Alt + clic'} : prendre un seul fil · Ctrl + Maj + G : dissocier · Suppr effacer`
  return 'Glisse un de ces fils pour les déplacer ensemble · Ctrl + G : grouper · Suppr effacer'
}

function keyboardHint({ mode, started, selected, under }: Situation): string {
  if (mode === 'place') return 'Flèches : déplacer · Entrée : poser (Maj + Entrée : plusieurs) · R tourner · Échap annuler'
  const at = under && `${under} — `
  if (mode === 'wire') return `${at}${started ? 'Entrée : relier, ou faire un coude dans le vide' : 'Entrée : partir d’ici'} · Flèches, N ou P : viser · Échap annuler`
  if (selected) return 'Flèches : déplacer · Entrée : modifier · P : aller à ses broches · R tourner · Suppr effacer · Échap : retrouver le curseur'
  return `${at}Entrée : ${under ? 'choisir ou tracer un fil' : 'ajouter un composant'} · Flèches : bouger · N : composant suivant · P : broche suivante`
}

function wiringHint({ mode, selected, empty }: Situation): string {
  if (mode === 'place') return 'Clique pour poser : les pattes dans la même colonne de trous sont reliées · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'
  if (mode === 'wire') return 'Clique sur un trou ou une broche pour finir · dans le vide pour un coude · double-clic pour ajouter un composant · Échap annuler'
  if (selected) return 'Glisse pour déplacer, les fils suivent · R tourner · Suppr effacer'
  if (empty) return 'Glisse une breadboard et des composants depuis la gauche, ou double-clique sur la feuille'
  return 'Glisse d’un trou à un autre : poser un fil · Double-clic : ajouter un composant · V : revenir au schéma'
}

function schematicHint({ mode, started, selected, empty }: Situation): string {
  if (mode === 'place') return 'Clique pour poser, ou sur un fil pour insérer en série · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'
  if (mode === 'wire' && started) return 'Clique sur une broche ou un fil pour finir · dans le vide pour un coude · double-clic pour ajouter un composant · Échap annuler'
  if (mode === 'wire') return 'Clique où le fil commence · Échap annuler'
  if (selected) return 'Glisse pour déplacer, les fils suivent · R tourner · M miroir · Suppr effacer'
  if (empty) return 'Double-clique sur la feuille pour ajouter ton premier composant'
  return 'Double-clic : ajouter un composant · Glisse depuis une broche : tracer un fil'
}
