import { z } from 'zod'
import { findDef } from '../catalog/index.ts'
import { cleanText } from '../core/text.ts'
import type { ModuleDef, SchematicDoc } from '../core/types.ts'

/** Without this, zod tries to write code of its own to go faster, which the policy of the page refuses: see vite.config.ts. */
z.config({ jitless: true })

/** Tables are read by id: "constructor" would find what every object has. */
const id = z.string().min(1).max(80).refine((s) => !(s in Object.prototype))
/** "part/pin" names a pin: a part with a slash in its id would be taken for another one. */
const partId = id.regex(/^[^/]+$/)
/** Cut rather than refused: a name that is too long must not keep a whole schematic from opening. */
const text = z.string().overwrite(cleanText)
const point = z.object({ x: z.int().min(-100_000).max(100_000), y: z.int().min(-100_000).max(100_000) })
const dir = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])

const component = z.object({
  id: partId, kind: text, ref: text, value: text, pos: point,
  rot: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  mirror: z.boolean(),
  layer: id.optional(),
  props: z.record(z.string(), z.union([text, z.number(), z.boolean()])),
})
/** Layer of a wire or a breadboard: '' is a choice too. */
const wireLayer = z.string().max(80).optional()
const wire = z.object({
  id, auto: z.boolean(), layer: wireLayer, group: id.optional(),
  points: z.array(point).min(2).max(2000)
    .refine((p) => p.every((q, i) => i === 0 || q.x === p[i - 1]!.x || q.y === p[i - 1]!.y), 'Wires must be orthogonal'),
})
const label = z.object({ id, name: text.min(1), pos: point, dir })
const modulePin = z.object({
  id: id.optional(), name: text.min(1), number: text.optional(),
  side: z.enum(['left', 'right', 'top', 'bottom']),
  type: z.enum(['passive', 'input', 'output', 'bidi', 'power_in', 'power_out', 'ground', 'nc']),
  role: z.enum(['sda', 'scl']).optional(),
  maxVolts: z.number().optional(),
})

const MAX_DRAWING = 4_000_000
const size = z.number().min(-10_000).max(10_000)
const real = z.object({
  legs: z.array(z.object({ pin: z.string().max(80), x: z.int().min(-2000).max(2000), y: z.int().min(-2000).max(2000), socket: z.boolean().optional() })).min(1).max(400),
  body: z.object({ x1: size, y1: size, x2: size, y2: size }),
  plugs: z.boolean(),
  art: z.object({
    // A file of the library or an image held in the document: opening a document never calls another site.
    src: z.string().max(MAX_DRAWING).regex(/^((ada|fz)-[a-z0-9-]+\.(svg|webp)|data:image\/(svg\+xml|webp);base64,[A-Za-z0-9+/=]*)$/),
    x: size, y: size, w: z.number().positive().max(10_000), h: z.number().positive().max(10_000),
  }),
  credit: z.object({ author: text, source: text, url: z.string().max(300).regex(/^https?:\/\//).optional(), license: text }),
})
const module = z.object({
  id, name: text.min(1), pins: z.array(modulePin).min(1).max(200),
  ties: z.array(z.array(z.string().max(80)).min(2)).optional(),
  real: real.optional(),
}).refine((m) => {
  // The pins, the joined pins and the legs must speak of the same things.
  if (!m.real && !m.ties) return true
  const pins = new Set(m.pins.map((p) => p.id))
  if (pins.has(undefined) || pins.size < m.pins.length) return false
  const legs = new Set(m.real?.legs.map((l) => l.pin) ?? pins)
  return [...pins].every((p) => legs.has(p)) && [...legs].every((l) => !l || pins.has(l as string)) && (m.ties ?? []).every((t) => t.every((p) => pins.has(p)))
}, 'Pins and legs must match')

/** Checks a part read from the library or from the browser storage. */
export function parseModule(data: unknown): ModuleDef | null {
  const result = module.safeParse(data)
  return result.success ? (result.data as ModuleDef) : null
}

const rot = z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
const wiring = z.object({
  parts: z.record(z.string(), z.object({ pos: point, rot, front: z.boolean().optional() })),
  boards: z.record(z.string(), z.object({ id, kind: z.enum(['bb400', 'bb170']), pos: point, rot, layer: wireLayer })),
  wires: z.record(z.string(), z.object({ ...wire.shape, color: z.string().regex(/^[a-z]{1,20}$/) })),
})

/** Of the format of what is stored. An older BreadLoom drops the fields it doesn't know: what must not be lost needs a new number. */
const VERSION = 1

const docSchema: z.ZodType<SchematicDoc> = z.object({
  version: z.literal(VERSION), id, name: text,
  components: z.record(z.string(), component),
  wires: z.record(z.string(), wire),
  labels: z.record(z.string(), label),
  noConnects: z.record(z.string(), point),
  customModules: z.array(module),
  ignoredIssues: z.array(text),
  // Older documents have none.
  layers: z.array(z.object({ id, name: text.min(1) })).max(1000).default(() => [])
    .refine((l) => new Set(l.map((k) => k.id)).size === l.length, 'Layers must have their own ids'),
  groups: z.array(z.object({ id, name: text.min(1), layer: wireLayer })).max(5000).default(() => [])
    .refine((l) => new Set(l.map((g) => g.id)).size === l.length, 'Groups must have their own ids'),
  // Documents saved before the wiring view existed don't have it: it is drawn from the schematic when they open.
  wiring: wiring.default(() => ({ parts: {}, boards: {}, wires: {} })),
}).refine((d) => [d.components, d.wires, d.labels, d.wiring.boards, d.wiring.wires].every((r) => Object.entries(r).every(([k, v]) => k === v.id)), 'IDs must match their keys')

/** Checks a document read from disk or from the browser storage. Returns null when it can't be used. */
export function parseDoc(data: unknown): SchematicDoc | null {
  const result = docSchema.safeParse(data)
  if (!result.success) return null
  const doc = result.data
  return Object.values(doc.components).every((c) => findDef(doc, c.kind)) ? doc : null
}

/** True for a document made by a newer BreadLoom: it isn't damaged, and must not be read halfway. */
export const isNewer = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && 'version' in data && typeof data.version === 'number' && data.version > VERSION
