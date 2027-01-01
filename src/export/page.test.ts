import { describe, expect, it } from 'vitest'
import { addPart } from '../core/commands.ts'
import { emptyDoc, withModule } from '../core/doc.ts'
import type { ModuleDef, RealPart, SchematicDoc } from '../core/types.ts'
import { plantGptNode } from '../examples/plantgpt.ts'
import { parseDoc } from '../store/schema.ts'
import { syncViews } from '../wiring/sync.ts'
import { creditsOf, fileName, layoutPage, MARGIN, wrap } from './page.ts'

const real = (credit: RealPart['credit']): RealPart => ({
  legs: [{ pin: 'a', x: 0, y: 0 }, { pin: 'b', x: 2, y: 0 }], body: { x1: -1, y1: -5, x2: 3, y2: 1 }, plugs: true,
  art: { src: 'fz-test.svg', x: -1, y: -5, w: 4, h: 6 }, credit,
})
const part = (id: string, name: string, credit: RealPart['credit']): ModuleDef =>
  ({ id, name, pins: [{ id: 'a', name: 'A', side: 'left', type: 'passive' }, { id: 'b', name: 'B', side: 'right', type: 'passive' }], real: real(credit) })
function docWith(...modules: ModuleDef[]): SchematicDoc {
  let doc = emptyDoc('Test')
  modules.forEach((m, i) => { doc = addPart(withModule(doc, m), { kind: `mod:${m.id}`, value: m.name, pos: { x: 0, y: 40 * i } }).doc })
  return syncViews(null, doc, 'schematic')
}
const CC = 'CC BY-SA 3.0'

describe('file names', () => {
  it('keep accents and drop what file systems refuse', () => {
    expect(fileName('Nœud Plant-GPT', 'câblage', 'pdf')).toBe('Nœud Plant-GPT - câblage.pdf')
    expect(fileName('a/b\\c: "d" <e>|f?*\n', null, 'json')).toBe('a b c d e f.json')
    expect(fileName('../..', 'schéma', 'png')).toBe('Schéma - schéma.png')
    expect(fileName('x'.repeat(300), null, 'svg')).toHaveLength(104)
    expect(new TextEncoder().encode(fileName('電'.repeat(200), 'câblage', 'kicad_sch')).length).toBeLessThan(255)
    expect(fileName('con', null, 'json')).toBe('Schéma con.json')
    expect(fileName('aux.1', null, 'json')).toBe('Schéma aux.1.json')
    expect(fileName('facture\u202Efdp', null, 'json')).toBe('facturefdp.json') // its real extension is not hidden
  })
})

describe('credits', () => {
  it('name each library part once, with its author, its origin and its license', () => {
    const dht = part('1', 'DHT22', { author: 'ladyada', source: 'Adafruit', license: CC })
    const [line, ...others] = creditsOf(docWith(dht, dht, part('2', 'Relais', { author: 'Fritzing', source: 'Fritzing', license: CC })))
    expect(line).toBe('Dessins de composants\u00a0: DHT22 (ladyada, Adafruit), Relais (Fritzing). Adaptés, sous licence CC BY-SA 3.0\u00a0: creativecommons.org/licenses/by-sa/3.0')
    expect(others).toEqual([])
  })
  it('do not claim a license for imported parts', () => {
    expect(creditsOf(docWith(part('1', 'Mon capteur', { author: 'Moi', source: 'Fichier importé', license: '' })))).toEqual(['Dessins importés\u00a0: Mon capteur (Moi)'])
  })
  it('hold no control character, and no endless name', () => {
    const [line] = creditsOf(docWith(part('1', `DHT\u000222${'x'.repeat(500)}`, { author: 'lady\nada', source: 'Adafruit', license: CC })))
    expect(line).not.toMatch(/\p{Cc}/u)
    expect(line!.length).toBeLessThan(400)
    expect(line).toContain('(lady ada, Adafruit). Adaptés, sous licence CC BY-SA 3.0')
  })
  it('are not needed for the parts drawn for this project', () => {
    expect(creditsOf(syncViews(null, plantGptNode(), 'schematic'))).toEqual([])
  })
})

describe('text lines', () => {
  it('stay within the width and lose no word', () => {
    const text = 'un deux trois quatre anticonstitutionnellement cinq'
    const lines = wrap(text, 12, (s) => s.length)
    expect(lines.join(' ')).toBe(text)
    expect(lines.filter((l) => l.length > 12)).toEqual(['anticonstitutionnellement'])
    expect(wrap('', 12, (s) => s.length)).toEqual([])
  })
})

describe('A4 page', () => {
  const inside = (w: number, h: number, footer: number) => {
    const p = layoutPage({ w, h }, () => footer)
    expect(p.x).toBeGreaterThanOrEqual(MARGIN - 1e-9)
    expect(p.y).toBeGreaterThanOrEqual(MARGIN - 1e-9)
    expect(p.x + w * p.scale).toBeLessThanOrEqual(p.w - MARGIN + 1e-9)
    expect(p.y + h * p.scale).toBeLessThanOrEqual(p.h - MARGIN - footer + 1e-9)
    return p
  }
  it('turns to the side where the drawing is the largest', () => {
    expect(inside(3000, 1000, 9).landscape).toBe(true)
    expect(inside(1000, 3000, 9).landscape).toBe(false)
    expect(inside(20_000, 15_000, 40).landscape).toBe(true)
  })
  it('does not blow up a small drawing', () => {
    const p = inside(100, 80, 9)
    expect(p.landscape).toBe(false)
    expect(100 * p.scale).toBeCloseTo(25.4)
  })
})

describe('backup file', () => {
  it('gives the same document back', () => {
    const doc = docWith(part('1', 'DHT22', { author: 'ladyada', source: 'Adafruit', license: CC }))
    for (const d of [doc, syncViews(null, plantGptNode(), 'schematic')]) expect(parseDoc(JSON.parse(JSON.stringify(d, null, 1)))).toEqual(d)
  })
})
