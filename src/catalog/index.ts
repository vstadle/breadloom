import type { Component, Dir, PinDef, Point, Rect, Rot, SchematicDoc, SymbolDef } from '../core/types.ts'
import { dirToSheet, rectOf, rectToSheet, toSheet, union } from '../core/geometry.ts'
import { formatQuantity, parseQuantity } from '../core/units.ts'
import { moduleSymbol } from './module.ts'
import { PARTS } from '../parts/index.ts'
import { MODULES } from './modules.ts'
import { connectorSymbol, SYMBOLS } from './symbols.ts'

const byKind = new Map<string, SymbolDef>([...SYMBOLS, ...MODULES, ...PARTS.map((p) => p.symbol)].map((d) => [d.kind, d]))
const customCache = new WeakMap<object, SymbolDef>()

export const MAX_CONNECTOR_PINS = 40

/** Definition of a symbol kind: built in, "conn:N" for an N-pin connector, "mod:ID" for a user module. */
export function findDef(doc: Pick<SchematicDoc, 'customModules'>, kind: string): SymbolDef | undefined {
  const known = byKind.get(kind)
  if (known) return known
  if (kind.startsWith('conn:')) {
    const count = Number(kind.slice(5))
    if (!Number.isInteger(count) || count < 1 || count > MAX_CONNECTOR_PINS) return undefined
    const def = connectorSymbol(count)
    byKind.set(kind, def)
    return def
  }
  const module = doc.customModules.find((m) => `mod:${m.id}` === kind)
  if (!module) return undefined
  let def = customCache.get(module)
  if (!def) customCache.set(module, (def = moduleSymbol(kind, module)))
  return def
}

export function defOf(doc: Pick<SchematicDoc, 'customModules'>, kind: string): SymbolDef {
  const def = findDef(doc, kind)
  if (!def) throw new Error(`Unknown symbol kind: ${kind}`)
  return def
}

export interface PlacedPin {
  readonly def: PinDef
  readonly pos: Point
  readonly dir: Dir
}

const pinCache = new WeakMap<Component, { def: SymbolDef; pins: readonly PlacedPin[] }>()

/** Pins of a component in sheet coordinates. */
export function pinsOf(doc: Pick<SchematicDoc, 'customModules'>, c: Component): readonly PlacedPin[] {
  const def = defOf(doc, c.kind)
  const cached = pinCache.get(c)
  if (cached?.def === def) return cached.pins
  const pins = def.pins.map((p) => ({ def: p, pos: toSheet(p.pos, c), dir: dirToSheet(p.dir, c) }))
  pinCache.set(c, { def, pins })
  return pins
}

export const bodyOf = (doc: Pick<SchematicDoc, 'customModules'>, c: Component): Rect => rectToSheet(defOf(doc, c.kind).body, c)

/** Body plus pins. */
export function boundsOf(doc: Pick<SchematicDoc, 'customModules'>, c: Component): Rect {
  return union(bodyOf(doc, c), rectOf(pinsOf(doc, c).map((p) => p.pos)))
}

export function displayValue(def: SymbolDef, value: string): string {
  if (def.value.type === 'quantity') {
    const n = parseQuantity(value)
    return n === null ? value : formatQuantity(n, def.value.unit)
  }
  if (def.value.type === 'choice') return def.value.options.find((o) => o.value === value)?.label ?? value
  return value
}

/** Short name of a component in a sentence: "R1 (220 Ω)". */
export function describePart(doc: Pick<SchematicDoc, 'customModules' | 'components'>, id: string): string {
  const c = doc.components[id]
  if (!c) return ''
  const def = defOf(doc, c.kind)
  const value = displayValue(def, c.value)
  if (def.netName) return value || def.name
  return value && value !== c.ref ? `${c.ref} (${value})` : c.ref
}

export interface FieldText {
  readonly text: string
  readonly pos: Point
  readonly anchor: 'start' | 'middle' | 'end'
}

export const FIELD_SIZE = 1.3
const FIELD_CHAR = 0.68

