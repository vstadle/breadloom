import { fold } from '../catalog/index.ts'
import { key } from '../core/geometry.ts'
import { pinKey, tiedPins, type NetPin } from '../core/nets.ts'
import type { NetLabel, PinDef, SchematicDoc } from '../core/types.ts'
import { parseQuantity } from '../core/units.ts'
import { endsOf } from '../core/wires.ts'
import { basicOf } from '../parts/basics.ts'
import { partOf } from '../parts/index.ts'
import { MARGIN, zenerVolts } from '../simulation/models.ts'
import { contactsOf } from '../wiring/nets.ts'
import { absentGiver, apartGrounds, apartId, Circuit, feeds, inVolts, isBoard, isModule, near, noSourceId, peak, sent, type Ground, type Source } from './circuit.ts'
import { leds, overvoltages } from './computed.ts'
import { buses } from './i2c.ts'
import { list, overvoltage, quoted, refs, upper, type Issue, type Level } from './issue.ts'

// ------------------------------------------------------------------------------------------------------------ rules

function* shorts(x: Circuit): Generator<Issue> {
  const isPin = (s: Source) => s.pin && !x.def(s.pin.component).netName
  const said = (s: Source) => (isPin(s) ? `la broche ${s.name} de ${x.name(s.pin!.component)}` : s.volts === 0 ? 'la masse' : `l’alimentation ${s.name}`)
  for (const [a, b] of x.shorted.values()) {
    const [one, two] = isPin(a) ? [a, b] : [b, a]
    yield {
      id: `short:${[a, b].map((s) => (s.pin ? pinKey(s.pin.component, s.pin.pin.id) : s.label)).join('|')}`, level: 'error',
      title: `Court-circuit entre ${a.name} et ${b.name}`,
      detail: `${upper(said(one!))} touche ${said(two!)}. Enlève ce qui les relie avant de brancher.`,
      pins: refs([a, b].flatMap((s) => s.pin ?? [])), items: [a, b].flatMap((s) => s.label ?? []),
    }
  }
  for (const c of x.parts) {
    const pins = x.def(c.id).pins
    if (pins.length !== 2 || !basicOf(c.kind)) continue
    const [p, q] = pins as [PinDef, PinDef]
    const at = { pins: [{ component: c.id, pin: p.id }, { component: c.id, pin: q.id }] }
    const net = x.net(c.id, p.id)
    if (net === x.net(c.id, q.id)) {
      if (x.shorted.has(net.index)) continue
      yield c.kind === 'battery'
        ? { id: `bridge:${c.id}`, level: 'error', title: `Court-circuit de ${c.ref}`, detail: 'Ses deux bornes sont reliées entre elles. Enlève le fil qui les joint avant de brancher.', ...at }
        : { id: `bridge:${c.id}`, level: 'warning', title: `${c.ref} ne sert à rien`, detail: 'Ses deux pattes sont reliées entre elles. Sur une breadboard, place-les dans deux colonnes différentes.', ...at }
      continue
    }
    const a = x.rail(c.id, p.id), b = x.rail(c.id, q.id)
    if (!a || !b) continue
    const apart = (a.volts === 0) !== (b.volts === 0) || (a.volts !== null && b.volts !== null && !near(a.volts, b.volts))
    if (c.kind === 'battery') {
      const volts = parseQuantity(c.value)
      // Closer than elsewhere: a lithium battery of 3.7 V reaches 4.2 V, too much for a supply of 3.3 V.
      if (volts && a.volts !== null && b.volts !== null && !near(a.volts - b.volts, volts, 0.1)) {
        yield { id: `battery:${c.id}`, level: 'error', title: `${c.ref} (${inVolts(volts)}) est reliée à du ${inVolts(a.volts - b.volts)}`, detail: 'Deux alimentations différentes se touchent. Vérifie la valeur de la pile et son sens.', ...at }
      }
    } else if (apart && basicOf(c.kind)?.contact) {
      yield {
        id: `press:${c.id}`, level: 'error', title: `${c.ref} fait un court-circuit une fois fermé`,
        detail: `Il relie directement ${a.name} et ${b.name}. Relie plutôt un côté à une entrée, ou ajoute une résistance.`, ...at,
      }
    } else if (apart && c.kind === 'diode') {
      const back = zenerVolts(c.value)
      const forward = a.volts === null ? b.volts === 0 : b.volts !== null && a.volts > b.volts
      const beyond = a.volts !== null && b.volts !== null && typeof back === 'number' && b.volts - a.volts > back * 1.1
      if (forward || beyond) {
        yield {
          id: `press:${c.id}`, level: 'error', title: `${c.ref} fait un court-circuit`,
          detail: `Rien ne limite le courant qu’elle laisse passer entre ${a.name} et ${b.name}. ${forward ? 'Retourne-la, ou ajoute' : 'Ajoute'} une résistance.`, ...at,
        }
      }
    }
  }
  for (const c of x.parts) {
    const basic = basicOf(c.kind)
    if (!basic?.command) continue // only the transistors
    const ends = basic.leads
    const [a, b] = ends.map((p) => x.rail(c.id, p))
    if (!a || !b || x.net(c.id, ends[0]!) === x.net(c.id, ends[1]!)) continue
    if ((a.volts === 0) === (b.volts === 0) && (a.volts === null || b.volts === null || near(a.volts, b.volts))) continue
    yield {
      id: `press:${c.id}`, level: 'error', title: `${c.ref} fait un court-circuit quand il conduit`,
      detail: `Il relie directement ${a.name} et ${b.name}. Mets ce qu’il commande entre l’alimentation et lui.`, pins: ends.map((pin) => ({ component: c.id, pin })),
    }
  }
}

