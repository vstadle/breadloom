import type { PinDef, Shape, SymbolDef } from '../core/types.ts'
import { box, line, pin, symbol } from '../parts/shapes.ts'

/** Symbols that are no parts of their own: they name a net, or lead out of the sheet. */

export const SYMBOLS: readonly SymbolDef[] = [
  symbol({
    kind: 'gnd', name: 'Masse (GND)', refPrefix: '#PWR', netName: 'GND', pins: [pin('1', 'GND', 0, 0, 3, 1, 'power_out')],
    body: box(-1.2, 1, 1.2, 2), shapes: [line([-1.2, 1], [1.2, 1]), line([-0.75, 1.5], [0.75, 1.5]), line([-0.3, 2], [0.3, 2])],
  }),
  symbol({
    kind: 'supply', name: 'Alimentation', refPrefix: '#PWR', netName: 'value', value: { type: 'text' },
    pins: [pin('1', '', 0, 0, 1, 1, 'power_out')], body: box(-1, -2.4, 1, -1), shapes: [line([-1, -1], [1, -1])],
  }),
]

export function connectorSymbol(count: number): SymbolDef {
  const first = -2 * Math.floor((count - 1) / 2)
  const body = box(-1, first - 1, 1, first + 2 * count - 1)
  const shapes: Shape[] = [{ t: 'rect', r: body, fill: 'body' }]
  const pins: PinDef[] = []
  for (let i = 0; i < count; i++) {
    const y = first + 2 * i
    shapes.push({ t: 'circle', c: [0, y], r: 0.4 })
    pins.push(pin(String(i + 1), String(i + 1), 4, y, 0, 3))
  }
  return symbol({ kind: `conn:${count}`, name: `Connecteur ${count} broches`, refPrefix: 'J', pinNames: 'outside', value: { type: 'text' }, pins, body, shapes })
}
