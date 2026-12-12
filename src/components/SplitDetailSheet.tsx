import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import { useSplitLayout } from '../hooks/useSplitLayout'
import { DEFAULT_LIQUIDITY_FILTERS, type LiquidityFilters } from '../lib/liquidityFilters'
import {
  escClosesSheet,
  formatNarrowRow,
  isTypingTarget,
  narrowListShowsRvol,
} from '../lib/splitLayout'
import { normalizeTickerList, stepTickerIndex, tickerListPosition } from '../lib/tickerListNav'
import type { IdeaGroupRank } from '../lib/groupPeriod'
import { DEFAULT_FILTERS, type IdeaFilters, type TradingIdea } from '../types'
import { fmtPct, fmtPrice, pctClass } from '../utils/format'
import { DetailDrawer } from './DetailDrawer'
import { MetricTip } from './MetricTip'
import { ResizeHandle } from './ResizeHandle'
import { ThemeBadges } from './ThemeBadges'
import { WatchlistPinButton } from './WatchlistPinButton'

const DailyChartPanel = lazy(() => import('./DailyChartPanel'))

interface Props {
  /** Null while metrics are loading or unavailable. Never pass invented numbers. */
  idea: TradingIdea | null
  /** Ideas in the order currently shown in the results table. */
  ideas: readonly TradingIdea[]
  /**
   * Narrow scan-results list. Scanner leaves this on.
   * Market Pulse passes false: there is no scan list, only optional prev/next.
   */
  scanList?: boolean
  /** Prev/next order when `scanList` is false (a pulse member list). */
  navTickers?: readonly string[]
  /** Header ticker while `idea` is null. */
  pendingTicker?: string
  pendingName?: string
  /** Ignored when `idea` is set. */
  detailStatus?: 'loading' | 'unavailable'
  /**
   * `overlay` covers the module (scanner). `dock` is an in-flow right pane
   * from 1024px up and the same full-screen sheet below that.
   */
  placement?: 'overlay' | 'dock'
  /** Dock pane width. The overlay sheet fits itself to the viewport. */
  frameWidth?: number
  onSelectTicker: (ticker: string) => void
  onClose: () => void
  source?: 'live' | 'demo'
  isPinned?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
  /** Selected idea's group rank on the Leading groups period. */
  groupRank?: IdeaGroupRank | null
  /** IdeaFilters currently applied to the visible table (scan or group view). */
  filters?: IdeaFilters
  /** Shared liquidity toggles the table uses. */
  liquidity?: LiquidityFilters
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function visibleIdeaRow(ticker: string): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const nodes = document.querySelectorAll<HTMLElement>(`[data-idea-ticker="${cssEscape(ticker)}"]`)
  for (const el of nodes) {
    if (el.getClientRects().length > 0) return el
  }
  return null
}

/** Several sheets can be mounted (scanner stays up under Market Pulse). */
let mobileDetailSheets = 0

function syncMobileDetailLock(narrow: boolean): void {
  const locked = narrow && mobileDetailSheets > 0
  document.documentElement.classList.toggle('qm-detail-open', locked)
  document.body.classList.toggle('qm-detail-open', locked)
}

