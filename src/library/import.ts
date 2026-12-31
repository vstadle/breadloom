import { PartError } from './partError.ts'
import { breadboardImage } from './image.ts'
import { readZip, TooLarge } from './zip.ts'

/** Takes the description and the breadboard drawing out of a .fzpz file. */
export async function unpackPart(data: Uint8Array<ArrayBuffer>): Promise<{ fzp: string; svg: string }> {
  const files = await readZip(data, (n) => /\.fzp$|svg\.breadboard\./i.test(n))
    .catch((e: unknown) => { throw new PartError(e instanceof TooLarge ? 'Ce fichier est trop gros.' : 'Ce fichier n’est pas un composant Fritzing (.fzpz).') })
  const text = (b: Uint8Array) => new TextDecoder().decode(b)
  const entry = [...files].find(([n]) => /\.fzp$/i.test(n))
  if (!entry) throw new PartError('Ce fichier ne contient aucun composant.')
  const fzp = text(entry[1])
  const image = breadboardImage(fzp)?.split('/').at(-1)
  const svg = [...files].find(([n]) => n.endsWith(`svg.breadboard.${image}`)) ?? [...files].find(([n]) => /svg\.breadboard\./i.test(n))
  if (!svg) throw new PartError('Ce composant n’a pas de dessin pour la breadboard.')
  return { fzp, svg: text(svg[1]) }
}

const HEAVY = 120_000 // characters
/** Keeps the drawing as it is, or as a picture when it is so detailed that it would slow the sheet down. */
export async function drawingOf(svg: string, size: { w: number; h: number }): Promise<{ drawing: string; type: 'svg' | 'webp' }> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new PartError('Le dessin du composant est illisible.') })
    const canvas = document.createElement('canvas')
    const draw = (scale: number) => { // pixels per grid unit
      canvas.width = Math.max(1, Math.round(size.w * scale))
      canvas.height = Math.max(1, Math.round(size.h * scale))
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      return context
    }
    if (svg.length < HEAVY) {
      // Drawn once all the same: one that stops the page must do it now, not at each visit once it is kept.
      draw(64 / Math.max(size.w, size.h)).getImageData(0, 0, 1, 1)
      return { drawing: svg, type: 'svg' }
    }
    draw(Math.min(28, 2400 / Math.max(size.w, size.h)))
    const data = canvas.toDataURL('image/webp', 0.84)
    const base64 = data.slice(data.indexOf(',') + 1)
    return data.startsWith('data:image/webp') && base64.length < svg.length ? { drawing: base64, type: 'webp' } : { drawing: svg, type: 'svg' }
  } finally {
    URL.revokeObjectURL(url)
  }
}
