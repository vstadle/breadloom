import { defOf, fieldsOf, pinsOf, type FieldText } from '../catalog/index.ts'
import { isBoard } from '../checks/circuit.ts'
import { docBounds } from '../core/hit.ts'
import { dirBetween, key, onSegment, snap } from '../core/geometry.ts'
import { computeNets, pinKey, untiedNets, WireIndex, type Net, type NetPin } from '../core/nets.ts'
import { cleanText } from '../core/text.ts'
import type { Component, Dir, Id, NetLabel, PinDef, PinType, Point, SchematicDoc, Shape, SymbolDef } from '../core/types.ts'
import { footprintOf } from '../wiring/footprints.ts'
import { endsOf } from '../core/wires.ts'

/**
 * Schematic for KiCad, in the format of version 8, which later versions read too. The symbols are drawn in the file, so
 * nothing has to be installed. The format is only partly documented: this follows files written by KiCad itself, and
 * tools/kicad.test.ts checks that KiCad finds the same connections as computeNets.
 */

/** Millimeters per grid unit. */
const UNIT = 1.27
const mm = (units: number): string => String(Number((units * UNIT).toFixed(4)))
/** In KiCad, ${VALUE} and @{1+1} stand for something else: such a text would be replaced. */
const quote = (text: string): string => `"${cleanText(text).replace(/([$@])\{([^}]*)\}?/g, '$1($2)').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const list = (tag: string, ...items: readonly string[]): string => `(${[tag, ...items.filter(Boolean)].join(' ')})`
const at = (p: Point, angle?: number): string => list('at', mm(p.x), mm(p.y), angle === undefined ? '' : String(angle))
const effects = (size = 1.27, justify = '', hide = false): string => list('effects', `(font (size ${size} ${size}))`, justify && `(justify ${justify})`, hide ? '(hide yes)' : '')
const stroke = (width: number): string => `(stroke (width ${width}) (type default))`

/** Always the same for the same item: a board already drawn from an earlier export then stays linked to its symbols. */
function uuid(...parts: readonly string[]): string {
  const text = parts.join('\n')
  const hex = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35].map((seed) => {
    let h = seed
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193 + 2 * (seed & 0xff))
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
    return ((h ^ (h >>> 16)) >>> 0).toString(16).padStart(8, '0')
  }).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`
}

