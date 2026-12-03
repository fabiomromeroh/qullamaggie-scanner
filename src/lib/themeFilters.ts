/**
 * Shared Theme / Sub-theme filters for the Scanner and every Market Pulse tab.
 * Default Any, persisted in localStorage like the liquidity chips.
 * Matching means "the ticker has this theme (or sub-theme)". A ticker Finviz does not
 * tag has no themes, so it is excluded while a theme filter is on — never guessed.
 */
import { useSyncExternalStore } from 'react'
import { readJsonFrom, writeJsonTo, type KeyValueStore } from './persist'

export const THEME_FILTERS_KEY = 'qm.themeFilters.v1'

export interface ThemeFilters {
  theme: string | null
  subtheme: string | null
}

export const DEFAULT_THEME_FILTERS: ThemeFilters = { theme: null, subtheme: null }

export interface ThemeCatalogData {
  generatedAt: string
  themes: { slug: string; name: string; count: number }[]
  subthemes: { slug: string; name: string; theme: string; count: number }[]
}

export interface ThemeRow {
  themes?: readonly string[] | null
  subthemes?: readonly string[] | null
}

function slugOrNull(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9]+$/.test(value) ? value : null
}

export function parseThemeFilters(raw: unknown): ThemeFilters {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_THEME_FILTERS }
  const src = raw as Record<string, unknown>
  return { theme: slugOrNull(src.theme), subtheme: slugOrNull(src.subtheme) }
}

export function themeFiltersActive(filters: ThemeFilters): boolean {
  return Boolean(filters.theme || filters.subtheme)
}

export function countActiveThemeFilters(filters: ThemeFilters): number {
  return (filters.theme ? 1 : 0) + (filters.subtheme ? 1 : 0)
}

/** "Has this theme" (and "has this sub-theme") — both must hold when both are set. */
export function passesThemeFilters(row: ThemeRow, filters: ThemeFilters): boolean {
  if (filters.theme && !(row.themes ?? []).includes(filters.theme)) return false
  if (filters.subtheme && !(row.subthemes ?? []).includes(filters.subtheme)) return false
  return true
}

/** Sub-theme options for the select: scoped to the chosen theme, else every sub-theme. */
export function subthemeOptions(
  catalog: ThemeCatalogData | null | undefined,
  theme: string | null,
): ThemeCatalogData['subthemes'] {
  if (!catalog) return []
  return theme ? catalog.subthemes.filter((s) => s.theme === theme) : catalog.subthemes
}

/**
 * Drop slugs the catalog no longer has (Finviz renamed or removed one) and a sub-theme
 * that does not belong to the chosen theme. Without a catalog the filters pass through.
 */
export function sanitizeThemeFilters(
  filters: ThemeFilters,
  catalog: ThemeCatalogData | null | undefined,
): ThemeFilters {
  if (!catalog) return filters
  const theme = filters.theme && catalog.themes.some((t) => t.slug === filters.theme) ? filters.theme : null
  const sub = filters.subtheme ? catalog.subthemes.find((s) => s.slug === filters.subtheme) : undefined
  const subtheme = sub && (!theme || sub.theme === theme) ? sub.slug : null
  return { theme, subtheme }
}

/** Change the theme. A chosen sub-theme that belongs to another theme is cleared. */
export function withTheme(
  filters: ThemeFilters,
  theme: string | null,
  catalog: ThemeCatalogData | null | undefined,
): ThemeFilters {
  const sub = filters.subtheme ? catalog?.subthemes.find((s) => s.slug === filters.subtheme) : undefined
  const keep = theme == null || (sub != null && sub.theme === theme)
  return { theme, subtheme: keep ? filters.subtheme : null }
}

export function themeLabel(catalog: ThemeCatalogData | null | undefined, slug: string): string {
  return catalog?.themes.find((t) => t.slug === slug)?.name ?? slug
}

export function subthemeLabel(catalog: ThemeCatalogData | null | undefined, slug: string): string {
  return catalog?.subthemes.find((s) => s.slug === slug)?.name ?? slug
}

function browserStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

export function loadThemeFilters(store?: KeyValueStore | null): ThemeFilters {
  const kv = store === undefined ? browserStore() : store
  if (!kv) return { ...DEFAULT_THEME_FILTERS }
  return parseThemeFilters(readJsonFrom(kv, THEME_FILTERS_KEY))
}

export function saveThemeFilters(filters: ThemeFilters, store?: KeyValueStore | null): void {
  const kv = store === undefined ? browserStore() : store
  if (!kv) return
  writeJsonTo(kv, THEME_FILTERS_KEY, { theme: filters.theme, subtheme: filters.subtheme })
}

const listeners = new Set<() => void>()
let cached: ThemeFilters | null = null

function current(): ThemeFilters {
  if (!cached) cached = loadThemeFilters()
  return cached
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setThemeFilters(next: ThemeFilters): void {
  cached = { theme: next.theme, subtheme: next.subtheme }
  saveThemeFilters(cached)
  for (const listener of listeners) listener()
}

export function resetThemeFilters(): void {
  setThemeFilters({ ...DEFAULT_THEME_FILTERS })
}

export function useThemeFilters(): {
  filters: ThemeFilters
  setFilters: (next: ThemeFilters) => void
  reset: () => void
} {
  const filters = useSyncExternalStore(subscribe, current, () => DEFAULT_THEME_FILTERS)
  return { filters, setFilters: setThemeFilters, reset: resetThemeFilters }
}
