import { useEffect, useState } from 'react'
import { Canvas } from './editor/Canvas.tsx'
import { focusSheet } from './editor/cursor.ts'
import { WiringCanvas } from './wiring/WiringCanvas.tsx'
import { readImports } from './library/imports.ts'
import { fit, useEditor } from './store/editor.ts'
import { startAutosave } from './store/storage.ts'
import { HelpDialog, ModuleDialog } from './ui/Dialogs.tsx'
import { HintBar } from './ui/HintBar.tsx'
import { InlineEditor } from './ui/InlineEditor.tsx'
import { Inspector } from './ui/Inspector.tsx'
import { LayerPanel } from './ui/LayerPanel.tsx'
import { Palette } from './ui/Palette.tsx'
import { QuickAddBox } from './ui/QuickAddBox.tsx'
import { onShortcut } from './ui/shortcuts.ts'
import { TopBar } from './ui/TopBar.tsx'

export function App() {
  const quickAdd = useEditor((s) => s.quickAdd)
  const inline = useEditor((s) => s.inline)
  const moduleDialog = useEditor((s) => s.moduleDialog)
  const helpDialog = useEditor((s) => s.helpDialog)
  const sheet = useEditor((s) => s.sheet)
  const measured = useEditor((s) => s.size.width > 0)
  const [ready, setReady] = useState(false)
  const [storageFailed, setStorageFailed] = useState(false)

  useEffect(() => {
    void startAutosave(() => setStorageFailed(true)).then(() => setReady(true))
    readImports().catch(() => undefined) // without storage there is nothing to show
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [])
  useEffect(() => { if (ready && measured) fit() }, [ready, measured])
  // A box that closes leaves the keyboard nowhere: back to the sheet.
  const typing = Boolean(quickAdd || inline)
  useEffect(() => {
    if (typing) return () => { if (document.activeElement === document.body) focusSheet() }
  }, [typing])

  return (
    <div className="app">
      <TopBar storageFailed={storageFailed} />
      <Palette />
      <main className="sheet">
        {sheet === 'wiring' ? <WiringCanvas /> : <Canvas />}
        {quickAdd && <QuickAddBox key={`${quickAdd.at.x},${quickAdd.at.y}`} />}
        {inline && <InlineEditor />}
        <HintBar />
      </main>
      <div className="side">
        <Inspector />
        <LayerPanel />
      </div>
      {moduleDialog && <ModuleDialog />}
      {helpDialog && <HelpDialog />}
    </div>
  )
}
