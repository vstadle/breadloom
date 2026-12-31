const BANDS = ['#23262a', '#8a5a33', '#cf3535', '#e8812a', '#efcb29', '#3f9e52', '#3a6fd0', '#8a55b8', '#8d9499', '#f6f6f6'] as const
const GOLD_BAND = '#c79a35', SILVER_BAND = '#b9c0c4'

/** Color code of a resistor: two digits, a multiplier and the usual 5 % tolerance. */
export function resistorBands(ohms: number): string[] {
  if (!(ohms > 0)) return [BANDS[0]]
  let exponent = Math.floor(Math.log10(ohms)) - 1
  let digits = Math.round(ohms / 10 ** exponent)
  if (digits >= 100) { digits = 10; exponent++ }
  const multiplier = exponent === -1 ? GOLD_BAND : exponent === -2 ? SILVER_BAND : BANDS[exponent]
  return multiplier === undefined ? [] : [BANDS[Math.floor(digits / 10)]!, BANDS[digits % 10]!, multiplier, GOLD_BAND]
}

/** "100n" is printed 104 on a ceramic capacitor: two digits and a number of zeros, in picofarads. */
export function capacitorCode(farads: number): string {
  const pico = Math.round(Number((farads * 1e12).toPrecision(2))) // first, since 999 becomes 1000
  if (pico < 100) return String(pico)
  const zeros = Math.floor(Math.log10(pico)) - 1
  return `${Math.round(pico / 10 ** zeros)}${zeros}`
}
