import { beforeEach, expect, it, vi } from 'vitest'
import type { Converted } from './convert.ts'
import { importPart } from './imports.ts'

const { saved, converted } = vi.hoisted(() => ({ saved: [] as unknown[], converted: { part: null as unknown } }))
// Reading a file and measuring its drawing need a page: only what is done with the result is checked here.
vi.mock('./import.ts', () => ({ unpackPart: async () => ({ fzp: '', svg: '' }), drawingOf: async () => ({ drawing: '<svg/>', type: 'svg' }) }))
vi.mock('./convert.ts', async (original) => ({ ...(await original<typeof import('./convert.ts')>()), convertPart: () => converted.part }))
vi.mock('../store/storage.ts', () => ({ saveImport: async (m: unknown) => { saved.push(m) }, listImports: async () => saved, deleteImport: async () => undefined }))

const part = (legs: Converted['module']['real']['legs'], name = 'Mon capteur'): Converted => ({
  module: { name, pins: [{ id: '1', name: 'VCC', side: 'top', type: 'power_in' }, { id: '2', name: 'OUT', side: 'right', type: 'bidi' }], real: { legs, body: { x1: -1, y1: -5, x2: 3, y2: 1 }, plugs: true } },
  svg: '<svg/>', art: { x: -1, y: -5, w: 4, h: 6 }, author: 'Moi', url: '', keywords: '', family: '', variant: '', drift: 0,
})
const file = new File(['x'], 'capteur.fzpz')
beforeEach(() => { saved.length = 0 })

it('keeps a part that is sound, and gives it back', async () => {
  converted.part = part([{ pin: '1', x: 0, y: 0 }, { pin: '2', x: 2, y: 0 }])
  const module = await importPart(file)
  expect(module.name).toBe('Mon capteur')
  expect(saved).toEqual([module])
})
it('neither keeps nor gives a part that a schematic could not hold', async () => {
  for (const wrong of [part([{ pin: '1', x: 0, y: 0 }]), part([{ pin: '1', x: 0, y: 0 }, { pin: '2', x: 9000, y: 0 }]), part([{ pin: '1', x: 0, y: 0 }, { pin: '2', x: 2, y: 0 }], '')]) {
    converted.part = wrong
    await expect(importPart(file)).rejects.toThrow('Ce composant est abîmé')
  }
  expect(saved).toEqual([])
})
