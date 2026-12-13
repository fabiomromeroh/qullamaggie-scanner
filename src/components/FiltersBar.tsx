import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { CatalystMeta, EarningsStatus, IdeaFilters, IndustryGroup } from '../types'
import { ALL_EARNINGS_STATUSES, DEFAULT_EARNINGS_STATUSES, DEFAULT_FILTERS, MAX_EXTENSION_ADR50_PRESETS, MIN_ADR_PCT_PRESETS, NEAR_HIGHS_PRESETS, type MinGradeFilter } from '../types'
import {
  ABOVE_200_DMA_LABEL,
  ABOVE_200_DMA_TOOLTIP,
  countActiveFilters,
  resetFilters,
  SEARCH_POOL_NOTE,
  searchQuery,
} from '../lib/ideaFilters'
import { formatCatalystCoverage } from '../lib/scanStatsText'
import type { MetricId } from '../lib/metricDefinitions'
import { useEffectiveThemeFilters } from '../lib/themeCatalog'
import { countActiveThemeFilters } from '../lib/themeFilters'
import { filtersStartExpanded } from '../lib/filtersExpanded'
import { isPhoneViewport } from '../lib/viewport'
import { InfoTip } from './InfoTip'
import { LiquidityFilterBar } from './LiquidityFilterBar'
import { ThemeFilterSelects } from './ThemeFilterSelects'

const FILTERS_EXPAND_KEY = 'qm-filters-expanded'

const CHIP = 'flex min-h-8 items-center gap-1.5 rounded border px-2.5 py-1.5 text-[10px]'
/** Chip with its (i) tucked inside the border (same look as the Liquidity chips). */
const CHIP_BOX = 'qm-fchip flex items-center rounded border'
const CHIP_BOX_LABEL =
  'qm-fchip-main flex min-h-8 min-w-0 flex-1 items-center gap-1.5 self-stretch py-1.5 pl-2.5 pr-1 text-[10px]'

type ChipTone = 'green' | 'blue' | 'amber' | 'purple' | 'red' | 'gold' | 'goldBright' | 'goldLite'

function chipToneClass(on: boolean, tone: ChipTone = 'green'): string {
  if (!on) return 'border-terminal-border bg-terminal-bg text-terminal-dim'
  if (tone === 'blue') return 'border-terminal-blue/40 bg-terminal-blue/20 text-terminal-blue'
  if (tone === 'amber') return 'border-terminal-amber/40 bg-terminal-amber/20 text-terminal-amber'
  if (tone === 'purple') return 'border-terminal-purple/40 bg-terminal-purple/20 text-terminal-purple'
  if (tone === 'red') return 'border-terminal-red/40 bg-terminal-red-dim text-terminal-red'
  if (tone === 'gold') return 'border-terminal-a-plus/40 bg-terminal-a-plus/15 text-terminal-a-plus'
  if (tone === 'goldBright') return 'border-terminal-a-plus-plus/70 bg-terminal-a-plus-plus/25 text-terminal-a-plus-plus'
  if (tone === 'goldLite') return 'border-terminal-a-plus/30 bg-terminal-a-plus/10 text-terminal-a-plus/80'
  return 'border-terminal-green/40 bg-terminal-green/15 text-terminal-green'
}

function chipClass(on: boolean, tone: ChipTone = 'green'): string {
  return `${CHIP} ${chipToneClass(on, tone)}`
}

function chipBoxClass(on: boolean, tone: ChipTone = 'green'): string {
  return `${CHIP_BOX} ${chipToneClass(on, tone)}`
}

function earningsLabel(status: EarningsStatus): string {
  if (status === 'clear') return 'Clear'
  if (status === 'alert') return 'Alert'
  return 'Avoid'
}

