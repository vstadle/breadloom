import { addHere, copy, cut, duplicate, markUnused, mirror, nameNet, nudge, paste, remove, rotate, selectAll, startWire } from '../editor/actions.ts'
import { escape, fit, redo, showSheet, toggleSimulation, undo, useEditor } from '../store/editor.ts'

const PLAIN: Record<string, () => void> = {
  r: rotate, m: mirror, w: startWire, l: nameNet, x: markUnused, f: fit, s: toggleSimulation, '/': addHere, a: addHere,
  '?': () => useEditor.setState({ helpDialog: true }),
  v: () => showSheet(useEditor.getState().sheet === 'wiring' ? 'schematic' : 'wiring'),
  delete: remove, backspace: remove, escape,
  arrowleft: () => nudge(-2, 0), arrowright: () => nudge(2, 0), arrowup: () => nudge(0, -2), arrowdown: () => nudge(0, 2),
}
const CONTROL: Record<string, () => void> = {
  z: undo, y: redo, c: copy, x: cut, v: () => paste(), d: duplicate, a: selectAll,
}

export function onShortcut(e: KeyboardEvent): void {
  const target = e.target as HTMLElement
  if (target.closest?.('input, textarea, select, dialog, [popover]')) {
    return
  }
  if (document.querySelector(':popover-open')) return // the browser closes the menu with Escape, unless we take the key
  const name = e.key.toLowerCase()
  const control = e.ctrlKey || e.metaKey
  if (e.altKey) return
  const action = control ? (name === 'z' && e.shiftKey ? redo : CONTROL[name]) : PLAIN[name]
  if (!action) return
  e.preventDefault()
  action()
}
