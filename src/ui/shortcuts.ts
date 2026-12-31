import { addHere, copy, cut, duplicate, groupSelection, markUnused, mirror, nameNet, paste, remove, rotate, selectAll, startWire, ungroupSelection } from '../editor/actions.ts'
import { arrow, nextPart, nextPin, press } from '../editor/cursor.ts'
import { escape, redo, toggleSimulation, undo, useEditor } from '../store/editor.ts'
import { fit, showSheet, zoomCenter } from '../store/view.ts'

const PLAIN: Record<string, (e: KeyboardEvent) => void> = {
  r: rotate, m: mirror, w: startWire, l: nameNet, x: markUnused, f: fit, s: toggleSimulation, '/': addHere, a: addHere,
  '?': () => useEditor.setState({ helpDialog: true }),
  v: () => showSheet(useEditor.getState().sheet === 'wiring' ? 'schematic' : 'wiring'),
  delete: remove, backspace: remove, escape,
  arrowleft: (e) => arrow(-1, 0, e.shiftKey), arrowright: (e) => arrow(1, 0, e.shiftKey), arrowup: (e) => arrow(0, -1, e.shiftKey), arrowdown: (e) => arrow(0, 1, e.shiftKey),
  n: (e) => nextPart(e.shiftKey), p: (e) => nextPin(e.shiftKey), enter: (e) => press(e.shiftKey),
  '+': () => zoomCenter(1.25), '=': () => zoomCenter(1.25), '-': () => zoomCenter(1 / 1.25),
}
const CONTROL: Record<string, () => void> = {
  z: undo, y: redo, c: copy, x: cut, v: () => paste(), d: duplicate, a: selectAll, g: groupSelection,
}
const CONTROL_SHIFT: Record<string, () => void> = { z: redo, g: ungroupSelection }

export function onShortcut(e: KeyboardEvent): void {
  const target = e.target as HTMLElement
  if (target.closest?.('input, textarea, select, dialog, [popover]')) {
    return
  }
  if (document.querySelector(':popover-open')) return // the browser closes the menu with Escape, unless we take the key
  const name = e.key.toLowerCase()
  const control = e.ctrlKey || e.metaKey
  if (name === 'enter' && target.closest?.('button, a, summary')) return // it presses the button
  if (e.altKey) return
  const action = control ? (e.shiftKey ? CONTROL_SHIFT : CONTROL)[name] : PLAIN[name] // the browser has uses of its own for Ctrl + Shift + C
  if (!action) return
  e.preventDefault()
  action(e)
}
