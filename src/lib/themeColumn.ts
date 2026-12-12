/**
 * Scan-results Theme cell. Labels come from the same catalog as the Theme
 * filters and the detail-panel chips (`themeLabel` / `subthemeLabel`).
 *
 * Primary theme: the first slug in `themes`. The Finviz snapshot stores a
 * ticker's themes in sorted slug order (`invertThemeMembers`), so that first
 * slug is stable and is not a rank. It is not `universeTheme` (that name
 * already sits on the Group cell). Every theme and sub-theme is listed in
 * the title. A sub-theme is appended as "Theme · Sub-theme" only when the
 * catalog says it belongs to the primary theme and the combined label is at
 * most {@link THEME_CELL_COMPACT_MAX} characters. Untagged tickers stay blank.
 * Nothing is guessed.
 */
import { subthemeLabel, themeLabel, type ThemeCatalogData } from './themeFilters'

/** "Theme · Sub-theme" longer than this keeps the theme label only. */
export const THEME_CELL_COMPACT_MAX = 40

/** Same blank glyph the other scan-results cells use. */
export const THEME_CELL_EMPTY = '—'

export interface ThemeColumnInput {
  themes?: readonly string[] | null
  subthemes?: readonly string[] | null
}

export interface ThemeColumnText {
  /** Visible cell. {@link THEME_CELL_EMPTY} when there is no theme slug. */
  text: string
  /** Native tooltip. Empty when there is nothing to list. */
  title: string
}

function cleanSlugs(value: readonly string[] | null | undefined): string[] {
  if (!value) return []
  const out: string[] = []
  for (const slug of value) {
    if (typeof slug !== 'string') continue
    const trimmed = slug.trim()
    if (!trimmed) continue
    out.push(trimmed)
  }
  return out
}

export function themeColumnText(
  row: ThemeColumnInput,
  catalog?: ThemeCatalogData | null,
): ThemeColumnText {
  const themes = cleanSlugs(row.themes)
  const subthemes = cleanSlugs(row.subthemes)
  const themeLabels = themes.map((slug) => themeLabel(catalog, slug))
  const subLabels = subthemes.map((slug) => subthemeLabel(catalog, slug))
  const lines: string[] = []
  if (themeLabels.length) lines.push(themeLabels.join(', '))
  if (subLabels.length) lines.push(`Sub-themes: ${subLabels.join(', ')}`)
  const title = lines.join('\n')
  const primary = themes[0]
  if (!primary) return { text: THEME_CELL_EMPTY, title }
  const primaryLabel = themeLabels[0] ?? primary
  const child = subthemes.find((slug) =>
    catalog?.subthemes.some((entry) => entry.slug === slug && entry.theme === primary),
  )
  if (!child) return { text: primaryLabel, title }
  const combined = `${primaryLabel} · ${subthemeLabel(catalog, child)}`
  if (combined.length > THEME_CELL_COMPACT_MAX) return { text: primaryLabel, title }
  return { text: combined, title }
}
