import type { Dir, PinDef, PinType, Rect, Shape, SymbolDef } from '../core/types.ts'

const pin = (id: string, name: string, x: number, y: number, dir: Dir, len: number, type: PinType = 'passive'): PinDef =>
  ({ id, name, number: id, pos: { x, y }, dir, len, type })
const line = (...pts: [number, number][]): Shape => ({ t: 'line', pts })
const poly = (fill: 'ink' | 'body' | 'value' | undefined, ...pts: [number, number][]): Shape =>
  ({ t: 'line', pts, closed: true, ...(fill && { fill }) })
const box = (x1: number, y1: number, x2: number, y2: number): Rect => ({ x1, y1, x2, y2 })
/** Arrow head with its tip at (x, y), pointing along (dx, dy), a unit vector. */
const arrow = (x: number, y: number, dx: number, dy: number, size = 0.7): Shape =>
  poly('ink', [x, y], [x - dx * size - dy * size * 0.45, y - dy * size + dx * size * 0.45], [x - dx * size + dy * size * 0.45, y - dy * size - dx * size * 0.45])

type Draft = Omit<SymbolDef, 'pinNames' | 'value'> & Partial<Pick<SymbolDef, 'pinNames' | 'value'>>
const symbol = (d: Draft): SymbolDef => ({ pinNames: 'none', value: { type: 'none' }, ...d })

const twoPins = (len: number, a = '1', b = '2'): PinDef[] => [pin(a, a, -4, 0, 2, len), pin(b, b, 4, 0, 0, len)]

export const LED_COLORS = [
  { value: 'rouge', label: 'Rouge' }, { value: 'verte', label: 'Verte' }, { value: 'bleue', label: 'Bleue' },
  { value: 'jaune', label: 'Jaune' }, { value: 'blanche', label: 'Blanche' },
] as const

const D = Math.SQRT1_2
const lightArrows: Shape[] = [
  line([0.5, -1.2], [1.7, -2.4]), arrow(1.8, -2.5, D, -D, 0.6),
  line([-0.5, -1.6], [0.7, -2.8]), arrow(0.8, -2.9, D, -D, 0.6),
]
const triangle = (fill?: 'value'): Shape[] => [
  poly(fill, [-1, -1.1], [-1, 1.1], [1, 0]), line([1, -1.1], [1, 1.1]),
]

function rgbLed(kind: string, common: 'anode' | 'cathode'): SymbolDef {
  const shapes: Shape[] = [{ t: 'rect', r: box(-3, -3, 3, 3), fill: 'body' }]
  for (const y of [-2, 0, 2]) {
    // The arrow points along the current: towards the color pin with a common anode, away from it otherwise.
    const s = common === 'anode' ? -1 : 1
    shapes.push(
      poly(undefined, [-0.6 * s - 0.4, y - 0.6], [-0.6 * s - 0.4, y + 0.6], [0.6 * s - 0.4, y]),
      line([0.6 * s - 0.4, y - 0.6], [0.6 * s - 0.4, y + 0.6]),
      line([-3, y], [-1, y]), line([0.2, y], [2, y]),
    )
  }
  shapes.push(line([2, -2], [2, 2]), line([2, 0], [3, 0]))
  return symbol({
    kind, name: `LED RGB (${common} commune)`, refPrefix: 'D', pinNames: 'outside', shapes, body: box(-3, -3, 3, 3),
    pins: [pin('R', 'R', -6, -2, 2, 3), pin('G', 'G', -6, 0, 2, 3), pin('B', 'B', -6, 2, 2, 3),
      pin('COM', common === 'anode' ? 'A' : 'K', 6, 0, 0, 3)],
  })
}

const transistorCircle: Shape = { t: 'circle', c: [0.7, 0], r: 2.5 }

