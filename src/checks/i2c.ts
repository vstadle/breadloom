import type { Net } from '../core/nets.ts'
import type { Component, Id } from '../core/types.ts'
import { fieldOf } from '../parts/index.ts'
import type { I2cAddress } from '../parts/part.ts'
import { isBoard, type Circuit } from './circuit.ts'
import { list, type Issue } from './issue.ts'

/** Alerts on the I2C buses: wires swapped or joined, and two parts that answer to the same address. */

const ADDRESSES: Readonly<Record<string, I2cAddress>> = fieldOf('address')
const ADDRESS_PIN = /^(ad?[0-2]|addr?|adr|sa0|sdo)$/i
const hex = (n: number): string => `0x${n.toString(16)}`

/** Address of a module. A text stands for an unknown address: two equal texts are two parts set up the same way. */
function addressOf(x: Circuit, c: Component, sda: Net, scl: Net): number | string {
  const def = x.def(c.id)
  const known = ADDRESSES[c.kind]
  const goes = (pin: string): 'low' | 'high' | 'sda' | 'scl' | 'free' | 'other' => {
    const net = x.net(c.id, pin)
    if (net === sda || net === scl) return net === sda ? 'sda' : 'scl'
    if (!x.connected(c.id, def.pins.find((p) => p.id === pin)!)) return 'free'
    const rail = x.rails.get(net.index)
    if (rail) return rail.volts === 0 ? 'low' : 'high'
    return def.pins.some((p) => p.type === 'power_in' && x.net(c.id, p.id) === net) ? 'high' : 'other'
  }
  const state = known?.pin ? goes(known.pin) : 'free'
  if (known && state !== 'free' && state !== 'other' && known[state] !== undefined) return known[state]
  const written = /\b0x([0-7][0-9a-f])\b/i.exec(c.value)
  if (written) return parseInt(written[1]!, 16)
  if (known && state === 'free') return known.low
  return `${c.kind}:${def.pins.filter((p) => ADDRESS_PIN.test(p.name)).map((p) => goes(p.id)).join()}${state === 'other' ? c.id : ''}`
}

const sdaNet = (x: Circuit, id: Id): Net => x.net(id, x.def(id).pins.find((p) => p.role === 'sda' && x.connected(id, p))!.id)

export function* buses(x: Circuit): Generator<Issue> {
  const netsWith = (id: Id, role: 'sda' | 'scl') => new Set(x.def(id).pins.filter((p) => p.role === role && x.connected(id, p)).map((p) => x.net(id, p.id)))
  const talkers = x.parts.map((c) => ({ c, board: isBoard(x.def(c.id)), sda: netsWith(c.id, 'sda'), scl: netsWith(c.id, 'scl') }))
    .filter((t) => t.sda.size || t.scl.size).sort((a, b) => Number(b.board) - Number(a.board))
  /** The I2C pins of a part, by net. */
  const byNet = (id: Id): ReadonlyMap<Net, Issue['pins']> => {
    const found = new Map<Net, { component: Id; pin: string }[]>()
    for (const p of x.def(id).pins) {
      if (!p.role) continue
      const net = x.net(id, p.id), pins = found.get(net) ?? []
      found.set(net, pins)
      pins.push({ component: id, pin: p.id })
    }
    return found
  }

  const joined = new Set<Net>()
  for (const t of talkers) {
    for (const net of t.sda) {
      if (!t.scl.has(net) || joined.has(net)) continue
      joined.add(net)
      if (x.shorted.has(net.index)) continue
      yield { id: `i2cjoined:${t.c.id}`, level: 'error', title: 'SDA et SCL sont reliés ensemble', detail: `Sur ${x.name(t.c.id)}, les deux fils de l’I2C se touchent. Sépare-les.`, pins: byNet(t.c.id).get(net)! }
    }
  }
  const swapped = new Set<Id>()
  /** The first talker on each net, by the pin it has there. */
  const first = { sda: new Map<Net, number>(), scl: new Map<Net, number>() }
  for (const [i, t] of talkers.entries()) {
    const usable = (nets: Set<Net>) => [...nets].filter((n) => !joined.has(n) && !x.shorted.has(n.index))
    const sda = usable(t.sda), scl = usable(t.scl)
    const at = Math.min(...sda.map((n) => first.scl.get(n) ?? Infinity), ...scl.map((n) => first.sda.get(n) ?? Infinity))
    const other = talkers[at]
    if (other) {
      const nets = [...sda.filter((n) => other.scl.has(n)), ...scl.filter((n) => other.sda.has(n))]
      const mine = byNet(t.c.id), theirs = byNet(other.c.id)
      swapped.add(t.c.id)
      yield {
        id: `i2cswap:${t.c.id}|${other.c.id}`, level: 'error', title: `SDA et SCL inversés sur ${x.name(t.c.id)}`,
        detail: `Ils sont croisés avec ceux de ${x.name(other.c.id)}. Relie SDA à SDA, et SCL à SCL.`,
        pins: nets.flatMap((n) => [...mine.get(n)!, ...theirs.get(n)!]),
      }
      continue
    }
    for (const n of sda) if (!first.sda.has(n)) first.sda.set(n, i)
    for (const n of scl) if (!first.scl.has(n)) first.scl.set(n, i)
  }

  const byAddress = new Map<string, { c: Component; address: number | string }[]>()
  for (const t of talkers) {
    if (t.board || swapped.has(t.c.id)) continue
    const [sda] = t.sda, [scl] = t.scl
    if (!sda || !scl || joined.has(sda)) continue
    const address = addressOf(x, t.c, sda, scl)
    const at = `${sda.index}/${scl.index}/${address}`
    const same = byAddress.get(at) ?? []
    byAddress.set(at, same)
    same.push({ c: t.c, address })
  }
  for (const same of byAddress.values()) {
    if (same.length < 2) continue
    const { c, address } = same[0]!
    const known = ADDRESSES[c.kind]
    const supply = x.def(c.id).pins.find((p) => p.type === 'power_in')?.name // a module typed by hand may have none
    const sure = typeof address === 'number'
    yield {
      id: `address:${same.map((s) => s.c.id).join('|').slice(0, 180)}`, level: sure ? 'error' : 'warning',
      title: sure ? `Même adresse I2C : ${hex(address)}` : 'Même adresse I2C, sans doute',
      detail: `${list(same.map((s) => x.name(s.c.id)))} répondent en même temps. ${known?.pin && address === known.low ? `Relie ${known.pin} de l’un d’eux à ${supply} : il passe en ${hex(known.high!)}.`
        : 'Change l’adresse de l’un d’eux si sa carte le permet, puis écris-la dans sa valeur, par exemple (0x77).'}`,
      pins: same.flatMap((s) => byNet(s.c.id).get(sdaNet(x, s.c.id))!),
    }
  }
}
