import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import { useSplitLayout } from '../hooks/useSplitLayout'
import {
  escClosesSheet,
  formatNarrowRow,
  isTypingTarget,
  narrowListShowsRvol,
} from '../lib/splitLayout'
import { stepTickerIndex, tickerListPosition } from '../lib/tickerListNav'
import type { LiquidityFilters } from '../lib/liquidityFilters'
import type { IdeaFilters, TradingIdea } from '../types'
import type { IdeaGroupRank } from '../lib/groupPeriod'
import { fmtPct, fmtPrice, pctClass } from '../utils/format'
import { DetailDrawer } from './DetailDrawer'
import { ResizeHandle } from './ResizeHandle'
import { ThemeBadges } from './ThemeBadges'

const DailyChartPanel = lazy(() => import('./DailyChartPanel'))

interface Props {
  idea: TradingIdea
  /** Ideas in the order currently shown in the results table. */
  ideas: readonly TradingIdea[]
  onSelectTicker: (ticker: string) => void
  onClose: () => void
  source?: 'live' | 'demo'
  isPinned?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
  /** Selected idea's group rank on the Leading groups period. */
  groupRank?: IdeaGroupRank | null
  /** IdeaFilters currently applied to the visible table (scan or group view). */
  filters: IdeaFilters
  /** Shared liquidity toggles the table uses. */
  liquidity: LiquidityFilters
  /** Server pre-market clock. Same value the Gap column uses. */
  premarketNowMs?: number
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

export function SplitDetailSheet({
  idea,
  ideas,
  onSelectTicker,
  onClose,
  source = 'live',
  isPinned,
  onTogglePin,
  groupRank,
  filters,
  liquidity,
  premarketNowMs = 0,
}: Props) {
  const [listOpen, setListOpen] = useState(true)
  const { list, panel, resizeList, resizeDivider } = useSplitLayout(listOpen)
  const tickers = useMemo(() => ideas.map((row) => row.ticker), [ideas])
  const showRvol = narrowListShowsRvol(list)

  const tickersRef = useRef(tickers)
  const tickerRef = useRef(idea.ticker)
  const onCloseRef = useRef(onClose)
  const onSelectRef = useRef(onSelectTicker)
  const selectedRowRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    tickersRef.current = tickers
    tickerRef.current = idea.ticker
    onCloseRef.current = onClose
    onSelectRef.current = onSelectTicker
  }, [tickers, idea.ticker, onClose, onSelectTicker])

  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [idea.ticker, listOpen])

  const close = () => {
    const ticker = idea.ticker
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
    const root = document.documentElement
    const body = document.body
    const mq = window.matchMedia('(max-width: 1023px)')
    const apply = () => {
      const locked = mq.matches
      root.classList.toggle('qm-detail-open', locked)
      body.classList.toggle('qm-detail-open', locked)
    }
    apply()
    mq.addEventListener('change', apply)
    return () => {
      mq.removeEventListener('change', apply)
      root.classList.remove('qm-detail-open')
      body.classList.remove('qm-detail-open')
    }
  }, [])

  const position = tickerListPosition(tickers, idea.ticker)
  const arrowsClass = listOpen ? 'lg:hidden' : ''

  return (
    <aside
      className="qm-split-sheet"
      style={{
        ['--split-list' as string]: `${list}px`,
        ['--split-panel' as string]: `${panel}px`,
      }}
      role="dialog"
      aria-modal="false"
      aria-label={`${idea.ticker} chart and details`}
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
                        const idx = stepTickerIndex(tickers, idea.ticker, -1)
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
                        const idx = stepTickerIndex(tickers, idea.ticker, 1)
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
                  {idea.ticker}
                </div>
                {tickers.length > 1 && position.index >= 0 ? (
                  <span className="shrink-0 font-mono text-[11px] text-terminal-dim">
                    {position.index + 1} / {tickers.length}
                  </span>
                ) : null}
                <span className="shrink-0 font-mono text-sm text-terminal-fg lg:hidden">
                  {fmtPrice(idea.price)}
                </span>
                <span className={`shrink-0 font-mono text-sm lg:hidden ${pctClass(idea.dayPct)}`}>
                  {fmtPct(idea.dayPct)}
                </span>
              </div>
              <div className="truncate text-xs text-terminal-muted">{idea.name}</div>
              <ThemeBadges themes={idea.themes} subthemes={idea.subthemes} />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                className="hidden min-h-11 min-w-11 items-center justify-center rounded text-terminal-dim hover:bg-terminal-elevated hover:text-terminal-fg lg:inline-flex"
                aria-pressed={listOpen}
                aria-label={listOpen ? 'Hide ticker list' : 'Show ticker list'}
                onClick={() => setListOpen((open) => !open)}
              >
                {listOpen ? <PanelLeftClose className="h-5 w-5" /> : <PanelLeftOpen className="h-5 w-5" />}
              </button>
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
            {listOpen ? (
              <div className="qm-split-list" role="listbox" aria-label="Scan results">
                {ideas.map((row) => {
                  const selected = row.ticker === idea.ticker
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
            {listOpen ? (
              <ResizeHandle variant="panel" label="Resize ticker list" onDelta={resizeList} />
            ) : null}
            <div className="qm-split-chart">
              <Suspense
                fallback={
                  <div className="flex h-full min-h-[280px] flex-1 items-center justify-center bg-terminal-bg text-sm text-terminal-muted">
                    Loading chart…
                  </div>
                }
              >
                <DailyChartPanel
                  symbol={idea.ticker}
                  name={idea.name}
                  price={idea.price}
                  dayPct={idea.dayPct}
                />
              </Suspense>
            </div>
            <ResizeHandle
              variant="panel"
              label="Resize chart and details"
              onDelta={resizeDivider}
            />
            <div className="qm-split-panel">
              <DetailDrawer
                idea={idea}
                source={source}
                isPinned={isPinned?.(idea.ticker) ?? false}
                onTogglePin={onTogglePin ? () => onTogglePin(idea.ticker) : undefined}
                groupRank={groupRank}
                filters={filters}
                liquidity={liquidity}
                nowMs={premarketNowMs}
              />
            </div>
          </div>
        </div>
      </div>
    </aside>
  )
}
