import { describe, expect, it } from 'vitest'
import { cleanCss, cleanValue } from './convert.ts'
import { breadboardImage } from './image.ts'
import { fitPins, netsOfPins, modulePins, placePins, type GridPin, type RawPin } from './pins.ts'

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

describe('pins of an imported part', () => {
  const pin = (id: string, x: number, y = 0, name = id): RawPin => ({ id, name, x, y })
  const alone = (raw: readonly RawPin[]) => netsOfPins(raw.map((p) => p.id), [])
  /** Everything after the reading of the drawing, whose unit is already the one of the grid. */
  const place = (raw: readonly RawPin[], netOf = alone(raw)) => {
    const { main, fit } = fitPins(raw, [1])
    return placePins(raw, main, fit, netOf)
  }
  const spots = (pins: readonly GridPin[]) => pins.map((p) => [p.id, p.x + 0, p.y + 0]) // no -0

  it('are joined from one bus to the next, without those that do not exist', () => {
    expect([...netsOfPins(['a', 'b', 'c', 'd', 'e'], [['a', 'b'], ['nowhere', 'd'], ['c', 'b']])]).toEqual([['a', 'c'], ['b', 'c'], ['c', 'c'], ['d', 'd'], ['e', 'e']])
  })

  it('are brought to the grid by a shift', () => {
    const { main, fit } = fitPins([pin('a', 0.25), pin('b', 2.25), pin('c', 4.25)], [1])
    expect(main).toHaveLength(3)
    expect(fit).toMatchObject({ scale: 1, dx: -0.25, dy: 0 })
  })
  it('are brought closer when the drawing is a little too wide', () => {
    const raw = [pin('a', 0), pin('b', 6.25), pin('c', 12.5)] // 6.25 × 0.96 = 6
    expect(fitPins(raw, [1]).fit).toMatchObject({ scale: 0.96, dx: 0, dy: 0 })
    expect(spots(place(raw).kept)).toEqual([['a', 0, 0], ['b', 6, 0], ['c', 12, 0]])
  })
  it('choose the size of the drawing that puts them on the grid', () => {
    expect(fitPins([pin('a', 0), pin('b', 0.5), pin('c', 1)], [1, 4]).fit.scale).toBe(4)
  })

  // Four pins of a header, and a small connector that is on no grid with them: 1.33 and 2.67 are a third of a unit off.
  const header = [pin('1', 0, 0, 'VCC'), pin('2', 2, 0, 'GND'), pin('3', 4, 0, 'SDA'), pin('4', 6, 0, 'SCL')]
  const side = (first: string, second: string) => [pin('5', 1.33, 7, first), pin('6', 2.67, 7, second)]
  it('are left out on a side connector that carries the same signals', () => {
    const raw = [...side('gnd', 'S1'), ...header] // the first by its name, the second by what it is joined to
    expect(fitPins(raw, [1]).main).toEqual(header)
    expect(place(raw, netsOfPins(raw.map((p) => p.id), [['3', '6']])).kept.map((p) => p.id)).toEqual(['1', '2', '3', '4'])
  })
  it('are kept on a side connector that carries other signals, for a wire only', () => {
    const { kept, drift } = place([...side('INT', 'RST'), ...header])
    expect(spots(kept)).toEqual([['5', 1, 7], ['6', 3, 7], ['1', 0, 0], ['2', 2, 0], ['3', 4, 0], ['4', 6, 0]])
    expect(modulePins(kept, drift).legs.map((l) => l.socket ?? false)).toEqual([true, true, false, false, false, false])
    expect(drift).toBe(0) // of the header alone
  })

  it('share a hole only when they are the same one', () => {
    const fit = { scale: 1, dx: 0, dy: 0 }
    const both = (b: RawPin, buses: string[][] = []) => {
      const raw = [pin('a', 0), b]
      return placePins(raw, raw, fit, netsOfPins(['a', b.id], buses)).kept.map((p) => p.id)
    }
    expect(both(pin('b', 0.2, 0, 'a'))).toEqual(['a']) // same name
    expect(both(pin('b', 0.2), [['a', 'b']])).toEqual(['a']) // joined
    expect(() => both(pin('b', 0.2))).toThrow('trop serrées')
    expect(() => both(pin('b', 0.4, 0, 'a'))).toThrow('trop serrées') // same name, but another hole
  })

  it('become legs counted from the first one, tied when they are joined', () => {
    const raw = [pin('a', 3, 5, 'VCC'), pin('b', 5, 5, 'GND'), pin('c', 7, 5, 'GND')]
    const { kept, drift } = place(raw, netsOfPins(['a', 'b', 'c'], [['b', 'c']]))
    const { origin, pins, legs, ties, plugs } = modulePins(kept, drift)
    expect(origin).toBe(kept[0])
    expect(pins.map((p) => [p.id, p.name])).toEqual([['1', 'VCC'], ['2', 'GND'], ['3', 'GND']])
    expect(legs).toEqual([{ pin: '1', x: 0, y: 0 }, { pin: '2', x: 2, y: 0 }, { pin: '3', x: 4, y: 0 }])
    expect(ties).toEqual([['2', '3']])
    expect(plugs).toBe(true)
    expect(modulePins(kept, 0.3).plugs).toBe(false) // too far from the holes
  })
})
