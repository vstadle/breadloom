import { fold } from '../catalog/index.ts'
import type { ModuleDef } from '../core/types.ts'
import { parseModule } from '../store/schema.ts'

/** Row of public/library/index.json: id, name, variant, keywords, number of pins, type of the drawing, origin. */
export type LibraryRow = readonly [id: string, name: string, variant: string, keywords: string, pins: number, type: 'svg' | 'webp', source: string]

export interface LibraryItem {
  readonly id: string
  readonly name: string
  /** Tells apart parts of the same name. */
  readonly detail: string
  readonly source: string
  readonly image: string
  readonly nameWords: readonly string[]
  readonly otherWords: readonly string[]
}

const BASE = `${import.meta.env?.BASE_URL ?? '/'}library/`
export const libraryFile = (name: string): string => BASE + name

const wordsOf = (s: string): string[] => fold(s.replace(/[-_/,.()]/g, ' ')).split(/\s+/).filter(Boolean)

export const itemOf = ([id, name, variant, keywords, pins, type, source]: LibraryRow): LibraryItem => ({
  id, name, source, image: libraryFile(`${id}.${type}`),
  detail: `${variant && !name.includes(variant) && variant.length <= 24 && !/^variant \d+$/i.test(variant) ? `${variant} · ` : ''}${pins} broche${pins > 1 ? 's' : ''}`,
  // "HC-SR04" is found by "hcsr04", "hc-sr04" and "sr04".
  nameWords: [...new Set([...name.split(/\s+/).map(fold), ...wordsOf(name)])].filter(Boolean),
  otherWords: [...new Set(wordsOf(`${keywords} ${variant}`))],
})

let index: Promise<readonly LibraryItem[]> | null = null
/** The list of parts: a few hundred kilobytes, read once, at the first search. */
export const loadIndex = (): Promise<readonly LibraryItem[]> => (index ??= fetch(libraryFile('index.json'))
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((rows: LibraryRow[]) => rows.map(itemOf))
  .catch((e: unknown) => {
    index = null // the next search tries again
    throw e
  }))

const parts = new Map<string, Promise<ModuleDef>>()
export function loadPart(id: string): Promise<ModuleDef> {
  let part = parts.get(id)
  if (!part) {
    part = fetch(libraryFile(`${id}.json`)).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then((data) => {
      const module = parseModule(data)
      if (!module) throw new Error('Damaged library part')
      return module
    })
    part.catch(() => parts.delete(id))
    parts.set(id, part)
  }
  return part
}

/** The library is in English. Words a French speaker would type, once folded. */
const TRANSLATIONS: Readonly<Record<string, readonly string[]>> = {
  accelerometre: ['accelerometer'], afficheur: ['display', 'segment'], aimant: ['magnet', 'hall'], alimentation: ['power', 'supply'], ampli: ['amplifier', 'amp'], amplificateur: ['amplifier'],
  batterie: ['battery'], pile: ['battery'], bouton: ['button', 'pushbutton'], poussoir: ['button', 'pushbutton'], boussole: ['compass', 'magnetometer'], buzzer: ['buzzer', 'piezo'], camera: ['camera'],
  capteur: ['sensor'], carte: ['board'], chargeur: ['charger'], clavier: ['keypad', 'keyboard'], convertisseur: ['converter'], couleur: ['color'], courant: ['current'], detecteur: ['sensor', 'detector'],
  distance: ['distance'], ecran: ['display', 'lcd', 'oled', 'tft'], encre: ['eink', 'epaper'], gaz: ['gas'], hautparleur: ['speaker'], horloge: ['rtc', 'clock'], humidite: ['humidity', 'moisture'],
  infrarouge: ['infrared', 'ir'], interrupteur: ['switch'], joystick: ['joystick'], lumiere: ['light', 'lux'], luminosite: ['light'], magnetometre: ['magnetometer'], microcontroleur: ['microcontroller'],
  micro: ['microphone', 'mic'], moteur: ['motor'], mouvement: ['motion', 'pir'], niveau: ['level'], poids: ['load', 'weight'], pression: ['pressure'], proximite: ['proximity'], pompe: ['pump'],
  regulateur: ['regulator'], relais: ['relay'], resistance: ['resistor'], condensateur: ['capacitor'], bobine: ['inductor'], quartz: ['crystal'], sol: ['soil'], son: ['sound', 'audio'], tactile: ['touch', 'capacitive'],
  temperature: ['temperature'], tension: ['voltage'], ultrason: ['ultrasonic'], ultrasons: ['ultrasonic'], vitesse: ['speed'], roue: ['wheel'], codeur: ['encoder'], servomoteur: ['servo'], ventilateur: ['fan'], vibreur: ['vibration', 'haptic'],
}
const SMALL = new Set(['de', 'du', 'des', 'a', 'au', 'le', 'la', 'les', 'd', 'l', 'et', 'pour'])

/** Every word must be found. Names count more than keywords, whole words more than beginnings, short names more than long ones. */
export function searchLibrary(items: readonly LibraryItem[], query: string): LibraryItem[] {
  const words = query.split(/[\s']+/).map(fold).filter((w) => w && !SMALL.has(w))
  if (!words.length || words.join('').length < 2) return []
  const forms = words.map((w) => [w, ...(TRANSLATIONS[w] ?? (TRANSLATIONS[w.replace(/s$/, '')] ?? []))])
  const one = (item: LibraryItem, w: string): number => {
    if (item.nameWords.includes(w)) return 8
    if (item.nameWords.some((n) => n.startsWith(w))) return 5
    if (item.otherWords.includes(w)) return 3
    if (w.length >= 3 && item.otherWords.some((n) => n.startsWith(w))) return 2
    return w.length >= 3 && item.nameWords.some((n) => n.includes(w)) ? 1 : 0
  }
  const hits: { item: LibraryItem; score: number }[] = []
  for (const item of items) {
    let score = 0
    for (const form of forms) {
      const best = Math.max(...form.map((w) => one(item, w)))
      if (best === 0) {
        score = 0
        break
      }
      score += best
    }
    // Parts drawn for printed circuits come after those made to be wired by hand.
    if (score > 0) hits.push({ item, score: score - item.name.length / 40 - (item.id.startsWith('fz-sparkfun-') || /\bsmd\b/i.test(item.name + item.detail) ? 3 : 0) })
  }
  return hits.sort((a, b) => b.score - a.score).map((h) => h.item)
}