/** Where the reference and the value are written: always upright, clear of the pins. */
export function fieldsOf(doc: Pick<SchematicDoc, 'customModules'>, c: Component): { ref?: FieldText; value?: FieldText } {
  const def = defOf(doc, c.kind)
  const body = bodyOf(doc, c)
  const value = displayValue(def, c.value)
  const cx = (body.x1 + body.x2) / 2, cy = (body.y1 + body.y2) / 2
  if (def.netName === 'GND') return {}
  if (def.netName) {
    const dir = pinsOf(doc, c)[0]!.dir
    if (dir === 1) return { value: { text: value, pos: { x: cx, y: body.y2 - 0.5 }, anchor: 'middle' } }
    if (dir === 3) return { value: { text: value, pos: { x: cx, y: body.y1 + 1.5 }, anchor: 'middle' } }
    return { value: dir === 0
      ? { text: value, pos: { x: body.x2 - 0.5, y: cy + 0.45 }, anchor: 'end' }
      : { text: value, pos: { x: body.x1 + 0.5, y: cy + 0.45 }, anchor: 'start' } }
  }
  const dirs = new Set(pinsOf(doc, c).map((p) => p.dir))
  if (!dirs.has(3) && !dirs.has(1)) {
    return {
      ref: { text: c.ref, pos: { x: cx, y: body.y1 - 0.6 }, anchor: 'middle' },
      ...(value && { value: { text: value, pos: { x: cx, y: body.y2 + 1.6 }, anchor: 'middle' as const } }),
    }
  }
  if (def.pinNames === 'inside') { // module with pins on top or below: write beside them, not across
    const below = pinsOf(doc, c).filter((p) => p.dir === 1).map((p) => p.pos.x)
    return {
      ref: { text: c.ref, pos: { x: body.x1, y: body.y1 - 0.5 }, anchor: 'start' },
      ...(value && { value: { text: value, pos: { x: below.length ? Math.max(...below) + 0.7 : body.x1, y: body.y2 + 1.5 }, anchor: 'start' as const } }),
    }
  }
  const x = body.x2 + 0.7
  return {
    ref: { text: c.ref, pos: { x, y: value ? cy - 0.3 : cy + 0.45 }, anchor: 'start' },
    ...(value && { value: { text: value, pos: { x, y: cy + 1.3 }, anchor: 'start' as const } }),
  }
}

/** Approximate extent of a text, used to keep wires away from it. */
export function textRect(f: FieldText): Rect {
  const w = f.text.length * FIELD_CHAR
  const x1 = f.anchor === 'start' ? f.pos.x : f.anchor === 'end' ? f.pos.x - w : f.pos.x - w / 2
  return { x1, y1: f.pos.y - 1, x2: x1 + w, y2: f.pos.y + 0.2 }
}

// ---------------------------------------------------------------------------------------------- palette and search

export interface CatalogItem {
  readonly id: string
  readonly label: string
  readonly kind: string
  readonly value: string
  readonly rot?: Rot
  readonly keywords: string
  /** Hidden items are found by the search only. */
  readonly hidden?: boolean
  /** Items that make sense in one view only: power symbols, breadboards. */
  readonly only?: 'schematic' | 'wiring'
}

export interface CatalogGroup {
  readonly name: string
  readonly items: readonly CatalogItem[]
}

const item = (kind: string, label: string, value: string, keywords: string, extra: Partial<CatalogItem> = {}): CatalogItem =>
  ({ id: `${kind}/${value}`, kind, label, value, keywords, ...extra })

const SCHEMATIC = { only: 'schematic' } as const
const WIRING = { only: 'wiring' } as const

