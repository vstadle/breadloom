import { expect, test } from './test.ts'
import { open, started } from './tools.ts'

/** Headers, and pages for what doesn't exist, are the work of the host. `pnpm preview` answers like it: see vite.config.ts. */
const built = Boolean(process.env.CI || process.env.BUILT)

test.describe('as the host answers', () => {
  test.skip(!built, 'only the built version is served this way')

  test('shows a page of its own for an address that doesn’t exist', async ({ page, problems }) => {
    problems.allow(/status of 404/)
    for (const address of ['/nulle-part', '/library/nulle-part.json', '/a/b/c.html?x=1']) {
      const answer = await page.request.get(address)
      expect(answer.status(), address).toBe(404)
      expect(answer.headers()['content-security-policy'], address).toContain("default-src 'none'")
    }
    await page.goto('/nulle-part')
    await expect(page.getByRole('heading', { name: 'Cette page n’est reliée à rien' })).toBeVisible()
    expect(await page.evaluate(() => document.fonts.ready.then(() => document.fonts.check('600 26px Barlow')))).toBe(true)
    await page.getByRole('link', { name: 'Ouvrir BreadLoom' }).click()
    await started(page)
  })

  test('sends the rules of the page before the page itself', async ({ page }) => {
    const answer = await page.goto('/')
    const sent = answer!.headers()
    expect(sent).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin' })
    const written = (await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'))!
    expect(sent['content-security-policy']).toBe(`${written}; frame-ancestors 'none'`)
    // A file of the library opened by its address is alone, and can't run anything.
    expect((await page.request.get('/library/index.json')).headers()['content-security-policy']).toMatch(/^default-src 'none'.*sandbox$/)
  })

  test('runs no script, style or page that comes as a text', async ({ page, browserName, problems }) => {
    problems.allow(/Content.Security.Policy/i, /TrustedHTML|TrustedScript/, /^The page’s settings blocked/) // the last one is how Firefox says it
    await open(page)
    const ran = await page.evaluate(async () => {
      const mark = window as unknown as { ran?: string[] }
      mark.ran = []
      const add = (tag: string, text: string) => {
        const el = document.createElement(tag)
        try { el.textContent = text } catch { return } // refused already
        document.head.append(el)
      }
      add('script', 'window.ran.push("script")')
      add('style', 'body { --styled: yes }')
      const image = document.createElement('img')
      try { image.setAttribute('onerror', 'window.ran.push("event")') } catch { /* refused already */ }
      image.src = 'data:image/png;base64,AAAA'
      document.body.append(image)
      try { document.createElement('div').innerHTML = '<b></b>'; mark.ran.push('text made into a page') } catch { /* refused */ }
      await new Promise((done) => setTimeout(done, 300))
      if (getComputedStyle(document.body).getPropertyValue('--styled')) mark.ran.push('style')
      return mark.ran
    })
    // Only some browsers know the last rule.
    const known = await page.evaluate(() => 'trustedTypes' in window)
    if (browserName === 'chromium') expect(known).toBe(true)
    expect(ran).toEqual(known ? [] : ['text made into a page'])
  })
})

test('says so when the application doesn’t start', async ({ page, problems }) => {
  problems.allow(/Failed to load resource|ERR_FAILED|NetworkError|Loading (module|failed)|error loading/i)
  await page.route(/\/(assets\/index-[^/]*\.js|src\/main\.tsx)/, (route) => route.abort())
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('BreadLoom n’a pas pu démarrer')
  await page.unroute(/\/(assets\/index-[^/]*\.js|src\/main\.tsx)/)
  await page.getByRole('link', { name: 'Recharger la page' }).click()
  await started(page)
  await expect(page.getByText('BreadLoom n’a pas pu démarrer')).toBeHidden()
})
