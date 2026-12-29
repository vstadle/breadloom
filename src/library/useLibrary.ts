import { useEffect, useMemo, useState } from 'react'
import { loadIndex, searchLibrary, type LibraryItem } from './library.ts'

export interface LibrarySearch {
  readonly items: readonly LibraryItem[]
  readonly state: 'loading' | 'ready' | 'failed'
}

/** Parts of the library that match a search. */
export function useLibrary(query: string): LibrarySearch {
  const active = query.trim().length >= 2
  const [all, setAll] = useState<readonly LibraryItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!active || all) return
    let gone = false
    loadIndex().then((items) => { if (!gone) { setAll(items); setFailed(false) } }, () => { if (!gone) setFailed(true) })
    return () => { gone = true }
  }, [active, all, query])
  const items = useMemo(() => (active && all ? searchLibrary(all, query) : []), [active, all, query])
  return { items, state: all ? 'ready' : failed ? 'failed' : 'loading' }
}
