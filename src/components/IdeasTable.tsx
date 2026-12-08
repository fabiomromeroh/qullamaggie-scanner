import { useLayoutEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Pin, PinOff } from 'lucide-react'
import type { EarningsStatus, PremarketMeta, TradingIdea } from '../types'
import { SEARCH_POOL_NOTE, SHOW_ALL_GROUP_LABEL } from '../lib/ideaFilters'
import { groupViewFilterNote } from '../lib/groupView'
import { extensionAdr50Class, formatExtensionAdr50 } from '../lib/extensionAdr'
import { KYLE_SCORE_CONFIG, NEAR_ATH_MAX_PCT } from '../lib/metrics'
import { metricTipAttrs } from '../lib/metricDefinitions'
import {
  formatShareCount,
  gapCell,
  pmVolCell,
  premarketClockMs,
  sortByPremarket,
  type PremarketSortKey,
  type SortDir,
} from '../lib/premarket'
import { tightBadgeTitle } from '../lib/tightConsolidation'
import { fmtDollarVol, fmtPct, fmtPrice, fmtRvol, pctClass } from '../utils/format'
import { useResizableColumns } from '../hooks/useResizableColumns'
import { ResizeHandle } from './ResizeHandle'
import { CopyForTradingView } from './CopyForTradingView'
import { InfoTip } from './InfoTip'
import { MetricTip } from './MetricTip'

const liveChip =
  'rounded bg-terminal-amber/15 px-1 text-[9px] font-semibold uppercase leading-none tracking-wide text-terminal-amber'
const openChip =
  'rounded bg-terminal-blue/15 px-1 text-[9px] font-semibold leading-none tracking-wide text-terminal-blue'
const prevChip =
  'rounded border border-terminal-border-bright bg-terminal-elevated px-1 py-px text-[9px] font-semibold uppercase leading-none tracking-wide text-terminal-muted'

function RvolReadout({ idea, className }: { idea: TradingIdea; className: string }) {
  return (
    <MetricTip id="rvol" className={className}>
      {fmtRvol(idea.rvol)}
    </MetricTip>
  )
}

function GapReadout({ idea, nowMs }: { idea: TradingIdea; nowMs: number }) {
  const cell = gapCell(idea, nowMs)
  if (cell.value == null) {
    return (
      <MetricTip id="gapColumn" className="text-terminal-dim">
        -
      </MetricTip>
    )
  }
  const chipClass = cell.muted ? prevChip : cell.chip === 'open' ? openChip : liveChip
  return (
    <MetricTip id="gapColumn" className={cell.muted ? 'text-terminal-dim' : pctClass(cell.value)}>
      <span className="inline-flex items-center justify-end gap-1">
        <span className="font-mono">{fmtPct(cell.value)}</span>
        {cell.chip ? <span className={chipClass}>{cell.chip}</span> : null}
      </span>
    </MetricTip>
  )
}

function PmVolReadout({ idea, nowMs }: { idea: TradingIdea; nowMs: number }) {
  const cell = pmVolCell(idea, nowMs)
  if (cell.volume == null) {
    return (
      <MetricTip id="pmVolColumn" className="text-terminal-dim">
        -
      </MetricTip>
    )
  }
  return (
    <MetricTip id="pmVolColumn" className={cell.muted ? 'text-terminal-dim' : 'text-terminal-fg'}>
      <span className="inline-flex flex-col items-end leading-tight">
        <span className="inline-flex items-center gap-1 font-mono">
          {formatShareCount(cell.volume)}
          {cell.weekday ? <span className={prevChip}>{cell.weekday}</span> : null}
        </span>
      </span>
    </MetricTip>
  )
}

const IDEAS_COL_KEY = 'qm-ideas-col-widths'

const DEFAULT_IDEAS_COLS: Record<string, number> = {
  pin: 36,
  ticker: 72,
  name: 120,
  group: 100,
  price: 64,
  dayPct: 56,
  rvol: 88,
  gap: 92,
  pmVol: 76,
  adr: 52,
  ext50: 52,
  hi52: 64,
  trend: 88,
  priorRun: 72,
  tight: 96,
  m1: 48,
  m3: 48,
  dolVol: 64,
  score: 64,
  earn: 64,
  catalyst: 120,
}

export interface GroupViewBanner {
  label: string
  periodLabel: string
  loading: boolean
  error: string | null
  stale: boolean
  failed: { ticker: string; reason: string }[]
  parsedCount: number | null
  onReset: () => void
  onRetry: () => void
  source?: 'finviz' | 'snapshot' | null
  membershipGeneratedAt?: string | null
  membershipStale?: boolean
  /** Scored group members currently on screen. */
  shownCount?: number
  /** Scored group members before client filters. */
  total?: number
  /** Rows removed by the active group filters, including Above 200 DMA. */
  hiddenCount?: number
  /** Most permissive group filters, including names below the 200-day SMA. */
  onShowAll?: () => void
}

