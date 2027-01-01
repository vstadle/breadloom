import { useLayoutEffect, useRef } from 'react'

/** What is pressed behind the message changes nothing. The keys of the browser still work: one of them makes the page smaller. */
function keepKeys(e: KeyboardEvent): void {
  e.stopPropagation()
  if (e.key === 'Escape') e.preventDefault() // it would close the message, or a dialog under it
}

/**
 * Covers the application, which goes on behind it: with more room, everything is as it was. A dialog, to be over those that
 * are open already, and to give the keyboard back to what had it. When it is shown: see editor/room.ts.
 */
export function TooSmall() {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!
    d.showModal()
    window.addEventListener('keydown', keepKeys, true)
    return () => {
      window.removeEventListener('keydown', keepKeys, true)
      d.close()
    }
  }, [])
  return (
    <dialog ref={ref} className="too-small" aria-labelledby="too-small" onClose={(e) => { if (e.currentTarget.isConnected) e.currentTarget.showModal() /* closed by the phone: there is nothing to go back to */ }}>
      <img src="/favicon.svg" alt="" width={56} height={56} />
      <h1 id="too-small">BreadLoom a besoin d’un plus grand écran</h1>
      <p>On y dessine des circuits avec une souris ou un pavé tactile. Ouvre cette page sur un ordinateur.</p>
      <p className="muted">Tu y es déjà&nbsp;? Élargis la fenêtre, ou réduis le zoom de la page&nbsp;: ton schéma est toujours là.</p>
    </dialog>
  )
}
