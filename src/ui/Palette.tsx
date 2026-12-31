import { memo, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CATALOG, customItems, searchCatalog, type SearchHit } from '../catalog/index.ts'
import { MAX_TEXT } from '../core/text.ts'
import type { SchematicDoc } from '../core/types.ts'
import { Thumb } from '../editor/Thumb.tsx'
import { PartThumb } from '../wiring/PartThumb.tsx'
import { placeFromLibrary } from '../editor/actions.ts'
import { showCursor } from '../editor/cursor.ts'
import { useLibrary } from '../library/useLibrary.ts'
import { useGlide, useNextFrame } from '../motion/lists.ts'
import { startPlacing, useEditor, type PartToPlace, type Sheet } from '../store/editor.ts'
import { Icon } from './Icon.tsx'
import { ImportButton, KnownParts, LibraryResults, PAGE } from './LibraryTiles.tsx'

type Modules = Pick<SchematicDoc, 'customModules'>
const NO_MODULES: Modules = { customModules: [] }

/** A result comes from a little further away, and goes back there. */
const WAYS = { enter: { opacity: 0, scale: '0.86' }, leave: { opacity: 0, scale: '0.9' } } as const

function pick({ item, kind, value }: SearchHit): void {
  if (item.only && item.only !== useEditor.getState().sheet) return // a result of the other view, about to go
  startPlacing({ kind, value })
}

/** The drawing is most of the work of a tile, and never changes. */
const Drawing = memo(function Drawing({ doc, sheet, kind, value }: { doc: Modules; sheet: Sheet; kind: string; value: string }) {
  return sheet === 'wiring' ? <PartThumb doc={doc} kind={kind} value={value} /> : <Thumb doc={doc} kind={kind} value={value} />
})

const Tiles = memo(function Tiles({ name, hits, doc, sheet, placing, typed = false }: {
  name: string; hits: readonly SearchHit[]; doc: Modules; sheet: Sheet; placing: PartToPlace | null
  /** The hits come from a search: a value that was typed is shown. */
  typed?: boolean
}) {
  return (
    <section>
      <h2 data-glide={`h:${name}`}>{name}</h2>
      <div className="tiles">
        {hits.map((h) => (
          <button key={`${h.item.id}:${h.value}`} type="button" className="tile" data-glide={`${h.item.id}:${h.value}`} title={h.item.label}
            aria-pressed={placing?.kind === h.kind && placing.value === h.value}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.currentTarget.releasePointerCapture?.(e.pointerId)
              pick(h)
            }}
            onClick={(e) => { if (e.detail === 0) { pick(h); showCursor() } }}> {/* a key or an assistive tool: the pointer has picked it already */}
            <Drawing doc={doc} sheet={sheet} kind={h.kind} value={h.value} />
            <span>{h.item.label}{typed && h.value && h.value !== h.item.value ? ` ${h.value}` : ''}</span>
          </button>
        ))}
      </div>
      {hits.length === 0 && <p className="empty">Rien ne correspond.</p>}
    </section>
  )
})

const plain = (item: SearchHit['item']): SearchHit => ({ item, kind: item.kind, value: item.value })
const shelfOf = (sheet: Sheet) => CATALOG.map((g) => ({ name: g.name, hits: g.items.filter((i) => !i.hidden && (!i.only || i.only === sheet)).map(plain) })).filter((g) => g.hits.length > 0)
const SHELVES: Readonly<Record<Sheet, ReturnType<typeof shelfOf>>> = { schematic: shelfOf('schematic'), wiring: shelfOf('wiring') }

/** Runs something once the page has nothing better to do. */
function whenIdle(work: () => void): () => void {
  if (typeof requestIdleCallback === 'undefined') { // Safari
    const timer = setTimeout(work, 400)
    return () => clearTimeout(timer)
  }
  const id = requestIdleCallback(work, { timeout: 2000 })
  return () => cancelIdleCallback(id)
}

/**
 * Every part of the catalog, as each view draws it. Whole boards are drawn there, too long to build while the view changes:
 * the shelf of the other view is made ahead, laid out once, then kept aside.
 */
