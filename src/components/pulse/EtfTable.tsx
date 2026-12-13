import { useMemo } from 'react'
import { useJson } from '../../hooks/useJson'
import { usePulseCompact } from '../../hooks/usePulseCompact'
import { useUserWatchlist } from '../../hooks/useUserWatchlist'
import { formatTimeZoned } from '../../lib/dateFormat'
import { memberCompactCells } from '../../lib/pulseCompact'
import type { EtfListId } from '../../lib/etfLists'
import { fmtPrice } from '../../lib/pulseFormat'
import { normalizeTickerList, tickerNamesMap } from '../../lib/tickerListNav'
import { TickerLink } from '../TickerModal'
import { WatchlistPinButton } from '../WatchlistPinButton'
import { SortableTable, type Column } from './SortableTable'

const LIST_NOTE: Partial<Record<EtfListId, string>> = {
  group: 'Industry / group ETFs',
  themeetfs: 'Thematic ETFs',
}

export interface EtfRow {
  ticker: string
  name: string
  price?: number
  changeFromOpen?: number | null
  perfDay?: number | null
  perfWeek?: number | null
  perfMonth?: number | null
  perf3m?: number | null
  perf6m?: number | null
  perfYtd?: number | null
  perfYear?: number | null
  error?: string
}

interface EtfListResponse {
  list: EtfListId
  asOf: string
  rows: EtfRow[]
}

interface Holdings {
  symbol: string
  holdings: { symbol?: string; name?: string; weightPct: number; themes?: string[]; subthemes?: string[] }[]
}

function HoldingsPanel({ ticker }: { ticker: string }) {
  const { data, error, loading } = useJson<Holdings>(`/api/pulse/holdings/${encodeURIComponent(ticker)}`)
  const { compact, listWidth } = usePulseCompact()
  const cells = memberCompactCells(compact, listWidth)
  const watchlist = useUserWatchlist()
  const holdings = data?.holdings
  const list = useMemo(
    () => normalizeTickerList((holdings ?? []).map((h) => h.symbol).filter((s): s is string => Boolean(s))),
    [holdings],
  )
  const names = useMemo(
    () =>
      tickerNamesMap(
        (holdings ?? [])
          .filter((h): h is typeof h & { symbol: string } => Boolean(h.symbol))
          .map((h) => ({ ticker: h.symbol, name: h.name })),
      ),
    [holdings],
  )
  if (loading && !data) return <span className="text-[11px] text-terminal-muted">Loading top holdings…</span>
  if (error) return <span className="text-[11px] text-terminal-dim">Top holdings are not available right now.</span>
  if (!holdings?.length) return <span className="text-[11px] text-terminal-muted">Yahoo lists no holdings for {ticker}.</span>
  return (
    <div>
      <div className="qm-pulse-note mb-1 text-[10px] uppercase tracking-wide text-terminal-dim">Top holdings (Yahoo)</div>
      <div
        className={
          cells.company
            ? 'flex flex-wrap gap-x-4 gap-y-1 text-[11px]'
            : 'flex flex-col gap-y-0.5 text-[11px]'
        }
      >
        {holdings.map((h, i) => (
          <span key={`${h.symbol ?? h.name}-${i}`} className="inline-flex min-w-0 items-center gap-1">
            {h.symbol ? (
              <WatchlistPinButton
                ticker={h.symbol}
                isPinned={watchlist.isPinned}
                isOnWatchlist={watchlist.isOnWatchlist}
                onTogglePin={watchlist.toggle}
              />
            ) : null}
            {h.symbol ? <TickerLink ticker={h.symbol} name={h.name} list={list} names={names} /> : null}
            {cells.company || cells.price ? (
              <span
                className={`truncate text-terminal-muted ${cells.company ? 'max-w-48' : 'max-w-[5rem]'}`}
              >
                {h.name}
              </span>
            ) : null}
            <span className={`font-mono text-terminal-fg ${cells.company ? '' : 'ml-auto'}`}>
              {h.weightPct.toFixed(2)}%
            </span>
          </span>
        ))}
      </div>
    </div>
  )
}

