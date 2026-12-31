import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { unpackPart } from '../src/library/import.ts'
import { readZip } from '../src/library/zip.ts'

/** Archive made by hand. A member may be listed again and again without being there more than once: `again` names. */
function zip(files: Readonly<Record<string, string | Uint8Array>>, { packed = true, again = [] as string[] } = {}): Uint8Array<ArrayBuffer> {
  const parts: Buffer[] = [], list: Buffer[] = []
  let at = 0, last = { size: 0, at: 0 }
  const enter = (name: string) => {
    const n = Buffer.from(name), entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(packed ? 8 : 0, 10); entry.writeUInt32LE(last.size, 20); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(last.at, 42)
    list.push(entry, n)
  }
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name), data = packed ? deflateRawSync(content) : Buffer.from(content), head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(n.length, 26)
    parts.push(head, n, data)
    last = { size: data.length, at }
    at += 30 + n.length + data.length
    enter(name)
  }
  again.forEach(enter)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length / 2, 10); end.writeUInt32LE(at, 16)
  return new Uint8Array(Buffer.concat([...parts, ...list, end]))
}
const FZP = '<module><views><breadboardView><layers image="breadboard/a b.svg"/></breadboardView></views></module>'
const part = { 'part.x.fzp': FZP, 'svg.breadboard.other.svg': '<svg id="other"/>', 'svg.breadboard.a b.svg': '<svg id="right"/>', 'svg.icon.a b.svg': '<svg id="icon"/>' }

describe('archives', () => {
  it('give the wanted files, compressed or not', async () => {
    for (const packed of [true, false]) {
      const files = await readZip(zip(part, { packed }), (n) => n.startsWith('svg.icon'))
      expect([...files].map(([n, d]) => [n, new TextDecoder().decode(d)])).toEqual([['svg.icon.a b.svg', '<svg id="icon"/>']])
      expect(await unpackPart(zip(part, { packed }))).toEqual({ fzp: FZP, svg: '<svg id="right"/>' })
    }
  })
  it('are refused when they are damaged', async () => {
    const whole = zip(part)
    for (const data of [new Uint8Array(0), new Uint8Array(500), whole.slice(0, -30), whole.slice(40)]) await expect(unpackPart(data)).rejects.toThrow('Ce fichier n’est pas un composant Fritzing (.fzpz).')
  })
  it('are refused as a whole when they swell, at once', async () => {
    const swollen = { 'part.x.fzp': FZP, 'svg.breadboard.0': new Uint8Array(7_000_000) }
    expect((await unpackPart(zip(swollen))).svg).toHaveLength(7_000_000)
    const start = performance.now()
    // 7 kB that would take 0.7 GB, then the same with more names than any part has files.
    await expect(unpackPart(zip(swollen, { again: Array.from({ length: 98 }, (_, i) => `svg.breadboard.${i + 1}`) }))).rejects.toThrow('Ce fichier est trop gros.')
    await expect(unpackPart(zip(part, { again: Array.from({ length: 60_000 }, (_, i) => `svg.breadboard.${i}`) }))).rejects.toThrow('Ce fichier est trop gros.')
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
