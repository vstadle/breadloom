import { pinKey, type NetPin } from '../core/nets.ts'
import type { Id } from '../core/types.ts'
import { inVolts, type Circuit } from './circuit.ts'

/** An alert, and the words that several of them share. */

/** error: breaks something or can't work. warning: probably a mistake. info: worth knowing. */
export type Level = 'error' | 'warning' | 'info'

export interface Issue {
  /** Stays the same as long as the problem does: this is what the schematic remembers once the issue is ignored. */
  readonly id: string
  readonly level: Level
  readonly title: string
  /** What happens, then what to do. */
  readonly detail: string
  /** Where to look. */
  readonly pins: readonly { readonly component: Id; readonly pin: string }[]
  /** Wires and labels concerned, in either view. */
  readonly items?: readonly Id[]
}

export const list = (words: readonly string[]): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} et ${words.at(-1)}`

export const upper = (text: string): string => text[0]!.toUpperCase() + text.slice(1)

export const quoted = (word: string): string => `«\u00a0${word}\u00a0»`

export const refs = (pins: readonly NetPin[]): Issue['pins'] => pins.map((p) => ({ component: p.component, pin: p.pin.id }))

/** Too much, or below the ground, on a pin. `when` says which setting does it: "Quand S1 est fermé, ". */
export function overvoltage(x: Circuit, { component, pin }: Pick<NetPin, 'component' | 'pin'>, volts: number, max: number, when = ''): Issue {
  const supply = pin.type === 'power_in', start = when ? `${when}cette broche` : 'Cette broche'
  const said = volts < 0 ? `${start} reçoit une tension négative, qui abîme le composant. Vérifie le sens de la pile.`
    : supply && pin.maxVolts === undefined ? `${start} reçoit ${inVolts(volts)} : elle est prévue pour ${inVolts(max)}. Relie-la à une alimentation de la bonne tension.`
      : supply ? `${start} reçoit ${inVolts(volts)} : elle supporte ${inVolts(max)} au maximum. Prends une alimentation plus faible, ou un régulateur.`
        : `${start} reçoit ${inVolts(volts)} : elle supporte ${inVolts(max)} au maximum. Pars d’une alimentation de ${inVolts(max)}, ou abaisse la tension avec deux résistances en diviseur.`
  return { id: `volts:${pinKey(component, pin.id)}`, level: 'error', title: `${inVolts(volts)} sur ${pin.name} de ${x.name(component)}`, detail: said, pins: [{ component, pin: pin.id }] }
}
