import { test as base, type Locator } from '@playwright/test'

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

export const test = base.extend({
  page: async ({ page, browserName }, run) => {
    if (browserName === 'firefox') (Object.getPrototypeOf(page.locator('body')) as Locator).fill = fill
    await run(page)
  },
})
