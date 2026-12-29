/** Path of the breadboard drawing, as written in the description of the part. */
export function breadboardImage(fzp: string): string | undefined {
  const m = /<breadboardView[^>]*>[\s\S]*?<layers[^>]*?\simage\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(fzp)
  return (m?.[1] ?? m?.[2])?.replace(/&(amp|quot|apos|lt|gt);/g, (_, e: string) => ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[e]!)
}
