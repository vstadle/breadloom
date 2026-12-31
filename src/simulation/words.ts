import type { Circuit } from '../checks/circuit.ts'
import type { Id, SchematicDoc } from '../core/types.ts'
import { PIN_STATES } from './models.ts'
import type { Simulation } from './simulate.ts'
import type { Action } from './trials.ts'

/** What several explanations say the same way. A sentence said once stays beside the finding it tells. */

/** Why these settings keep the LED off, in words. Those in the same case share a sentence. */
export function reasonOf(doc: SchematicDoc, sim: Simulation, actions: readonly Action[]): string {
  const boards = new Set(sim.gpios.map((g) => g.component)).size
  const cases = new Map<string, { names: string[]; one: string; many: string }>()
  for (const a of actions) {
    const c = doc.components[a.component]!
    let name = c.ref
    let [one, many] = c.kind === 'button' ? ['n’est pas appuyé.', 'ne sont pas appuyés.'] : ['est ouvert.', 'sont ouverts.']
    if (a.type === 'gpio') {
      const g = sim.gpios.find((p) => p.component === a.component && p.pin === a.pin)!
      name = boards > 1 ? `${c.ref} ${g.name}` : g.name
      const word = PIN_STATES[g.state]
      ;[one, many] = g.state === 'high' || g.state === 'low' ? [`est sur ${word}.`, `sont sur ${word}.`] : ['est en entrée : il ne commande rien.', 'sont en entrée : ils ne commandent rien.']
    }
    const same = cases.get(one)
    if (same) same.names.push(name)
    else cases.set(one, { names: [name], one, many })
  }
  return [...cases.values()].map(({ names, one, many }) => `${inWords(names)} ${names.length > 1 ? many : one}`).join(' ')
}

export const inWords = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names.at(-1)}` : names[0]!)

export const pinName = (x: Circuit, id: Id, pin: string): string => x.def(id).pins.find((p) => p.id === pin)!.name

export const COLOR: Readonly<Record<string, string>> = { R: 'le rouge', G: 'le vert', B: 'le bleu' }
