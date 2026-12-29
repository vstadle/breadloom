import type { Face } from './drawing.tsx'
import { canvasOf } from './images.ts'

export function svg<K extends keyof SVGElementTagNameMap>(name: K, attributes: Readonly<Record<string, string | number>>): SVGElementTagNameMap[K] {
  const e = document.createElementNS('http://www.w3.org/2000/svg', name)
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, String(v))
  return e
}

export function textElement(text: string, x: number, y: number, face: Face, size: number, fill: string, anchor: 'start' | 'end' = 'start'): SVGTextElement {
  const t = svg('text', { x, y, fill, 'font-family': `'${face.family}', sans-serif`, 'font-weight': face.weight, 'font-size': size, ...(anchor === 'end' && { 'text-anchor': 'end' }) })
  t.textContent = text
  return t
}

/** Width of a text in the given font, in the unit of `size`. */
export function measurer(face: Face, size: number): (s: string) => number {
  const [, context] = canvasOf(1, 1)
  context.font = `${face.weight} 100px "${face.family}", sans-serif`
  return (s) => (context.measureText(s).width * size) / 100
}
