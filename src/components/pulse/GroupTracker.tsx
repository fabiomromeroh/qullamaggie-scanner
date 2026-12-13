import { useJson } from '../../hooks/useJson'
import { usePulseCompact } from '../../hooks/usePulseCompact'
import { formatTimeZoned } from '../../lib/dateFormat'
import type { GroupsResponse, IndustryGroup } from '../../types'
import { MemberList } from './MemberList'
import { SortableTable, type Column } from './SortableTable'

const COLUMNS: Column<IndustryGroup>[] = [
  {
    key: 'name',
    label: 'Group',
    text: (g) => g.name,
    compactName: true,
    render: (g) => (
      <span className="qm-pulse-name block max-w-[14rem] truncate text-terminal-fg" title={g.name}>
        {g.name}
      </span>
    ),
  },
  { key: 'day', label: 'Today', compactPeriod: true, phoneDay: true, value: (g) => g.dayPct, pct: true },
  { key: 'week', label: '1W', compactPeriod: true, compactExtra: true, phoneWeek: true, value: (g) => g.weekPct, pct: true },
  { key: 'month', label: '1M', compactPeriod: true, value: (g) => g.perf1m ?? g.monthPct, pct: true },
  { key: 'q', label: '3M', compactPeriod: true, value: (g) => g.perf3m, pct: true },
  { key: 'h', label: '6M', compactPeriod: true, value: (g) => g.perf6m, pct: true },
  { key: 'ytd', label: 'YTD', compactPeriod: true, value: (g) => g.perfYtd, pct: true },
]

/** Finviz industry groups: same /api/groups feed and cache as the scanner's Leading groups panel. */
export function GroupTracker() {
  const { data, error, loading, reload } = useJson<GroupsResponse>('/api/groups', 5 * 60_000)
  const { compact, showExtra, phone } = usePulseCompact()
  const fetched = data?.fetchedAt ? formatTimeZoned(data.fetchedAt) : null
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex w-0 min-w-full shrink-0 flex-wrap items-center gap-3 px-2 py-1 text-[10px] text-terminal-dim">
        <span className="qm-pulse-note">
          {data?.source === 'finviz'
            ? `Finviz industry groups${data.stale ? ' (stale cache)' : ''}${fetched ? ` · fetched ${fetched}` : ''}`
            : data
              ? 'Finviz unavailable: internal fallback ranking (performance columns may be empty)'
              : ''}
        </span>
        {error ? <span className="text-terminal-red">{error}</span> : null}
        <span className="qm-pulse-note">Click a group for its members</span>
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
        <div className="p-6 text-center text-xs text-terminal-muted">Loading groups…</div>
      ) : (
        <SortableTable
          rows={data?.groups ?? []}
          columns={COLUMNS}
          rowKey={(g) => g.id}
          defaultSort={{ key: 'day', dir: 'desc' }}
          compact={compact}
          showExtra={showExtra}
          phone={phone}
          renderExpanded={(g) => (
            <MemberList url={`/api/pulse/group-members/${encodeURIComponent(g.slug ?? g.id)}`} />
          )}
        />
      )}
    </div>
  )
}