/** Pins compared two by two, and pairs of parts told about. No sheet drawn by hand comes close. */
const MANY = 2_000_000, MANY_PAIRS = 1000

function* voltages(x: Circuit): Generator<Issue> {
  const senders = new Map<string, { from: NetPin; to: NetPin[]; volts: number; max: number }>()
  let left = MANY
  for (const net of x.nets.nets) {
    if (x.shorted.has(net.index)) continue
    const volts = x.rails.get(net.index)?.volts ?? null
    /** What each pin puts on the net, found once for all those that receive it. */
    const sending = net.pins.flatMap((q) => { const v = sent(x, q); return v === null ? [] : [{ q, v }] })
    for (const p of net.pins) {
      const range = peak(x, p.component, p.pin)
      if (!range) continue
      const { max, high } = range
      if (volts !== null && (volts > high || volts < -MARGIN)) {
        yield overvoltage(x, p, volts, max)
        continue
      }
      if (sending.length > left) { x.isPartial = true; continue }
      left -= sending.length
      let known: { from: NetPin; to: NetPin[]; volts: number; max: number } | undefined
      for (const { q, v } of sending) {
        if (v <= high || q.component === p.component) continue
        const pair = `${q.component}|${p.component}`
        if (known?.from.component !== q.component) known = senders.get(pair) // the pins of a part follow each other
        if (known) {
          Object.assign(known, { from: q, volts: v, max })
          known.to.push(p)
        } else if (senders.size < MANY_PAIRS) senders.set(pair, (known = { from: q, volts: v, max, to: [p] }))
        else x.isPartial = true
      }
    }
  }
  for (const [pair, { from, to, volts, max }] of senders) {
    const board = isBoard(x.def(from.component))
    yield {
      id: `level:${pair}`, level: 'warning', title: `${x.name(from.component)} peut envoyer ${inVolts(volts)} à ${x.name(to[0]!.component)}`,
      detail: `${list([...new Set(to.map((p) => p.pin.name))])} ${to.length > 1 ? 'supportent' : 'supporte'} ${inVolts(max)} au maximum. ${board ? 'Ajoute un convertisseur de niveau entre les deux cartes.' : `Alimente ${x.name(from.component)} en ${inVolts(max)} s’il l’accepte, ou abaisse ce signal.`}`,
      pins: [...refs([from]), ...refs(to)],
    }
  }
}

const isTx = (p: NetPin): boolean => /(^|\s)TX[DO0-3]?$/i.test(p.pin.name)

