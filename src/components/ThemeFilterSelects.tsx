import { subthemeOptions, withTheme, setThemeFilters } from '../lib/themeFilters'
import { useEffectiveThemeFilters, useThemeCatalog } from '../lib/themeCatalog'
import { InfoTip } from './InfoTip'

const SELECT_CLASS =
  'min-h-8 min-w-[120px] max-w-[16rem] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[10px] text-terminal-fg outline-none focus:border-terminal-blue disabled:opacity-50 sm:min-w-[140px]'

/**
 * Theme and Sub-theme selects (default Any). Sub-theme options are scoped to the chosen
 * theme. Rendered by the Scanner filter bar. Market Pulse does not show these controls.
 */
export function ThemeFilterSelects({
  className = '',
  showGuide = true,
}: {
  className?: string
  /** The Scanner filter bar puts this (i) beside its THEME label instead. */
  showGuide?: boolean
}) {
  const { catalog, loading, error } = useThemeCatalog()
  const filters = useEffectiveThemeFilters()
  const disabled = !catalog
  const subs = subthemeOptions(catalog, filters.theme)
  const themeName = (slug: string) => catalog?.themes.find((t) => t.slug === slug)?.name ?? slug

  return (
    <div className={`qm-theme-filters flex flex-wrap items-end gap-2 ${className}`} data-theme-filters>
      {showGuide ? <InfoTip id="themeFilterGuide" /> : null}
      <label className="qm-theme-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
        <select
          aria-label="Theme"
          data-theme-select
          value={filters.theme ?? ''}
          disabled={disabled}
          onChange={(e) => setThemeFilters(withTheme(filters, e.target.value || null, catalog))}
          className={SELECT_CLASS}
        >
          <option value="">Any theme</option>
          {(catalog?.themes ?? []).map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.name} ({t.count})
            </option>
          ))}
        </select>
      </label>
      <label className="qm-theme-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
        <select
          aria-label="Sub-theme"
          data-subtheme-select
          value={filters.subtheme ?? ''}
          disabled={disabled}
          onChange={(e) => setThemeFilters({ theme: filters.theme, subtheme: e.target.value || null })}
          className={SELECT_CLASS}
        >
          <option value="">Any sub-theme</option>
          {filters.theme
            ? subs.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.name} ({s.count})
                </option>
              ))
            : (catalog?.themes ?? []).map((t) => {
                const group = subs.filter((s) => s.theme === t.slug)
                if (!group.length) return null
                return (
                  <optgroup key={t.slug} label={themeName(t.slug)}>
                    {group.map((s) => (
                      <option key={s.slug} value={s.slug}>
                        {s.name} ({s.count})
                      </option>
                    ))}
                  </optgroup>
                )
              })}
        </select>
      </label>
      {filters.theme || filters.subtheme ? (
        <button
          type="button"
          onClick={() => setThemeFilters({ theme: null, subtheme: null })}
          className="rounded border border-terminal-border px-1.5 py-1 text-[10px] text-terminal-muted hover:text-terminal-fg"
        >
          Clear
        </button>
      ) : null}
      {loading && !catalog ? (
        <span className="text-[10px] text-terminal-dim">Loading themes…</span>
      ) : null}
      {error ? <span className="text-[10px] text-terminal-red">{error}</span> : null}
    </div>
  )
}
