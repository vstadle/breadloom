const ENTITIES: Readonly<Record<string, string>> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }

/** Path of the breadboard drawing, as written in the description of the part. Goes through the text once: it may be made to be slow. */
export function breadboardImage(fzp: string): string | undefined {
  let at = fzp.indexOf('<breadboardView')
  while (at >= 0) {
    const start = fzp.indexOf('<layers', at), end = fzp.indexOf('>', start)
    if (start < 0 || end < 0) return undefined
    const m = /\simage\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(fzp.slice(start, end))
    if (m) return (m[1] ?? m[2])!.replace(/&(amp|quot|apos|lt|gt);/g, (_, e: string) => ENTITIES[e]!)
    at = end
  }
  return undefined
}
