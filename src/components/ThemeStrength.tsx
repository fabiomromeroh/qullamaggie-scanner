import type { ReactNode } from 'react'
import { useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { GroupPeriod } from '../types'
import { fmtPct, pctClass } from '../utils/format'
import { useResizableColumns } from '../hooks/useResizableColumns'
import {
  compareGroupsByPeriod,
  GROUP_PERIOD_IDS,
  GROUP_PERIODS,
} from '../lib/groupPeriod'
import { metricTipAttrs } from '../lib/metricDefinitions'
import { GROUP_COLUMNS_SUM, GROUP_DEFAULT_COLS } from '../lib/panelLayout'
import { THEMES_COL_WIDTHS_KEY } from '../lib/panelLayout'
import {
  themeAsGroup,
  themePeriodValue,
  type ThemePerfRow,
  type ThemesResponse,
} from '../lib/themePerformance'
import type { ScanSource } from '../lib/scanSource'
import { setThemeFilters, useThemeFilters } from '../lib/themeFilters'
import { InfoTip } from './InfoTip'
import { MetricTip } from './MetricTip'
import { ResizeHandle } from './ResizeHandle'
import { ScanSourceControl } from './ScanSourceControl'

const DEFAULT_COLS: Record<string, number> = { ...GROUP_DEFAULT_COLS }
const NO_THEMES: ThemePerfRow[] = []

type SortKey = 'rank' | 'name' | 'leaders' | '1d' | '1w' | '1m' | '3m' | '6m'
type SortDir = 'asc' | 'desc'
type SortState = { key: SortKey; dir: SortDir }

const SORT_PERIOD: Partial<Record<SortKey, GroupPeriod>> = {
  '1d': '1d',
  '1w': '1w',
  '1m': '1m',
  '3m': '3m',
  '6m': '6m',
}

const COLUMN_PERIOD: Record<'d1' | 'w1' | 'm1' | 'm3' | 'm6', GroupPeriod> = {
  d1: '1d',
  w1: '1w',
  m1: '1m',
  m3: '3m',
  m6: '6m',
}

interface Props {
  payload: ThemesResponse | null
  loading?: boolean
  error?: string | null
  period: GroupPeriod
  onPeriodChange: (period: GroupPeriod) => void
  scanSource: ScanSource
  onScanSourceChange: (source: ScanSource) => void
}

function finite(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

function fmtCell(n: number | null | undefined, digits = 1): string {
  if (!finite(n)) return '—'
  return fmtPct(n, digits)
}

function cellClass(n: number | null | undefined): string {
  if (!finite(n)) return 'text-terminal-muted'
  return pctClass(n)
}

function sortThemes(rows: ThemePerfRow[], sort: SortState): ThemePerfRow[] {
  const period = SORT_PERIOD[sort.key]
  const list = [...rows]
  list.sort((a, b) => {
    if (period) return compareGroupsByPeriod(themeAsGroup(a), themeAsGroup(b), period, sort.dir)
    if (sort.key === 'name') {
      const diff = a.name.localeCompare(b.name)
      return sort.dir === 'asc' ? diff : -diff
    }
    if (sort.key === 'rank') {
      const diff = a.rank - b.rank
      return sort.dir === 'asc' ? diff : -diff
    }
    const av = a.leaders
    const bv = b.leaders
    if (av == null && bv == null) return a.rank - b.rank
    if (av == null) return 1
    if (bv == null) return -1
    if (av !== bv) return sort.dir === 'asc' ? av - bv : bv - av
    return a.rank - b.rank
  })
  return list
}

function leadersText(row: ThemePerfRow, computing: boolean): { text: string; title: string } {
  if (row.leaders == null || row.leadersParsed === 0) {
    return {
      text: computing && !row.settled ? '…' : '—',
      title: row.settled
        ? 'No in-scan leader count. The scan cache is not ready, or no member has this period.'
        : 'Member returns are still loading.',
    }
  }
  return {
    text: `${row.leaders}/${row.leadersParsed}`,
    title: `${row.leaders} of the top ${row.leadersParsed} members with a return are up on this period and in the scan.`,
  }
}

function PeriodControl({
  period,
  onChange,
}: {
  period: GroupPeriod
  onChange: (period: GroupPeriod) => void
}) {
  return (
    <div
      className="flex shrink-0 rounded border border-terminal-border p-px"
      role="group"
      aria-label="Theme performance period"
    >
      {GROUP_PERIOD_IDS.map((id) => {
        const active = id === period
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(id)}
            {...metricTipAttrs('themePerf')}
            className={`min-h-8 cursor-help px-1.5 text-[10px] ${
              active
                ? 'rounded-sm bg-terminal-blue/20 font-semibold text-terminal-fg'
                : 'text-terminal-dim hover:text-terminal-fg'
            }`}
          >
            {GROUP_PERIODS[id].label}
          </button>
        )
      })}
    </div>
  )
}