interface Props {
  ideas: TradingIdea[]
  selectedTicker: string | null
  onSelect: (ticker: string) => void
  source?: 'live' | 'demo'
  isPinned?: (ticker: string) => boolean
  isOnWatchlist?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
  emptyMessage?: string
  /** Set while a Finviz group drill-down owns the results table. */
  groupBanner?: GroupViewBanner | null
  /** Selected-period Finviz performance, keyed by ticker. Tooltip only. */
  finvizPerf?: Record<string, number | null> | null
  /** Search box is non-empty: show the scanned-pool override note. */
  searchNote?: boolean
  /**
   * Server pre-market meta. The Gap chip uses `asOf` from this object.
   * Render does not call Date.now.
   */
  premarketMeta?: PremarketMeta | null
  /** Scan clock, used when premarketMeta.asOf is absent. */
  scanAsOf?: string | null
  /** Rows in the order currently painted (after a local column sort). */
  onDisplayedChange?: (ideas: TradingIdea[]) => void
  /** Inline source/time chip. Reserved in the header so idle layout does not jump. */
  resultsChip?: string | null
  /** One line above the rows while a scan is running or the last scan failed. */
  resultsNotice?: string | null
  /** Dim the current rows while a newer scan is still running. */
  resultsDimmed?: boolean
}

function OriginTags({ idea }: { idea: TradingIdea }) {
  return (
    <>
      {idea.outsideScan ? (
        <MetricTip
          id="outsideScan"
          className="rounded px-1 text-[9px] font-normal uppercase tracking-wide text-terminal-dim"
        >
          outside scanned groups
        </MetricTip>
      ) : null}
      {idea.searchOverride ? (
        <MetricTip
          id="searchOverride"
          className="rounded px-1 text-[9px] font-normal uppercase tracking-wide text-terminal-dim"
        >
          outside filters
        </MetricTip>
      ) : null}
    </>
  )
}

function TrendBadges({ idea }: { idea: TradingIdea }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {idea.aboveSma200 ? (
        <MetricTip
          id="aboveSma200"
          extra={`Price ${fmtPct(idea.pctAboveSma200)} vs 200 SMA (${fmtPrice(idea.sma200)})`}
          className="inline-block whitespace-nowrap rounded border border-terminal-green/30 bg-terminal-green/15 px-1.5 py-0.5 text-[10px] text-terminal-green"
        >
          &gt;200
        </MetricTip>
      ) : (
        <MetricTip
          id="belowSma200"
          extra={`Price ${fmtPct(idea.pctAboveSma200)} vs 200 SMA (${fmtPrice(idea.sma200)})`}
          className="inline-block whitespace-nowrap rounded border border-terminal-red/40 bg-terminal-red-dim px-1.5 py-0.5 text-[10px] text-terminal-red"
        >
          &lt;200
        </MetricTip>
      )}
      {idea.aboveSma50 ? (
        <MetricTip
          id="aboveSma50"
          extra={`above 50 SMA · ${fmtPct(idea.pctAboveSma50)} vs 50 (${fmtPrice(idea.sma50)})`}
          className="inline-block whitespace-nowrap rounded border border-terminal-blue/30 bg-terminal-blue/15 px-1.5 py-0.5 text-[10px] text-terminal-blue"
        >
          &gt;50
        </MetricTip>
      ) : null}
    </div>
  )
}

function TightBadge({ idea }: { idea: TradingIdea }) {
  if (!idea.tightConsolidation) return null
  return (
    <MetricTip
      id="tightConsolidation"
      extra={tightBadgeTitle(idea.tightDetail)}
      className="inline-block whitespace-nowrap rounded border border-terminal-green/30 bg-terminal-green/15 px-1 py-0.5 text-[9px] text-terminal-green"
    >
      Tight
    </MetricTip>
  )
}

function CatalystBadge({ idea }: { idea: TradingIdea }) {
  if (idea.catalystStatus === 'pending') {
    return <MetricTip id="catalystStatus" className="text-[10px] text-terminal-dim">pending</MetricTip>
  }
  if (idea.catalystStatus === 'error') {
    return <MetricTip id="catalystStatus" className="text-[10px] text-terminal-red">error</MetricTip>
  }
  if (!idea.hasCatalyst && !idea.catalyst) {
    return <MetricTip id="catalyst" className="text-terminal-dim">—</MetricTip>
  }
  const labels = (idea.catalystCategories ?? []).slice(0, 2).join(', ')
  const age = idea.catalystAgeHours != null ? `${idea.catalystAgeHours}h ago` : ''
  const extra = [idea.catalystDirection, labels, idea.catalystHeadline ?? idea.catalyst, idea.catalystSource, age]
    .filter(Boolean)
    .join(' · ')
  const tone =
    idea.catalystDirection === 'negative'
      ? 'border-terminal-red/40 text-terminal-red'
      : idea.catalystDirection === 'mixed'
        ? 'border-terminal-amber/40 text-terminal-amber'
        : 'border-terminal-green/40 text-terminal-green'
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <MetricTip
        id="catalyst"
        extra={extra}
        className={`inline-block whitespace-nowrap rounded border px-1 py-0.5 text-[9px] ${tone}`}
      >
        Cat{labels ? ` ${labels}` : ''}
      </MetricTip>
      {idea.catalystUrl ? (
        <a
          href={idea.catalystUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="truncate text-[10px] text-terminal-blue underline"
        >
          link
        </a>
      ) : null}
    </span>
  )
}