export const SYMBOLS: readonly SymbolDef[] = [
  symbol({
    kind: 'resistor', name: 'Résistance', refPrefix: 'R', value: { type: 'quantity', unit: 'Ω' },
    pins: twoPins(2), body: box(-2, -0.8, 2, 0.8), shapes: [{ t: 'rect', r: box(-2, -0.8, 2, 0.8), fill: 'body' }],
  }),
  symbol({
    kind: 'potentiometer', name: 'Potentiomètre', refPrefix: 'RV', value: { type: 'quantity', unit: 'Ω' },
    pins: [...twoPins(2), pin('W', 'W', 0, -4, 3, 3.2)], body: box(-2, -0.8, 2, 0.8),
    shapes: [{ t: 'rect', r: box(-2, -0.8, 2, 0.8), fill: 'body' }, arrow(0, -0.8, 0, 1)],
  }),
  symbol({
    kind: 'capacitor', name: 'Condensateur', refPrefix: 'C', value: { type: 'quantity', unit: 'F' },
    pins: twoPins(3.6), body: box(-0.5, -1.4, 0.5, 1.4),
    shapes: [line([-0.4, -1.4], [-0.4, 1.4]), line([0.4, -1.4], [0.4, 1.4])],
  }),
  symbol({
    kind: 'diode', name: 'Diode', refPrefix: 'D', value: { type: 'text' },
    pins: twoPins(3, 'A', 'K'), body: box(-1, -1.1, 1, 1.1), shapes: triangle(),
  }),
  symbol({
    kind: 'led', name: 'LED', refPrefix: 'D', value: { type: 'choice', options: LED_COLORS },
    pins: twoPins(3, 'A', 'K'), body: box(-1, -2.8, 1.8, 1.1), shapes: [...triangle('value'), ...lightArrows],
  }),
  rgbLed('led_rgb_ca', 'anode'),
  rgbLed('led_rgb_cc', 'cathode'),
  symbol({
    kind: 'switch', name: 'Interrupteur', refPrefix: 'S', pins: twoPins(2.3), body: box(-1.7, -1.5, 1.7, 0.3),
    shapes: [{ t: 'circle', c: [-1.5, 0], r: 0.25 }, { t: 'circle', c: [1.5, 0], r: 0.25 }, line([-1.3, -0.15], [1.4, -1.4])],
  }),
  symbol({
    kind: 'button', name: 'Bouton poussoir', refPrefix: 'S', pins: twoPins(2.3), body: box(-1.7, -2, 1.7, 0.3),
    shapes: [{ t: 'circle', c: [-1.5, 0], r: 0.25 }, { t: 'circle', c: [1.5, 0], r: 0.25 },
      line([-1.7, -1], [1.7, -1]), line([0, -1], [0, -2]), line([-0.6, -2], [0.6, -2])],
  }),
  symbol({
    kind: 'npn', name: 'Transistor NPN', refPrefix: 'Q', value: { type: 'text' }, body: box(-1.8, -2.5, 3.2, 2.5),
    pins: [pin('B', 'B', -4, 0, 2, 3.4), pin('C', 'C', 2, -4, 3, 2.2), pin('E', 'E', 2, 4, 1, 2.2)],
    shapes: [transistorCircle, line([-0.6, -1.4], [-0.6, 1.4]), line([-0.6, -0.6], [2, -1.8]), line([-0.6, 0.6], [2, 1.8]),
      arrow(1.6, 1.62, 0.908, 0.419, 0.8)],
  }),
  symbol({
    kind: 'nmos', name: 'Transistor N-MOS', refPrefix: 'Q', value: { type: 'text' }, body: box(-1.8, -2.5, 3.2, 2.5),
    pins: [pin('G', 'G', -4, 0, 2, 3), pin('D', 'D', 2, -4, 3, 2.8), pin('S', 'S', 2, 4, 1, 2.8)],
    shapes: [transistorCircle, line([-1, -1.3], [-1, 1.3]), line([-0.4, -1.6], [-0.4, -0.8]), line([-0.4, -0.4], [-0.4, 0.4]),
      line([-0.4, 0.8], [-0.4, 1.6]), line([-0.4, -1.2], [2, -1.2]), line([-0.4, 1.2], [2, 1.2]),
      line([-0.4, 0], [2, 0], [2, 1.2]), arrow(-0.3, 0, -1, 0)],
  }),
  symbol({
    kind: 'battery', name: 'Pile / source continue', refPrefix: 'BT', value: { type: 'quantity', unit: 'V' },
    pins: [pin('+', '+', 0, -4, 3, 3.6), pin('-', '−', 0, 4, 1, 3.6)], body: box(-1.6, -0.6, 1.6, 0.6),
    shapes: [line([-1.6, -0.4], [1.6, -0.4]), line([-0.8, 0.4], [0.8, 0.4]), line([1, -1.6], [1.8, -1.6]), line([1.4, -2], [1.4, -1.2])],
  }),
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