export function SplitDetailSheet({
  idea,
  ideas,
  scanList = true,
  navTickers,
  pendingTicker,
  pendingName,
  detailStatus,
  placement = 'overlay',
  frameWidth,
  onSelectTicker,
  onClose,
  source = 'live',
  isPinned,
  onTogglePin,
  groupRank,
  filters = DEFAULT_FILTERS,
  liquidity = DEFAULT_LIQUIDITY_FILTERS,
}: Props) {
  const [listOpen, setListOpen] = useState(true)
  const listShown = scanList && listOpen
  const { list, panel, resizeList, resizeDivider } = useSplitLayout(
    listShown,
    placement === 'dock' ? frameWidth : undefined,
  )
  const displayTicker = idea?.ticker ?? pendingTicker ?? ''
  const displayName = idea?.name ?? pendingName ?? ''
  const tickers = useMemo(() => {
    if (scanList) return ideas.map((row) => row.ticker)
    const fromNav = normalizeTickerList(navTickers)
    if (fromNav.length) return fromNav
    const one = displayTicker.trim().toUpperCase()
    return one ? [one] : []
  }, [scanList, ideas, navTickers, displayTicker])
  const showRvol = narrowListShowsRvol(list)

  const tickersRef = useRef(tickers)
  const tickerRef = useRef(displayTicker)
  const onCloseRef = useRef(onClose)
  const onSelectRef = useRef(onSelectTicker)
  const selectedRowRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    tickersRef.current = tickers
    tickerRef.current = displayTicker
    onCloseRef.current = onClose
    onSelectRef.current = onSelectTicker
  }, [tickers, displayTicker, onClose, onSelectTicker])

  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [displayTicker, listShown])

  const close = () => {
    const ticker = displayTicker
    onClose()
    requestAnimationFrame(() => {
      visibleIdeaRow(ticker)?.focus()
    })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return
        if (!escClosesSheet(e.target)) return
        e.preventDefault()
        const ticker = tickerRef.current
        onCloseRef.current()
        requestAnimationFrame(() => {
          visibleIdeaRow(ticker)?.focus()
        })
        return
      }
      if (
        e.key !== 'ArrowUp' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowRight'
      ) {
        return
      }
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (isTypingTarget(e.target)) return
      const direction: 1 | -1 = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
      const idx = stepTickerIndex(tickersRef.current, tickerRef.current, direction)
      if (idx < 0) return
      e.preventDefault()
      const next = tickersRef.current[idx]
      if (!next || next === tickerRef.current) return
      tickerRef.current = next
      onSelectRef.current(next)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    mobileDetailSheets += 1
    const mq = window.matchMedia('(max-width: 1023px)')
    const apply = () => syncMobileDetailLock(mq.matches)
    apply()
    mq.addEventListener('change', apply)
    return () => {
      mobileDetailSheets = Math.max(0, mobileDetailSheets - 1)
      mq.removeEventListener('change', apply)
      syncMobileDetailLock(mq.matches)
    }
  }, [])

  const position = tickerListPosition(tickers, displayTicker)
  const arrowsClass = listShown ? 'lg:hidden' : ''
  const metricsNote =
    detailStatus === 'unavailable' ? 'Metrics unavailable' : 'Loading metrics…'

  return (
    <aside
      className={placement === 'dock' ? 'qm-split-sheet qm-split-sheet--dock' : 'qm-split-sheet'}
      style={{
        ['--split-list' as string]: `${list}px`,
        ['--split-panel' as string]: `${panel}px`,
        ...(placement === 'dock'
          ? { ['--pulse-dock' as string]: `${Math.round(frameWidth ?? 0)}px` }
          : {}),
      }}
      role="dialog"
      aria-modal="false"
      aria-label={`${displayTicker} chart and details`}
    >
      <div className="flex w-full min-w-0 flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
        <div className="flex min-w-0 flex-1 flex-col lg:min-h-0">
          <header className="qm-split-header sticky top-0 z-10 flex shrink-0 items-center gap-2 border-b border-terminal-border bg-terminal-panel px-3 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="qm-split-title flex items-center gap-1">
                {tickers.length > 1 ? (
                  <>
                    <button
                      type="button"
                      aria-label="Previous ticker"
                      disabled={position.index <= 0}
                      className={`rounded px-1 py-0.5 text-terminal-dim hover:bg-terminal-elevated hover:text-terminal-fg disabled:opacity-30 ${arrowsClass}`}
                      onClick={() => {
                        const idx = stepTickerIndex(tickers, displayTicker, -1)
                        if (idx < 0) return
                        const next = tickers[idx]
                        if (next) onSelectTicker(next)
                      }}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Next ticker"
                      disabled={position.index >= tickers.length - 1}
                      className={`rounded px-1 py-0.5 text-terminal-dim hover:bg-terminal-elevated hover:text-terminal-fg disabled:opacity-30 ${arrowsClass}`}
                      onClick={() => {
                        const idx = stepTickerIndex(tickers, displayTicker, 1)
                        if (idx < 0) return
                        const next = tickers[idx]
                        if (next) onSelectTicker(next)
                      }}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </>
                ) : null}
                <div className="truncate font-mono text-base font-bold text-terminal-fg">
                  {displayTicker}
                </div>
                {tickers.length > 1 && position.index >= 0 ? (
                  <span className="shrink-0 font-mono text-[11px] text-terminal-dim">
                    {position.index + 1} / {tickers.length}
                  </span>
                ) : null}
                {idea ? (
                  <span className="shrink-0 font-mono text-sm text-terminal-fg lg:hidden">
                    {fmtPrice(idea.price)}
                  </span>
                ) : null}
                {idea ? (
                  <span className={`shrink-0 font-mono text-sm lg:hidden ${pctClass(idea.dayPct)}`}>
                    {fmtPct(idea.dayPct)}
                  </span>
                ) : null}
              </div>
              <div className="truncate text-xs text-terminal-muted">{displayName}</div>
              {idea ? <ThemeBadges themes={idea.themes} subthemes={idea.subthemes} /> : null}
              {idea?.outsideScan ? (
                <div className="mt-0.5">
                  <MetricTip
                    id="outsideScan"
                    className="rounded px-1 text-[9px] font-normal uppercase tracking-wide text-terminal-dim"
                  >
                    outside scanned groups
                  </MetricTip>
                </div>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {scanList ? (
                <button
                  type="button"
                  className="hidden min-h-11 min-w-11 items-center justify-center rounded text-terminal-dim hover:bg-terminal-elevated hover:text-terminal-fg lg:inline-flex"
                  aria-pressed={listOpen}
                  aria-label={listOpen ? 'Hide ticker list' : 'Show ticker list'}
                  onClick={() => setListOpen((open) => !open)}
                >
                  {listOpen ? <PanelLeftClose className="h-5 w-5" /> : <PanelLeftOpen className="h-5 w-5" />}
                </button>
              ) : null}
              <button
                type="button"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-terminal-dim hover:bg-terminal-elevated hover:text-terminal-fg"
                aria-label="Close chart and details"
                onClick={close}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </header>

          <div className="qm-split-body">
            {listShown ? (
              <div className="qm-split-list" role="listbox" aria-label="Scan results">
                {ideas.map((row) => {
                  const selected = row.ticker === displayTicker
                  const text = formatNarrowRow(row, showRvol)
                  return (
                    <button
                      key={row.ticker}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-idea-ticker={row.ticker}
                      ref={selected ? selectedRowRef : undefined}
                      onClick={() => onSelectTicker(row.ticker)}
                      className={`flex w-full items-center gap-1.5 px-2 py-1 text-left text-[11px] ${
                        selected
                          ? 'bg-terminal-blue/15 text-terminal-fg'
                          : 'text-terminal-muted hover:bg-terminal-elevated'
                      }`}
                    >
                      <span className="w-12 shrink-0 truncate font-mono font-semibold text-terminal-fg">
                        {text.ticker}
                      </span>
                      <span className="ml-auto shrink-0 font-mono">{text.price}</span>
                      <span className={`w-12 shrink-0 text-right font-mono ${pctClass(row.dayPct)}`}>
                        {text.dayPct}
                      </span>
                      {text.rvol ? (
                        <span className="w-10 shrink-0 text-right font-mono text-terminal-dim">
                          {text.rvol}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
            {listShown ? (
              <ResizeHandle variant="panel" label="Resize ticker list" onDelta={resizeList} />
            ) : null}
            <div className="qm-split-chart">
              {displayTicker ? (
                <Suspense
                  fallback={
                    <div className="flex h-full min-h-[280px] flex-1 items-center justify-center bg-terminal-bg text-sm text-terminal-muted">
                      Loading chart…
                    </div>
                  }
                >
                  <DailyChartPanel
                    symbol={displayTicker}
                    name={displayName || undefined}
                    price={idea ? idea.price : null}
                    dayPct={idea ? idea.dayPct : null}
                  />
                </Suspense>
              ) : (
                <div className="flex h-full min-h-[280px] flex-1 items-center justify-center bg-terminal-bg text-sm text-terminal-muted">
                  Loading chart…
                </div>
              )}
            </div>
            <ResizeHandle
              variant="panel"
              label="Resize chart and details"
              onDelta={resizeDivider}
            />
            <div className="qm-split-panel">
              {idea ? (
                <DetailDrawer
                  idea={idea}
                  source={source}
                  isPinned={isPinned?.(idea.ticker) ?? false}
                  onTogglePin={onTogglePin ? () => onTogglePin(idea.ticker) : undefined}
                  groupRank={groupRank}
                  filters={filters}
                  liquidity={liquidity}
                />
              ) : (
                <div className="flex flex-col gap-3 bg-terminal-panel px-4 py-4" aria-busy={detailStatus !== 'unavailable'}>
                  <p className="text-sm text-terminal-muted">{metricsNote}</p>
                  {displayTicker ? (
                    <WatchlistPinButton
                      ticker={displayTicker}
                      isPinned={isPinned}
                      isOnWatchlist={isPinned}
                      onTogglePin={onTogglePin}
                    />
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </aside>
  )
}
