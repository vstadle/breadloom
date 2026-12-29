/** Entry point of tools/build-library.ts, run inside a browser page. Not part of the application. */
import { convertPart, type Converted } from './convert.ts'
import { drawingOf, unpackPart } from './import.ts'

export async function prepare(input: { fzp: string; svg: string } | { zip: string }): Promise<Omit<Converted, 'svg'> & { drawing: string; type: string }> {
  const files = 'zip' in input ? await unpackPart(Uint8Array.from(atob(input.zip), (c) => c.charCodeAt(0))) : input
  const { svg, ...part } = convertPart(files.fzp, files.svg)
  return { ...part, ...(await drawingOf(svg, part.art)) }
}
