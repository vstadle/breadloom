import { expect, it } from 'vitest'
import { cleanText, MAX_TEXT } from './text.ts'

it('keeps what is usual as it is, and cuts the rest', () => {
  for (const text of ['', 'R1', '4,7 kΩ', 'Nœud « Plant-GPT »', ' a  b ']) expect(cleanText(text)).toBe(text)
  expect(cleanText('x'.repeat(5000))).toHaveLength(MAX_TEXT)
  expect(cleanText('VCC\u0002\r\nGND\u0000')).toBe('VCC GND ')
  expect(cleanText('a\uFFFEb\uD83Dc')).toBe('a b c')
  expect(cleanText('😀'.repeat(300))).toBe('😀'.repeat(MAX_TEXT)) // never half a character
})
