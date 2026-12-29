import { useMemo, useRef, useState } from 'react'
import type { ModuleDef } from '../core/types.ts'
import { chosen, placeFromLibrary } from '../editor/actions.ts'
import { showCursor } from '../editor/cursor.ts'
import { PartError } from '../library/convert.ts'
import { forgetImport, importPart, useImports } from '../library/imports.ts'
import { libraryFile, loadPart } from '../library/library.ts'
import type { LibrarySearch } from '../library/useLibrary.ts'
import { startPlacing, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'

const PAGE = 24

/** A drawing shown as an image: it is fetched only when it scrolls into view, and can't run anything. */
function Tile({ image, name, detail, pressed, onPick, onNear }: { image: string; name: string; detail?: string; pressed: boolean; onPick: () => void; onNear?: () => void }) {
  return (
    <button type="button" className="tile" title={detail ? `${name} (${detail})` : name} aria-pressed={pressed} onPointerEnter={onNear}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.releasePointerCapture?.(e.pointerId)
        onPick()
      }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); showCursor() } }}>
      <img className="thumb real" src={image} alt="" loading="lazy" draggable={false} />
      <span className="clamp">{name}</span>
    </button>
  )
}

/** Results found in the library. */
export function LibraryResults({ query, search }: { query: string; search: LibrarySearch }) {
  const placing = useEditor((s) => (s.mode.type === 'place' ? s.mode.part.kind : null))
  const [more, setMore] = useState({ query: '', pages: 1 })
  const pages = more.query === query ? more.pages : 1
  const { items, state } = search
  return (
    <section aria-label="Bibliothèque">
      <h2>Bibliothèque{items.length > 0 && ` (${items.length})`}</h2>
      {state === 'loading' && <p className="empty">Chargement…</p>}
      {state === 'failed' && <p className="empty">La bibliothèque n’a pas pu être chargée.</p>}
      {state === 'ready' && items.length === 0 && <p className="empty">Aucun composant trouvé. Essaie le nom anglais ou la référence.</p>}
      <div className="tiles">
        {items.slice(0, pages * PAGE).map((i) => (
          <Tile key={i.id} image={i.image} name={i.name} detail={`${i.detail}, ${i.source}`} pressed={placing === `mod:${i.id}`}
            onNear={() => void loadPart(i.id).catch(() => undefined)} onPick={() => void placeFromLibrary(i.id)} />
        ))}
      </div>
      {items.length > pages * PAGE && <button type="button" className="more" onClick={() => setMore({ query, pages: pages + 1 })}>Afficher plus</button>}
    </section>
  )
}

const imageOf = (m: ModuleDef): string => (m.real!.art.src.startsWith('data:') ? m.real!.art.src : libraryFile(m.real!.art.src))

/** Parts of the library already used here, and those imported by the user. */
export function KnownParts() {
  const placing = useEditor((s) => (s.mode.type === 'place' ? s.mode.part.kind : null))
  const modules = useEditor((s) => s.doc.customModules)
  const imports = useImports((s) => s.parts)
  const used = useMemo(() => modules.filter((m) => m.real && !imports.some((i) => i.id === m.id)), [modules, imports])
  const tile = (m: ModuleDef) => <Tile image={imageOf(m)} name={m.name} pressed={placing === `mod:${m.id}`} onPick={() => startPlacing(chosen(m))} />
  return (
    <>
      {used.length > 0 && <section><h2>Bibliothèque : déjà utilisés</h2><div className="tiles">{used.map((m) => <div key={m.id} className="slot">{tile(m)}</div>)}</div></section>}
      {imports.length > 0 && (
        <section><h2>Composants importés</h2>
          <div className="tiles">
            {imports.map((m) => (
              <div key={m.id} className="slot">
                {tile(m)}
                <button type="button" className="forget" title={`Retirer ${m.name} de la liste`} aria-label={`Retirer ${m.name} de la liste`} onClick={() => void forgetImport(m.id)}><Icon name="close" size={12} /></button>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

export function ImportButton() {
  const input = useRef<HTMLInputElement>(null)
  const add = async (file: File) => {
    try {
      startPlacing(chosen(await importPart(file)))
    } catch (e) {
      useEditor.setState({ notice: `${file.name} : ${e instanceof PartError ? e.message : 'ce fichier n’a pas pu être importé.'}` })
    }
  }
  return (
    <>
      <button type="button" className="new-module" title="Composant au format Fritzing (.fzpz)" onClick={() => input.current!.click()}><Icon name="file" size={16} /> Importer un .fzpz</button>
      <input ref={input} type="file" accept=".fzpz" hidden aria-label="Fichier .fzpz" onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = '' // the same file can be chosen again
        if (file) void add(file)
      }} />
    </>
  )
}