function EtfTickerCell({ row, rows, phone }: { row: EtfRow; rows: readonly EtfRow[]; phone: boolean }) {
  const watchlist = useUserWatchlist()
  return (
    <span className="inline-flex min-w-0 items-center gap-1" onClick={(event) => event.stopPropagation()}>
      <WatchlistPinButton
        ticker={row.ticker}
        isPinned={watchlist.isPinned}
        isOnWatchlist={watchlist.isOnWatchlist}
        onTogglePin={watchlist.toggle}
      />
      <TickerLink
        ticker={row.ticker}
        name={row.name}
        list={normalizeTickerList(rows.map((item) => item.ticker))}
        names={tickerNamesMap(rows)}
      />
      {phone && row.name ? (
        <span className="max-w-[8rem] truncate text-[10px] font-normal text-terminal-muted" title={row.name}>
          {row.name}
        </span>
      ) : null}
    </span>
  )
}

const ETF_COLUMNS: Column<EtfRow>[] = [
  {
    key: 'ticker',
    label: 'Ticker',
    text: (r) => r.ticker,
    compactName: true,
    render: (r, ctx) => <EtfTickerCell row={r} rows={ctx.rows} phone={ctx.phone} />,
  },
  {
    key: 'name',
    label: 'Company',
    text: (r) => r.name,
    render: (r) => (
      <span className="block max-w-[16rem] truncate text-terminal-muted" title={r.error ? `${r.name} — ${r.error}` : r.name}>
        {r.name}
        {r.error ? <span className="ml-1 text-terminal-red">(no data)</span> : null}
      </span>
    ),
  },
  {
    key: 'price',
    label: 'Price',
    compactExtra: true,
    value: (r) => r.price,
    render: (r) => fmtPrice(r.price),
  },
  { key: 'changeFromOpen', label: 'Change from Open', compactPeriod: true, value: (r) => r.changeFromOpen, pct: true },
  { key: 'perfDay', label: 'Perf Day', compactPeriod: true, phoneDay: true, value: (r) => r.perfDay, pct: true },
  { key: 'perfWeek', label: 'Perf Week', compactPeriod: true, phoneWeek: true, value: (r) => r.perfWeek, pct: true },
  { key: 'perfMonth', label: 'Perf Month', compactPeriod: true, value: (r) => r.perfMonth, pct: true },
  { key: 'perf3m', label: 'Perf 3M', compactPeriod: true, value: (r) => r.perf3m, pct: true },
  { key: 'perf6m', label: 'Perf 6M', compactPeriod: true, value: (r) => r.perf6m, pct: true },
  { key: 'perfYtd', label: 'Perf YTD', compactPeriod: true, value: (r) => r.perfYtd, pct: true },
  { key: 'perfYear', label: 'Perf Year', compactPeriod: true, value: (r) => r.perfYear, pct: true },
]

export function EtfTable({ list }: { list: EtfListId }) {
  const { data, error, loading, reload } = useJson<EtfListResponse>(`/api/pulse/etfs?list=${list}`, 5 * 60_000)
  const { compact, showExtra, phone } = usePulseCompact()
  const asOf = data?.asOf ? formatTimeZoned(data.asOf) : null
  // Holdings come from Yahoo quoteSummary (crumb). Hide row expansion when the server reports it blocked.
  const caps = useJson<{ holdings: boolean }>('/api/pulse/capabilities')
  const holdingsOn = caps.data?.holdings !== false
  const rows = data?.rows ?? []
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex w-0 min-w-full shrink-0 flex-wrap items-center gap-3 px-2 py-1 text-[10px] text-terminal-dim">
        {LIST_NOTE[list] ? <span className="qm-pulse-note">{LIST_NOTE[list]}</span> : null}
        <span className="qm-pulse-note">
          Yahoo daily bars · windows in sessions (W 5, M 21, 3M 63, 6M 126, Y 252) · YTD from last close of prior year
        </span>
        {asOf ? <span>as of {asOf}</span> : null}
        {error ? <span className="text-terminal-red">{error}</span> : null}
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
        <div className="p-6 text-center text-xs text-terminal-muted">Loading ETF performance…</div>
      ) : (
        <SortableTable
          rows={rows}
          columns={ETF_COLUMNS}
          rowKey={(r) => r.ticker}
          defaultSort={{ key: 'perfDay', dir: 'desc' }}
          compact={compact}
          showExtra={showExtra}
          phone={phone}
          renderExpanded={holdingsOn ? (r) => <HoldingsPanel ticker={r.ticker} /> : undefined}
        />
      )}
    </div>
  )
}
