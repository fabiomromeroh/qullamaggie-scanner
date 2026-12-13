import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type { EarningsStatus, TradingIdea } from '../types'
import { SEARCH_POOL_NOTE, SHOW_ALL_GROUP_LABEL } from '../lib/ideaFilters'
import { groupViewFilterNote } from '../lib/groupView'
import { extensionAdr50Class, formatExtensionAdr50 } from '../lib/extensionAdr'
import { KYLE_SCORE_CONFIG, NEAR_ATH_MAX_PCT } from '../lib/metrics'
import { formatSetupGrade } from '../lib/setupGrade'
import { tightBadgeTitle } from '../lib/tightConsolidation'
import { fmtDollarVol, fmtPct, fmtPrice, fmtRvol, pctClass } from '../utils/format'
import { useResizableColumns } from '../hooks/useResizableColumns'
import {
  DEFAULT_IDEAS_COLS,
  IDEAS_COL_MIN,
  IDEAS_COLUMN_KEYS,
  ideasTableMinWidth,
} from '../lib/ideasColumns'
import { useThemeCatalog } from '../lib/themeCatalog'
import { themeColumnText, THEME_CELL_EMPTY, type ThemeColumnText } from '../lib/themeColumn'
import type { ThemeCatalogData } from '../lib/themeFilters'
import { ResizeHandle } from './ResizeHandle'
import { CopyForTradingView } from './CopyForTradingView'
import { InfoTip } from './InfoTip'
import { MetricTip } from './MetricTip'
import { WatchlistPinButton } from './WatchlistPinButton'
import { metricTipAttrs, type MetricId } from '../lib/metricDefinitions'
import {
  ideaSortChoices,
  selectIdeaSortColumn,
  sortIdeas,
  toggleIdeaSort,
  toggleIdeaSortDir,
  type IdeaSortKey,
  type IdeaSortState,
} from '../lib/ideaSort'

function RvolReadout({ idea, className }: { idea: TradingIdea; className: string }) {
  return (
    <MetricTip id="rvol" className={className}>
      {fmtRvol(idea.rvol)}
    </MetricTip>
  )
}

const IDEAS_COL_KEY = 'qm-ideas-col-widths'

