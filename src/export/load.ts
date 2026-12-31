/**
 * A piece of the application that is only fetched when it is first needed didn't come: there is no connection, or a newer
 * version has replaced it since the page was opened. Trying again doesn't help then, a new page does. The message is meant for
 * the user.
 */
export class NotLoaded extends Error {}

export const load = <T>(piece: Promise<T>): Promise<T> => piece.catch((cause: unknown) => {
  throw new NotLoaded('Une partie de BreadLoom n’a pas pu être chargée. Vérifie ta connexion, recharge la page, puis réessaie.', { cause })
})
