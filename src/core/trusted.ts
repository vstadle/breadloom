/**
 * The policy of the page (vite.config.ts) lets no text become a page or a script, except through here. Only two do: the files
 * of a part that is imported, read as XML, and the empty page where its drawing is measured. Neither can run anything.
 * Browsers that don't know this rule yet take the text as it is.
 */
interface Policies { createPolicy(name: string, rules: { createHTML: (text: string) => string }): { createHTML(text: string): unknown } }
const policy = (globalThis as { trustedTypes?: Policies }).trustedTypes?.createPolicy('breadloom', { createHTML: (text) => text })

/** Typed as the text it stands for, since that is what the functions of the browser are declared with. */
export const trusted = (text: string): string => (policy ? policy.createHTML(text) as string : text)
