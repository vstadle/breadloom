/** Longest text a schematic holds: a reference, a value, the name of a wire or of a pin. */
export const MAX_TEXT = 200

/**
 * Characters that can't be seen, or turn around what follows them: with them, two names that look the same are not, and a
 * name reads as another. Those that join letters or emojis stay.
 */
const UNSEEN = /[\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]+/gu
/**
 * What is kept of a text that was typed, pasted or read from a file. Longer ones would make a schematic that can't be read
 * again; control characters, halves of a character and the like, an SVG that nothing opens.
 */
export const cleanText = (text: string): string => [...text.replace(UNSEEN, '').replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF]+/gu, ' ')].slice(0, MAX_TEXT).join('')
