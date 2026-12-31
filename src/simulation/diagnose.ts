import { pinsOf } from '../catalog/index.ts'
import { absentGiver, apartGrounds, noSourceId, type Circuit } from '../checks/circuit.ts'
import { same } from '../core/geometry.ts'
import type { Net } from '../core/nets.ts'
import type { Component, Point, Rot, SchematicDoc } from '../core/types.ts'
import { formatQuantity, formatVolts, parseQuantity } from '../core/units.ts'
import { isClosed, wiper } from './models.ts'
import { isLit, keyOf, ledEnds, PATHS, sets, type Action, type Channel, type Island, type Lab, type Outcome, type Study } from './trials.ts'
import { COLOR, inWords, pinName } from './words.ts'

/** What is wrong in the drawing itself, when no setting lights a LED: a pin left alone, a LED reversed, a resistor too large… */

/** A mistake that shows on the drawing alone. */
export function flawOf(x: Circuit, { component: id, color }: Channel): string | null {
  const ends = ledEnds(x.doc.components[id]!, color)
  for (const pin of ends[0] === 'COM' ? ends : [...ends].reverse()) {
    const net = x.net(id, pin)
    if (x.rails.has(net.index) || net.pins.some((p) => p.component !== id)) continue
    const alone = net.pins.length === 1
    if (alone && net.named) return `Le nom ${net.name} n’est écrit que sur sa broche ${pinName(x, id, pin)} : il ne la relie à rien.`
    if (alone) return `Sa broche ${pinName(x, id, pin)} n’est reliée à rien.`
  }
  const [a, b] = ends.map((p) => x.net(id, p))
  return a === b ? `Ses broches ${ends.map((p) => pinName(x, id, p)).join(' et ')} sont sur le même fil.` : null
}

const change = (c: Component, patch: Partial<Component>) => (doc: SchematicDoc): SchematicDoc => ({ ...doc, components: { ...doc.components, [c.id]: { ...c, ...patch } } })
const drop = (c: Component) => (doc: SchematicDoc): SchematicDoc => ({ ...doc, components: Object.fromEntries(Object.entries(doc.components).filter(([id]) => id !== c.id)) })
/** Joins two points, by writing the same name on both. */
const join = (name: string, a: Point, b: Point) => (doc: SchematicDoc): SchematicDoc =>
  ({ ...doc, labels: { ...doc.labels, ...Object.fromEntries([a, b].map((pos, i) => [`${name}/${i}`, { id: `${name}/${i}`, name, pos, dir: 0 as const }])) } })

/** The same LED the other way round, its pins at the same places. For a RGB one, the one with the other common pin. */
function reversed(doc: SchematicDoc, c: Component): Component | null {
  const other: Component = c.kind === 'led' ? { ...c, rot: ((c.rot + 180) % 360) as Rot } : { ...c, kind: c.kind === 'led_rgb_ca' ? 'led_rgb_cc' : 'led_rgb_ca' }
  const now = pinsOf(doc, other)
  const fits = pinsOf(doc, c).every((p) => now.some((q) => q.def.id === (c.kind !== 'led' ? p.def.id : p.def.id === 'A' ? 'K' : 'A') && same(p.pos, q.pos)))
  return fits ? other : null
}

