const PREFIX: Record<string, number> = {
  p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, μ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9,
}
const STEPS: readonly (readonly [number, string])[] = [
  [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'],
]

/** Reads "220", "4k7", "4,7k", "10 kΩ", "100nF", "0R5", "3V3". Returns null when the text is not a quantity. */
export function parseQuantity(text: string): number | null {
  const s = text.trim().replace(/\s+/g, '').replace(',', '.').replace(/(Ω|Ω|ohms?|F|H|A)$/i, '')
  let m = /^(\d+(?:\.\d+)?)([pnuµμmkKMG]?)V?$/.exec(s)
  if (m) return Number(m[1]) * (PREFIX[m[2]!] ?? 1)
  m = /^(\d+)([pnuµμmkKMGRV])(\d+)$/.exec(s) // the letter stands for the decimal point: 4k7, 0R5, 3V3
  if (m) return Number(`${m[1]}.${m[3]}`) * (PREFIX[m[2]!] ?? 1)
  m = /^(\d+(?:\.\d+)?)R$/.exec(s)
  return m ? Number(m[1]) : null
}

/** 4700, "Ω" -> "4,7 kΩ" (French decimal comma, three significant digits). */
export function formatQuantity(value: number, unit: string): string {
  if (value === 0) return `0 ${unit}`
  const abs = Math.abs(value)
  const [scale, prefix] = STEPS.find(([s]) => abs >= s * 0.9995) ?? STEPS[STEPS.length - 1]!
  const digits = String(Number((value / scale).toPrecision(3))).replace('.', ',')
  return `${digits} ${prefix}${unit}`
}

/** A voltage as a multimeter shows it: nothing below the millivolt. */
export const formatVolts = (volts: number): string => formatQuantity(Math.round(volts * 1000) / 1000 + 0, 'V').replace('-', '−')
/** Size of a current, whatever its direction: nothing below the microampere. */
export const formatAmps = (amps: number): string => (Math.abs(amps) < 1e-6 ? '0 mA' : formatQuantity(Math.abs(amps), 'A'))
