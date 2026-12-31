/** Ten times what a part has. */
const MAX_FILES = 100
/** Twice the heaviest part known, in bytes, once everything is out. */
const MAX_SIZE = 12_000_000
export class TooLarge extends Error {}

/** Reads the files of a .zip archive. Enough for .fzpz parts: no encryption, no archive over 4 GB. */
export async function readZip(data: Uint8Array<ArrayBuffer>, wanted: (name: string) => boolean): Promise<Map<string, Uint8Array>> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let end = data.length - 22
  const first = Math.max(0, end - 0xffff) // only a comment can follow, and it isn't longer
  while (end >= first && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < first) throw new Error('Not a zip archive')
  const files = new Map<string, Uint8Array>()
  const count = view.getUint16(end + 10, true)
  if (count > MAX_FILES) throw new TooLarge()
  let at = view.getUint32(end + 16, true), room = MAX_SIZE
  for (let left = count; left > 0; left--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Damaged zip archive')
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true), header = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    if (!wanted(name)) continue
    const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true)
    const packed = data.subarray(start, start + size)
    if (method !== 0 && method !== 8) throw new Error('Unknown zip compression')
    const file = method === 0 ? packed : await inflate(packed, room)
    room -= file.length // for all of them together: a few bytes of the archive can be listed again and again
    if (room < 0) throw new TooLarge()
    files.set(name, file)
  }
  return files
}

/** The size written in the archive can lie: count what really comes out. */
async function inflate(packed: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array> {
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    size += r.value.length
    if (size > limit) {
      await reader.cancel()
      throw new TooLarge()
    }
    chunks.push(r.value)
  }
  const all = new Uint8Array(size)
  let offset = 0
  for (const c of chunks) {
    all.set(c, offset)
    offset += c.length
  }
  return all
}