function* outputs(x: Circuit): Generator<Issue> {
  for (const net of x.nets.nets) {
    if (x.shorted.has(net.index)) continue
    const out = net.pins.filter((p) => p.pin.type === 'output')
    const said = (p: NetPin) => `${p.pin.name} de ${x.name(p.component)}`
    const rail = x.rails.get(net.index)
    const id = (pins: readonly NetPin[]) => pins.slice(0, 2).map((p) => pinKey(p.component, p.pin.id)).join('|')
    if (out.length && rail) {
      yield { id: `outrail:${id(out)}`, level: 'error', title: `Sortie reliée directement à ${rail.name}`, detail: `${list(out.map(said))} décide de sa propre tension : les deux se battent. Relie cette sortie à une entrée.`, pins: refs(out) }
    } else if (out.length > 1) {
      yield { id: `outputs:${id(out)}`, level: 'error', title: 'Deux sorties reliées ensemble', detail: `${list(out.map(said))} : quand l’une est haute et l’autre basse, elles se court-circuitent. Donne à chacune sa propre entrée.`, pins: refs(out) }
    }
    const tx = net.pins.filter(isTx)
    if (new Set(tx.map((p) => p.component)).size > 1 && !net.pins.some((p) => /RX[DI0-3]?$/i.test(p.pin.name))) {
      yield { id: `tx:${id(tx)}`, level: 'warning', title: 'TX relié à TX', detail: `${list(tx.map(said))} parlent sur le même fil. Croise les deux fils : le TX de l’un va au RX de l’autre.`, pins: refs(tx) }
    }
    const givers = [...new Map(net.pins.filter((p) => p.pin.type === 'power_out' && !x.def(p.component).netName).map((p) => [p.component, p])).values()]
    if (givers.length > 1) {
      yield {
        id: `givers:${id(givers)}`, level: 'warning', title: `Deux cartes fournissent ${givers[0]!.pin.name}`,
        detail: `${list(givers.map((p) => x.name(p.component)))} : si chacune a sa propre alimentation, sépare ces deux broches et ne relie que les masses.`, pins: refs(givers),
      }
    }
  }
}

function* supplies(x: Circuit): Generator<Issue> {
  for (const c of x.parts) {
    const def = x.def(c.id)
    if (!isModule(def) || !x.inUse(c.id)) continue
    const missing = (type: 'power_in' | 'ground') => {
      const pins = def.pins.filter((p) => p.type === type)
      return pins.length && !pins.some((p) => x.connected(c.id, p) || x.unused(c.id, p)) ? pins[0]! : null
    }
    const pins = [missing('power_in'), missing('ground')].filter((p) => p !== null)
    if (pins.length) {
      yield {
        id: `power:${c.id}`, level: 'warning', title: `${x.name(c.id)} n’est pas alimenté`,
        detail: `${list(pins.map((p) => p.name))} ${pins.length > 1 ? 'ne sont reliés' : 'n’est relié'} à rien.`, pins: pins.map((p) => ({ component: c.id, pin: p.id })),
      }
    }
  }
  for (const net of x.nets.nets) {
    if (x.shorted.has(net.index)) continue
    const rail = net.named ? x.rails.get(net.index) : undefined
    const real = net.pins.filter((p) => !x.def(p.component).netName)
    if (rail && real.length) {
      const giver = absentGiver(x, net)
      if (!giver) continue
      const board = x.name(giver.c.id)
      yield {
        id: noSourceId(giver), level: 'warning', pins: [{ component: giver.c.id, pin: giver.pin.id }],
        ...(rail.volts === 0 ? { title: `La masse de ${board} n’est pas reliée`, detail: `Relie sa broche ${giver.pin.name} à la masse du circuit : elle doit être commune à tous.` }
          : { title: `Rien ne fournit le ${rail.name}`, detail: `La broche ${giver.pin.name} de ${board} n’y est pas reliée. Relie-la, ou ignore cette alerte si l’alimentation vient d’ailleurs.` }),
      }
      continue
    }
    if (rail) continue
    for (const type of ['power_in', 'ground'] as const) {
      const takers = real.filter((p) => p.pin.type === type && isModule(x.def(p.component)))
      const others = new Set(takers.map((p) => p.component))
      if (others.size < 2) continue // alone, it is reported as connected to nothing, or something else powers it
      const fed = real.some((p) => feeds(x, p, type === 'ground') && !others.has(p.component)) || real.some((p) => x.doc.components[p.component]!.kind === 'resistor')
      if (fed) continue
      yield {
        id: `nofeed:${pinKey(takers[0]!.component, takers[0]!.pin.id)}`, level: 'warning', title: 'Des modules sans alimentation',
        detail: `${list(takers.map((p) => `${p.pin.name} de ${x.name(p.component)}`))} ne sont reliés qu’entre eux.`, pins: refs(takers),
      }
    }
  }
}