export const CATALOG: readonly CatalogGroup[] = [
  {
    name: 'Plaques d’essai',
    items: [
      item('bb400', 'Breadboard', '', 'plaque essai 400 points platine', WIRING),
      item('bb170', 'Mini breadboard', '', 'plaque essai 170 points platine', WIRING),
    ],
  },
  {
    name: 'Alimentation',
    items: [
      item('gnd', 'Masse', '', 'gnd ground 0v terre moins', SCHEMATIC),
      item('supply', '3,3 V', '3V3', '3v3 3.3v alimentation vcc plus', SCHEMATIC),
      item('supply', '5 V', '5V', '5v alimentation vcc plus', SCHEMATIC),
      item('supply', 'Autre tension', 'VCC', 'vcc vdd vin alimentation 12v', SCHEMATIC),
      item('battery', 'Pile', '9', 'batterie battery source generateur tension'),
    ],
  },
  {
    name: 'Composants',
    items: [
      item('resistor', 'Résistance', '10k', 'resistor resistance ohm r'),
      item('led', 'LED', 'rouge', 'del diode lumiere rouge'),
      item('led_rgb_ca', 'LED RGB anode', '', 'rgb anode commune led couleur ca'),
      item('led_rgb_cc', 'LED RGB cathode', '', 'rgb cathode commune led couleur cc'),
      item('capacitor', 'Condensateur', '100n', 'capacitor capacite farad c'),
      item('button', 'Bouton', '', 'poussoir button push'),
      item('switch', 'Interrupteur', '', 'switch commutateur'),
      item('potentiometer', 'Potentiomètre', '10k', 'pot trimmer variable'),
      item('diode', 'Diode', '1N4148', 'diode 1n4148 1n4007'),
      item('npn', 'NPN', '2N2222', 'transistor bipolaire bjt 2n2222'),
      item('nmos', 'N-MOS', '2N7000', 'transistor mosfet nmos 2n7000'),
      item('conn:4', 'Connecteur', '', 'connector header bornier broches barrette'),
      ...['verte', 'bleue', 'jaune', 'blanche'].map((c) => item('led', `LED ${c}`, c, 'del diode lumiere', { hidden: true })),
    ],
  },
  {
    name: 'Modules',
    items: [
      item('rpi', 'Raspberry Pi', 'Raspberry Pi 5', 'raspberry pi rpi gpio 40 broches carte'),
      item('uno', 'Arduino Uno', 'Arduino Uno', 'arduino uno r3 atmega carte microcontroleur'),
      item('bmp280', 'BMP280 4 broches', 'BMP280', 'bme280 temperature pression humidite capteur i2c'),
      item('bmp280_6', 'BMP280 6 broches', 'GY-BMP280', 'gy-bmp280 bme280 temperature pression humidite capteur i2c csb sdo'),
      item('ads1015', 'ADS1015', 'ADS1015', 'ads1115 adc convertisseur analogique i2c'),
      item('yl69', 'YL-69', 'YL-69', 'humidite sol sonde moisture fc-28 capteur'),
      item('bh1750', 'BH1750', 'BH1750', 'lumiere lux gy-302 capteur i2c'),
      ...PARTS.map(({ symbol, tile }) => item(symbol.kind, tile.label, tile.value, tile.keywords, { ...(tile.hidden && { hidden: true }) })),
    ],
  },
]

/** Case, accents and punctuation don't matter: "yl69" finds "YL-69". */
export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[-_.,/]/g, '').toLowerCase()

export interface SearchHit {
  readonly item: CatalogItem
  readonly kind: string
  readonly value: string
}

/** "res 220" -> resistor of 220 Ω, "led verte" -> green LED, "connecteur 6" -> 6-pin connector. */
export function searchCatalog(query: string, custom: readonly CatalogItem[] = [], sheet: 'schematic' | 'wiring' = 'schematic'): SearchHit[] {
  const all = [...custom, ...CATALOG.flatMap((g) => g.items)].filter((i) => !i.only || i.only === sheet)
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return all.filter((i) => !i.hidden).map((i) => ({ item: i, kind: i.kind, value: i.value }))
  const last = query.trim().split(/\s+/).at(-1) ?? ''
  const number = words.length > 1 ? parseQuantity(last) : null

  const score = (i: CatalogItem, ws: readonly string[]): number => {
    const label = fold(i.label)
    const tokens = [...label.split(/\s+/), ...fold(i.keywords).split(/\s+/)]
    let total = 0
    for (const w of ws) {
      if (label === w) total += 6
      else if (label.startsWith(w)) total += 4
      else if (tokens.includes(w)) total += 3
      else if (tokens.some((t) => t.startsWith(w))) total += 2
      else return 0
    }
    return total
  }

  const hits: { hit: SearchHit; score: number }[] = []
  for (const i of all) {
    const direct = score(i, words)
    if (direct > 0) hits.push({ hit: { item: i, kind: i.kind, value: i.value }, score: direct + 0.5 })
    else if (number !== null) {
      const s = score(i, words.slice(0, -1))
      if (s === 0) continue
      const def = findDef({ customModules: [] }, i.kind)
      if (def?.value.type === 'quantity') hits.push({ hit: { item: i, kind: i.kind, value: last }, score: s + 1 })
      else if (i.kind.startsWith('conn:') && Number.isInteger(number) && number >= 1 && number <= MAX_CONNECTOR_PINS) {
        hits.push({ hit: { item: i, kind: `conn:${number}`, value: '' }, score: s + 1 })
      }
    }
  }
  // A bare value is most likely a resistor: "220" or "4k7".
  if (words.length === 1 && parseQuantity(query) !== null) {
    const resistor = all.find((i) => i.kind === 'resistor')!
    hits.push({ hit: { item: resistor, kind: 'resistor', value: query.trim() }, score: 1 })
  }
  return hits.sort((a, b) => b.score - a.score).map((h) => h.hit)
}

/** Modules typed by the user. */
export const customItems = (doc: Pick<SchematicDoc, 'customModules'>): CatalogItem[] =>
  doc.customModules.filter((m) => !m.real).map((m) => item(`mod:${m.id}`, m.name, m.name, 'module perso'))
