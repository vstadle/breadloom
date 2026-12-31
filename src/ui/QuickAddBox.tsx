import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { customItems, displayValue, findDef, searchCatalog, type SearchHit } from '../catalog/index.ts'
import { MAX_TEXT } from '../core/text.ts'
import { insert, insertLabel, withLibraryPart } from '../editor/actions.ts'
import { Thumb } from '../editor/Thumb.tsx'
import type { LibraryItem } from '../library/library.ts'
import { useLibrary } from '../library/useLibrary.ts'
import { PartThumb } from '../wiring/PartThumb.tsx'
import { useGlide } from '../motion/lists.ts'
import { toScreen, useEditor, type QuickAdd } from '../store/editor.ts'
import { Pill } from './Moving.tsx'

const WAYS = { enter: { opacity: 0, translate: '0 6px' }, leave: { opacity: 0 } } as const

type Entry = { type: 'part'; hit: SearchHit } | { type: 'label'; name: string } | { type: 'library'; item: LibraryItem }

const LIBRARY_SHOWN = 30

const WIDTH = 300
const HEIGHT = 340

/** Order of the suggestions when a wire is released in the empty space: what usually ends a wire comes first. */
const WIRE_FIRST = ['gnd/', 'supply/3V3', 'supply/5V', 'resistor/10k', 'led/rouge', 'capacitor/100n']

/** `leaving`: it is closed, only its way out is still seen. */
export function QuickAddBox({ box, leaving }: { box: QuickAdd; leaving: boolean }) {
  const view = useEditor((s) => s.view)
  const size = useEditor((s) => s.size)
  const modules = useEditor((s) => s.doc.customModules)
  const sheet = useEditor((s) => s.sheet)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const doc = useMemo(() => ({ customModules: modules }), [modules])

  const library = useLibrary(query)

  const own = useMemo((): Entry[] => {
    const hits = searchCatalog(query, customItems(doc), sheet)
    if (!query.trim() && box.wire) {
      const rank = (h: SearchHit) => (WIRE_FIRST.includes(h.item.id) ? WIRE_FIRST.indexOf(h.item.id) : 99)
      hits.sort((a, b) => rank(a) - rank(b))
    }
    const parts = hits.map((hit): Entry => ({ type: 'part', hit }))
    const name = query.trim()
    if (!box.wire || !name || sheet === 'wiring') return parts
    // "SDA" is a net name, "gnd" is a part: an exact part name wins, otherwise naming the wire is offered next.
    return hits.length ? [parts[0]!, { type: 'label', name }, ...parts.slice(1)] : [{ type: 'label', name }]
  }, [query, doc, box.wire, sheet])
  const entries = useMemo((): Entry[] => [...own, ...library.items.slice(0, LIBRARY_SHOWN).map((item): Entry => ({ type: 'library', item }))], [own, library.items])

  const chosen = useMemo(() => [active, entries], [active, entries])
  useGlide(list, entries, WAYS)

  const choose = (e: Entry | undefined) => {
    if (e?.type === 'part') insert({ kind: e.hit.kind, value: e.hit.value }, box)
    else if (e?.type === 'library') void withLibraryPart(e.item.id, (part) => { if (useEditor.getState().quickAdd === box) insert(part, box) })
    else if (e) insertLabel(e.name, box)
  }
  const move = (to: number) => {
    const next = Math.max(0, Math.min(entries.length - 1, to))
    setActive(next)
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
  }

  const p = toScreen(view, box.at)
  const left = Math.max(8, Math.min(p.x + 14, size.width - WIDTH - 8))
  const top = Math.max(8, Math.min(p.y - 20, size.height - HEIGHT - 8))
  return (
    <div className={`quick-add${leaving ? ' closing' : ''}`} inert={leaving} aria-hidden={leaving || undefined}
      style={{ left, top, width: WIDTH, maxHeight: HEIGHT, '--from': `${p.x - left}px ${p.y - top}px` } as CSSProperties}>
      <input autoFocus type="text" role="combobox" aria-expanded="true" aria-controls="quick-list" aria-activedescendant={`quick-${active}`}
        aria-label={box.wire ? 'Relier ce fil à' : 'Ajouter un composant'}
        placeholder={sheet === 'wiring' ? (box.wire ? 'Relier à…' : 'Ajouter : res 220, led verte, breadboard…') : box.wire ? 'Relier à… ou nommer le fil (SDA)' : 'Ajouter : res 220, led verte, gnd…'}
        value={query} maxLength={box.wire ? undefined /* it may be a name: see setLabel */ : MAX_TEXT} onChange={(e) => { setQuery(e.target.value); setActive(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') move(active + 1)
          else if (e.key === 'ArrowUp') move(active - 1)
          else if (e.key === 'Enter') choose(entries[active])
          else if (e.key === 'Escape') useEditor.setState({ quickAdd: null })
          else return
          e.preventDefault()
          e.stopPropagation()
        }} />
      <ul id="quick-list" role="listbox" aria-label="Résultats" ref={list}>
        {entries.map((e, i) => (
          <li key={e.type === 'part' ? `${e.hit.item.id}:${e.hit.value}` : e.type === 'library' ? e.item.id : 'label'} data-glide={e.type === 'part' ? `${e.hit.item.id}:${e.hit.value}` : e.type === 'library' ? e.item.id : 'label'} id={`quick-${i}`} role="option" aria-selected={i === active}
            onPointerMove={() => setActive(i)} onClick={() => choose(e)}>
            {e.type === 'part' ? (
              <>
                {sheet === 'wiring' ? <PartThumb doc={doc} kind={e.hit.kind} value={e.hit.value} /> : <Thumb doc={doc} kind={e.hit.kind} value={e.hit.value} />}
                <span className="grow">{e.hit.item.label}</span>
                <span className="muted">{e.hit.item.label === e.hit.value || e.hit.item.only === 'wiring' ? '' : displayValue(findDef(doc, e.hit.kind)!, e.hit.value)}</span>
              </>
            ) : e.type === 'library' ? (
              <>
                <img className="thumb real" src={e.item.image} alt="" loading="lazy" />
                <span className="grow">{e.item.name}</span>
                <span className="muted">{e.item.detail}</span>
              </>
            ) : <><span className="tag">{e.name}</span><span className="grow">Nommer ce fil</span></>}
          </li>
        ))}
        {entries.length === 0 && <li className="empty">{library.state === 'loading' ? 'Recherche…' : 'Aucun composant ne correspond.'}</li>}
        <Pill as="li" at="[aria-selected='true']" when={chosen} />
      </ul>
    </div>
  )
}
