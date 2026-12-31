import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { CATALOG } from '../catalog/index.ts'
import { PartArt } from './art.tsx'
import { JumperView, PlugView } from './views.tsx'

const KINDS = [...new Set(CATALOG.flatMap((g) => g.items).filter((i) => !i.only).map((i) => i.kind))]
/** Values that a file can hold, and that every object has a property for. */
const ODD = ['constructor', '__proto__', 'toString', 'valueOf', '', '1e999', '-1', '0']

it.each(KINDS)('draws %s whatever its value is', (kind) => {
  for (const value of ODD) expect(renderToStaticMarkup(createElement(PartArt, { doc: { customModules: [] }, kind, value }))).not.toMatch(/undefined|NaN|Infinity|function|\[object/)
})

it('draws a wire in green when its color is unknown', () => {
  const points = [{ x: 0, y: 0 }, { x: 4, y: 0 }]
  const drawn = (color: string) => {
    const wire = { id: 'j', auto: true, points, color }
    return [createElement(JumperView, { wire }), createElement(PlugView, { wire, at: points[0]! })].map((v) => renderToStaticMarkup(v).replaceAll(color, ''))
  }
  for (const color of ['constructor', 'pink']) expect(drawn(color)).toEqual(drawn('green'))
})