/** Reference of each part: KiCad wants a number at the end, no space, and no two alike. */
export function referencesOf(doc: SchematicDoc): Map<Id, string> {
  const refs = new Map<Id, string>(), used = new Set<string>()
  for (const c of Object.values(doc.components)) {
    const clean = c.ref.replace(/[^\p{L}\p{N}_#+-]+/gu, '_').replace(/^(?=\d|$)/, defOf(doc, c.kind).refPrefix)
    const stem = clean.replace(/\d+$/, '')
    let ref = clean === stem ? `${stem}1` : clean
    for (let n = 1; used.has(ref); n++) ref = `${stem}${n}`
    used.add(ref)
    refs.set(c.id, ref)
  }
  return refs
}

/** Number of each pin. Modules without numbers get the order of their pins on the real board, as on a header. */
export function pinNumbers(doc: SchematicDoc, def: SymbolDef): { readonly of: ReadonlyMap<string, string>; readonly printed: boolean } {
  const own = def.pins.map((p) => p.number)
  if (new Set(own).size === own.length && own.every((n) => /^[\w+-]+$/.test(n))) return { of: new Map(def.pins.map((p) => [p.id, p.number])), printed: true }
  const ids = new Set(def.pins.map((p) => p.id))
  const order = def.netName ? [] : footprintOf(doc, def.kind).legs.map((l) => l.pin).filter((id) => ids.has(id))
  return { of: new Map([...new Set([...order, ...ids])].map((id, i) => [id, String(i + 1)])), printed: false }
}

// --------------------------------------------------------------------------------------------------------- symbols

const PIN_TYPES: Readonly<Record<PinType, string>> = {
  passive: 'passive', input: 'input', output: 'output', bidi: 'bidirectional', power_in: 'power_in', power_out: 'passive', ground: 'passive', nc: 'no_connect',
}

/**
 * Pins that KiCad must see as the origin of a supply: it reports every net with a power symbol that has none, and every
 * net that has two. Key: pinKey(kind, pin).
 */
function driversOf(doc: SchematicDoc, nets: readonly Net[]): Set<string> {
  const drivers = new Set<string>()
  const kindPin = (p: NetPin) => pinKey(doc.components[p.component]!.kind, p.pin.id)
  const defAt = (p: NetPin) => defOf(doc, doc.components[p.component]!.kind)
  const rank = (p: NetPin): number => {
    const def = defAt(p)
    if (def.netName) return 0
    if (p.pin.type === 'power_out') return 3
    if (def.kind === 'battery') return 2
    return isBoard(def) && (p.pin.type === 'ground' || p.pin.type === 'power_in') ? 1 : 0
  }
  for (const net of nets) {
    if (!net.pins.some((p) => defAt(p).netName || (p.pin.type === 'power_in' && !isBoard(defAt(p))))) continue
    if (net.pins.some((p) => drivers.has(kindPin(p)))) continue
    for (const p of net.pins.filter((q) => rank(q) > 0).sort((a, b) => rank(b) - rank(a))) {
      drivers.add(kindPin(p))
      if (nets.every((n) => n.pins.filter((q) => drivers.has(kindPin(q))).length < 2)) break
      drivers.delete(kindPin(p))
    }
  }
  return drivers
}

/** Symbols of a library have their Y axis upwards, unlike the sheet. */
const xy = (x: number, y: number): string => `${mm(x)} ${mm(-y || 0)}`

function shape(s: Shape): string {
  const fill = `(fill (type ${s.fill === 'ink' ? 'outline' : s.fill === 'body' ? 'background' : 'none'}))`
  if (s.t === 'rect') return list('rectangle', `(start ${xy(s.r.x1, s.r.y1)})`, `(end ${xy(s.r.x2, s.r.y2)})`, stroke(0.254), fill)
  if (s.t === 'circle') return list('circle', `(center ${xy(...s.c)})`, `(radius ${mm(s.r)})`, stroke(0.2), fill)
  const points = s.closed ? [...s.pts, s.pts[0]!] : s.pts
  return list('polyline', list('pts', ...points.map((p) => `(xy ${xy(...p)})`)), stroke(0.2), fill)
}

/** Angle from the end of a pin to its symbol, for each outward direction. */
const PIN_ANGLE: Readonly<Record<Dir, number>> = { 0: 180, 1: 90, 2: 0, 3: 270 }

interface Lib { readonly name: string; readonly def: SymbolDef; readonly text: string; /** Net of a supply or a ground, as KiCad names it. */ readonly power: string | null }

function libSymbol(doc: SchematicDoc, def: SymbolDef, name: string, power: string | null, drivers: ReadonlySet<string>): Lib {
  const { of: numbers, printed } = pinNumbers(doc, def)
  const inside = def.pinNames === 'inside'
  const type = (p: PinDef) => (power !== null ? 'power_in' : drivers.has(pinKey(def.kind, p.id)) ? 'power_out' : p.type === 'power_in' && isBoard(def) ? 'passive' : PIN_TYPES[p.type])
  const property = (key: string, value: string, hide = true) => list('property', quote(key), quote(value), '(at 0 0 0)', effects(1.27, '', hide))
  const text = list('symbol', quote(`BreadLoom:${name}`), power !== null ? '(power)' : '',
    inside && printed ? '' : '(pin_numbers hide)', def.pinNames === 'none' ? '(pin_names (offset 0) hide)' : `(pin_names (offset ${inside ? 0.6 : 0}))`,
    '(exclude_from_sim no) (in_bom yes) (on_board yes)',
    property('Reference', def.refPrefix, power !== null), property('Value', power ?? def.name, false), property('Footprint', ''), property('Datasheet', ''), property('Description', def.name),
    list('symbol', quote(`${name}_0_1`), ...def.shapes.map(shape)),
    list('symbol', quote(`${name}_1_1`), ...def.pins.map((p) => list('pin', type(p), 'line', `(at ${xy(p.pos.x, p.pos.y)} ${PIN_ANGLE[p.dir]})`, `(length ${mm(p.len)})`,
      list('name', quote(power ?? (p.name || '~')), effects(inside ? 1.1 : 1.27)), list('number', quote(numbers.get(p.id)!), effects(inside ? 0.9 : 1.27))))))
  return { name, def, text, power }
}

// ----------------------------------------------------------------------------------------------------- connections

/** What KiCad reads as another character between braces: A{slash}B is A/B for it. */
const SPELLED = new Set(['dblquote', 'quote', 'lt', 'gt', 'backslash', 'slash', 'bar', 'comma', 'colon', 'space', 'dollar', 'tab', 'return', 'brace', 'amp'])
/** Without the braces that mean something to KiCad, but those of a line over the name: ~{RST}. */
const withoutBraces = (name: string): string => name.replace(/~\{([^{}]*)\}|[{}]/g, (all, over: string | undefined) =>
  over === undefined ? (all === '{' ? '(' : ')') : SPELLED.has(over) ? `~(${over})` : all)
/** A name for each net that has one. Two that are different stay so: in KiCad, the same name joins. */
function netNames(names: Iterable<string>): ReadonlyMap<string, string> {
  const all = [...new Set(names)], given = new Map<string, string>()
  const taken = new Set(all.filter((n) => withoutBraces(n) === n))
  for (const name of all) {
    let written = withoutBraces(name)
    if (written !== name) {
      if (taken.has(written)) written = [...written].slice(0, 150).join('') // what is added must not be cut
      while (taken.has(written)) written += '_'
      taken.add(written)
    }
    given.set(name, written)
  }
  return given
}

interface Drawn {
  readonly segments: readonly (readonly [Point, Point])[]
  readonly labels: readonly Pick<NetLabel, 'name' | 'pos' | 'dir'>[]
}

/**
 * Wires and labels that connect the same pins in KiCad. Two things differ there: corners at the same place are joined,
 * and pins are never joined inside a part. Wires are cut wherever something is attached, as KiCad does itself.
 */
function connections(doc: SchematicDoc): Drawn {
  const nets = computeNets(doc), apart = untiedNets(doc)
  const labels: Pick<NetLabel, 'name' | 'pos' | 'dir'>[] = Object.values(doc.labels)
  const stops = new Map<string, Point>()
  for (const c of Object.values(doc.components)) for (const p of pinsOf(doc, c)) stops.set(key(p.pos), p.pos)
  for (const w of Object.values(doc.wires)) for (const p of endsOf(w)) stops.set(key(p), p)
  for (const l of labels) stops.set(key(l.pos), l.pos)
  const on = (a: Point, b: Point) => [...stops.values()].filter((p) => onSegment(p, a, b))

  const taken = new Set(nets.nets.flatMap((n) => n.names))
  const nameOf = (net: Net): string => {
    let name = net.name
    if (!net.named) while (taken.has(name)) name += '_'
    return name
  }
  const labelled = new Set(labels.map((l) => key(l.pos)))
  const add = (name: string, pos: Point, dir: Dir) => {
    if (labelled.has(key(pos))) return
    labelled.add(key(pos))
    labels.push({ name, pos, dir })
  }

  // A wire with a corner on a wire of another net is replaced by names: KiCad would join them.
  const index = new WireIndex(Object.values(doc.wires))
  const removed = new Set<Id>(), named = new Set<number>()
  for (const w of Object.values(doc.wires)) {
    const net = nets.ofWire.get(w.id)!
    const clash = w.points.slice(1, -1).some((p) => [...index.at(p)].some((id) => !removed.has(id) && nets.ofWire.get(id) !== net))
    if (!clash) continue
    removed.add(w.id)
    named.add(apart.ofWire.get(w.id)!)
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1]!, b = w.points[i]!
      for (const p of on(a, b)) add(nameOf(nets.nets[net]!), p, key(p) === key(b) ? dirBetween(b, a) : dirBetween(a, b))
    }
  }

  // Parts of a net that only meet inside a board get the same name.
  for (const net of nets.nets) {
    const pieces = [...new Set(net.pins.map((p) => apart.ofPin.get(pinKey(p.component, p.pin.id))!))].map((i) => apart.nets[i]!)
      .filter((n) => n.pins.length > 1 || n.wires.length > 0 || n.named)
    if (pieces.length < 2) continue
    for (const piece of pieces) {
      if (piece.names.includes(nameOf(net)) || named.has(piece.index)) continue
      const { pos, dir } = placeFor(doc, piece, removed, index)
      add(nameOf(net), pos, dir)
      stops.set(key(pos), pos)
    }
  }

  const segments: [Point, Point][] = []
  for (const w of Object.values(doc.wires)) {
    if (removed.has(w.id)) continue
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1]!, b = w.points[i]!
      const along = [a, ...on(a, b), b].sort((p, q) => Math.abs(p.x - a.x) + Math.abs(p.y - a.y) - Math.abs(q.x - a.x) - Math.abs(q.y - a.y))
      for (let j = 1; j < along.length; j++) if (key(along[j]!) !== key(along[j - 1]!)) segments.push([along[j - 1]!, along[j]!])
    }
  }
  return { segments, labels }
}

