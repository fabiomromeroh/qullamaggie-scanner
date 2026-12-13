import { useMemo } from 'react'
import { usePulseCompact } from '../../hooks/usePulseCompact'
import { useThemePerformance } from '../../hooks/useThemePerformance'
import { formatTimeZoned } from '../../lib/dateFormat'
import { fmtPct } from '../../lib/pulseFormat'
import type { ThemePerf, ThemePerfRow } from '../../lib/themePerformance'
import { MemberList } from './MemberList'
import { SortableTable, type Column } from './SortableTable'

const BASE_COLUMNS: Column<ThemePerfRow>[] = [
  {
    key: 'rank',
    label: '#',
    align: 'left',
    value: (row) => row.rank,
    className: 'font-mono text-terminal-dim',
    render: (row) => row.rank,
  },
  {
    key: 'name',
    label: 'Theme',
    text: (row) => row.name,
    compactName: true,
    render: (row) => (
      <span className="qm-pulse-name block max-w-[16rem] truncate text-terminal-fg" title={row.name}>
        {row.name}
      </span>
    ),
  },
  {
    key: 'members',
    label: 'Members',
    compactExtra: true,
    value: (row) => row.members,
    render: (row) => `${row.covered}/${row.members}`,
  },
  {
    key: 'leaders',
    label: 'Leaders',
    value: (row) => row.leaders,
    render: (row) => (row.leaders == null ? '—' : `${row.leaders}/${row.leadersParsed}`),
  },
]

const PERIODS: { key: keyof ThemePerf; label: string; day?: boolean; week?: boolean }[] = [
  { key: 'd1', label: '1D', day: true },
  { key: 'w1', label: '1W', week: true },
  { key: 'm1', label: '1M' },
  { key: 'm3', label: '3M' },
  { key: 'm6', label: '6M' },
]

/** A finite median prints as a percent. An unsettled null is still loading. A settled null is a real gap. */
function periodText(value: number | null, settled: boolean, computing: boolean): string {
  if (typeof value === 'number' && Number.isFinite(value)) return fmtPct(value)
  return computing && !settled ? '…' : '—'
}

/**
 * Finviz themes ranked by median member return. Same payload as Leading Themes
 * (`GET /api/market/themes?period=3m`). While a theme is still settling, a null
 * period cell renders as …. A settled null renders as —.
 */
export function ThemesTable() {
  const { data, error, loading, reload } = useThemePerformance('3m', true)
  const { compact, showExtra, phone } = usePulseCompact()
  const asOf = data?.asOf ? formatTimeZoned(data.asOf) : null
  const computing = Boolean(data?.computing)
  const columns = useMemo<Column<ThemePerfRow>[]>(
    () => [
      ...BASE_COLUMNS,
      ...PERIODS.map(({ key, label, day, week }) => ({
        key,
        label,
        compactPeriod: true,
        phoneDay: day,
        phoneWeek: week,
        value: (row: ThemePerfRow) => row.perf[key],
        pct: true,
        render: (row: ThemePerfRow) => periodText(row.perf[key], row.settled, computing),
      })),
    ],
    [computing],
  )
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex w-0 min-w-full shrink-0 flex-wrap items-center gap-3 px-2 py-1 text-[10px] text-terminal-dim">
        <span className="qm-pulse-note">
          Finviz themes · median member return (Yahoo) · same ranking as Leading Themes
          {asOf ? ` · as of ${asOf}` : ''}
        </span>
        {computing ? <span>computing…</span> : null}
        {data?.error ? <span className="text-terminal-amber">{data.error}</span> : null}
        {error ? <span className="text-terminal-red">{error}</span> : null}
        <span className="qm-pulse-note">Click a theme for its members</span>
        <button
          type="button"
          onClick={() => void reload()}
          disabled={loading}
          className="ml-auto rounded border border-terminal-border px-2 py-0.5 text-terminal-muted hover:text-terminal-fg disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {!data && loading ? (
        <div className="p-6 text-center text-xs text-terminal-muted">Loading themes…</div>
      ) : (
        <SortableTable
          rows={data?.themes ?? []}
          columns={columns}
          rowKey={(row) => row.slug}
          defaultSort={{ key: 'm3', dir: 'desc' }}
          emptyText="No themes."
          compact={compact}
          showExtra={showExtra}
          phone={phone}
          renderExpanded={(row) => (
            <MemberList url={`/api/pulse/theme-members/${encodeURIComponent(row.slug)}`} />
          )}
        />
      )}
    </div>
  )
}
