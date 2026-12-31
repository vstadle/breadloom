import { expect, test as base, type BrowserContext, type Locator } from '@playwright/test'

export { expect, type Page } from '@playwright/test'

/**
 * In the installed Firefox, Playwright fills a field with a script that React doesn't notice, unlike what is typed for
 * real. This writes the text the way React expects it.
 */
async function fill(this: Locator, text: string): Promise<void> {
  await this.focus()
  await this.evaluate((field: HTMLInputElement | HTMLTextAreaElement, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
}

/** What the pages write as errors. Every test fails when there is one that it doesn't allow. */
interface Problems {
  /** The test causes these errors on purpose. */
  allow(...texts: RegExp[]): void
  /** Listens too to a browser that the test opens by itself. The tabs beside the first one already count. */
  watch(context: BrowserContext): void
}

/**
 * The tests check what the application does, so nothing moves, by its own setting: the installed Firefox doesn't pass on the
 * one of the system. motion.spec.ts turns motion on.
 */
export const test = base.extend<{ motion: boolean; warnings: boolean; problems: Problems }>({
  motion: [false, { option: true }],
  /** The page must write no warning either. */
  warnings: [false, { option: true }],
  problems: [async ({ context, warnings }, run) => {
    const written: string[] = [], allowed: RegExp[] = []
    const watch = (c: BrowserContext) => {
      c.on('weberror', (e) => written.push(e.error().message))
      c.on('console', (m) => { if (m.type() === 'error' || (warnings && m.type() === 'warning')) written.push(m.text()) })
    }
    watch(context)
    await run({ watch, allow: (...texts) => { allowed.push(...texts) } })
    expect(written.filter((text) => !allowed.some((a) => a.test(text))), 'errors written by the page').toEqual([])
  }, { auto: true }],
  page: async ({ page, browserName, motion }, run) => {
    if (!motion) await page.addInitScript(() => { try { localStorage.setItem('motion', 'reduced') } catch { /* a page without storage */ } })
    if (browserName === 'firefox') (Object.getPrototypeOf(page.locator('body')) as Locator).fill = fill
    await run(page)
  },
})
