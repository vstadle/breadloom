import { execFile, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { defOf, pinsOf } from '../src/catalog/index.ts'
import { circuit } from '../src/checks/testCircuit.ts'
import { addPart, connect, moveSelection, setLabel, toggleNoConnect, updateComponent } from '../src/core/commands.ts'
import { emptyDoc } from '../src/core/doc.ts'
import { computeNets, pinKey, untiedNets } from '../src/core/nets.ts'
import type { Point, Rot, SchematicDoc, Wire } from '../src/core/types.ts'
import { plantGptNode } from '../src/examples/plantgpt.ts'
import { pinNumbers, referencesOf, toKicad } from '../src/export/kicad.ts'

const run = promisify(execFile)
const installed = spawnSync('kicad-cli', ['version']).status === 0
let dir = ''
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'breadloom-')) })
afterAll(() => rmSync(dir, { recursive: true }))

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
let count = 0
function save(doc: SchematicDoc): string {
  const file = join(dir, `essai ${++count}.kicad_sch`)
  writeFileSync(file, toKicad(doc))
  return file
}
/** Pins connected together according to KiCad, as sorted lists of "R1.2". */
async function kicadNets(doc: SchematicDoc): Promise<string[]> {
  const file = save(doc)
  await run('kicad-cli', ['sch', 'export', 'netlist', '--format', 'kicadxml', '-o', `${file}.xml`, file])
  const nets = readFileSync(`${file}.xml`, 'utf8').match(/<net .*?<\/net>/gs) ?? []
  return nets.map((net) => [...net.matchAll(/<node ref="(.*?)" pin="(.*?)"/g)].map((m) => `${decode(m[1]!)}.${decode(m[2]!)}`).sort().join(' ')).sort()
}
/** The same for us. KiCad can't know that an unused pin is joined to another one inside the part: it stays apart. */
function ourNets(doc: SchematicDoc): string[] {
  const refs = referencesOf(doc), apart = untiedNets(doc)
  const found: string[] = []
  for (const net of computeNets(doc).nets) {
    const joined: string[] = []
    const real = net.pins.filter((p) => !defOf(doc, doc.components[p.component]!.kind).netName)
    for (const p of real) {
      const name = `${refs.get(p.component)}.${pinNumbers(doc, defOf(doc, doc.components[p.component]!.kind)).of.get(p.pin.id)}`
      const alone = apart.nets[apart.ofPin.get(pinKey(p.component, p.pin.id))!]!
      if (alone.pins.length === 1 && !alone.wires.length && !alone.named) found.push(name)
      else joined.push(name)
    }
    if (joined.length) found.push(joined.sort().join(' '))
  }
  return found.sort()
}

const KINDS = ['resistor', 'potentiometer', 'led', 'led_rgb_ca', 'diode', 'npn', 'nmos', 'switch', 'button', 'battery', 'capacitor', 'conn:5', 'bmp280', 'ads1015', 'yl69', 'rpi', 'uno', 'esp32_30', 'esp32_38', 'pico', 'rc522', 'oled', 'mq', 'servo'] as const
const NAMES = ['SDA', 'SCL', 'GND', '3V3', 'A/B', 'D[0..3]', '{A B}', '${VALUE}', '~{RST}', 'a"b\\c', 'fil n°1 é', 'N1', 'N2']
/** Crowded sheet drawn at random, with the commands of the editor. */
function randomSheet(seed: number): SchematicDoc {
  let s = seed * 7919
  const below = (n: number) => (s = (s * 16807) % 2147483647) % n
  const pick = <T,>(items: readonly T[]): T => items[below(items.length)]!
  let doc = emptyDoc(`Circuit ${seed}`)
  for (let i = 0; i < 9; i++) {
    const kind = i === 0 ? pick(['rpi', 'uno']) : pick(KINDS.slice(0, 15))
    doc = addPart(doc, { kind, value: 'x', pos: { x: 2 * below(45), y: 2 * below(35) }, rot: (90 * below(4)) as Rot, mirror: below(2) === 1 }).doc
  }
  for (let i = 0; i < 4; i++) doc = addPart(doc, { ...pick([{ kind: 'gnd', value: '' }, { kind: 'supply', value: '3V3' }, { kind: 'supply', value: '5V' }]), pos: { x: 2 * below(45), y: 2 * below(35) }, rot: (90 * below(4)) as Rot }).doc
  const pin = () => pick(pinsOf(doc, pick(Object.values(doc.components)))).pos
  for (let i = 0; i < 16; i++) doc = connect(doc, pin(), pin())
  for (let i = 0; i < 5; i++) doc = setLabel(doc, pin(), pick(NAMES))
  for (let i = 0; i < 4; i++) doc = moveSelection(doc, new Set([pick(Object.keys(doc.components))]), { x: 2 * (below(9) - 4), y: 2 * (below(9) - 4) })
  return toggleNoConnect(doc, pin())
}