function Th({
  colKey,
  width,
  onResize,
  className = '',
  metric,
  children,
  align = 'left',
  sortKey,
  sort,
  onSort,
  emphasize = false,
}: {
  colKey: string
  width: number
  onResize: (key: string, dx: number) => void
  className?: string
  metric: 'themeRank' | 'themeName' | 'themeLeaders' | 'themePerf'
  children: ReactNode
  align?: 'left' | 'right'
  sortKey: SortKey
  sort: SortState
  onSort: (key: SortKey) => void
  emphasize?: boolean
}) {
  const moved = useRef(false)
  const startX = useRef(0)
  const active = sort.key === sortKey
  return (
    <th
      className={`qm-th-resizable px-2 py-1.5 font-medium ${align === 'right' ? 'text-right' : ''} ${
        emphasize ? 'bg-terminal-blue/10 font-semibold text-terminal-fg' : ''
      } ${className}`}
      style={{ width, minWidth: width, maxWidth: width }}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        {...metricTipAttrs(metric)}
        className={`inline-flex w-full cursor-help items-center gap-0.5 ${align === 'right' ? 'justify-end' : 'justify-start'}`}
        onPointerDown={(event) => {
          moved.current = false
          startX.current = event.clientX
        }}
        onPointerMove={(event) => {
          if (Math.abs(event.clientX - startX.current) > 4) moved.current = true
        }}
        onClick={() => {
          if (moved.current) return
          onSort(sortKey)
        }}
      >
        {children}
        {active ? (
          sort.dir === 'asc' ? (
            <ChevronUp className="h-3 w-3 shrink-0" aria-hidden />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
          )
        ) : null}
      </button>
      <ResizeHandle
        variant="col"
        label={`Resize ${colKey} column`}
        onDelta={(dx) => onResize(colKey, dx)}
        className="hidden lg:block"
      />
    </th>
  )
}

function perfOf(row: ThemePerfRow, period: GroupPeriod): number | null {
  return themePeriodValue(row.perf, period)
}

