/**
 * Client copy of the Finviz Theme / Sub-theme catalog (slug, label, parent, count),
 * fetched once from /api/pulse/themes/catalog. A missing snapshot (404) leaves it null
 * and the Theme filters render disabled; nothing is invented.
 */
import { useEffect, useMemo, useState } from 'react'
import {
  sanitizeThemeFilters,
  useThemeFilters,
  type ThemeCatalogData,
  type ThemeFilters,
} from './themeFilters'

export interface ThemeCatalogState {
  catalog: ThemeCatalogData | null
  loading: boolean
  error: string | null
}

let state: ThemeCatalogState = { catalog: null, loading: false, error: null }
let inflight: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(next: ThemeCatalogState): void {
  state = next
  for (const listener of listeners) listener()
}

export function loadThemeCatalog(): Promise<void> {
  if (state.catalog) return Promise.resolve()
  if (inflight) return inflight
  publish({ ...state, loading: true })
  inflight = fetch('/api/pulse/themes/catalog')
    .then(async (res) => {
      const body = (await res.json()) as ThemeCatalogData & { error?: string }
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      publish({ catalog: body, loading: false, error: null })
    })
    .catch((err: unknown) => {
      publish({ catalog: null, loading: false, error: err instanceof Error ? err.message : 'Theme catalog failed' })
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function useThemeCatalog(): ThemeCatalogState {
  const [snapshot, setSnapshot] = useState(state)
  useEffect(() => {
    const on = () => setSnapshot(state)
    listeners.add(on)
    on()
    void loadThemeCatalog()
    return () => {
      listeners.delete(on)
    }
  }, [])
  return snapshot
}

/** Shared filters with slugs the catalog no longer carries dropped. Use this when filtering rows. */
export function useEffectiveThemeFilters(): ThemeFilters {
  const { filters } = useThemeFilters()
  const { catalog, error } = useThemeCatalog()
  return useMemo(() => {
    // No snapshot on the server: rows carry no themes, so a saved choice must not blank the grid.
    if (!catalog && error) return { theme: null, subtheme: null }
    return sanitizeThemeFilters(filters, catalog)
  }, [filters, catalog, error])
}