function colBox(width: number): CSSProperties {
  return { width, minWidth: width, maxWidth: width }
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
  /** Rows in the order currently painted. */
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

function TrendBadges({ idea, nowrap = false }: { idea: TradingIdea; nowrap?: boolean }) {
  return (
    <div className={nowrap ? 'flex flex-nowrap items-center gap-1' : 'flex flex-wrap items-center gap-1'}>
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

function gradeClass(idea: TradingIdea): string {
  if (idea.grade === 'A++') return 'font-mono text-terminal-a-plus-plus'
  if (idea.grade === 'A+') return 'font-mono text-terminal-a-plus'
  if (idea.grade === 'A') return 'font-mono text-terminal-fg'
  return 'font-mono text-terminal-dim'
}

function GradeReadout({ idea }: { idea: TradingIdea }) {
  return (
    <MetricTip id="setupGrade" className={gradeClass(idea)}>
      {formatSetupGrade(idea)}
    </MetricTip>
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

function groupTitle(idea: TradingIdea): string {
  const group = idea.groupName?.trim() ?? ''
  const theme = idea.universeThemeName?.trim() ?? ''
  if (group && theme) return `${group} · ${theme}`
  return group || theme
}

function Ellipsis({ title, children }: { title?: string; children: ReactNode }) {
  const tip = title?.trim() ? title : undefined
  return (
    <span className="block truncate" title={tip}>
      {children}
    </span>
  )
}

function ThemeTd({
  idea,
  catalog,
  width,
}: {
  idea: TradingIdea
  catalog: ThemeCatalogData | null
  width: number
}) {
  const shown = themeColumnText(idea, catalog)
  const tip = shown.title || undefined
  return (
    <td
      className="hidden max-w-0 overflow-hidden px-2 py-1.5 text-terminal-muted lg:table-cell"
      style={{ width, minWidth: width, maxWidth: width }}
      title={tip}
    >
      <Ellipsis title={shown.title}>
        <MetricTip id="ideaTheme">{shown.text}</MetricTip>
      </Ellipsis>
    </td>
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
  themeText,
}: {
  idea: TradingIdea
  selected: boolean
  onSelect: (ticker: string) => void
  isPinned?: (ticker: string) => boolean
  isOnWatchlist?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
  rowTitle?: string
  themeText: ThemeColumnText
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
          <p className="mt-0.5 truncate text-[11px] text-terminal-muted" title={idea.name}>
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
          {themeText.text !== THEME_CELL_EMPTY ? (
            <p className="truncate text-[11px] text-terminal-muted" title={themeText.title || undefined}>
              <MetricTip id="ideaTheme">{themeText.text}</MetricTip>
            </p>
          ) : null}
        </div>
        <div className="shrink-0 text-right">
          <div className="font-mono text-sm text-terminal-fg">
            <MetricTip id="price">{fmtPrice(idea.price)}</MetricTip>
          </div>
          <div className={`font-mono text-xs ${pctClass(idea.dayPct)}`}>
            <MetricTip id="dayPct">{fmtPct(idea.dayPct)}</MetricTip>
          </div>
        </div>
        <WatchlistPinButton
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
        <GradeReadout idea={idea} />
      </div>
    </div>
  )
}


function MobileIdeaSort({
  sort,
  onSortChange,
}: {
  sort: IdeaSortState
  onSortChange: (update: (current: IdeaSortState) => IdeaSortState) => void
}) {
  const arrow = sort?.dir === 'asc' ? '▲' : sort?.dir === 'desc' ? '▼' : '▲/▼'
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1.5 md:hidden">
      <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-terminal-muted">
        <span className="shrink-0">Sort</span>
        <select
          aria-label="Sort"
          value={sort?.key ?? ''}
          onChange={(event) => {
            const value = event.target.value
            onSortChange((current) => selectIdeaSortColumn(current, value))
          }}
          className="min-h-8 w-full min-w-0 flex-1 truncate rounded border border-terminal-border-bright bg-terminal-bg px-2 py-1 text-[11px] font-normal normal-case tracking-normal text-terminal-fg outline-none focus:border-terminal-blue"
        >
          {ideaSortChoices().map((choice) => (
            <option key={choice.value || 'default'} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        aria-label="Toggle sort direction"
        disabled={sort == null}
        onClick={() => onSortChange(toggleIdeaSortDir)}
        className="inline-flex h-8 shrink-0 items-center justify-center rounded border border-terminal-border-bright bg-terminal-bg px-2 font-mono text-xs text-terminal-fg hover:border-terminal-blue hover:text-terminal-blue disabled:opacity-40"
      >
        <span aria-hidden="true">{arrow}</span>
      </button>
    </div>
  )
}

function columnAriaSort(sort: IdeaSortState, key: IdeaSortKey): 'ascending' | 'descending' | 'none' {
  if (sort == null || sort.key !== key) return 'none'
  return sort.dir === 'asc' ? 'ascending' : 'descending'
}

function SortHeader({
  colKey,
  metric,
  label,
  sort,
  onSort,
  align = 'left',
  children,
}: {
  colKey: IdeaSortKey
  metric: MetricId
  label: string
  sort: IdeaSortState
  onSort: (key: IdeaSortKey) => void
  align?: 'left' | 'right' | 'center'
  children: ReactNode
}) {
  const pressed = useRef(false)
  const dragged = useRef(false)
  const startX = useRef(0)
  const active = sort != null && sort.key === colKey
  const justify =
    align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'
  return (
    <button
      type="button"
      {...metricTipAttrs(metric)}
      aria-label={`Sort by ${label}`}
      className={`inline-flex w-full cursor-pointer items-center gap-0.5 whitespace-nowrap uppercase hover:text-terminal-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-terminal-blue ${justify} ${
        active ? 'text-terminal-blue' : ''
      }`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        pressed.current = true
        dragged.current = false
        startX.current = event.clientX
      }}
      onPointerMove={(event) => {
        if (!pressed.current) return
        if (Math.abs(event.clientX - startX.current) > 4) dragged.current = true
      }}
      onPointerUp={() => {
        pressed.current = false
      }}
      onPointerCancel={() => {
        pressed.current = false
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        dragged.current = false
      }}
      onClick={(event) => {
        event.stopPropagation()
        if (dragged.current) {
          dragged.current = false
          return
        }
        onSort(colKey)
      }}
    >
      <span>{children}</span>
      {active ? (
        <span aria-hidden="true" className="shrink-0">
          {sort.dir === 'asc' ? '▲' : '▼'}
        </span>
      ) : (
        <span aria-hidden="true" className="pulse-sort-hint shrink-0">
          ↕
        </span>
      )}
    </button>
  )
}

function ResizableTh({
  colKey,
  width,
  onResize,
  sort,
  className = '',
  children,
  style,
}: {
  colKey: IdeaSortKey
  width: number
  onResize: (key: string, dx: number) => void
  sort: IdeaSortState
  className?: string
  children: ReactNode
  style?: CSSProperties
}) {
  return (
    <th
      aria-sort={columnAriaSort(sort, colKey)}
      className={`qm-th-resizable px-2 py-2 font-medium ${className}`}
      style={{ ...colBox(width), ...style }}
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
  ideas: sourceIdeas,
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
  onDisplayedChange,
  resultsChip = null,
  resultsNotice = null,
  resultsDimmed = false,
}: Props) {
  // Kept on this mounted table so a refresh (dimmed rows, new data) does not clear it.
  const [sort, setSort] = useState<IdeaSortState>(null)
  const onSort = useCallback((key: IdeaSortKey) => {
    setSort((current) => toggleIdeaSort(current, key))
  }, [])
  const starred = useCallback(
    (ticker: string) => Boolean(isPinned?.(ticker) || isOnWatchlist?.(ticker)),
    [isPinned, isOnWatchlist],
  )
  const { catalog } = useThemeCatalog()
  const ideas = useMemo(
    () => sortIdeas(sourceIdeas, sort, { starred, themeCatalog: catalog }),
    [sourceIdeas, sort, starred, catalog],
  )
  useLayoutEffect(() => {
    onDisplayedChange?.(ideas)
  }, [ideas, onDisplayedChange])
  const { widthOf, resizeColumn } = useResizableColumns(IDEAS_COL_KEY, DEFAULT_IDEAS_COLS, {
    min: 36,
    max: 360,
    mins: IDEAS_COL_MIN,
  })
  const tableMin = ideasTableMinWidth(
    Object.fromEntries(IDEAS_COLUMN_KEYS.map((key) => [key, widthOf(key)])),
  )
  const pinW = widthOf('pin')
  const tickerW = widthOf('ticker')
  const nameW = widthOf('name')
  const groupW = widthOf('group')
  const themeW = widthOf('theme')
  const earnW = widthOf('earn')

  const tickers = ideas.map((i) => i.ticker)

  return (
    <section className="flex min-w-0 flex-col rounded-lg border border-terminal-border bg-terminal-panel lg:h-full lg:min-h-0 lg:overflow-hidden">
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
        <MobileIdeaSort sort={sort} onSortChange={setSort} />
        {ideas.map((idea) => (
          <IdeaCard
            key={idea.ticker}
            idea={idea}
            selected={selectedTicker === idea.ticker}
            onSelect={onSelect}
            isPinned={isPinned}
            isOnWatchlist={isOnWatchlist}
            onTogglePin={onTogglePin}
            rowTitle={finvizPerfTitle(idea, finvizPerf, groupBanner?.periodLabel, groupBanner?.source)}
            themeText={themeColumnText(idea, catalog)}
          />
        ))}
      </div>

      {/* Desktop / tablet: full table with sticky ticker and earnings */}
      <div className={resultsDimmed ? 'qm-ideas-scroll hidden min-h-0 min-w-0 flex-1 overflow-auto opacity-50 md:block' : 'qm-ideas-scroll hidden min-h-0 min-w-0 flex-1 overflow-auto md:block'}>
        <table
          className="qm-ideas-table table-fixed text-left text-xs"
          style={{ width: tableMin, minWidth: tableMin }}
        >
          <thead className="sticky top-0 z-10 bg-terminal-elevated text-[10px] uppercase tracking-wide text-terminal-dim shadow-[0_1px_0_0_var(--color-terminal-border)]">
            <tr>
              <ResizableTh
                colKey="pin"
                width={pinW}
                onResize={resizeColumn}
                sort={sort}
                className="sticky left-0 z-20 bg-terminal-elevated"
                style={{ left: 0, paddingLeft: 2, paddingRight: 8 }}
              >
                <SortHeader colKey="pin" metric="watchlistPin" label="watchlist" sort={sort} onSort={onSort}>
                  ★
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="ticker"
                width={tickerW}
                onResize={resizeColumn}
                sort={sort}
                className="sticky z-20 bg-terminal-elevated"
                style={{ left: pinW }}
              >
                <SortHeader colKey="ticker" metric="ticker" label="Ticker" sort={sort} onSort={onSort}>
                  Ticker
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="name"
                width={nameW}
                onResize={resizeColumn}
                sort={sort}
                className="hidden xl:table-cell"
              >
                <SortHeader colKey="name" metric="name" label="Company" sort={sort} onSort={onSort}>
                  Company
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="group"
                width={groupW}
                onResize={resizeColumn}
                sort={sort}
                className="hidden lg:table-cell"
              >
                <SortHeader colKey="group" metric="ideaGroup" label="Group" sort={sort} onSort={onSort}>
                  Group
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="theme"
                width={themeW}
                onResize={resizeColumn}
                sort={sort}
                className="hidden lg:table-cell"
              >
                <SortHeader colKey="theme" metric="ideaTheme" label="Theme" sort={sort} onSort={onSort}>
                  Theme
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="price"
                width={widthOf('price')}
                onResize={resizeColumn}
                sort={sort}
                className="text-right"
              >
                <SortHeader colKey="price" metric="price" label="Price" sort={sort} onSort={onSort} align="right">
                  Price
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="dayPct"
                width={widthOf('dayPct')}
                onResize={resizeColumn}
                sort={sort}
                className="text-right"
              >
                <SortHeader colKey="dayPct" metric="dayPct" label="Day%" sort={sort} onSort={onSort} align="right">
                  Day%
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="rvol"
                width={widthOf('rvol')}
                onResize={resizeColumn}
                sort={sort}
                className="text-right"
              >
                <SortHeader colKey="rvol" metric="rvol" label="RVOL" sort={sort} onSort={onSort} align="right">
                  RVOL
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="adr"
                width={widthOf('adr')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right lg:table-cell"
              >
                <SortHeader colKey="adr" metric="adrPct" label="ADR%" sort={sort} onSort={onSort} align="right">
                  ADR%
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="ext50"
                width={widthOf('ext50')}
                onResize={resizeColumn}
                sort={sort}
                className="text-right"
              >
                <SortHeader
                  colKey="ext50"
                  metric="extensionAdr50"
                  label="Ext50"
                  sort={sort}
                  onSort={onSort}
                  align="right"
                >
                  Ext50
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="hi52"
                width={widthOf('hi52')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right lg:table-cell"
              >
                <SortHeader
                  colKey="hi52"
                  metric="pctFrom52wHigh"
                  label="% 52w Hi"
                  sort={sort}
                  onSort={onSort}
                  align="right"
                >
                  % 52w Hi
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="trend"
                width={widthOf('trend')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden xl:table-cell"
              >
                <SortHeader colKey="trend" metric="trendGate" label="Trend" sort={sort} onSort={onSort}>
                  Trend
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="priorRun"
                width={widthOf('priorRun')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right xl:table-cell"
              >
                <SortHeader
                  colKey="priorRun"
                  metric="priorRunPct"
                  label="Prior run%"
                  sort={sort}
                  onSort={onSort}
                  align="right"
                >
                  Prior run%
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="tight"
                width={widthOf('tight')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right xl:table-cell"
              >
                <SortHeader colKey="tight" metric="tightDays" label="Tight" sort={sort} onSort={onSort} align="right">
                  Tight
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="m1"
                width={widthOf('m1')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right xl:table-cell"
              >
                <SortHeader colKey="m1" metric="perf1m" label="1M" sort={sort} onSort={onSort} align="right">
                  1M
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="m3"
                width={widthOf('m3')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right xl:table-cell"
              >
                <SortHeader colKey="m3" metric="perf3m" label="3M" sort={sort} onSort={onSort} align="right">
                  3M
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="dolVol"
                width={widthOf('dolVol')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden text-right xl:table-cell"
              >
                <SortHeader colKey="dolVol" metric="dolVol" label="DolVol" sort={sort} onSort={onSort} align="right">
                  DolVol
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="score"
                width={widthOf('score')}
                onResize={resizeColumn}
                sort={sort}
                className="text-center"
              >
                <SortHeader
                  colKey="score"
                  metric="kyleScore"
                  label="Score"
                  sort={sort}
                  onSort={onSort}
                  align="center"
                >
                  Score
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="grade"
                width={widthOf('grade')}
                onResize={resizeColumn}
                sort={sort}
                className="text-center"
              >
                <SortHeader
                  colKey="grade"
                  metric="setupGrade"
                  label="Grade"
                  sort={sort}
                  onSort={onSort}
                  align="center"
                >
                  Grade
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="earn"
                width={earnW}
                onResize={resizeColumn}
                sort={sort}
                className="sticky right-0 z-20 bg-terminal-elevated"
                style={{ right: 0 }}
              >
                <SortHeader colKey="earn" metric="earningsStatus" label="Earn" sort={sort} onSort={onSort}>
                  Earn
                </SortHeader>
              </ResizableTh>
              <ResizableTh
                colKey="catalyst"
                width={widthOf('catalyst')}
                onResize={resizeColumn}
                sort={sort}
                className="hidden xl:table-cell"
              >
                <SortHeader colKey="catalyst" metric="catalyst" label="Catalyst" sort={sort} onSort={onSort}>
                  Catalyst
                </SortHeader>
              </ResizableTh>
            </tr>
          </thead>
          <tbody>
            {ideas.map((idea) => {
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
                    style={{ left: 0, ...colBox(pinW) }}
                  >
                    <WatchlistPinButton
                      ticker={idea.ticker}
                      isPinned={isPinned}
                      isOnWatchlist={isOnWatchlist}
                      onTogglePin={onTogglePin}
                    />
                  </td>
                  <td
                    className={`sticky z-[5] overflow-hidden px-2 py-1.5 font-mono font-semibold text-terminal-fg ${highlight || 'bg-terminal-panel'}`}
                    style={{ left: pinW, ...colBox(tickerW) }}
                  >
                    <MetricTip id="ticker" extra={rowTitle}>
                      {idea.ticker}
                    </MetricTip>
                    <OriginTags idea={idea} />
                  </td>
                  <td
                    className="hidden max-w-0 overflow-hidden px-2 py-1.5 text-terminal-muted xl:table-cell"
                    style={colBox(nameW)}
                    title={idea.name}
                  >
                    <Ellipsis title={idea.name}>
                      <MetricTip id="name">{idea.name}</MetricTip>
                    </Ellipsis>
                  </td>
                  <td
                    className="hidden max-w-0 overflow-hidden px-2 py-1.5 text-terminal-muted lg:table-cell"
                    style={colBox(groupW)}
                    title={groupTitle(idea) || undefined}
                  >
                    <Ellipsis title={groupTitle(idea)}>
                      <MetricTip id="ideaGroup">{idea.groupName}</MetricTip>
                      {idea.universeThemeName ? (
                        <>
                          <span className="text-terminal-dim"> · </span>
                          <MetricTip id="universeTheme">{idea.universeThemeName}</MetricTip>
                        </>
                      ) : null}
                    </Ellipsis>
                  </td>
                  <ThemeTd idea={idea} catalog={catalog} width={themeW} />
                  <td
                    className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-terminal-fg"
                    style={colBox(widthOf('price'))}
                  >
                    <MetricTip id="price">{fmtPrice(idea.price)}</MetricTip>
                  </td>
                  <td
                    className={`whitespace-nowrap px-2 py-1.5 text-right font-mono ${pctClass(idea.dayPct)}`}
                    style={colBox(widthOf('dayPct'))}
                  >
                    <MetricTip id="dayPct">{fmtPct(idea.dayPct)}</MetricTip>
                  </td>
                  <td
                    className={`whitespace-nowrap px-2 py-1.5 text-right font-mono ${
                      idea.rvol >= KYLE_SCORE_CONFIG.rvolHigh ? 'text-terminal-amber' : 'text-terminal-fg'
                    }`}
                    style={colBox(widthOf('rvol'))}
                  >
                    <RvolReadout
                      idea={idea}
                      className={
                        idea.rvol >= KYLE_SCORE_CONFIG.rvolHigh ? 'text-terminal-amber' : 'text-terminal-fg'
                      }
                    />
                  </td>
                  <td
                    className="hidden whitespace-nowrap px-2 py-1.5 text-right font-mono text-terminal-fg lg:table-cell"
                    style={colBox(widthOf('adr'))}
                  >
                    <MetricTip id="adrPct">{idea.adrPct.toFixed(1)}%</MetricTip>
                  </td>
                  <td
                    className={`whitespace-nowrap px-2 py-1.5 text-right font-mono ${extensionAdr50Class(idea.extensionAdr50)}`}
                    style={colBox(widthOf('ext50'))}
                  >
                    <MetricTip
                      id="extensionAdr50"
                      extra={`${formatExtensionAdr50(idea.extensionAdr50)} ADR from 50 SMA`}
                    >
                      {formatExtensionAdr50(idea.extensionAdr50)}
                    </MetricTip>
                  </td>
                  <td
                    className={`hidden whitespace-nowrap px-2 py-1.5 text-right font-mono lg:table-cell ${
                      Math.abs(idea.pctFrom52wHigh) <= NEAR_ATH_MAX_PCT
                        ? 'text-terminal-green'
                        : 'text-terminal-muted'
                    }`}
                    style={colBox(widthOf('hi52'))}
                  >
                    <MetricTip id="pctFrom52wHigh">{fmtPct(idea.pctFrom52wHigh)}</MetricTip>
                  </td>
                  <td className="hidden whitespace-nowrap px-2 py-1.5 xl:table-cell" style={colBox(widthOf('trend'))}>
                    <TrendBadges idea={idea} nowrap />
                  </td>
                  <td
                    className={`hidden whitespace-nowrap px-2 py-1.5 text-right font-mono xl:table-cell ${pctClass(idea.priorRunPct)}`}
                    style={colBox(widthOf('priorRun'))}
                  >
                    <MetricTip id="priorRunPct">{fmtPct(idea.priorRunPct, 0)}</MetricTip>
                  </td>
                  <td
                    className="hidden whitespace-nowrap px-2 py-1.5 text-right font-mono text-terminal-muted xl:table-cell"
                    style={colBox(widthOf('tight'))}
                  >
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
                  <td
                    className={`hidden whitespace-nowrap px-2 py-1.5 text-right font-mono xl:table-cell ${pctClass(idea.perf1M)}`}
                    style={colBox(widthOf('m1'))}
                  >
                    <MetricTip id="perf1m">{fmtPct(idea.perf1M, 0)}</MetricTip>
                  </td>
                  <td
                    className={`hidden whitespace-nowrap px-2 py-1.5 text-right font-mono xl:table-cell ${pctClass(idea.perf3M)}`}
                    style={colBox(widthOf('m3'))}
                  >
                    <MetricTip id="perf3m">{fmtPct(idea.perf3M, 0)}</MetricTip>
                  </td>
                  <td
                    className="hidden whitespace-nowrap px-2 py-1.5 text-right font-mono text-terminal-muted xl:table-cell"
                    style={colBox(widthOf('dolVol'))}
                  >
                    <MetricTip id="dolVol">{fmtDollarVol(idea.dollarVolume || idea.avgDollarVol)}</MetricTip>
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-center" style={colBox(widthOf('score'))}>
                    <KyleStars score={idea.kyleScore} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-center" style={colBox(widthOf('grade'))}>
                    <GradeReadout idea={idea} />
                  </td>
                  <td
                    className={`sticky right-0 z-[5] whitespace-nowrap px-2 py-1.5 ${highlight || 'bg-terminal-panel'}`}
                    style={{ right: 0, ...colBox(earnW) }}
                  >
                    <EarningsBadge idea={idea} />
                  </td>
                  <td className="hidden truncate px-2 py-1.5 xl:table-cell" style={colBox(widthOf('catalyst'))}>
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