export function ThemeStrength({
  payload,
  loading = false,
  error = null,
  period,
  onPeriodChange,
  scanSource,
  onScanSourceChange,
}: Props) {
  const { filters } = useThemeFilters()
  const selected = filters.theme
  const rows = payload?.themes ?? NO_THEMES
  const [sortPeriod, setSortPeriod] = useState(period)
  const [sort, setSort] = useState<SortState>({ key: period, dir: 'desc' })
  const { widthOf, resizeColumn } = useResizableColumns(THEMES_COL_WIDTHS_KEY, DEFAULT_COLS, {
    min: 36,
    max: 320,
  })
  const sorted = useMemo(() => sortThemes(rows, sort), [rows, sort])
  if (sortPeriod !== period) {
    setSortPeriod(period)
    setSort({ key: period, dir: 'desc' })
  }

  const onSort = (key: SortKey) => {
    setSort((prev) => {
      if (prev.key === key) return { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
      if (key === 'name' || key === 'rank') return { key, dir: 'asc' }
      return { key, dir: 'desc' }
    })
  }

  const onSelect = (slug: string) => {
    setThemeFilters({ theme: selected === slug ? null : slug, subtheme: null })
  }

  const onReset = () => setThemeFilters({ theme: null, subtheme: null })
  const computing = Boolean(payload?.computing)
  const periodLabel = GROUP_PERIODS[period].label
  const stripPeriods = [period, ...(['1m', '3m', '6m'] as GroupPeriod[]).filter((id) => id !== period)].slice(0, 3)
  const emph = (key: keyof typeof COLUMN_PERIOD) => COLUMN_PERIOD[key] === period
  const metaLine = error
    ? error
    : payload
      ? `Yahoo median${computing ? ' · computing' : ''}${payload.asOf ? '' : ''}`
      : null

  return (
    <section className="flex h-full min-h-0 flex-col rounded-lg border border-terminal-border bg-terminal-panel">
      <div className="qm-group-phone min-w-0 md:hidden">
        <div className="border-b border-terminal-border px-2 py-1">
          <div className="flex items-center gap-1">
            <ScanSourceControl value={scanSource} onChange={onScanSourceChange} />
            <button
              type="button"
              onClick={onReset}
              {...metricTipAttrs('groupReset')}
              className="ml-auto min-h-8 shrink-0 px-1.5 text-[10px] font-medium text-terminal-fg hover:text-terminal-blue"
            >
              Reset
            </button>
          </div>
          <div className="mt-0.5 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span className="shrink-0 whitespace-nowrap text-[10px] font-semibold uppercase tracking-wider text-terminal-muted">
                Leading themes
              </span>
              {metaLine ? (
                <span className="inline-flex min-w-0 items-center text-[10px] text-terminal-dim">
                  <InfoTip id="themePerf" extra={metaLine} label="Leading themes" />
                  {computing ? <span className="ml-1">computing…</span> : null}
                </span>
              ) : null}
            </div>
            <PeriodControl period={period} onChange={onPeriodChange} />
          </div>
        </div>
        <div className="qm-group-strip min-w-0 max-w-full overflow-x-auto overscroll-x-contain p-1.5">
          {sorted.length === 0 ? (
            <p className="px-1 py-2 text-[10px] text-terminal-dim">
              {loading ? 'Loading leading themes…' : 'No themes'}
            </p>
          ) : (
            <div className="flex w-max gap-1.5">
              {sorted.map((row) => {
                const active = selected === row.slug
                return (
                  <div
                    key={row.slug}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelect(row.slug)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      onSelect(row.slug)
                    }}
                    className={`qm-group-chip shrink-0 whitespace-nowrap rounded-md border px-2 py-1 text-left transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-terminal-blue ${
                      active
                        ? 'border-terminal-blue/50 bg-terminal-blue/10'
                        : 'border-terminal-border bg-terminal-bg hover:bg-terminal-elevated'
                    }`}
                  >
                    <div className="flex items-center gap-1 whitespace-nowrap">
                      <MetricTip id="themeRank" className="font-mono text-[9px] text-terminal-dim">
                        #{row.rank}
                      </MetricTip>
                      <MetricTip id="themeName" className="whitespace-nowrap text-[10px] font-medium leading-tight text-terminal-fg">
                        {row.name}
                      </MetricTip>
                    </div>
                    <div className="mt-0.5 flex flex-nowrap items-center gap-1.5 font-mono text-[9px] leading-tight whitespace-nowrap">
                      <MetricTip id="themeCovered" className="text-terminal-dim">
                        {row.covered}/{row.members}
                      </MetricTip>
                      {stripPeriods.map((id) => {
                        const value = perfOf(row, id)
                        return (
                          <MetricTip key={id} id="themePerf" className={cellClass(value)}>
                            {GROUP_PERIODS[id].label} {fmtCell(value, id === '1d' ? 1 : 0)}
                          </MetricTip>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <div className="hidden shrink-0 items-center justify-between gap-2 border-b border-terminal-border px-3 py-2 md:flex">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-terminal-muted">
              Leading themes
            </h2>
            <ScanSourceControl value={scanSource} onChange={onScanSourceChange} />
          </div>
          {loading && !payload ? (
            <p className="mt-0.5 text-[10px] font-normal normal-case tracking-normal text-terminal-dim">
              Loading…
            </p>
          ) : (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10px] font-normal normal-case tracking-normal text-terminal-dim">
              <MetricTip id="themePerf">Yahoo median</MetricTip>
              {computing ? <span>computing…</span> : null}
              {error ? <span className="text-terminal-amber">{error}</span> : null}
              <InfoTip id="themeCovered" extra={metaLine ?? 'Median of members.'} label="Coverage" />
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <PeriodControl period={period} onChange={onPeriodChange} />
          <button
            type="button"
            onClick={onReset}
            {...metricTipAttrs('groupReset')}
            className="min-h-8 shrink-0 px-2 text-[10px] font-medium text-terminal-fg hover:text-terminal-blue"
          >
            Reset
          </button>
        </div>
      </div>

      <div className="hidden min-h-0 flex-1 overflow-auto md:block">
        <table className="w-full table-fixed text-left text-xs" style={{ minWidth: GROUP_COLUMNS_SUM }}>
          <colgroup>
            <col style={{ width: widthOf('rank') }} />
            <col style={{ width: widthOf('name') }} />
            <col style={{ width: widthOf('leaders') }} />
            <col style={{ width: widthOf('d1') }} />
            <col style={{ width: widthOf('w1') }} />
            <col style={{ width: widthOf('m1') }} />
            <col style={{ width: widthOf('m3') }} />
            <col style={{ width: widthOf('m6') }} />
          </colgroup>
          <thead className="sticky top-0 bg-terminal-elevated text-[10px] uppercase tracking-wide text-terminal-dim">
            <tr>
              <Th colKey="rank" width={widthOf('rank')} onResize={resizeColumn} sortKey="rank" sort={sort} onSort={onSort} metric="themeRank">
                #
              </Th>
              <Th colKey="name" width={widthOf('name')} onResize={resizeColumn} sortKey="name" sort={sort} onSort={onSort} metric="themeName">
                Theme
              </Th>
              <Th colKey="leaders" width={widthOf('leaders')} onResize={resizeColumn} align="right" sortKey="leaders" sort={sort} onSort={onSort} metric="themeLeaders">
                Leaders
              </Th>
              {(['d1', 'w1', 'm1', 'm3', 'm6'] as const).map((key) => (
                <Th
                  key={key}
                  colKey={key}
                  width={widthOf(key)}
                  onResize={resizeColumn}
                  align="right"
                  sortKey={COLUMN_PERIOD[key]}
                  sort={sort}
                  onSort={onSort}
                  emphasize={emph(key)}
                  metric="themePerf"
                >
                  {GROUP_PERIODS[COLUMN_PERIOD[key]].label}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-2 py-4 text-center text-terminal-dim">
                  {loading ? 'Loading leading themes…' : 'No themes'}
                </td>
              </tr>
            ) : (
              sorted.map((row) => {
                const active = selected === row.slug
                const leaders = leadersText(row, computing)
                return (
                  <tr
                    key={row.slug}
                    onClick={() => onSelect(row.slug)}
                    className={`cursor-pointer border-t border-terminal-border/60 transition-colors hover:bg-terminal-elevated ${
                      active ? 'bg-terminal-blue/10' : ''
                    }`}
                  >
                    <td className="overflow-hidden px-2 py-1.5 font-mono text-terminal-dim">
                      <MetricTip id="themeRank">{row.rank}</MetricTip>
                    </td>
                    <td className="overflow-hidden px-2 py-1.5">
                      <MetricTip id="themeName" className="block truncate font-medium text-terminal-fg">
                        {row.name}
                      </MetricTip>
                      <MetricTip id="themeCovered" className="font-mono text-[9px] text-terminal-dim">
                        {row.covered}/{row.members}
                      </MetricTip>
                    </td>
                    <td className="overflow-hidden px-2 py-1.5 text-right font-mono text-terminal-fg">
                      <MetricTip id="themeLeaders" extra={leaders.title}>
                        {leaders.text}
                      </MetricTip>
                    </td>
                    {(['d1', 'w1', 'm1', 'm3', 'm6'] as const).map((key) => {
                      const id = COLUMN_PERIOD[key]
                      const value = perfOf(row, id)
                      return (
                        <td
                          key={key}
                          className={`overflow-hidden px-2 py-1.5 text-right font-mono ${cellClass(value)} ${
                            emph(key) ? 'bg-terminal-blue/10 font-semibold' : ''
                          }`}
                        >
                          <MetricTip id="themePerf">{fmtCell(value, id === '1d' ? 1 : 0)}</MetricTip>
                        </td>
                      )
                    })}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
      <span className="sr-only">{periodLabel}</span>
    </section>
  )
}