function KyleStars({ score }: { score: number }) {
  const filled = Math.round(score)
  return (
    <MetricTip
      id="kyleScore"
      extra={`kyleScore ${score}`}
      className="font-mono text-[10px] text-terminal-amber"
    >
      {'★'.repeat(Math.min(5, filled))}
      <span className="text-terminal-dim">{'·'.repeat(Math.max(0, 5 - filled))}</span>
    </MetricTip>
  )
}

function EarningsBadge({ idea }: { idea: TradingIdea }) {
  const status: EarningsStatus = idea.earningsStatus ?? 'clear'
  const styles: Record<EarningsStatus, string> = {
    avoid: 'bg-terminal-red-dim text-terminal-red border-terminal-red/50 font-bold',
    alert: 'bg-terminal-amber/15 text-terminal-amber border-terminal-amber/40',
    clear: 'bg-terminal-elevated text-terminal-dim border-terminal-border',
  }
  const label =
    status === 'avoid'
      ? 'AVOID'
      : status === 'alert'
        ? idea.daysToEarnings != null
          ? `Earn ${idea.daysToEarnings}d`
          : 'Earn soon'
        : idea.daysToEarnings != null
          ? `${idea.daysToEarnings}d`
          : '—'
  const title =
    idea.earningsDate != null
      ? `Next earnings ${idea.earningsDate} · ${idea.daysToEarnings ?? '?'} trading days · ${status}`
      : 'No upcoming earnings in calendar window'
  return (
    <MetricTip
      id={status === 'avoid' ? 'earningsAvoid' : status === 'alert' ? 'earningsAlert' : 'earningsClear'}
      extra={title}
      className={`inline-block whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] ${styles[status]}`}
    >
      {label}
    </MetricTip>
  )
}

function rowHighlight(idea: TradingIdea) {
  const avoid = idea.earningsStatus === 'avoid'
  if (avoid) return 'bg-terminal-red-dim/70'
  if (!idea.aboveSma200) return 'bg-terminal-red-dim/60'
  return ''
}

function finvizPerfTitle(
  idea: TradingIdea,
  finvizPerf: Record<string, number | null> | null | undefined,
  periodLabel?: string,
  source?: 'finviz' | 'snapshot' | null,
): string | undefined {
  if (!finvizPerf) return undefined
  const key = idea.ticker.toUpperCase()
  if (!(key in finvizPerf) && !(idea.ticker in finvizPerf)) return undefined
  const value = key in finvizPerf ? finvizPerf[key] : finvizPerf[idea.ticker]
  const shown = value == null || !Number.isFinite(value) ? '—' : fmtPct(value)
  if (source === 'finviz') return `Finviz ${periodLabel ?? 'period'} performance: ${shown}`
  return `${periodLabel ?? 'Period'} performance from snapshot members via Yahoo/Finnhub, not Finviz's live screener: ${shown}`
}

function PinButton({
  ticker,
  isPinned,
  isOnWatchlist,
  onTogglePin,
}: {
  ticker: string
  isPinned?: (ticker: string) => boolean
  isOnWatchlist?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
}) {
  if (!onTogglePin) return <span className="text-terminal-dim">·</span>
  return (
    <button
      type="button"
      title={isPinned?.(ticker) ? 'Unpin' : 'Pin to watchlist'}
      aria-label={isPinned?.(ticker) ? 'Remove from watchlist' : 'Pin to watchlist'}
      {...metricTipAttrs('watchlistPin')}
      onClick={(e) => {
        e.stopPropagation()
        onTogglePin(ticker)
      }}
      className={`rounded p-1.5 min-h-9 min-w-9 inline-flex items-center justify-center ${
        isOnWatchlist?.(ticker)
          ? 'text-terminal-amber'
          : 'text-terminal-dim hover:text-terminal-amber'
      }`}
    >
      {isPinned?.(ticker) ? (
        <Pin className="h-4 w-4" />
      ) : (
        <PinOff className="h-4 w-4" />
      )}
    </button>
  )
}