function* grounds(x: Circuit): Generator<Issue> {
  for (const pair of apartGrounds(x)) {
    const { a, b } = pair
    const said = (g: Ground) => (x.doc.components[g.component]!.kind === 'battery' ? `le − de ${x.name(g.component)}` : `un GND de ${x.name(g.component)}`)
    yield {
      id: apartId(pair), level: 'warning', title: `Les masses de ${x.name(a.component)} et ${x.name(b.component)} ne sont pas reliées`,
      detail: `Sans masse commune, l’un ne peut rien commander à l’autre. Relie ${said(a)} et ${said(b)}, ou ignore cette alerte s’ils le sont ailleurs.`, pins: [a, b].map(({ component, pin }) => ({ component, pin })),
    }
  }
}

function* looseEnds(x: Circuit): Generator<Issue> {
  const { doc, nets } = x
  for (const c of x.parts) {
    const def = x.def(c.id)
    const roles = isModule(def) ? (['sda', 'scl'] as const).map((r) => def.pins.filter((p) => p.role === r).map((p) => p.id)).filter((g) => g.length) : []
    const basic = basicOf(c.kind)
    // Pins it can't work without: at least one of each group.
    const groups = basic ? basic.needed ?? def.pins.map((p) => [p.id]) : roles.length === 2 ? roles : []
    const byId = new Map(def.pins.map((p) => [p.id, p]))
    const pinOf = (id: string) => byId.get(id)!
    const linked = (id: string) => x.connected(c.id, pinOf(id))
    if (!groups.some((g) => g.some(linked))) continue // just placed, not wired yet
    // A pin with a wire that leads nowhere is reported with its wire.
    const free = groups.filter((g) => !g.some((id) => linked(id) || x.unused(c.id, pinOf(id)) || x.net(c.id, id).wires.length)).map((g) => pinOf(g[0]!))
    if (!free.length) continue
    const names = free.map((p) => p.name).filter((n) => !/^\d$/.test(n))
    yield {
      id: `free:${c.id}`, level: 'warning', title: `${x.name(c.id)} : ${free.length > 1 ? 'des pattes' : 'une patte'} en l’air`,
      detail: `${names.length ? `${list(names)} ${names.length > 1 ? 'ne sont reliées' : 'n’est reliée'}` : 'Elle n’est reliée'} à rien.`, pins: free.map((p) => ({ component: c.id, pin: p.id })),
    }
  }

  const open = new Set(nets.openWireEnds.map(key))
  for (const w of Object.values(doc.wires)) {
    if (!endsOf(w).some((p) => open.has(key(p)))) continue
    yield { id: `wire:${w.id}`, level: 'warning', title: 'Un fil ne mène nulle part', detail: 'Relie son bout libre à une broche, ou supprime-le.', pins: [], items: [w.id] }
  }
  const lone = new Map<string, { label: NetLabel; pins: readonly NetPin[] }[]>()
  for (const label of Object.values(doc.labels)) {
    const { pins } = nets.nets[nets.ofPoint.get(key(label.pos))!]!
    const inside = pins[0] && tiedPins(x.def(pins[0].component)).find((t) => t.includes(pins[0]!.pin.id))
    if (pins.some((p) => p.component !== pins[0]!.component || (p.pin.id !== pins[0]!.pin.id && !inside?.includes(p.pin.id)))) continue
    const name = fold(label.name), same = lone.get(name) ?? []
    lone.set(name, same)
    same.push({ label, pins: pins.slice(0, 1) })
  }
  for (const found of lone.values()) {
    const names = [...new Set(found.map((f) => f.label.name))].map(quoted)
    yield {
      id: `label:${found.slice(0, 4).map((f) => f.label.id).join('|')}`, level: 'warning',
      ...(names.length > 1 ? { title: `${list(names)} ne sont pas reliés`, detail: 'Pour relier deux fils, écris exactement le même nom, majuscules comprises.' }
        : { title: `${names[0]} ne mène nulle part`, detail: 'Aucune autre broche ne porte ce nom. Écris-le aussi sur l’autre fil à relier.' }),
      pins: found.flatMap((f) => refs(f.pins)), items: found.map((f) => f.label.id),
    }
  }

  const { nodeAt, legsAtNode } = contactsOf(doc)
  const jumpers = Object.values(doc.wiring.wires).map((w) => ({ w, ends: endsOf(w).map(nodeAt) }))
  const touching = new Map<string, number>()
  for (const { ends } of jumpers) for (const n of ends) touching.set(n, (touching.get(n) ?? 0) + 1)
  for (const { w, ends } of jumpers) {
    if (!ends.some((n) => touching.get(n) === 1 && !legsAtNode.has(n))) continue
    yield { id: `jumper:${w.id}`, level: 'warning', title: 'Un fil du câblage ne relie rien', detail: 'Rien d’autre n’est branché dans la même colonne que l’un de ses bouts. Vérifie le trou, ou supprime le fil.', pins: [], items: [w.id] }
  }
}

