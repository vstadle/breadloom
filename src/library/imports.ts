import { create } from 'zustand'
import type { ModuleDef } from '../core/types.ts'
import { parseModule } from '../store/schema.ts'
import { deleteImport, listImports, saveImport } from '../store/storage.ts'
import { convertPart } from './convert.ts'
import { PartError } from './partError.ts'
import { drawingOf, unpackPart } from './import.ts'

const MAX_FILE = 20_000_000
const MAX_DRAWING = 3_000_000

/** Parts added by the user from .fzpz files, kept in this browser. */
export const useImports = create<{ parts: readonly ModuleDef[] }>()(() => ({ parts: [] }))

export const readImports = async (): Promise<void> => useImports.setState({ parts: await listImports() })

function base64(text: string): string {
  let binary = ''
  for (const b of new TextEncoder().encode(text)) binary += String.fromCharCode(b)
  return btoa(binary)
}

async function idOf(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return `imp-${[...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** Reads a .fzpz file and adds it to the parts of this browser. Throws a PartError meant for the user. */
export async function importPart(file: File): Promise<ModuleDef> {
  if (file.size > MAX_FILE) throw new PartError('Ce fichier est trop gros.')
  const data = new Uint8Array(await file.arrayBuffer())
  const { fzp, svg } = await unpackPart(data)
  const part = convertPart(fzp, svg)
  const { drawing, type } = await drawingOf(part.svg, part.art)
  const src = type === 'webp' ? `data:image/webp;base64,${drawing}` : `data:image/svg+xml;base64,${base64(drawing)}`
  if (src.length > MAX_DRAWING) throw new PartError('Le dessin de ce composant est trop lourd.')
  // Checked like any part read again later: one that is refused then would take the whole schematic with it.
  const module = parseModule({
    id: await idOf(data), name: part.module.name, pins: part.module.pins, ...(part.module.ties && { ties: part.module.ties }),
    real: { ...part.module.real, art: { src, ...part.art }, credit: { author: part.author, source: 'Fichier importé', ...(part.url && { url: part.url }), license: '' } },
  } satisfies ModuleDef)
  if (!module) throw new PartError('Ce composant est abîmé et n’a pas pu être importé.')
  await saveImport(module)
  await readImports()
  return module
}

/** Schematics that use the part keep their own copy. */
export async function forgetImport(id: string): Promise<void> {
  await deleteImport(id)
  await readImports()
}
