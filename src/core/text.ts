/** Longest text a schematic holds: a reference, a value, the name of a wire or of a pin. */
export const MAX_TEXT = 200

/**
 * What is kept of a text that was typed, pasted or read from a file. Longer ones would make a schematic that can't be read
 * again; control characters, halves of a character and the like, an SVG that nothing opens.
 */
export const cleanText = (text: string): string => [...text.replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF]+/gu, ' ')].slice(0, MAX_TEXT).join('')