/** Pins of a board that are brought out but that it needs for itself, like those of the memory of an ESP32. */
function* reserved(x: Circuit): Generator<Issue> {
  for (const c of x.parts) {
    if (!partOf(c.kind)) continue // elsewhere, "NC" only says that the pin leads nowhere
    const used = x.def(c.id).pins.filter((p) => p.type === 'nc' && x.connected(c.id, p))
    if (used.length) {
      yield {
        id: `reserved:${c.id}`, level: 'error', title: `${list(used.map((p) => p.name))} de ${x.name(c.id)} : ne rien brancher`,
        detail: 'La carte s’en sert pour sa mémoire. Un fil à cet endroit l’empêche de démarrer : prends une autre broche.', pins: used.map((p) => ({ component: c.id, pin: p.id })),
      }
    }
  }
}

/** Said last, once the other rules have given up or not. */
function* partial(x: Circuit): Generator<Issue> {
  if (!x.isPartial) return
  yield {
    id: 'partial:sheet', level: 'info', title: 'Circuit trop complexe pour tout calculer',
    detail: 'Les contrôles des tensions et des courants sont incomplets : il peut y avoir des erreurs sans alerte. Vérifie-les toi-même avant de brancher.', pins: [],
  }
}

// ---------------------------------------------------------------------------------------------------------- results

const cache = new WeakMap<SchematicDoc, readonly Issue[]>()
const RANK: Record<Level, number> = { error: 0, warning: 1, info: 2 }

/** Everything that looks wrong in the circuit, the most serious first, including what the user chose to ignore. */
export function findIssues(doc: SchematicDoc): readonly Issue[] {
  let issues = cache.get(doc)
  if (!issues) {
    const x = new Circuit(doc)
    issues = [shorts, voltages, overvoltages, outputs, buses, supplies, grounds, looseEnds, leds, reserved, partial].flatMap((rule) => [...rule(x)]).sort((a, b) => RANK[a.level] - RANK[b.level])
    cache.set(doc, issues)
  }
  return issues
}

export const ignoreIssue = (doc: SchematicDoc, id: string): SchematicDoc =>
  doc.ignoredIssues.includes(id) ? doc : { ...doc, ignoredIssues: [...doc.ignoredIssues, id] }
export const restoreIssue = (doc: SchematicDoc, id: string): SchematicDoc =>
  ({ ...doc, ignoredIssues: doc.ignoredIssues.filter((i) => i !== id) })