function FilterGroup({
  label,
  tip,
  children,
  kind = 'field',
}: {
  label: string
  tip?: MetricId
  children: ReactNode
  /**
   * Mobile layout hint: `field` = one grid cell (Search, Group), `pair` = full-width row whose
   * two controls sit side by side (Theme + Sub-theme), `grid` = full-width row with a 2-column
   * grid of controls (Numeric, SMA), `chips` = full-width row of compact chips.
   */
  kind?: 'field' | 'pair' | 'grid' | 'chips'
}) {
  return (
    <div className="qm-fg flex flex-col gap-0.5" data-filter-group={label} data-fg-kind={kind}>
      <span className="qm-fg-label inline-flex items-center gap-1 text-[10px] uppercase tracking-wide text-terminal-dim">
        {label}
        {tip ? <InfoTip id={tip} /> : null}
      </span>
      <div className="qm-fg-body flex flex-wrap items-center gap-1">{children}</div>
    </div>
  )
}

function CheckChip({
  id,
  label,
  checked,
  onChange,
  tone = 'green',
}: {
  id: MetricId
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  tone?: 'green' | 'gold' | 'goldBright' | 'goldLite'
}) {
  return (
    <span className={chipBoxClass(checked, tone)}>
      <label className={CHIP_BOX_LABEL}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="qm-filter-check accent-terminal-green"
        />
        <span className="whitespace-nowrap">{label}</span>
      </label>
      <InfoTip id={id} />
    </span>
  )
}

interface Props {
  filters: IdeaFilters
  onChange: (next: IdeaFilters) => void
  /** Restores the scan defaults and the group-view baseline. */
  onReset?: () => void
  /** Clears the selected group and its stock payload. */
  onClearGroup?: () => void
  /**
   * Values treated as "not active" in the counter.
   * Normal scan uses DEFAULT_FILTERS. Group view uses GROUP_VIEW_DEFAULT_FILTERS.
   */
  baseline?: IdeaFilters
  groups: IndustryGroup[]
  /** Compact top-band layout (no tall help blurb). */
  dense?: boolean
  /** Lookup coverage for the active view. */
  catalystMeta?: CatalystMeta | null
  /** Ideas that pass every other filter but are still pending or unchecked. */
  uncheckedCount?: number
  /** Server ticker lookup while the search box looks like a symbol. */
  lookupStatus?: { symbol: string; state: 'loading' | 'not-found' } | null
}

function readExpandedPreference(): boolean {
  let stored: string | null = null
  try {
    stored = sessionStorage.getItem(FILTERS_EXPAND_KEY)
  } catch {
    stored = null
  }
  // No saved choice: phones start collapsed. md+ shows the body either way.
  return filtersStartExpanded(stored, isPhoneViewport())
}