/** Where to write the name of a piece of a net: in the middle of its longest wire, away from the wires it crosses. */
function placeFor(doc: SchematicDoc, net: Net, removed: ReadonlySet<Id>, index: WireIndex): { pos: Point; dir: Dir } {
  const lines = net.wires.filter((id) => !removed.has(id)).flatMap((id) => doc.wires[id]!.points.slice(1).map((b, i) => [doc.wires[id]!.points[i]!, b] as const))
    .sort(([a, b], [c, d]) => Math.abs(d.x - c.x) + Math.abs(d.y - c.y) - Math.abs(b.x - a.x) - Math.abs(b.y - a.y))
  for (const [a, b] of lines) {
    const pos = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
    if ([...index.at(pos)].every((id) => net.wires.includes(id))) return { pos, dir: a.y === b.y ? 3 : 0 }
  }
  const p = net.pins[0]!
  return { pos: p.pos, dir: pinsOf(doc, doc.components[p.component]!).find((q) => q.def.id === p.pin.id)!.dir }
}

// ----------------------------------------------------------------------------------------------------------- sheet

const PAPERS = [['A4', 297, 210], ['A3', 420, 297], ['A2', 594, 420], ['A1', 841, 594], ['A0', 1189, 841]] as const
/** Frame of the page, and height of its title block, in millimeters. */
const BORDER = 18, TITLE = 40