function IdeaCard({
  idea,
  selected,
  onSelect,
  isPinned,
  isOnWatchlist,
  onTogglePin,
  rowTitle,
  nowMs,
}: {
  idea: TradingIdea
  selected: boolean
  onSelect: (ticker: string) => void
  isPinned?: (ticker: string) => boolean
  isOnWatchlist?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
  rowTitle?: string
  nowMs: number
}) {
  const avoid = idea.earningsStatus === 'avoid'
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onSelect(idea.ticker)
  }
  return (
    <div
      role="button"
      tabIndex={0}
      data-idea-ticker={idea.ticker}
      aria-selected={selected}
      onClick={() => onSelect(idea.ticker)}
      onKeyDown={onKey}
      className={`qm-idea-card w-full min-w-0 max-w-full scroll-mt-8 rounded-lg border border-terminal-border/80 px-3 py-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-terminal-blue active:bg-terminal-elevated ${rowHighlight(idea)} ${
        selected ? 'ring-1 ring-terminal-blue/60' : ''
      } ${avoid ? 'opacity-90' : ''}`}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <MetricTip id="ticker" extra={rowTitle} className="font-mono text-sm font-bold text-terminal-fg">
              {idea.ticker}
            </MetricTip>
            <OriginTags idea={idea} />
            <EarningsBadge idea={idea} />
          </div>
          <p className="mt-0.5 truncate text-[11px] text-terminal-muted">
            <MetricTip id="name">{idea.name}</MetricTip>
            <span className="text-terminal-dim">
              {' '}
              · <MetricTip id="ideaGroup">{idea.groupName}</MetricTip>
              {idea.universeThemeName ? (
                <>
                  {' · '}
                  <MetricTip id="universeTheme">{idea.universeThemeName}</MetricTip>
                </>
              ) : null}
            </span>
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-mono text-sm text-terminal-fg">
            <MetricTip id="price">{fmtPrice(idea.price)}</MetricTip>
          </div>
          <div className={`font-mono text-xs ${pctClass(idea.dayPct)}`}>
            <MetricTip id="dayPct">{fmtPct(idea.dayPct)}</MetricTip>
          </div>
        </div>
        <PinButton
          ticker={idea.ticker}
          isPinned={isPinned}
          isOnWatchlist={isOnWatchlist}
          onTogglePin={onTogglePin}
        />
      </div>
      <div className="qm-idea-metrics mt-2 flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-[10px]">
        <TrendBadges idea={idea} />
        <TightBadge idea={idea} />
        <RvolReadout
          idea={idea}
          className={`font-mono ${idea.rvol >= KYLE_SCORE_CONFIG.rvolHigh ? 'text-terminal-amber' : 'text-terminal-muted'}`}
        />
        <GapReadout idea={idea} nowMs={nowMs} />
        <PmVolReadout idea={idea} nowMs={nowMs} />
        <MetricTip id="adrPct" className="font-mono text-terminal-muted">
          ADR {idea.adrPct.toFixed(1)}%
        </MetricTip>
        <MetricTip
          id="extensionAdr50"
          extra={`${formatExtensionAdr50(idea.extensionAdr50)} ADR from 50 SMA`}
          className={`font-mono ${extensionAdr50Class(idea.extensionAdr50)}`}
        >
          Ext {formatExtensionAdr50(idea.extensionAdr50)}
        </MetricTip>
        <MetricTip
          id="pctFrom52wHigh"
          className={`font-mono ${
            Math.abs(idea.pctFrom52wHigh) <= NEAR_ATH_MAX_PCT ? 'text-terminal-green' : 'text-terminal-muted'
          }`}
        >
          {fmtPct(idea.pctFrom52wHigh)} Hi
        </MetricTip>
        <KyleStars score={idea.kyleScore} />
      </div>
    </div>
  )
}


function ResizableTh({
  colKey,
  width,
  onResize,
  className = '',
  children,
  style,
  ariaSort,
}: {
  colKey: string
  width: number
  onResize: (key: string, dx: number) => void
  className?: string
  children: ReactNode
  style?: CSSProperties
  ariaSort?: 'ascending' | 'descending' | 'none'
}) {
  return (
    <th
      className={`qm-th-resizable px-2 py-2 font-medium ${className}`}
      style={{ width, minWidth: width, ...style }}
      aria-sort={ariaSort}
    >
      {children}
      <ResizeHandle
        variant="col"
        label={`Resize ${colKey} column`}
        onDelta={(dx) => onResize(colKey, dx)}
        className="hidden lg:block"
      />
    </th>
  )
}

function snapshotDay(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  return match?.[1] ?? iso
}

