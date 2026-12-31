import { cleanText } from '../core/text.ts'
import type { ModuleDef, ModulePin, PinDef, PinType, SymbolDef } from '../core/types.ts'

const CHAR = 0.72 // average width of a pin-name character, in grid units
const evenUp = (v: number): number => Math.ceil(v / 2) * 2

/** Box with named pins on its four sides, laid out from the pin list alone. */
export function moduleSymbol(kind: string, def: Pick<ModuleDef, 'name' | 'pins' | 'ties'>, refPrefix = 'U'): SymbolDef {
  const on = (side: ModulePin['side']) => def.pins.filter((p) => p.side === side)
  const left = on('left'), right = on('right'), top = on('top'), bottom = on('bottom')
  const widest = (pins: readonly ModulePin[]) => Math.max(0, ...pins.map((p) => p.name.length)) * CHAR

  const half = Math.max(
    4,
    evenUp((widest(left) + widest(right) + 2) / 2),
    evenUp(Math.max(top.length, bottom.length) + 1),
  )
  const rows = Math.max(left.length, right.length, 1)
  const firstRow = -2 * Math.floor((rows - 1) / 2)
  // Names of the top and bottom pins are written vertically inside the box: leave them room.
  const y1 = firstRow - evenUp(top.length ? widest(top) + 0.8 : 2)
  const y2 = firstRow + 2 * (rows - 1) + evenUp(bottom.length ? widest(bottom) + 0.8 : 2)

  const pins: PinDef[] = []
  const used = new Set<string>()
  const push = (p: ModulePin, x: number, y: number, dir: PinDef['dir']) => {
    const base = p.id ?? p.number ?? p.name
    let id = base
    for (let n = 2; used.has(id); n++) id = `${base}#${n}`
    used.add(id)
    pins.push({ id, name: p.name, number: p.number ?? '', pos: { x, y }, dir, len: 2, type: p.type, role: p.role, maxVolts: p.maxVolts })
  }
  left.forEach((p, i) => push(p, -half - 2, firstRow + 2 * i, 2))
  right.forEach((p, i) => push(p, half + 2, firstRow + 2 * i, 0))
  const column = (count: number, i: number) => -2 * Math.floor((count - 1) / 2) + 2 * i
  top.forEach((p, i) => push(p, column(top.length, i), y1 - 2, 3))
  bottom.forEach((p, i) => push(p, column(bottom.length, i), y2 + 2, 1))

  const body = { x1: -half, y1, x2: half, y2 }
  return {
    kind, name: def.name, refPrefix, pins, body,
    shapes: [{ t: 'rect', r: body, fill: 'body' }],
    value: { type: 'text' }, pinNames: 'inside', ...(def.ties && { ties: def.ties }),
  }
}

const SUPPLY = /^\+?(vcc|vdd|vin|vbat|vbus|vio|vsys|v\+|\d+([.,]\d+)?v\d*|\d+v\d+)$/i
const GROUND = /^(a|d|p)?gnd\d*$|^vss$|^0v$|^masse$/i

export const isSupplyName = (name: string): boolean => SUPPLY.test(name)
export const isGroundName = (name: string): boolean => GROUND.test(name)

function pinType(name: string): PinType {
  if (GROUND.test(name)) return 'ground'
  if (name === 'NC') return 'nc'
  return SUPPLY.test(name) ? 'power_in' : 'bidi'
}

/** Turns "VCC, GND, SDA, SCL" into the pins of a module. */
export const pinsFromText = (text: string): ModulePin[] => arrangePins(text.split(/[\n,;]+/).map((s) => ({ name: cleanText(s).trim() })).filter((p) => p.name))

/** Supplies on top, grounds at the bottom, signals on the sides. */
export function arrangePins(names: readonly { readonly name: string; readonly id?: string }[]): ModulePin[] {
  const typed = names.map((p) => ({ ...p, type: pinType(p.name) }))
  const signals = typed.filter((p) => p.type === 'bidi')
  const rightCount = signals.length <= 6 ? signals.length : Math.ceil(signals.length / 2)
  return typed.map((p): ModulePin => {
    const role = /^sda/i.test(p.name) ? 'sda' : /^scl/i.test(p.name) ? 'scl' : undefined
    if (p.type === 'power_in') return { ...p, side: 'top' }
    if (p.type === 'ground') return { ...p, side: 'bottom' }
    return { ...p, side: signals.indexOf(p) < rightCount ? 'right' : 'left', ...(role && { role }) }
  })
}