/** Smallest page that holds the drawing, and how far to move it. The pins stay on the grid of KiCad. */
function pageFor(doc: SchematicDoc): { paper: string; by: Point } {
  const r = docBounds(doc) ?? { x1: 0, y1: 0, x2: 0, y2: 0 }
  const w = (r.x2 - r.x1) * UNIT + 2 * BORDER, h = (r.y2 - r.y1) * UNIT + 2 * BORDER + TITLE
  const [name, pw, ph] = PAPERS.find((p) => w <= p[1] && h <= p[2]) ?? ['User', Math.ceil(w), Math.ceil(h)] as const
  return {
    paper: name === 'User' ? `(paper "User" ${pw} ${ph})` : `(paper "${name}")`,
    by: { x: snap(pw / 2 / UNIT - (r.x1 + r.x2) / 2, 2), y: snap((ph - TITLE) / 2 / UNIT - (r.y1 + r.y2) / 2, 2) },
  }
}

const LABEL_ANGLE: Readonly<Record<Dir, number>> = { 0: 0, 1: 270, 2: 180, 3: 90 }

function instance(doc: SchematicDoc, c: Component, lib: Lib, ref: string, root: string, by: Point): string {
  const move = (p: Point): Point => ({ x: p.x + by.x, y: p.y + by.y })
  const { def } = lib
  // Ours: mirrored, then turned clockwise. KiCad: turned counterclockwise, then mirrored.
  const turn = c.mirror ? c.rot : (360 - c.rot) % 360
  const upright = turn % 180 === 0 ? 0 : 90
  // A text turns with its symbol, and is only drawn upright again afterwards: its anchor may have changed side.
  const flipped = (turn === 90 || turn === 180) !== c.mirror
  const property = (name: string, text: string, field?: FieldText) => {
    const side = !field || field.anchor === 'middle' ? '' : (field.anchor === 'start') !== flipped ? 'left' : 'right'
    return list('property', quote(name), quote(text), at(move(field ? { x: field.pos.x, y: field.pos.y - 0.45 } : c.pos), field ? upright : 0), effects(1.27, side, !field))
  }
  const fields = fieldsOf(doc, c)
  const value = lib.power ?? (fields.value?.text || c.value || def.name)
  const { of: numbers } = pinNumbers(doc, def)
  return list('symbol', `(lib_id ${quote(`BreadLoom:${lib.name}`)})`, at(move(c.pos), turn), c.mirror ? '(mirror y)' : '', '(unit 1) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no)',
    `(uuid "${uuid(doc.id, c.id)}")`, property('Reference', ref, fields.ref), property('Value', value, fields.value), property('Footprint', ''), property('Datasheet', ''), property('Description', def.name),
    ...def.pins.map((p) => `(pin ${quote(numbers.get(p.id)!)} (uuid "${uuid(doc.id, c.id, p.id)}"))`),
    `(instances (project "" (path "/${root}" (reference ${quote(ref)}) (unit 1))))`)
}