export function FiltersBar({
  filters,
  onChange,
  onReset,
  onClearGroup,
  baseline = DEFAULT_FILTERS,
  groups,
  dense = false,
  catalystMeta = null,
  uncheckedCount = 0,
  lookupStatus = null,
}: Props) {
  const [expanded, setExpanded] = useState(readExpandedPreference)
  const themeFilters = useEffectiveThemeFilters()
  const activeCount = useMemo(
    () => countActiveFilters(filters, baseline) + countActiveThemeFilters(themeFilters),
    [filters, baseline, themeFilters],
  )

  useEffect(() => {
    try {
      sessionStorage.setItem(FILTERS_EXPAND_KEY, expanded ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [expanded])

  const toggleEarnings = (s: EarningsStatus) => {
    const has = filters.earningsStatuses.includes(s)
    const earningsStatuses = has
      ? filters.earningsStatuses.filter((x) => x !== s)
      : [...filters.earningsStatuses, s]
    onChange({
      ...filters,
      earningsStatuses: earningsStatuses.length
        ? earningsStatuses
        : [...DEFAULT_EARNINGS_STATUSES],
    })
  }

  const reset = () => {
    if (onReset) {
      onReset()
      return
    }
    onChange(resetFilters(filters, baseline))
  }

  const clearGroup = () => {
    if (onClearGroup) {
      onClearGroup()
      return
    }
    onChange({ ...filters, groupId: null })
  }

  const filterBody = (
    <div className="qm-filter-body flex max-h-[50vh] flex-wrap items-end gap-2 overflow-y-auto overscroll-contain sm:max-h-none sm:gap-3">
      <FilterGroup label="Search" tip="filterSearch">
        <label className="qm-field flex w-full min-w-[8rem] flex-col gap-0.5 text-[10px] text-terminal-dim">
          <input
            value={filters.search}
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            placeholder="Ticker / name / tag"
            aria-label="Search"
            className="w-full min-w-[8rem] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1.5 text-xs text-terminal-fg outline-none focus:border-terminal-blue sm:w-32"
          />
        </label>
      </FilterGroup>

      <FilterGroup label="Group" tip="filterGroup">
        <label className="qm-field flex w-full flex-col gap-0.5 text-[10px] text-terminal-dim sm:w-auto">
          <select
            value={filters.groupId ?? ''}
            aria-label="Group"
            onChange={(e) => onChange({ ...filters, groupId: e.target.value || null })}
            className="min-h-8 min-w-[120px] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[10px] text-terminal-fg outline-none focus:border-terminal-blue sm:min-w-[140px]"
          >
            <option value="">All groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        {filters.groupId ? (
          <button type="button" className={chipClass(false)} onClick={clearGroup}>
            Clear group
          </button>
        ) : null}
      </FilterGroup>

      <FilterGroup label="Theme" tip="themeFilterGuide" kind="pair">
        <ThemeFilterSelects showGuide={false} />
      </FilterGroup>

      <FilterGroup label="Numeric" kind="grid">
        <label className="qm-num-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
          <span className="inline-flex items-center gap-1">
            Min RVOL
            <InfoTip id="filterMinRvol" />
          </span>
          <input
            type="number"
            min={0}
            step={0.1}
            value={filters.minRvol}
            aria-label="Min RVOL"
            onChange={(e) => onChange({ ...filters, minRvol: Number(e.target.value) || 0 })}
            className="w-16 rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 font-mono text-xs text-terminal-fg outline-none focus:border-terminal-blue sm:w-20"
          />
        </label>
        <label className="qm-num-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
          <span className="inline-flex items-center gap-1">
            Min DolVol
            <InfoTip id="filterMinDollarVol" />
          </span>
          <span className="qm-dolvol flex items-center gap-1">
            <span>$</span>
            <input
              type="number"
              min={0}
              step={1}
              value={Number.isFinite(filters.minAvgDollarVol) ? Math.round(filters.minAvgDollarVol / 1_000_000) : 0}
              aria-label="Min DolVol"
              onChange={(e) => {
                const raw = e.target.value.trim()
                const millions = raw === '' ? 0 : Number(raw)
                const next =
                  Number.isFinite(millions) && millions > 0 ? Math.round(millions * 1_000_000) : 0
                onChange({ ...filters, minAvgDollarVol: next })
              }}
              className="w-16 rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 font-mono text-xs text-terminal-fg outline-none focus:border-terminal-blue sm:w-20"
            />
            <span>M</span>
          </span>
        </label>
        <label className="qm-num-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
          <span className="inline-flex items-center gap-1">
            Near highs ≤
            <InfoTip id="filterMaxPctFromHigh" />
          </span>
          <select
            value={filters.maxPctFromHigh ?? ''}
            aria-label="Near highs ≤"
            onChange={(e) =>
              onChange({
                ...filters,
                maxPctFromHigh: e.target.value === '' ? null : Number(e.target.value),
              })
            }
            className="min-h-8 min-w-[88px] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[10px] text-terminal-fg outline-none focus:border-terminal-blue"
          >
            <option value="">Any</option>
            {NEAR_HIGHS_PRESETS.map((t) => (
              <option key={t} value={t}>
                {t}%
              </option>
            ))}
          </select>
        </label>
        <label className="qm-num-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
          <span className="inline-flex items-center gap-1">
            Max ADR extension from 50 SMA
            <InfoTip id="filterMaxExtensionAdr50" />
          </span>
          <select
            value={filters.maxExtensionAdr50 ?? ''}
            aria-label="Max ADR extension from 50 SMA"
            onChange={(e) =>
              onChange({
                ...filters,
                maxExtensionAdr50: e.target.value === '' ? null : Number(e.target.value),
              })
            }
            className="min-h-8 min-w-[120px] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[10px] text-terminal-fg outline-none focus:border-terminal-blue"
          >
            <option value="">Any</option>
            {MAX_EXTENSION_ADR50_PRESETS.map((t) => (
              <option key={t} value={t}>
                {t === 5 ? `< ${t} ADR` : `< ${t}`}
              </option>
            ))}
          </select>
        </label>
        <label className="qm-num-field flex flex-col gap-0.5 text-[10px] text-terminal-dim">
          <span className="inline-flex items-center gap-1">
            ADR%
            <InfoTip id="filterMinAdrPct" />
          </span>
          <select
            value={filters.minAdrPct ?? ''}
            aria-label="Min ADR%"
            onChange={(e) =>
              onChange({
                ...filters,
                minAdrPct: e.target.value === '' ? null : Number(e.target.value),
              })
            }
            className="min-h-8 min-w-[72px] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[10px] text-terminal-fg outline-none focus:border-terminal-blue"
          >
            <option value="">Any</option>
            {MIN_ADR_PCT_PRESETS.map((t) => (
              <option key={t} value={t}>
                {`> ${t}`}
              </option>
            ))}
          </select>
        </label>
      </FilterGroup>

      <FilterGroup label="SMA" kind="grid">
        <CheckChip id="aboveSma10" label="> 10 SMA" checked={Boolean(filters.requireSma10)} onChange={(checked) => onChange({ ...filters, requireSma10: checked })} />
        <CheckChip id="aboveSma20" label="> 20 SMA" checked={Boolean(filters.requireSma20)} onChange={(checked) => onChange({ ...filters, requireSma20: checked })} />
        <CheckChip id="aboveSma50" label="> 50 SMA" checked={Boolean(filters.requireSma50)} onChange={(checked) => onChange({ ...filters, requireSma50: checked })} />
        <CheckChip
          id="aboveSma200"
          label={ABOVE_200_DMA_LABEL}
          checked={filters.requireAbove200 !== false}
          onChange={(checked) => onChange({ ...filters, requireAbove200: checked })}
        />
      </FilterGroup>

      <FilterGroup label="Tight consolidation" kind="chips">
        <CheckChip id="tightConsolidation" label="Tight consolidation" checked={Boolean(filters.requireTight)} onChange={(checked) => onChange({ ...filters, requireTight: checked })} />
      </FilterGroup>

      <FilterGroup label="Earnings" kind="chips">
        {ALL_EARNINGS_STATUSES.map((s) => {
          const on = filters.earningsStatuses.includes(s)
          const tone = s === 'avoid' ? 'red' : s === 'alert' ? 'amber' : 'green'
          return (
            <span key={s} className={chipBoxClass(on, tone)}>
              <button
                type="button"
                onClick={() => toggleEarnings(s)}
                className="qm-fchip-main flex min-h-8 items-center self-stretch py-1.5 pl-2.5 pr-1"
              >
                {earningsLabel(s)}
              </button>
              <InfoTip
                id={s === 'avoid' ? 'earningsAvoid' : s === 'alert' ? 'earningsAlert' : 'earningsClear'}
              />
            </span>
          )
        })}
      </FilterGroup>

      <FilterGroup label="Grade" tip="filterMinGrade">
        <label className="qm-field flex w-full flex-col gap-0.5 text-[10px] text-terminal-dim sm:w-auto">
          <select
            value={filters.minGrade ?? 'any'}
            aria-label="Grade"
            onChange={(e) =>
              onChange({
                ...filters,
                minGrade: (e.target.value === 'A' || e.target.value === 'A+' || e.target.value === 'A++'
                  ? e.target.value
                  : 'any') as MinGradeFilter,
              })
            }
            className="min-h-8 min-w-[7.5rem] rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[10px] text-terminal-fg outline-none focus:border-terminal-blue"
          >
            <option value="any">Any</option>
            <option value="A">A or better</option>
            <option value="A+">A+ or better</option>
            <option value="A++">A++</option>
          </select>
        </label>
      </FilterGroup>

      <FilterGroup label="Other" kind="chips">
        <span className={chipBoxClass(filters.hasCatalyst, 'green')}>
          <label className={CHIP_BOX_LABEL}>
            <input
              type="checkbox"
              checked={filters.hasCatalyst}
              onChange={(e) => onChange({ ...filters, hasCatalyst: e.target.checked })}
              className="qm-filter-check accent-terminal-green"
            />
            <span className="whitespace-nowrap">Has catalyst</span>
          </label>
          <InfoTip id="hasCatalyst" />
        </span>
      </FilterGroup>

      {searchQuery(filters) ? (
        <InfoTip id="searchOverride" extra={SEARCH_POOL_NOTE} label="Search pool" />
      ) : null}
      {lookupStatus?.state === 'loading' ? (
        <p className="w-full text-[10px] text-terminal-dim">Looking up {lookupStatus.symbol}…</p>
      ) : lookupStatus?.state === 'not-found' ? (
        <p className="w-full text-[10px] text-terminal-dim">{lookupStatus.symbol} not found</p>
      ) : null}

      {catalystMeta || (filters.hasCatalyst && uncheckedCount > 0) ? (
        <span
          className="inline-flex items-center gap-1 font-mono text-[10px] text-terminal-dim"
          data-catalyst-coverage
        >
          {catalystMeta ? `${catalystMeta.checked}/${catalystMeta.candidates}` : uncheckedCount}
          <InfoTip
            id="catalystCoverage"
            extra={formatCatalystCoverage(catalystMeta, uncheckedCount, filters.hasCatalyst)}
          />
        </span>
      ) : null}
    </div>
  )

  return (
    <section
      className={`rounded-lg border border-terminal-border bg-terminal-panel ${
        dense ? 'px-2.5 py-1' : 'px-3 py-2.5'
      }`}
    >
      <div className="flex items-center justify-between gap-2 md:hidden">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="qm-filters-toggle flex min-h-9 flex-1 items-center justify-between gap-2 rounded-md px-1 text-left"
          aria-expanded={expanded}
        >
          <span className="text-xs font-semibold uppercase tracking-wider text-terminal-muted">
            Filters
          </span>
          {expanded ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-terminal-dim" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-terminal-dim" />
          )}
        </button>
        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-terminal-dim">
          {activeCount}
          <InfoTip id="filterActiveCount" />
        </span>
        {expanded ? (
          <span className="inline-flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              className="px-2 text-[10px] text-terminal-dim hover:text-terminal-blue"
              onClick={reset}
            >
              Reset
            </button>
            <InfoTip id="filterReset" />
          </span>
        ) : null}
      </div>

      <div className={`hidden items-center justify-between md:flex ${dense ? 'mb-1' : 'mb-2'}`}>
        <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-terminal-muted">
          Filters
          <InfoTip id="filterBarGuide" extra={ABOVE_200_DMA_TOOLTIP} />
          <span className="inline-flex items-center gap-1 font-mono text-[10px] font-normal normal-case tracking-normal text-terminal-dim">
            {activeCount}
            <InfoTip id="filterActiveCount" />
          </span>
        </h2>
        <span className="inline-flex items-center gap-0.5">
          <button
            type="button"
            className="text-[10px] text-terminal-dim hover:text-terminal-blue"
            onClick={reset}
          >
            Reset
          </button>
          <InfoTip id="filterReset" />
        </span>
      </div>

      <LiquidityFilterBar className={dense ? 'mb-1' : 'mb-2'} />

      <div className={`${expanded ? 'mt-1.5 block' : 'hidden'} md:mt-0 md:block`}>
        {filterBody}
      </div>
    </section>
  )
}