function Shelves({ doc, sheet }: { doc: Modules; sheet: Sheet }) {
  const placing = useEditor((s) => (s.mode.type === 'place' ? s.mode.part : null))
  const custom = useMemo(() => customItems(doc).map(plain), [doc])
  const [other, setOther] = useState<'none' | 'laid out' | 'aside'>('none')
  const [first] = useState(sheet)
  const [changed, setChanged] = useState(false)
  if (sheet !== first && !changed) setChanged(true)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (other === 'aside') return
    return whenIdle(() => startTransition(() => setOther(other === 'none' ? 'laid out' : 'aside')))
  }, [other])
  // The tile that had the keyboard is the same one on the other shelf.
  useLayoutEffect(() => {
    const tile = document.activeElement
    if (!(tile instanceof HTMLElement) || !tile.dataset.glide || !tile.closest('.shelf.off')) return
    box.current!.querySelector<HTMLElement>(`.shelf:not(.off) [data-glide="${CSS.escape(tile.dataset.glide)}"]`)?.focus({ preventScroll: true })
  }, [sheet])
  return (
    <div ref={box}>
      {(['schematic', 'wiring'] as const).map((s) => {
        const on = s === sheet
        return (on || changed || other !== 'none') && (
          <div key={s} className={`shelf${on ? changed ? ' in' : '' : other === 'laid out' && !changed ? ' off laid-out' : ' off'}`} aria-hidden={!on || undefined}>
            {SHELVES[s].map((g) => <Tiles key={g.name} name={g.name} hits={g.hits} doc={NO_MODULES} sheet={s} placing={on ? placing : null} />)}
            {custom.length > 0 && <Tiles name="Mes modules" hits={custom} doc={doc} sheet={s} placing={on ? placing : null} />}
          </div>
        )
      })}
    </div>
  )
}

/** What matches the text in the catalog. The drawings of the other view may come a moment after it. */
function Results({ query, doc, sheet, searching }: { query: string; doc: Modules; sheet: Sheet; searching: boolean }) {
  const placing = useEditor((s) => (s.mode.type === 'place' ? s.mode.part : null))
  const drawn = useNextFrame(sheet)
  const hits = useMemo(() => searchCatalog(query, customItems(doc), drawn), [query, doc, drawn])
  return (hits.length > 0 || !searching) && <Tiles name="Résultats" hits={hits} doc={doc} sheet={drawn} placing={placing} typed />
}

export function Palette() {
  const modules = useEditor((s) => s.doc.customModules)
  const sheet = useEditor((s) => s.sheet)
  const [query, setQuery] = useState('')
  const doc = useMemo(() => ({ customModules: modules }), [modules])
  const library = useLibrary(query)
  const searching = query.trim().length >= 2
  const [more, setMore] = useState({ query: '', pages: 1 })
  const pages = more.query === query ? more.pages : 1
  const list = useRef<HTMLDivElement>(null)
  // Not the view: each one has its shelf, and nothing goes from one place to another.
  useGlide(list, useMemo(() => [query, doc, library.items, library.state, pages], [query, doc, library.items, library.state, pages]), WAYS)

  return (
    <aside className="palette" aria-label="Composants">
      <label className="search">
        <Icon name="search" size={16} />
        <input type="search" placeholder="Chercher : res 220, DHT22…" value={query} maxLength={MAX_TEXT} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !query.trim()) return
            const [first] = searchCatalog(query, customItems(doc), sheet)
            if (first) pick(first)
            else if (library.items[0]) void placeFromLibrary(library.items[0].id)
            else return
            showCursor()
          }} />
      </label>
      <div ref={list} className="palette-scroll">
        {query.trim() ? <Results query={query} doc={doc} sheet={sheet} searching={searching} /> : <Shelves doc={doc} sheet={sheet} />}
        {searching ? <LibraryResults search={library} shown={pages * PAGE} onMore={() => setMore({ query, pages: pages + 1 })} /> : <KnownParts />}
        {!query.trim() && <p className="note library-note">Cherche aussi parmi plus de 2&nbsp;300 composants&nbsp;: HC-SR04, relais, gyroscope…</p>}
        <ImportButton />
        <button type="button" className="new-module" data-glide="module" onClick={() => useEditor.setState({ moduleDialog: true })}><Icon name="plus" size={16} /> Nouveau module</button>
      </div>
    </aside>
  )
}
