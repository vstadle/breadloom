import { useMemo, useState } from 'react'
import { CATALOG, customItems, searchCatalog, type SearchHit } from '../catalog/index.ts'
import { Thumb } from '../editor/Thumb.tsx'
import { PartThumb } from '../wiring/PartThumb.tsx'
import { placeFromLibrary } from '../editor/actions.ts'
import { showCursor } from '../editor/cursor.ts'
import { useLibrary } from '../library/useLibrary.ts'
import { startPlacing, useEditor } from '../store/editor.ts'
import { Icon } from './Icon.tsx'
import { LayerPanel } from './LayerPanel.tsx'
import { ImportButton, KnownParts, LibraryResults } from './LibraryTiles.tsx'

export function Palette() {
  const modules = useEditor((s) => s.doc.customModules)
  const placing = useEditor((s) => (s.mode.type === 'place' ? s.mode.part : null))
  const sheet = useEditor((s) => s.sheet)
  const [query, setQuery] = useState('')
  const doc = useMemo(() => ({ customModules: modules }), [modules])
  const groups = useMemo((): { name: string; hits: SearchHit[] }[] => {
    const custom = customItems(doc)
    if (query.trim()) return [{ name: 'Résultats', hits: searchCatalog(query, custom, sheet) }]
    const all = CATALOG.map((g) => ({ name: g.name, hits: g.items.filter((i) => !i.hidden && (!i.only || i.only === sheet)).map((i) => ({ item: i, kind: i.kind, value: i.value })) })).filter((g) => g.hits.length > 0)
    if (custom.length) all.push({ name: 'Mes modules', hits: custom.map((i) => ({ item: i, kind: i.kind, value: i.value })) })
    return all
  }, [query, doc, sheet])
  const library = useLibrary(query)
  const searching = query.trim().length >= 2
  const pick = (h: SearchHit) => startPlacing({ kind: h.kind, value: h.value })

  return (
    <aside className="palette" aria-label="Composants">
      <label className="search">
        <Icon name="search" size={16} />
        <input type="search" placeholder="Chercher : res 220, DHT22…" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            const first = groups[0]?.hits[0]
            if (e.key !== 'Enter' || !query.trim()) return
            if (first) pick(first)
            else if (library.items[0]) void placeFromLibrary(library.items[0].id)
            else return
            showCursor()
          }} />
      </label>
      <div className="palette-scroll">
        {groups.filter((g) => g.hits.length > 0 || !searching).map((g) => (
          <section key={g.name}>
            <h2>{g.name}</h2>
            <div className="tiles">
              {g.hits.map((h) => (
                <button key={`${h.item.id}:${h.value}`} type="button" className="tile" title={h.item.label}
                  aria-pressed={placing?.kind === h.kind && placing.value === h.value}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return
                    e.currentTarget.releasePointerCapture?.(e.pointerId)
                    pick(h)
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(h); showCursor() } }}>
                  {sheet === 'wiring' ? <PartThumb doc={doc} kind={h.kind} value={h.value} /> : <Thumb doc={doc} kind={h.kind} value={h.value} />}
                  <span>{h.item.label}{query && h.value && h.value !== h.item.value ? ` ${h.value}` : ''}</span>
                </button>
              ))}
            </div>
            {g.hits.length === 0 && <p className="empty">Rien ne correspond.</p>}
          </section>
        ))}
        {searching ? <LibraryResults query={query} search={library} /> : <KnownParts />}
        {!query.trim() && <p className="note library-note">Cherche aussi parmi plus de 2 300 composants : ESP32, HC-SR04, relais, écran OLED…</p>}
        <ImportButton />
        <button type="button" className="new-module" onClick={() => useEditor.setState({ moduleDialog: true })}><Icon name="plus" size={16} /> Nouveau module</button>
      </div>
      <LayerPanel />
    </aside>
  )
}
