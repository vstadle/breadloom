import { plantGptNode } from '../examples/plantgpt.ts'
import { useEditor } from '../store/editor.ts'
import { saveDoc } from '../store/storage.ts'
import { loadDoc } from '../store/view.ts'

/** Without storage, everything still works: the top bar already says that nothing is saved. */
export const saveCurrent = (): Promise<void> => saveDoc(useEditor.getState().doc).catch(() => undefined)

/** Goes to another schematic. The current one first: its last change may not be stored yet. */
export async function goTo(open: () => void | Promise<unknown>): Promise<void> {
  await saveCurrent()
  await open()
  await saveCurrent()
}

let example: Promise<void> | null = null
/** Asked again before it is there, it is opened once. */
export const openExample = (): Promise<void> => (example ??= goTo(() => loadDoc(plantGptNode())).finally(() => { example = null }))
