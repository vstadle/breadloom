import { describe, expect, it } from 'vitest'
import { cleanCss, cleanValue } from './convert.ts'
import { breadboardImage } from './image.ts'

describe('drawing named by a description', () => {
  it('is the one of the breadboard', () => {
    const views = (tag: string) => `<iconView><layers image="icon/a.svg"/></iconView><breadboardView><layers ${tag}><layer layerId="breadboard"/></layers></breadboardView><pcbView><layers image="pcb/a.svg"/></pcbView>`
    expect(breadboardImage(views('image="breadboard/a &amp; b.svg"'))).toBe('breadboard/a & b.svg')
    expect(breadboardImage(views('x="1"\n image = \'breadboard/a.svg\''))).toBe('breadboard/a.svg')
    expect(breadboardImage(views('image=""'))).toBe('pcb/a.svg')
    expect(breadboardImage('<iconView><layers image="icon/a.svg"/></iconView>')).toBeUndefined()
  })
  it('is looked for once, however the file is made', () => {
    const start = performance.now()
    for (const s of ['<breadboardView>'.repeat(50_000) + '<layers '.repeat(50_000), '<breadboardView'.repeat(100_000), `<breadboardView><layers${' '.repeat(500_000)}`, `<breadboardView><layers${' image'.repeat(100_000)}>`, `<breadboardView><layers${' image="'.repeat(100_001)}`]) breadboardImage(s)
    expect(performance.now() - start).toBeLessThan(500)
  })
})

describe('styles of an imported drawing', () => {
  it('keep colors, moves and what they name in the same drawing', () => {
    for (const value of ['matrix(1 0 0 1 2.5 -3)', 'translate (3,4) rotate(-90)', 'url(#a)', 'url("#a b")', 'rgb(1, 2, 3)', 'fill:url(#g);stroke:#fff;opacity:.5', 'var(--ink, rgb(1 2 3))', 'Header (2)', 'a@b']) expect(cleanValue(value)).toBe(value)
    expect(cleanCss('.a{fill:url(#g)}\n.b>path{stroke:#000}')).toBe('.a{fill:url(#g)}\n.b>path{stroke:#000}')
    expect(cleanCss('font-family:OCRA;font-size:3px')).toBe("font-family:'DejaVu Sans Mono', Menlo, Consolas, monospace;font-size:3px")
  })
  it('name no other address, however it is written', () => {
    const trap = 'http://trap.test/a'
    for (const css of [
      `@import url(${trap});a{}`, `@import "${trap}";`, `@\\69mport "${trap}";`, `@im@import x;port "${trap}";`, `@im\\port "${trap}";`, `\\40import "${trap}";`, `@/**/import "${trap}";`,
      `@font-face{font-family:x;src:url(${trap})}`, `@namespace url(${trap});`, `@media all{a{fill:url(${trap})}}`,
      `a{b:url(${trap})}`, `a{b:URL( "${trap}")}`, `a{b:\\75rl(${trap})}`, `a{b:\\000075 rl(${trap})}`, `a{b:u\\rl(${trap})}`, `a{b:url(${trap}`, `a{b:url(#a),url(${trap})}`,
      `a{b:image-set("${trap}" 1x)}`, `a{b:-webkit-image-set(url(${trap}) 1x)}`, `a{b:src("${trap}")}`, `a{b:image("${trap}")}`, `a{b:cross-fade(url(${trap}),url(#a))}`, `a{b:uurl(#x)rl(${trap})}`, `a{b:rgb(url(${trap}))}`, `a{b:var(--x,url(${trap}))}`,
    ]) {
      const left = cleanCss(css)
      expect(left, css).not.toMatch(/[@\\]/)
      // An address needs a function: only those that can't take one are left.
      for (const [call] of left.matchAll(/[\w-]+\([^()]*/g)) expect(call, css).toMatch(/^(rgb|var)\(|^url\(\s*["']?#/)
    }
  })
  it('are read once, however long they are', () => {
    const start = performance.now()
    for (const s of ['url('.repeat(200_000), 'rgb('.repeat(200_000), 'a'.repeat(500_000) + '(', '('.repeat(500_000), 'font-family'.repeat(50_000), '@import'.repeat(100_000), `url(#${' '.repeat(500_000)}`, `font-family${' '.repeat(500_000)}`]) cleanCss(s)
    expect(performance.now() - start).toBeLessThan(10_000) // about 1 s; reading them again at each character takes minutes
  })
})
