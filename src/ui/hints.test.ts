import { describe, expect, it } from 'vitest'
import { hintFor, type HeldWires, type Situation } from './hints.ts'

const REST: Situation = { notice: null, info: null, mode: 'idle', started: false, selected: false, wires: null, keyboard: false, under: '', simulating: false, wiring: false, empty: false, blank: false }
const held = (wires: Partial<HeldWires>, more: Partial<Situation> = {}): Partial<Situation> => ({ selected: true, wires: { one: false, whole: false, grouped: false, ...wires }, ...more })

type Table = readonly (readonly [situation: string, Partial<Situation>, sentence: string])[]
const check = (table: Table) => it.each(table)('%s', (_, situation, sentence) => expect(hintFor({ ...REST, ...situation })).toBe(sentence))

const BLANK = 'Molette : zoomer · Clic droit + glisser : déplacer la vue · ? : tous les raccourcis'

describe('the hint of the schematic', () => check([
  ['at rest', {}, 'Double-clic : ajouter un composant · Glisse depuis une broche : tracer un fil'],
  ['no component yet', { empty: true }, 'Double-clique sur la feuille pour ajouter ton premier composant'],
  ['nothing at all', { empty: true, blank: true }, BLANK],
  ['the first part in hand', { empty: true, blank: true, mode: 'place' }, 'Clique pour poser, ou sur un fil pour insérer en série · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'],
  ['something selected', { selected: true }, 'Glisse pour déplacer, les fils suivent · R tourner · M miroir · Suppr effacer'],
  ['a part in hand', { mode: 'place' }, 'Clique pour poser, ou sur un fil pour insérer en série · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'],
  ['a wire to start', { mode: 'wire' }, 'Clique où le fil commence · Échap annuler'],
  ['a wire to end', { mode: 'wire', started: true }, 'Clique sur une broche ou un fil pour finir · dans le vide pour un coude · double-clic pour ajouter un composant · Échap annuler'],
]))

describe('the hint of the wiring view', () => check([
  ['at rest', { wiring: true }, 'Glisse d’un trou à un autre : poser un fil · Double-clic : ajouter un composant · V : revenir au schéma'],
  ['nothing at all', { wiring: true, empty: true, blank: true }, BLANK],
  ['a breadboard alone', { wiring: true, empty: true }, 'Glisse une breadboard et des composants depuis la gauche, ou double-clique sur la feuille'],
  ['something selected', { wiring: true, selected: true }, 'Glisse pour déplacer, les fils suivent · R tourner · Suppr effacer'],
  ['a part in hand', { wiring: true, mode: 'place' }, 'Clique pour poser : les pattes dans la même colonne de trous sont reliées · R tourner · Maj + clic pour en poser plusieurs · Échap annuler'],
  ['a wire in hand', { wiring: true, mode: 'wire', started: true }, 'Clique sur un trou ou une broche pour finir · dans le vide pour un coude · double-clic pour ajouter un composant · Échap annuler'],
]))

describe('the hint of the keyboard', () => check([
  ['on nothing', { keyboard: true }, 'Entrée : ajouter un composant · Flèches : bouger · N : composant suivant · P : broche suivante'],
  ['on something', { keyboard: true, under: 'U2 · SDA' }, 'U2 · SDA — Entrée : choisir ou tracer un fil · Flèches : bouger · N : composant suivant · P : broche suivante'],
  ['something selected', { keyboard: true, selected: true, under: 'Fil' }, 'Flèches : déplacer · Entrée : modifier · P : aller à ses broches · R tourner · Suppr effacer · Échap : retrouver le curseur'],
  ['a part in hand', { keyboard: true, mode: 'place', under: 'Fil' }, 'Flèches : déplacer · Entrée : poser (Maj + Entrée : plusieurs) · R tourner · Échap annuler'],
  ['a wire to start', { keyboard: true, mode: 'wire' }, 'Entrée : partir d’ici · Flèches, N ou P : viser · Échap annuler'],
  ['a wire to end', { keyboard: true, mode: 'wire', started: true, under: 'Fil' }, 'Fil — Entrée : relier, ou faire un coude dans le vide · Flèches, N ou P : viser · Échap annuler'],
]))

describe('the hint of selected wires', () => check([
  ['one', held({ one: true }), 'Glisse le fil pour le déplacer · Double-clic : le nommer · Maj + clic : en ajouter un · Suppr effacer'],
  ['one, in the wiring view', held({ one: true }, { wiring: true }), 'Glisse le fil pour le déplacer, ou un de ses bouts pour le brancher ailleurs · Maj + clic : en ajouter un · Suppr effacer'],
  ['one of a group', held({ one: true, grouped: true }), 'Glisse le fil pour le déplacer · Double-clic : le nommer · Clic : reprendre son groupe · Suppr effacer'],
  ['the only one of a group', held({ one: true, grouped: true, whole: true }), 'Glisse le fil pour le déplacer · Double-clic : le nommer · Maj + clic : en ajouter un · Suppr effacer'],
  ['a group', held({ grouped: true, whole: true }), 'Glisse pour déplacer le groupe · Alt + clic : prendre un seul fil · Ctrl + Maj + G : dissocier · Suppr effacer'],
  ['a group, in the wiring view', held({ grouped: true, whole: true }, { wiring: true }), 'Glisse pour déplacer le groupe · Double-clic : prendre un seul fil · Ctrl + Maj + G : dissocier · Suppr effacer'],
  ['several', held({}), 'Glisse un de ces fils pour les déplacer ensemble · Ctrl + G : grouper · Suppr effacer'],
  ['one, with the keyboard', held({ one: true }, { keyboard: true }), 'Flèches : déplacer le fil (Maj : plus loin) · Suppr effacer · Échap : retrouver le curseur'],
  ['a group, with the keyboard', held({ grouped: true, whole: true }, { keyboard: true }), 'Flèches : déplacer les fils ensemble (Maj : plus loin) · Suppr effacer · Échap : retrouver le curseur'],
  ['several, with the keyboard', held({}, { keyboard: true }), 'Flèches : déplacer les fils ensemble (Maj : plus loin) · Ctrl + G : grouper · Suppr effacer · Échap : retrouver le curseur'],
]))

const SIMULATION = 'Survole un fil ou un composant pour lire ses valeurs · Clique sur un bouton pour l’actionner · S : arrêter'
describe('what comes first', () => check([
  ['a notice, before everything', held({ one: true }, { notice: 'Impossible ici', info: 'Relié', keyboard: true, simulating: true }), 'Impossible ici'],
  ['an information, before the hints', held({ one: true }, { info: 'Relié', keyboard: true, simulating: true }), 'Relié'],
  ['the simulation, in the schematic', { simulating: true }, SIMULATION],
  ['the simulation, in the wiring view, even empty', { simulating: true, wiring: true, empty: true }, SIMULATION],
  ['the keyboard, before the simulation', { simulating: true, keyboard: true }, 'Entrée : ajouter un composant · Flèches : bouger · N : composant suivant · P : broche suivante'],
  ['the selection, before the simulation', { simulating: true, selected: true }, 'Glisse pour déplacer, les fils suivent · R tourner · M miroir · Suppr effacer'],
  ['what is in hand, before the simulation', { simulating: true, mode: 'wire' }, 'Clique où le fil commence · Échap annuler'],
]))
