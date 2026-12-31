import type { Leg, PinDef, Shape } from '../core/types.ts'
import type { BasicPart } from './part.ts'
import { arrow, box, line, pin, poly, symbol } from './shapes.ts'

/**
 * The basic parts, each described once: what it looks like on both sheets, and what the checks have to know of it. To add
 * one: an entry here, its drawing in wiring/art.tsx, and its model in simulation/bench.ts if a current goes through it.
 * Schematics are saved with these kinds, pins, legs and origins: they never change.
 */

const legs = (...list: [string, number, number][]): Leg[] => list.map(([pin, x, y]) => ({ pin, x, y }))
const twoPins = (len: number, a = '1', b = '2'): PinDef[] => [pin(a, a, -4, 0, 2, len), pin(b, b, 4, 0, 0, len)]

const LED_COLORS = [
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

const RGB = ['R', 'G', 'B']
function rgbLed(kind: string, common: 'anode' | 'cathode', keywords: string): BasicPart {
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
  return {
    symbol: symbol({
      kind, name: `LED RGB (${common} commune)`, refPrefix: 'D', pinNames: 'outside', shapes, body: box(-3, -3, 3, 3),
      pins: [pin('R', 'R', -6, -2, 2, 3), pin('G', 'G', -6, 0, 2, 3), pin('B', 'B', -6, 2, 2, 3),
        pin('COM', common === 'anode' ? 'A' : 'K', 6, 0, 0, 3)],
    }),
    tile: { label: `LED RGB ${common}`, value: '', keywords },
    footprint: { legs: legs(['R', -2, 0], ['COM', 0, 0], ['G', 2, 0], ['B', 4, 0]), body: box(-1.3, -9.6, 3.3, -2.6), plugs: true },
    needed: [['COM'], RGB], leads: ['COM', ...RGB], passes: false,
    light: { colors: RGB, common: 'COM', anodes: common === 'anode' ? ['COM'] : RGB },
  }
}

const transistorCircle: Shape = { t: 'circle', c: [0.7, 0], r: 2.5 }

/** In the order of their tiles. */
const COMPONENTS: readonly BasicPart[] = [
  {
    symbol: symbol({
      kind: 'resistor', name: 'Résistance', refPrefix: 'R', value: { type: 'quantity', unit: 'Ω' },
      pins: twoPins(2), body: box(-2, -0.8, 2, 0.8), shapes: [{ t: 'rect', r: box(-2, -0.8, 2, 0.8), fill: 'body' }],
    }),
    tile: { label: 'Résistance', value: '10k', keywords: 'resistor resistance ohm r' },
    footprint: { legs: legs(['1', -4, 0], ['2', 4, 0]), body: box(-2.5, -1, 2.5, 1), plugs: true },
    leads: ['1', '2'], passes: false,
  },
  {
    symbol: symbol({
      kind: 'led', name: 'LED', refPrefix: 'D', value: { type: 'choice', options: LED_COLORS },
      pins: twoPins(3, 'A', 'K'), body: box(-1, -2.8, 1.8, 1.1), shapes: [...triangle('value'), ...lightArrows],
    }),
    tile: { label: 'LED', value: 'rouge', keywords: 'del diode lumiere rouge' },
    footprint: { legs: legs(['A', 0, 0], ['K', 2, 0]), body: box(-1.3, -9, 3.3, -2), plugs: true },
    leads: ['A', 'K'], passes: false, light: { colors: ['A'], common: 'K', anodes: ['A'] },
  },
  rgbLed('led_rgb_ca', 'anode', 'rgb anode commune led couleur ca'),
  rgbLed('led_rgb_cc', 'cathode', 'rgb cathode commune led couleur cc'),
  {
    symbol: symbol({
      kind: 'capacitor', name: 'Condensateur', refPrefix: 'C', value: { type: 'quantity', unit: 'F' },
      pins: twoPins(3.6), body: box(-0.5, -1.4, 0.5, 1.4),
      shapes: [line([-0.4, -1.4], [-0.4, 1.4]), line([0.4, -1.4], [0.4, 1.4])],
    }),
    tile: { label: 'Condensateur', value: '100n', keywords: 'capacitor capacite farad c' },
    footprint: { legs: legs(['1', -2, 0], ['2', 2, 0]), body: box(-2.4, -6.4, 2.4, -1.4), plugs: true },
    leads: [], passes: false,
  },
  {
    symbol: symbol({
      kind: 'button', name: 'Bouton poussoir', refPrefix: 'S', pins: twoPins(2.3), body: box(-1.7, -2, 1.7, 0.3),
      shapes: [{ t: 'circle', c: [-1.5, 0], r: 0.25 }, { t: 'circle', c: [1.5, 0], r: 0.25 },
        line([-1.7, -1], [1.7, -1]), line([0, -1], [0, -2]), line([-0.6, -2], [0.6, -2])],
    }),
    tile: { label: 'Bouton', value: '', keywords: 'poussoir button push' },
    footprint: { legs: legs(['1', 0, 0], ['2', 4, 0], ['1', 0, 6], ['2', 4, 6]), body: box(-0.5, 0.6, 4.5, 5.4), plugs: true },
    leads: ['1', '2'], passes: true, contact: true,
  },
  {
    symbol: symbol({
      kind: 'switch', name: 'Interrupteur', refPrefix: 'S', pins: twoPins(2.3), body: box(-1.7, -1.5, 1.7, 0.3),
      shapes: [{ t: 'circle', c: [-1.5, 0], r: 0.25 }, { t: 'circle', c: [1.5, 0], r: 0.25 }, line([-1.3, -0.15], [1.4, -1.4])],
    }),
    tile: { label: 'Interrupteur', value: '', keywords: 'switch commutateur' },
    footprint: { legs: legs(['', -2, 0], ['1', 0, 0], ['2', 2, 0]), body: box(-3.4, -4.4, 3.4, -1), plugs: true },
    leads: ['1', '2'], passes: true, contact: true,
  },
  {
    symbol: symbol({
      kind: 'potentiometer', name: 'Potentiomètre', refPrefix: 'RV', value: { type: 'quantity', unit: 'Ω' },
      pins: [...twoPins(2), pin('W', 'W', 0, -4, 3, 3.2)], body: box(-2, -0.8, 2, 0.8),
      shapes: [{ t: 'rect', r: box(-2, -0.8, 2, 0.8), fill: 'body' }, arrow(0, -0.8, 0, 1)],
    }),
    tile: { label: 'Potentiomètre', value: '10k', keywords: 'pot trimmer variable' },
    footprint: { legs: legs(['1', -2, 0], ['W', 0, 0], ['2', 2, 0]), body: box(-3.8, -8.4, 3.8, -0.8), plugs: true },
    needed: [['W'], ['1', '2']], leads: ['1', 'W', '2'], passes: false,
  },
  {
    symbol: symbol({
      kind: 'diode', name: 'Diode', refPrefix: 'D', value: { type: 'text' },
      pins: twoPins(3, 'A', 'K'), body: box(-1, -1.1, 1, 1.1), shapes: triangle(),
    }),
    tile: { label: 'Diode', value: '1N4148', keywords: 'diode 1n4148 1n4007' },
    footprint: { legs: legs(['A', -4, 0], ['K', 4, 0]), body: box(-2, -1, 2, 1), plugs: true },
    leads: ['A', 'K'], passes: true,
  },
  {
    symbol: symbol({
      kind: 'npn', name: 'Transistor NPN', refPrefix: 'Q', value: { type: 'text' }, body: box(-1.8, -2.5, 3.2, 2.5),
      pins: [pin('B', 'B', -4, 0, 2, 3.4), pin('C', 'C', 2, -4, 3, 2.2), pin('E', 'E', 2, 4, 1, 2.2)],
      shapes: [transistorCircle, line([-0.6, -1.4], [-0.6, 1.4]), line([-0.6, -0.6], [2, -1.8]), line([-0.6, 0.6], [2, 1.8]),
        arrow(1.6, 1.62, 0.908, 0.419, 0.8)],
    }),
    tile: { label: 'NPN', value: '2N2222', keywords: 'transistor bipolaire bjt 2n2222' },
    footprint: { legs: legs(['E', -2, 0], ['B', 0, 0], ['C', 2, 0]), body: box(-2, -6.4, 2, -2.4), plugs: true },
    leads: ['C', 'E'], passes: true, command: ['B', 'E'],
  },
  {
    symbol: symbol({
      kind: 'nmos', name: 'Transistor N-MOS', refPrefix: 'Q', value: { type: 'text' }, body: box(-1.8, -2.5, 3.2, 2.5),
      pins: [pin('G', 'G', -4, 0, 2, 3), pin('D', 'D', 2, -4, 3, 2.8), pin('S', 'S', 2, 4, 1, 2.8)],
      shapes: [transistorCircle, line([-1, -1.3], [-1, 1.3]), line([-0.4, -1.6], [-0.4, -0.8]), line([-0.4, -0.4], [-0.4, 0.4]),
        line([-0.4, 0.8], [-0.4, 1.6]), line([-0.4, -1.2], [2, -1.2]), line([-0.4, 1.2], [2, 1.2]),
        line([-0.4, 0], [2, 0], [2, 1.2]), arrow(-0.3, 0, -1, 0)],
    }),
    tile: { label: 'N-MOS', value: '2N7000', keywords: 'transistor mosfet nmos 2n7000' },
    footprint: { legs: legs(['S', -2, 0], ['G', 0, 0], ['D', 2, 0]), body: box(-2, -6.4, 2, -2.4), plugs: true },
    leads: ['D', 'S'], passes: true, command: ['G', 'S'],
  },
]

/** Its tile is with the supplies. */
export const BATTERY: BasicPart = {
  symbol: symbol({
    kind: 'battery', name: 'Pile / source continue', refPrefix: 'BT', value: { type: 'quantity', unit: 'V' },
    pins: [pin('+', '+', 0, -4, 3, 3.6), pin('-', '−', 0, 4, 1, 3.6)], body: box(-1.6, -0.6, 1.6, 0.6),
    shapes: [line([-1.6, -0.4], [1.6, -0.4]), line([-0.8, 0.4], [0.8, 0.4]), line([1, -1.6], [1.8, -1.6]), line([1.4, -2], [1.4, -1.2])],
  }),
  tile: { label: 'Pile', value: '9', keywords: 'batterie battery source generateur tension' },
  footprint: { legs: legs(['+', -4, 0], ['-', 6, 0]), body: box(-9.4, 1.6, 11.4, 39), plugs: false },
  leads: ['+', '-'], passes: true,
}

export const BASICS: readonly BasicPart[] = [...COMPONENTS, BATTERY]

const byKind = new Map(BASICS.map((p) => [p.symbol.kind, p]))
export const basicOf = (kind: string): BasicPart | undefined => byKind.get(kind)