/** What is wrong in the circuit when no setting lights a LED. Each cause is tried: put right, does it light? */
export function* diagnose(lab: Lab, island: Island, channel: Channel, best: { volts: number; actions: readonly Action[] } | undefined, complete: boolean): Study<string> {
  const { doc, pressed, now } = lab
  const { x } = now
  const c = doc.components[channel.component]!
  const ends = ledEnds(c, channel.color)
  const [plus, minus] = ends.map((p) => x.net(c.id, p)) as [Net, Net]
  const near = island.near(channel).slice(0, 10)
  const ways: (readonly Action[])[] = [best?.actions ?? [], [], ...near.map((o) => [o])]
  for (const pair of sets(near.slice(0, 5), 2)) ways.push(pair)
  let stopped = false
  /** Does it light once this is put right, with one of the settings that make sense? Alone when the change reaches beyond the island. */
  function* lights(edit: (doc: SchematicDoc) => SchematicDoc, alone = false): Study<boolean> {
    for (const [i, actions] of ways.entries()) {
      if (i === 1 && !ways[0]!.length) continue
      const seen: Outcome | null = yield { actions, edit, alone }
      if (!seen) { stopped = true; return false }
      if (isLit(seen.sim, channel)) return true
    }
    return false
  }
  const parts = island.parts.filter((p) => p.id !== c.id)
  const shared = c.kind !== 'led' // each color has its island

  for (const net of x.nets.nets) {
    // A supply symbol that the board in use should feed, but doesn't.
    const absent = net.named ? absentGiver(x, net) : null
    const giver = absent && !doc.ignoredIssues.includes(noSourceId(absent)) ? absent : null
    const from = giver && x.net(giver.c.id, giver.pin.id).pins.find((p) => p.component === giver.c.id && p.pin.id === giver.pin.id)!.pos
    if (giver && (yield* lights(join(`source ${net.name}`, from!, net.pins[0]!.pos), true))) return `${giver.pin.name} de ${x.name(giver.c.id)} n’est pas relié à ${net.name}.`
  }
  for (const { a, b } of apartGrounds(x)) {
    if (yield* lights(join('masses', a.pos, b.pos), true)) return `Les masses de ${x.name(a.component)} et ${x.name(b.component)} ne sont pas reliées.`
  }
  for (const s of parts.filter((p) => (p.kind === 'button' ? pressed.has(p.id) : p.kind === 'switch' && isClosed(p)))) {
    if (yield* lights(drop(s))) return `${s.ref} est ${s.kind === 'button' ? 'appuyé' : 'fermé'} : c’est ce qui empêche ${c.ref} de s’allumer.`
  }
  for (const p of parts.filter((q) => q.kind === 'potentiometer')) {
    for (const position of [0.1, 0.5, 0.9]) {
      if (Math.abs(position - wiper(p)) > 0.05 && (yield* lights(change(p, { props: { ...p.props, position } })))) return `${p.ref} laisse passer trop peu de courant : tourne-le.`
    }
  }
  // Something across it takes the current: another color, a LED that needs less voltage, a resistor.
  for (const color of Object.keys(now.sim.lights.get(c.id) ?? {})) {
    if (color === channel.color || ledEnds(c, color).some((p, i) => x.net(c.id, p) !== [plus, minus][i])) continue
    for (const actions of ways) {
      const seen: Outcome | null = yield { actions }
      if (!seen) break
      if (isLit(seen.sim, { component: c.id, color })) return `Sur le même fil, ${COLOR[color]} prend tout le courant.`
    }
  }
  for (const p of parts.filter((q) => PATHS[q.kind]!.some((pins) => [plus, minus].every((n) => pins.some((pin) => x.net(q.id, pin) === n))))) {
    // The island of another color of a RGB LED still needs it.
    if (yield* lights(drop(p), p.kind.startsWith('led_rgb'))) return `${p.ref} est branché en parallèle et prend tout le courant.`
  }
  const other = reversed(doc, c)
  if (other && (yield* lights(change(other, {}), shared))) {
    if (c.kind === 'led') return 'Elle est montée à l’envers : A doit être du côté du +, et K du côté de la masse.'
    return c.kind === 'led_rgb_ca' ? `C’est une LED à anode commune : sa broche ${pinName(x, c.id, 'COM')} doit aller au +, pas à la masse.` : `C’est une LED à cathode commune : sa broche ${pinName(x, c.id, 'COM')} doit aller à la masse, pas au +.`
  }
  const strong = parts.filter((p) => (p.kind === 'resistor' || p.kind === 'potentiometer') && (parseQuantity(p.value) ?? 0) > 1000).sort((a, b) => parseQuantity(b.value)! - parseQuantity(a.value)!)
  const weaker = (r: Component) => change(r, { value: '220', ...(r.kind === 'potentiometer' && { props: { ...r.props, position: 0.5 } }) })
  for (const r of strong.slice(0, 5)) {
    if (yield* lights(weaker(r))) return `${r.ref} (${formatQuantity(parseQuantity(r.value)!, 'Ω')}) freine trop le courant : prends une valeur plus petite.`
  }
  if (strong.length > 1 && (yield* lights((d) => strong.reduce((e, r) => weaker(r)(e), d)))) return `${inWords(strong.map((r) => r.ref))} freinent trop le courant : prends des valeurs plus petites.`
  for (const q of parts.filter((p) => p.kind === 'nmos')) {
    if (yield* lights(change(q, { value: 'IRLZ44N' }))) return `${q.ref} (${q.value}) ne s’ouvre pas assez avec cette tension. Il en faut un prévu pour les GPIO, comme l’IRLZ44N.`
  }
  // No resistor is to blame, and the voltage is known on both sides: there is just not enough of it.
  if (!stopped && best && best.volts > 0.3) return `${c.ref} ne reçoit que ${formatVolts(best.volts)} : trop peu pour ${c.kind === 'led' ? `une LED ${c.value || 'rouge'}` : COLOR[channel.color]}.`

  // Which side leads nowhere? Join it to the supply it lacks.
  const rail = (up: boolean): Point | undefined => {
    const list = [...x.rails].filter(([n, r]) => r.volts !== null && now.sim.volts.has(n) && (up ? r.volts > 1 : r.volts === 0)).sort((a, b) => b[1].volts! - a[1].volts!)
    return list[0] && x.nets.nets[list[0][0]]!.pins[0]?.pos
  }
  const [source, ground] = [rail(true), rail(false)]
  const place = (net: Net, pin: string): Point => net.pins.find((p) => p.component === c.id && p.pin.id === pin)!.pos
  const back = ground && join(`retour ${keyOf(channel)}`, place(minus, ends[1]), ground), feed = source && join(`arrivée ${keyOf(channel)}`, place(plus, ends[0]), source)
  if (back && (yield* lights(back, shared))) return `Rien ne relie sa broche ${pinName(x, c.id, ends[1])} à la masse.`
  if (feed && (yield* lights(feed, shared))) return `Rien n’amène de courant à sa broche ${pinName(x, c.id, ends[0])}.`
  if (back && feed && (yield* lights((d) => feed(back(d)), shared))) return 'Elle n’est reliée ni au + ni à la masse.'
  if (stopped) return 'Ce circuit demande trop d’essais pour trouver ce qui l’allume.'
  return complete ? 'Le courant n’y passe pas, et aucun réglage n’y change rien : c’est le circuit qu’il faut revoir.' : 'Aucun des réglages essayés ne l’allume.'
}