export function toKicad(doc: SchematicDoc, date = new Date()): string {
  const { paper, by } = pageFor(doc)
  const move = (p: Point): Point => ({ x: p.x + by.x, y: p.y + by.y })
  const root = uuid(doc.id)
  const refs = referencesOf(doc)
  const components = Object.values(doc.components)
  const drivers = driversOf(doc, untiedNets(doc).nets)
  const { segments, labels } = connections(doc)
  const supplyOf = (c: Component): string | null => { const { netName } = defOf(doc, c.kind); return netName ? c.value || netName : null }
  const nets = netNames([...labels.map((l) => l.name), ...components.flatMap((c) => supplyOf(c) ?? [])])

  const libs = new Map<string, Lib>(), names = new Set<string>()
  const libOf = (c: Component): Lib => {
    const def = defOf(doc, c.kind)
    const supply = supplyOf(c), power = supply === null ? null : nets.get(supply)!
    const id = power === null ? c.kind : `${c.kind}/${power}`
    let lib = libs.get(id)
    if (!lib) {
      // Shorter than a text can be: what is added to it must not be cut.
      const base = (power ?? def.name).replace(/[^\p{L}\p{N}.+-]+/gu, '_').slice(0, 100).replace(/^_+|_+$/g, '') || 'Symbole'
      let name = base
      for (let n = 2; names.has(name); n++) name = `${base}_${n}`
      names.add(name)
      libs.set(id, (lib = libSymbol(doc, def, name, power, drivers)))
    }
    return lib
  }
  const symbols = components.map((c) => instance(doc, c, libOf(c), refs.get(c.id)!, root, by))

  return `${[
    '(kicad_sch (version 20231120) (generator "breadloom") (generator_version "8.0")', `(uuid "${root}")`, paper,
    list('title_block', `(title ${quote(doc.name)})`, `(date "${date.toISOString().slice(0, 10)}")`, '(comment 1 "Créé avec BreadLoom")'),
    list('lib_symbols', ...[...libs.values()].map((l) => `\n${l.text}`)),
    ...computeNets(doc).junctions.map((p) => list('junction', at(move(p)), '(diameter 0) (color 0 0 0 0)', `(uuid "${uuid(doc.id, 'junction', key(p))}")`)),
    ...Object.values(doc.noConnects).map((p) => list('no_connect', at(move(p)), `(uuid "${uuid(doc.id, 'nc', key(p))}")`)),
    ...segments.map(([a, b]) => list('wire', `(pts ${[a, b].map(move).map((p) => `(xy ${mm(p.x)} ${mm(p.y)})`).join(' ')})`, stroke(0), `(uuid "${uuid(doc.id, 'wire', key(a), key(b))}")`)),
    ...labels.map((l) => list('global_label', quote(nets.get(l.name)!), '(shape passive)', at(move(l.pos), LABEL_ANGLE[l.dir]), effects(1.27, l.dir === 0 || l.dir === 3 ? 'left' : 'right'), `(uuid "${uuid(doc.id, 'label', key(l.pos), l.name)}")`)),
    ...symbols,
    '(sheet_instances (path "/" (page "1")))',
  ].join('\n')}\n)\n`
}