function GroupBannerBar({ banner }: { banner: GroupViewBanner }) {
  const denom = banner.parsedCount ?? 20
  const reasons = banner.failed.map((row) => `${row.ticker}: ${row.reason}`).join('\n')
  const membershipDay = banner.membershipGeneratedAt ? snapshotDay(banner.membershipGeneratedAt) : null
  const filterNote =
    !banner.loading && !banner.error
      ? groupViewFilterNote(banner.shownCount ?? 0, banner.total ?? 0, banner.hiddenCount ?? 0)
      : null
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-terminal-border bg-terminal-blue/10 px-2 py-1.5 text-[11px] sm:px-3">
      <span className="inline-flex min-w-0 flex-wrap items-center gap-1 font-medium text-terminal-fg">
        Group: {banner.label}
        <InfoTip
          id="ideasGroupBanner"
          extra={[
            `Top ${denom} by ${banner.periodLabel} perf.`,
            membershipDay ? `Membership snapshot ${membershipDay}.` : 'Finviz membership.',
          ].join(' ')}
          label="Group results"
        />
        <InfoTip id="memberPeriodPerf" label="Period performance" />
        {membershipDay ? (
          <InfoTip id="groupMembershipSnapshot" extra={`Snapshot ${membershipDay}.`} label="Membership" />
        ) : null}
        {banner.membershipStale ? (
          <MetricTip
            id="groupMembershipStale"
            className="rounded bg-terminal-amber-dim px-1 py-px text-[10px] font-medium uppercase tracking-wide text-terminal-amber"
          >
            stale
          </MetricTip>
        ) : banner.stale ? (
          <MetricTip id="groupScoreStale" className="text-terminal-amber">
            stale
          </MetricTip>
        ) : null}
      </span>
      <button
        type="button"
        onClick={banner.onReset}
        {...metricTipAttrs('groupReset')}
        className="min-h-8 shrink-0 cursor-help rounded border border-terminal-border-bright bg-terminal-panel px-2 text-[10px] font-medium text-terminal-fg hover:text-terminal-blue"
      >
        Reset
      </button>
      {banner.failed.length > 0 && !banner.loading && !banner.error ? (
        <MetricTip id="groupFailedTickers" extra={reasons} className="text-terminal-amber">
          {banner.failed.length} of {denom} tickers had no data
        </MetricTip>
      ) : null}
      {filterNote ? (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-terminal-amber">
          <InfoTip id="ideasHiddenRows" extra={filterNote} label="Hidden rows" />
          {banner.onShowAll ? (
            <button
              type="button"
              onClick={banner.onShowAll}
              {...metricTipAttrs('filterShowAll')}
              className="min-h-8 shrink-0 cursor-help rounded border border-terminal-border-bright bg-terminal-panel px-2 text-[10px] font-medium text-terminal-fg hover:text-terminal-blue"
            >
              {SHOW_ALL_GROUP_LABEL}
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  )
}

export function IdeasTable({
  ideas,
  selectedTicker,
  onSelect,
  source = 'live',
  isPinned,
  isOnWatchlist,
  onTogglePin,
  emptyMessage,
  groupBanner = null,
  finvizPerf = null,
  searchNote = false,
  premarketMeta = null,
  scanAsOf = null,
  onDisplayedChange,
  resultsChip = null,
  resultsNotice = null,
  resultsDimmed = false,
}: Props) {
  const [columnSort, setColumnSort] = useState<{ key: PremarketSortKey; dir: SortDir } | null>(null)
  const nowMs = premarketClockMs(premarketMeta, scanAsOf)
  const shown = useMemo(
    () => (columnSort ? sortByPremarket(ideas, columnSort.key, columnSort.dir, nowMs) : ideas),
    [ideas, columnSort, nowMs],
  )
  useLayoutEffect(() => {
    onDisplayedChange?.(shown)
  }, [shown, onDisplayedChange])
  const onColumnSort = (key: PremarketSortKey) => {
    setColumnSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'desc' }
      return { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' }
    })
  }
  const ariaFor = (key: PremarketSortKey): 'ascending' | 'descending' | 'none' => {
    if (columnSort?.key !== key) return 'none'
    return columnSort.dir === 'asc' ? 'ascending' : 'descending'
  }
  const { widthOf, resizeColumn } = useResizableColumns(IDEAS_COL_KEY, DEFAULT_IDEAS_COLS, {
    min: 36,
    max: 360,
  })
  const pinW = widthOf('pin')
  const tickerW = widthOf('ticker')
  const earnW = widthOf('earn')

  const tickers = shown.map((i) => i.ticker)

  return (
    <section className="flex flex-col rounded-lg border border-terminal-border bg-terminal-panel lg:h-full lg:min-h-0 lg:overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-terminal-border px-2 py-2 sm:px-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-terminal-muted">
            Scan results
            {finvizPerf ? <InfoTip id="ideasFinvizNote" label="Finviz performance" /> : null}
          </h2>
          <span className="font-mono text-[10px] text-terminal-dim">
            <MetricTip id="shownCount">
              {groupBanner?.loading
                ? 'loading'
                : groupBanner && (groupBanner.hiddenCount ?? 0) > 0
                  ? `${ideas.length} of ${groupBanner.total ?? ideas.length} shown`
                  : `${ideas.length} shown`}
            </MetricTip>
            {' · '}
            {source === 'demo' ? 'DEMO' : 'LIVE'}
            {resultsChip ? ` · ${resultsChip}` : ''}
          </span>
        </div>
        <CopyForTradingView tickers={tickers} />
      </div>

      {searchNote ? (
        <div className="flex items-center gap-1 border-b border-terminal-border px-2 py-1 sm:px-3">
          <InfoTip id="searchOverride" extra={SEARCH_POOL_NOTE} label="Search pool" />
        </div>
      ) : null}

      {groupBanner ? <GroupBannerBar banner={groupBanner} /> : null}

      {resultsNotice ? (
        <p className="border-b border-terminal-border px-2 py-1 text-[11px] leading-snug text-terminal-muted sm:px-3">
          {resultsNotice}
        </p>
      ) : null}

      {groupBanner?.loading ? (
        <div className="flex min-h-[12rem] flex-1 items-center justify-center p-4 text-sm text-terminal-muted">
          Loading group stocks…
        </div>
      ) : groupBanner?.error ? (
        <div className="flex min-h-[12rem] flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
          <p className="max-w-lg text-sm text-terminal-red">{groupBanner.error}</p>
          <button
            type="button"
            onClick={groupBanner.onRetry}
            className="min-h-8 rounded border border-terminal-border-bright bg-terminal-elevated px-3 text-xs text-terminal-fg hover:border-terminal-blue"
          >
            Retry
          </button>
        </div>
      ) : !ideas.length ? (
        <div className="flex min-h-[12rem] flex-1 items-center justify-center p-4 text-sm text-terminal-muted">
          {emptyMessage ?? 'No ideas match current filters.'}
        </div>
      ) : (
        <>
      {/* Mobile: card list in document flow (no nested scroll trapping results) */}
      <div className={resultsDimmed ? 'min-w-0 max-w-full space-y-2 p-2 opacity-50 md:hidden' : 'min-w-0 max-w-full space-y-2 p-2 md:hidden'}>
        {shown.map((idea) => (
          <IdeaCard
            key={idea.ticker}
            idea={idea}
            selected={selectedTicker === idea.ticker}
            onSelect={onSelect}
            isPinned={isPinned}
            isOnWatchlist={isOnWatchlist}
            onTogglePin={onTogglePin}
            rowTitle={finvizPerfTitle(idea, finvizPerf, groupBanner?.periodLabel, groupBanner?.source)}
            nowMs={nowMs}
          />
        ))}
      </div>

      {/* Desktop / tablet: full table with sticky ticker and earnings */}
      <div className={resultsDimmed ? 'qm-ideas-scroll hidden min-h-0 flex-1 overflow-auto opacity-50 md:block' : 'qm-ideas-scroll hidden min-h-0 flex-1 overflow-auto md:block'}>
        <table className="qm-ideas-table w-full table-fixed text-left text-xs" style={{ minWidth: '100%' }}>
          <thead className="sticky top-0 z-10 bg-terminal-elevated text-[10px] uppercase tracking-wide text-terminal-dim shadow-[0_1px_0_0_var(--color-terminal-border)]">
            <tr>
              <ResizableTh
                colKey="pin"
                width={pinW}
                onResize={resizeColumn}
                className="sticky left-0 z-20 bg-terminal-elevated"
                style={{ left: 0 }}
              >
                <MetricTip id="watchlistPin">★</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="ticker"
                width={tickerW}
                onResize={resizeColumn}
                className="sticky z-20 bg-terminal-elevated"
                style={{ left: pinW }}
              >
                <MetricTip id="ticker">Ticker</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="name"
                width={widthOf('name')}
                onResize={resizeColumn}
                className="hidden xl:table-cell"
              >
                <MetricTip id="name">Name</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="group"
                width={widthOf('group')}
                onResize={resizeColumn}
                className="hidden lg:table-cell"
              >
                <MetricTip id="ideaGroup">Group</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="price"
                width={widthOf('price')}
                onResize={resizeColumn}
                className="text-right"
              >
                <MetricTip id="price">Price</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="dayPct"
                width={widthOf('dayPct')}
                onResize={resizeColumn}
                className="text-right"
              >
                <MetricTip id="dayPct">Day%</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="rvol"
                width={widthOf('rvol')}
                onResize={resizeColumn}
                className="text-right"
              >
                <MetricTip id="rvol">RVOL</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="gap"
                width={widthOf('gap')}
                onResize={resizeColumn}
                className="text-right"
                ariaSort={ariaFor('gap')}
              >
                <button
                  type="button"
                  {...metricTipAttrs('gapColumn')}
                  className="inline-flex w-full cursor-help items-center justify-end gap-0.5"
                  onClick={() => onColumnSort('gap')}
                >
                  Gap
                  {columnSort?.key === 'gap' ? (
                    columnSort.dir === 'asc' ? (
                      <ChevronUp className="h-3 w-3 shrink-0" aria-hidden />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
                    )
                  ) : null}
                </button>
              </ResizableTh>
              <ResizableTh
                colKey="pmVol"
                width={widthOf('pmVol')}
                onResize={resizeColumn}
                className="text-right"
                ariaSort={ariaFor('pmVol')}
              >
                <button
                  type="button"
                  {...metricTipAttrs('pmVolColumn')}
                  className="inline-flex w-full cursor-help items-center justify-end gap-0.5"
                  onClick={() => onColumnSort('pmVol')}
                >
                  PM vol
                  {columnSort?.key === 'pmVol' ? (
                    columnSort.dir === 'asc' ? (
                      <ChevronUp className="h-3 w-3 shrink-0" aria-hidden />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
                    )
                  ) : null}
                </button>
              </ResizableTh>
              <ResizableTh
                colKey="adr"
                width={widthOf('adr')}
                onResize={resizeColumn}
                className="hidden text-right lg:table-cell"
              >
                <MetricTip id="adrPct">ADR%</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="ext50"
                width={widthOf('ext50')}
                onResize={resizeColumn}
                className="text-right"
              >
                <MetricTip id="extensionAdr50">Ext50</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="hi52"
                width={widthOf('hi52')}
                onResize={resizeColumn}
                className="hidden text-right lg:table-cell"
              >
                <MetricTip id="pctFrom52wHigh">% 52w Hi</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="trend"
                width={widthOf('trend')}
                onResize={resizeColumn}
                className="hidden xl:table-cell"
              >
                <MetricTip id="trendGate">Trend</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="priorRun"
                width={widthOf('priorRun')}
                onResize={resizeColumn}
                className="hidden text-right xl:table-cell"
              >
                <MetricTip id="priorRunPct">Prior run%</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="tight"
                width={widthOf('tight')}
                onResize={resizeColumn}
                className="hidden text-right xl:table-cell"
              >
                <MetricTip id="tightDays">Tight</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="m1"
                width={widthOf('m1')}
                onResize={resizeColumn}
                className="hidden text-right xl:table-cell"
              >
                <MetricTip id="perf1m">1M</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="m3"
                width={widthOf('m3')}
                onResize={resizeColumn}
                className="hidden text-right xl:table-cell"
              >
                <MetricTip id="perf3m">3M</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="dolVol"
                width={widthOf('dolVol')}
                onResize={resizeColumn}
                className="hidden text-right xl:table-cell"
              >
                <MetricTip id="dolVol">DolVol</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="score"
                width={widthOf('score')}
                onResize={resizeColumn}
                className="text-center"
              >
                <MetricTip id="kyleScore">Score</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="earn"
                width={earnW}
                onResize={resizeColumn}
                className="sticky right-0 z-20 bg-terminal-elevated"
                style={{ right: 0 }}
              >
                <MetricTip id="earningsStatus">Earn</MetricTip>
              </ResizableTh>
              <ResizableTh
                colKey="catalyst"
                width={widthOf('catalyst')}
                onResize={resizeColumn}
                className="hidden xl:table-cell"
              >
                <MetricTip id="catalyst">Catalyst</MetricTip>
              </ResizableTh>
            </tr>
          </thead>
          <tbody>
            {shown.map((idea) => {
              const selected = selectedTicker === idea.ticker
              const avoid = idea.earningsStatus === 'avoid'
              const highlight = rowHighlight(idea)
              const rowTitle = finvizPerfTitle(idea, finvizPerf, groupBanner?.periodLabel, groupBanner?.source)
              return (
                <tr
                  key={idea.ticker}
                  data-idea-ticker={idea.ticker}
                  aria-selected={selected}
                  tabIndex={-1}
                  onClick={() => onSelect(idea.ticker)}
                  className={`scroll-mt-8 cursor-pointer border-t border-terminal-border/50 transition-colors hover:bg-terminal-elevated/80 ${highlight} ${
                    selected ? 'ring-1 ring-inset ring-terminal-blue/50' : ''
                  } ${avoid ? 'opacity-90' : ''}`}
                >
                  <td
                    className={`sticky z-[5] overflow-hidden px-2 py-1.5 ${highlight || 'bg-terminal-panel'}`}
                    style={{ left: 0, width: pinW, minWidth: pinW }}
                  >
                    <PinButton
                      ticker={idea.ticker}
                      isPinned={isPinned}
                      isOnWatchlist={isOnWatchlist}
                      onTogglePin={onTogglePin}
                    />
                  </td>
                  <td
                    className={`sticky z-[5] overflow-hidden px-2 py-1.5 font-mono font-semibold text-terminal-fg ${highlight || 'bg-terminal-panel'}`}
                    style={{ left: pinW, width: tickerW, minWidth: tickerW }}
                  >
                    <MetricTip id="ticker" extra={rowTitle}>
                      {idea.ticker}
                    </MetricTip>
                    <OriginTags idea={idea} />
                  </td>
                  <td className="hidden truncate px-2 py-1.5 text-terminal-muted xl:table-cell">
                    <MetricTip id="name">{idea.name}</MetricTip>
                  </td>
                  <td className="hidden truncate px-2 py-1.5 text-terminal-muted lg:table-cell">
                    <MetricTip id="ideaGroup">{idea.groupName}</MetricTip>
                    {idea.universeThemeName ? (
                      <>
                        <span className="text-terminal-dim"> · </span>
                        <MetricTip id="universeTheme">{idea.universeThemeName}</MetricTip>
                      </>
                    ) : null}
                  </td>
                  <td className="overflow-hidden px-2 py-1.5 text-right font-mono text-terminal-fg">
                    <MetricTip id="price">{fmtPrice(idea.price)}</MetricTip>
                  </td>
                  <td className={`overflow-hidden px-2 py-1.5 text-right font-mono ${pctClass(idea.dayPct)}`}>
                    <MetricTip id="dayPct">{fmtPct(idea.dayPct)}</MetricTip>
                  </td>
                  <td
                    className={`overflow-hidden px-2 py-1.5 text-right font-mono ${
                      idea.rvol >= KYLE_SCORE_CONFIG.rvolHigh ? 'text-terminal-amber' : 'text-terminal-fg'
                    }`}
                  >
                    <RvolReadout
                      idea={idea}
                      className={
                        idea.rvol >= KYLE_SCORE_CONFIG.rvolHigh ? 'text-terminal-amber' : 'text-terminal-fg'
                      }
                    />
                  </td>
                  <td className="overflow-hidden px-2 py-1.5 text-right">
                    <GapReadout idea={idea} nowMs={nowMs} />
                  </td>
                  <td className="overflow-hidden px-2 py-1.5 text-right">
                    <PmVolReadout idea={idea} nowMs={nowMs} />
                  </td>
                  <td className="hidden overflow-hidden px-2 py-1.5 text-right font-mono text-terminal-fg lg:table-cell">
                    <MetricTip id="adrPct">{idea.adrPct.toFixed(1)}%</MetricTip>
                  </td>
                  <td
                    className={`overflow-hidden px-2 py-1.5 text-right font-mono ${extensionAdr50Class(idea.extensionAdr50)}`}
                  >
                    <MetricTip
                      id="extensionAdr50"
                      extra={`${formatExtensionAdr50(idea.extensionAdr50)} ADR from 50 SMA`}
                    >
                      {formatExtensionAdr50(idea.extensionAdr50)}
                    </MetricTip>
                  </td>
                  <td
                    className={`hidden overflow-hidden px-2 py-1.5 text-right font-mono lg:table-cell ${
                      Math.abs(idea.pctFrom52wHigh) <= NEAR_ATH_MAX_PCT
                        ? 'text-terminal-green'
                        : 'text-terminal-muted'
                    }`}
                  >
                    <MetricTip id="pctFrom52wHigh">{fmtPct(idea.pctFrom52wHigh)}</MetricTip>
                  </td>
                  <td className="hidden overflow-hidden px-2 py-1.5 xl:table-cell">
                    <TrendBadges idea={idea} />
                  </td>
                  <td className={`hidden overflow-hidden px-2 py-1.5 text-right font-mono xl:table-cell ${pctClass(idea.priorRunPct)}`}>
                    <MetricTip id="priorRunPct">{fmtPct(idea.priorRunPct, 0)}</MetricTip>
                  </td>
                  <td className="hidden overflow-hidden px-2 py-1.5 text-right font-mono text-terminal-muted xl:table-cell">
                    <span className="inline-flex items-center justify-end gap-1">
                      <TightBadge idea={idea} />
                      <MetricTip
                        id="tightDays"
                        extra={`tightDays=${idea.tightDays} · baseLengthDays=${idea.baseLengthDays}`}
                      >
                        {idea.tightDays}
                      </MetricTip>
                      <span className="text-terminal-dim">/</span>
                      <MetricTip id="baseLengthDays">{idea.baseLengthDays}</MetricTip>
                    </span>
                  </td>
                  <td className={`hidden overflow-hidden px-2 py-1.5 text-right font-mono xl:table-cell ${pctClass(idea.perf1M)}`}>
                    <MetricTip id="perf1m">{fmtPct(idea.perf1M, 0)}</MetricTip>
                  </td>
                  <td className={`hidden overflow-hidden px-2 py-1.5 text-right font-mono xl:table-cell ${pctClass(idea.perf3M)}`}>
                    <MetricTip id="perf3m">{fmtPct(idea.perf3M, 0)}</MetricTip>
                  </td>
                  <td className="hidden overflow-hidden px-2 py-1.5 text-right font-mono text-terminal-muted xl:table-cell">
                    <MetricTip id="dolVol">{fmtDollarVol(idea.dollarVolume || idea.avgDollarVol)}</MetricTip>
                  </td>
                  <td className="overflow-hidden px-2 py-1.5 text-center">
                    <KyleStars score={idea.kyleScore} />
                  </td>
                  <td
                    className={`sticky right-0 z-[5] overflow-hidden px-2 py-1.5 ${highlight || 'bg-terminal-panel'}`}
                    style={{ right: 0, width: earnW, minWidth: earnW }}
                  >
                    <EarningsBadge idea={idea} />
                  </td>
                  <td className="hidden truncate px-2 py-1.5 xl:table-cell">
                    <CatalystBadge idea={idea} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
        </>
      )}
    </section>
  )
}