/** A schematic whose texts hold what is pasted by mistake: control characters, and far too long a name. */
function badTexts(): SchematicDoc {
  const c = circuit()
  c.add('R1', 'resistor', '1k')
  c.add('U1', 'bmp280', `BMP\u0002\n280${'x'.repeat(500)}`)
  c.net('S\u0007IG', 'R1.1', 'U1.SDA')
  c.power('3V3\u0000', 'R1.2')
  c.change((d) => ({ ...updateComponent(d, c.ids.R1!, { ref: 'R\u00011' }), name: 'Essai\u0002' }))
  return c.doc
}
describe('KiCad file', () => {
  it('holds no control character, and no endless text', () => {
    const text = toKicad(badTexts())
    expect(text.replaceAll('\n', '')).not.toMatch(/\p{Cc}/u)
    expect([...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].filter((m) => m[1]!.length > 200)).toEqual([])
    expect(text).toContain('(title "Essai ")')
  })
})

describe.skipIf(!installed)('KiCad', () => {
  it('reads a schematic whose texts were damaged', async () => {
    const doc = badTexts()
    expect(await kicadNets(doc)).toEqual(ourNets(doc))
  })

  it('finds the connections of the Plant-GPT node, and no mistake in it', async () => {
    const doc = plantGptNode()
    expect(await kicadNets(doc)).toEqual(ourNets(doc))
    const file = save(doc)
    await run('kicad-cli', ['sch', 'erc', '--severity-error', '--format', 'json', '-o', `${file}.json`, file])
    const report = JSON.parse(readFileSync(`${file}.json`, 'utf8')) as { sheets: { violations: { type: string }[] }[] }
    // Unused pins are the only thing it reports: the schematic doesn't say that they are left so on purpose.
    expect([...new Set(report.sheets.flatMap((s) => s.violations.map((v) => v.type)))].sort()).toEqual(['pin_not_connected', 'pin_not_driven'])
  })

  it('joins what only meets inside a board', async () => {
    const c = circuit()
    c.add('RPI1', 'rpi')
    for (const [ref, ground, supply] of [['U2', '9', '1'], ['U3', '39', '17']] as const) {
      c.add(ref, 'bmp280')
      c.change((d) => connect(connect(d, c.at(`${ref}.GND`), c.at(`RPI1.${ground}`)), c.at(`${ref}.VCC`), c.at(`RPI1.${supply}`)))
    }
    const nets = await kicadNets(c.doc)
    expect(nets).toEqual(ourNets(c.doc))
    expect(nets).toContain('RPI1.39 RPI1.9 U2.2 U3.2')
    expect(nets).toContain('RPI1.1 RPI1.17 U2.1 U3.1')
  })

  it('keeps apart two wires that share a corner, and a corner that sits on a wire', async () => {
    const c = circuit()
    for (let i = 1; i <= 8; i++) c.add(`R${i}`, 'resistor', '1k')
    const wire = (id: string, from: string, to: string, ...corners: Point[]): Wire => ({ id, auto: false, points: [c.at(from), ...corners, c.at(to)] })
    /** From one pin to another through a given point, with straight pieces only. */
    const through = (id: string, from: string, to: string, p: Point, side: number): Wire => {
      const a = c.at(from), b = c.at(to)
      return wire(id, from, to, { x: side, y: a.y }, { x: side, y: p.y }, p, { x: p.x, y: b.y + 3 * Math.sign(p.y - b.y) }, { x: b.x, y: b.y + 3 * Math.sign(p.y - b.y) })
    }
    const wires = [
      through('w1', 'R1.2', 'R3.1', { x: 40, y: 150 }, 30), through('w2', 'R2.2', 'R4.1', { x: 40, y: 150 }, 50),
      through('w3', 'R5.2', 'R7.1', { x: 40, y: 390 }, 30), wire('w4', 'R6.2', 'R8.2', { x: 40, y: c.at('R6.2').y }, { x: 40, y: c.at('R8.2').y }),
    ]
    c.change((d) => ({ ...d, wires: Object.fromEntries(wires.map((w) => [w.id, w])) }))
    const nets = await kicadNets(c.doc)
    expect(nets).toEqual(ourNets(c.doc))
    expect(nets).toEqual(expect.arrayContaining(['R1.2 R3.1', 'R2.2 R4.1', 'R5.2 R7.1', 'R6.2 R8.2']))
  })

  it('attaches what sits in the middle of a wire', async () => {
    const c = circuit()
    for (const ref of ['R1', 'R2', 'R3', 'R4']) c.add(ref, 'resistor', '1k')
    const a = c.at('R1.2'), b = c.at('R3.2'), pin = c.at('R2.2')
    const x = a.x + 10
    c.change((d) => ({ ...d, wires: {
      long: { id: 'long', auto: false, points: [a, { x, y: a.y }, { x, y: b.y }, b] },
      branch: { id: 'branch', auto: false, points: [pin, { x, y: pin.y }] },
    }, labels: { l1: { id: 'l1', name: 'MILIEU', pos: { x, y: pin.y + 20 }, dir: 0 }, l2: { id: 'l2', name: 'MILIEU', pos: c.at('R4.1'), dir: 2 } } }))
    const nets = await kicadNets(c.doc)
    expect(nets).toEqual(ourNets(c.doc))
    expect(nets).toContain('R1.2 R2.2 R3.2 R4.1')
  })

  it('accepts any name, reference and value', async () => {
    const c = circuit()
    const names = [...NAMES, 'A', 'B', 'D0', 'VALUE', 'RST', '+5V', '3.3V', 'Data 1', '/RESET', '${REFERENCE}', 'x'.repeat(60)]
    names.forEach((name, i) => {
      c.add(`R${2 * i + 1}`, 'resistor', name)
      c.add(`R${2 * i + 2}`, 'resistor', name)
      c.net(name, `R${2 * i + 1}.1`, `R${2 * i + 2}.1`)
    })
    c.power('A/B', 'R1.2')
    c.power('D[0..3]', 'R2.2')
    for (const [i, ref] of ['Ma LED', 'LED', '12', 'R 1', 'É3', 'a"b', 'U1A'].entries()) c.change((d) => updateComponent(d, c.ids[`R${i + 5}`]!, { ref }))
    const nets = await kicadNets(c.doc)
    expect(nets).toEqual(ourNets(c.doc))
    expect(nets.filter((n) => n.split(' ').length >= 2)).toHaveLength(names.length)
  })

  it('keeps apart names that KiCad would read as the same', async () => {
    const c = circuit()
    const pairs = [['@{"GND"}', 'GND'], ['@{1+1}', '2'], ['A{slash}B', 'A/B'], ['{brace}X', '{X'], ['${X}', '$(X)'], ['~{RST}', '~{slash}'], ['~{slash}', '~/'], ['{A B}', '(A B)'], ['x_', 'x'], ['é', 'e\u0301']]
    const names = [...new Set(pairs.flat())]
    names.forEach((name, i) => {
      c.add(`R${2 * i + 1}`, 'resistor', '1k')
      c.add(`R${2 * i + 2}`, 'resistor', name)
      c.net(name, `R${2 * i + 1}.1`, `R${2 * i + 2}.1`)
    })
    c.power('A{slash}B', 'R1.2') // a supply follows the same rule as the name of a wire
    // A name typed here loses the space at its end, not one that is read from a file.
    c.change((d) => ({ ...d, labels: Object.fromEntries(Object.entries(d.labels).map(([id, l]) => [id, l.name === 'x_' ? { ...l, name: 'x ' } : l])) }))
    const nets = await kicadNets(c.doc)
    expect(nets).toEqual(ourNets(c.doc))
    expect(nets.filter((n) => n.split(' ').length >= 2)).toHaveLength(names.length)
  })

  it('finds the same connections as us on random sheets', { timeout: 60_000 }, async () => {
    const wrong: string[] = []
    const seeds = Array.from({ length: 40 }, (_, i) => i + 1)
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let seed = seeds.shift(); seed !== undefined; seed = seeds.shift()) {
        const doc = randomSheet(seed)
        const theirs = await kicadNets(doc), ours = ourNets(doc)
        const extra = theirs.filter((n) => !ours.includes(n)), missing = ours.filter((n) => !theirs.includes(n))
        if (extra.length + missing.length) wrong.push(`sheet ${seed}: KiCad ${extra.slice(0, 3).join(' | ')} — us ${missing.slice(0, 3).join(' | ')}`)
      }
    }))
    expect(wrong).toEqual([])
  })
})
