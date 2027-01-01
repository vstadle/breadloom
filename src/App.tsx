import { useEffect, useState } from 'react'
import { Canvas } from './editor/Canvas.tsx'
import { focusSheet } from './editor/cursor.ts'
import { isTooSmall, useTooSmall } from './editor/room.ts'
import { WiringCanvas } from './editor/WiringCanvas.tsx'
import { readImports } from './library/imports.ts'
import { followButtons } from './motion/acts.ts'
import { LEAVES, useLeaving, useLeavingOne } from './motion/lists.ts'
import { useEditor } from './store/editor.ts'
import { fit } from './store/view.ts'
import { startAutosave } from './store/storage.ts'
import { SafeSheet } from './ui/Crash.tsx'
import { HelpDialog, ModuleDialog } from './ui/Dialogs.tsx'
import { EmptySheet } from './ui/EmptySheet.tsx'
import { HintBar } from './ui/HintBar.tsx'
import { InlineEditor } from './ui/InlineEditor.tsx'
import { Inspector } from './ui/Inspector.tsx'
import { LayerPanel } from './ui/LayerPanel.tsx'
import { Palette } from './ui/Palette.tsx'
import { QuickAddBox } from './ui/QuickAddBox.tsx'
import { onShortcut } from './ui/shortcuts.ts'
import { TooSmall } from './ui/TooSmall.tsx'
import { TopBar } from './ui/TopBar.tsx'


const serials = new WeakMap<object, string>()
let opened = 0
/** Each box that opens is another one, even at the same place: what was typed in the last one is not for it. */
function serialOf(box: object): string {
  let serial = serials.get(box)
  if (!serial) serials.set(box, (serial = String(++opened)))
  return serial
}

export function App() {
  const quickAdd = useEditor((s) => s.quickAdd)
  const inline = useEditor((s) => s.inline)
  const modules = useLeavingOne(useEditor((s) => s.moduleDialog || null), LEAVES.dialog)
  const help = useLeavingOne(useEditor((s) => s.helpDialog || null), LEAVES.dialog)
  const sheet = useEditor((s) => s.sheet)
  const measured = useEditor((s) => s.size.width > 0)
  const small = useTooSmall()
  const [openedSmall] = useState(isTooSmall)
  const [ready, setReady] = useState(false)
  const [storageFailed, setStorageFailed] = useState(false)

  useEffect(() => {
    void startAutosave(setStorageFailed).then(() => setReady(true))
    readImports().catch(() => undefined) // without storage there is nothing to show
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [])
  useEffect(() => {
    if (!ready || !measured) return
    fit()
    if (!openedSmall) return
    // The message has asked for a larger window, which may grow little by little: the circuit grows with it, until it is used.
    const used = new AbortController()
    used.signal.addEventListener('abort', useEditor.subscribe((s, before) => { if (s.size !== before.size) fit() }))
    for (const sign of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(sign, () => used.abort(), { capture: true, passive: true, signal: used.signal })
    return () => used.abort()
  }, [ready, measured, openedSmall])
  useEffect(followButtons, [])
  // A box that closes leaves the keyboard nowhere: back to the sheet.
  const boxes = useLeaving(quickAdd ? [quickAdd] : [], serialOf), edits = useLeaving(inline ? [inline] : [], serialOf)
  const typing = Boolean(quickAdd || inline)
  useEffect(() => {
    if (typing) return () => { if (document.activeElement === document.body || document.activeElement?.closest('[inert]')) focusSheet() }
  }, [typing])

  return (
    <div className="app">
      <TopBar storageFailed={storageFailed} />
      <Palette />
      <main className="sheet">
        {ready && <EmptySheet />}
        <div className="stages">
          <div className={`stage${sheet === 'schematic' ? ' front' : ''}`}><SafeSheet sheet="schematic"><Canvas /></SafeSheet></div>
          <div className={`stage${sheet === 'wiring' ? ' front' : ''}`}><SafeSheet sheet="wiring"><WiringCanvas /></SafeSheet></div>
        </div>
        {boxes.map(({ item, key, leaving }) => <QuickAddBox key={key} box={item} leaving={leaving} />)}
        {edits.map(({ item, key, leaving }) => <InlineEditor key={key} edit={item} leaving={leaving} />)}
        <HintBar />
      </main>
      <div className="side">
        <Inspector />
        <LayerPanel />
      </div>
      {modules && <ModuleDialog open={!modules.leaving} />}
      {help && <HelpDialog open={!help.leaving} />}
      {small && <TooSmall />}
    </div>
  )
}
