import { useEffect, useState } from 'react'
import { MetricTip } from '../components/MetricTip'
import { BreadthSummaryPanel } from '../components/BreadthSummaryPanel'
import { BREADTH_OPEN_REFRESH_MS, breadthRefreshWhileVisible } from '../lib/breadthRefresh'
import { formatDateTimeZoned } from '../lib/dateFormat'
import type { MetricId } from '../lib/metricDefinitions'
import { BREADTH_BANDS, cellTone, scaledThreshold, splitShares, type BreadthColumn, type BreadthRow, type Tone } from '../lib/breadth'
import { breadthViewModel, type BreadthClientJob, type BreadthClientResponse } from '../lib/breadthState'

interface BreadthResponse extends BreadthClientResponse {
  result: {
    generatedAt: string
    runtimeMs: number
    requests: number
    tickers: number
    failed: number
    rows: BreadthRow[]
  } | null
  job: BreadthClientJob & { startedAt?: string; error?: string }
}

const TONE_CLASS: Record<Exclude<Tone, null>, string> = {
  'strong-green': 'bg-[#1f6f43] text-white',
  green: 'bg-terminal-green-dim text-terminal-green',
  red: 'bg-terminal-red-dim text-terminal-red',
  'strong-red': 'bg-[#8a2a31] text-white',
  amber: 'bg-terminal-amber-dim text-terminal-amber',
}

/** Stockbee's full column names, shown in the header tooltip (visible labels are abbreviated). */
const FULL_LABEL: Record<BreadthColumn | 'universe', string> = {
  up4: 'Stocks Up 4%+ Today',
  down4: 'Stocks Down 4%+ Today',
  ratio5: '5 Day Ratio',
  ratio10: '10 Day Ratio',
  up25q: 'Up 25%+ Quarter',
  down25q: 'Down 25%+ Quarter',
  up25m: 'Up 25%+ Month',
  down25m: 'Down 25%+ Month',
  up50m: 'Up 50%+ Month',
  down50m: 'Down 50%+ Month',
  up13x34: 'Up 13%+ in 34 Days',
  down13x34: 'Down 13%+ in 34 Days',
  atrExt10: '10x ATR Extension',
  pctAbove50: '% above 50-day SMA',
  pctAbove200: '% above 200-day SMA',
  universe: 'Universe',
}

const METRIC_OF: Record<BreadthColumn | 'universe', MetricId> = {
  up4: 'breadthUp4',
  down4: 'breadthDown4',
  ratio5: 'breadthRatio5',
  ratio10: 'breadthRatio10',
  up25q: 'breadthUp25q',
  down25q: 'breadthDown25q',
  up25m: 'breadthUp25m',
  down25m: 'breadthDown25m',
  up50m: 'breadthUp50m',
  down50m: 'breadthDown50m',
  up13x34: 'breadthUp13x34',
  down13x34: 'breadthDown13x34',
  atrExt10: 'breadthAtrExt',
  pctAbove50: 'breadthAbove50',
  pctAbove200: 'breadthAbove200',
  universe: 'breadthUniverse',
}

/** Dark-theme band tints (reference: yellow / green / purple / blue). */
const BAND_CLASS: Record<(typeof BREADTH_BANDS)[number]['tone'], string> = {
  primary: 'bg-terminal-amber-dim text-terminal-amber border-terminal-amber/40',
  secondary: 'bg-terminal-green-dim text-terminal-green border-terminal-green/40',
  atr: 'bg-[#2b2140] text-[#c4a7ff] border-[#c4a7ff]/40',
  ma: 'bg-[#16283d] text-terminal-blue border-terminal-blue/40',
  none: 'border-transparent',
}

const COLUMNS: { key: BreadthColumn | 'universe'; label: string; title: string; fmt?: 'ratio' | 'pct' }[] = [
  { key: 'up4', label: 'Up 4% Today', title: 'Close ≥ +4% vs prior close (in brackets: also on higher volume than the prior day)' },
  { key: 'down4', label: 'Dn 4% Today', title: 'Close ≤ −4% vs prior close (in brackets: also on higher volume than the prior day)' },
  { key: 'ratio5', label: '5D Ratio', title: 'Σ up-4% ÷ Σ down-4% over the last 5 sessions', fmt: 'ratio' },
  { key: 'ratio10', label: '10D Ratio', title: 'Σ up-4% ÷ Σ down-4% over the last 10 sessions', fmt: 'ratio' },
  { key: 'up25q', label: 'Up 25% Qtr', title: 'Close ≥ +25% vs 65 sessions ago' },
  { key: 'down25q', label: 'Dn 25% Qtr', title: 'Close ≤ −25% vs 65 sessions ago' },
  { key: 'up25m', label: 'Up 25% Mo', title: 'Close ≥ +25% vs 21 sessions ago' },
  { key: 'down25m', label: 'Dn 25% Mo', title: 'Close ≤ −25% vs 21 sessions ago' },
  { key: 'up50m', label: 'Up 50% Mo', title: 'Close ≥ +50% vs 21 sessions ago' },
  { key: 'down50m', label: 'Dn 50% Mo', title: 'Close ≤ −50% vs 21 sessions ago' },
  { key: 'up13x34', label: 'Up 13% 34D', title: 'Close ≥ +13% vs 34 calendar days ago' },
  { key: 'down13x34', label: 'Dn 13% 34D', title: 'Close ≤ −13% vs 34 calendar days ago' },
  { key: 'atrExt10', label: '10x ATR', title: '(Close − SMA50) ÷ ATR14 ≥ 10' },
  { key: 'pctAbove50', label: '>50dma', title: '% of stocks closing above their 50-day SMA', fmt: 'pct' },
  { key: 'pctAbove200', label: '>200dma', title: '% of stocks closing above their 200-day SMA', fmt: 'pct' },
  { key: 'universe', label: 'Univ.', title: 'Stocks passing the filter that day (price ≥ $5, 20d avg $vol ≥ $5M) — the base for every count and ratio; the Computed line’s larger number is all tickers fetched' },
]

function fmt(v: number | null | undefined, kind?: 'ratio' | 'pct'): string {
  if (v == null) return '—'
  if (!Number.isFinite(v)) return '∞'
  if (kind === 'ratio') return v.toFixed(2)
  if (kind === 'pct') return `${v.toFixed(1)}%`
  return String(v)
}

/**
 * One continuous two-colour bar. Segment widths are left / (left + right), so
 * green and red always meet with no gap; labels sit on their own row above.
 */
function SplitBar({
  leftLabel,
  rightLabel,
  left,
  right,
  note,
}: {
  leftLabel: string
  rightLabel: string
  left: number
  right: number
  note?: string
}) {
  const { leftPct, rightPct } = splitShares(left, right)
  const empty = left + right === 0
  return (
    <div className="w-[200px] max-w-full shrink-0" title={note ? `${note} · ${leftLabel} ${left.toLocaleString('en-US')} / ${rightLabel} ${right.toLocaleString('en-US')}` : undefined}>
      <div className="mb-0.5 flex items-baseline justify-between gap-2 whitespace-nowrap text-[10px] leading-tight">
        <span className="text-terminal-green">
          {leftLabel} {leftPct.toFixed(1)}%
        </span>
        <span className="text-right text-terminal-red">
          {rightLabel} {rightPct.toFixed(1)}%
        </span>
      </div>
      <div
        role="img"
        aria-label={`${leftLabel} ${left}, ${rightLabel} ${right}`}
        className="flex h-1.5 w-full overflow-hidden rounded-sm bg-terminal-elevated"
      >
        {empty ? null : (
          <>
            <div className="h-full bg-terminal-green" style={{ width: `${leftPct}%` }} />
            <div className="h-full bg-terminal-red" style={{ width: `${rightPct}%` }} />
          </>
        )}
      </div>
    </div>
  )
}

export function BreadthModule() {
  const [data, setData] = useState<BreadthResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    fetch('/api/breadth')
      .then(async (r) => {
        const body = (await r.json()) as BreadthResponse & { error?: string }
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`)
        if (alive) {
          setData(body)
          setError(null)
        }
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : 'Request failed'))
    return () => {
      alive = false
    }
  }, [tick])

  const running = data?.job.status === 'running'
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setTick((n) => n + 1), 3000)
    return () => clearInterval(t)
  }, [running])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1)
    }
    document.addEventListener('visibilitychange', onVisibility)
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (breadthRefreshWhileVisible(Date.now())) setTick((n) => n + 1)
    }, BREADTH_OPEN_REFRESH_MS)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(timer)
    }
  }, [])

  const recompute = async () => {
    try {
      const r = await fetch('/api/breadth/recompute', { method: 'POST' })
      setData((await r.json()) as BreadthResponse)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed')
    }
  }

  const view = breadthViewModel(data)
  const latest = view.barRow
  const computedAt = data?.result?.generatedAt ? formatDateTimeZoned(data.result.generatedAt) : null
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-terminal-panel">
      {/* Column on narrow screens so the title, bars and badge wrap instead of overlapping. */}
      <div className="flex shrink-0 flex-col gap-y-1.5 border-b border-terminal-border px-2 py-1.5 sm:px-3 lg:grid lg:grid-cols-[auto_minmax(0,1fr)_auto] lg:items-center lg:gap-x-4 lg:gap-y-1">
        <h2 className="text-sm font-semibold text-terminal-fg">Market Monitor</h2>
        {/* Compact bars, centred like the reference. Bound to the newest row that has real numbers. */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3 sm:gap-6 lg:justify-center">
        {latest ? (
          <>
            <SplitBar
              leftLabel="Advancing"
              rightLabel="Declining"
              left={latest.advancing}
              right={latest.declining}
              note={`${latest.date}: all ${(latest.listed ?? latest.universe).toLocaleString('en-US')} listed stocks (unfiltered), ${(latest.listed ?? latest.universe) - latest.advancing - latest.declining} unchanged`}
            />
            <SplitBar
              leftLabel="New High"
              rightLabel="New Low"
              left={latest.newHighs}
              right={latest.newLows}
              note={`${latest.date}: 52-week highs vs lows, all listed stocks (unfiltered)`}
            />
          </>
        ) : null}
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-[11px] text-terminal-dim lg:justify-end">
          {view.showBadge ? (
            <span
              className="whitespace-nowrap rounded border border-terminal-amber/40 bg-terminal-amber-dim px-1.5 py-0.5 text-[10px] text-terminal-amber sm:text-[11px]"
              title={view.badgeTitle}
            >
              {view.badgeText}
            </span>
          ) : null}
          {data?.job.status === 'error' ? <span className="text-terminal-red">Job failed: {data.job.error}</span> : null}
          {data?.result ? (
            <span className="min-w-0 break-words" title={`${data.result.requests} Yahoo requests · ${data.result.failed} failed · ${(data.result.runtimeMs / 1000).toFixed(0)}s`}>
              {computedAt ? `Computed ${computedAt} · ` : null}
              <span title="Tickers requested from Yahoo (all listed common stocks) · stocks with a bar on the latest day (Advancing/Declining and New High/Low use these) · stocks passing price ≥ $5 and 20-day avg $vol ≥ $5M (the Univ. column; every count and ratio in the table uses these)">
                {data.result.tickers.toLocaleString('en-US')} fetched
                {latest?.listed ? ` · ${latest.listed.toLocaleString('en-US')} listed` : ''}
                {latest ? ` · ${latest.universe.toLocaleString('en-US')} in filter` : ''}
              </span>
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void recompute()}
            disabled={running}
            className="shrink-0 rounded border border-terminal-border-bright px-2 py-0.5 text-terminal-fg hover:border-terminal-blue disabled:opacity-50"
          >
            Force Recompute
          </button>
        </div>
      </div>
      {error ? <div className="px-3 py-1 text-xs text-terminal-red">{error}</div> : null}
      {view.phase !== 'ready' ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-terminal-muted">
          {view.phase === 'building'
            ? `Building breadth from Yahoo daily bars for ${data!.job.total} stocks (one request each). This takes a few minutes.`
            : view.phase === 'empty'
              ? 'No breadth data yet. Use Force Recompute.'
              : 'Loading…'}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="min-h-0 shrink overflow-auto max-lg:flex-1">
          {/* Auto-width: columns size to content; narrow screens scroll horizontally. */}
          <table className="w-max border-collapse text-[12px]">
            <thead className="sticky top-0 z-10 bg-terminal-panel">
              <tr className="text-[10px] font-semibold uppercase tracking-wide">
                <th className="px-1.5" />
                {BREADTH_BANDS.map((b) => (
                  <th
                    key={b.tone}
                    colSpan={b.keys.length}
                    className={`whitespace-nowrap border-b-2 border-x border-x-terminal-panel px-1.5 py-0.5 text-center ${BAND_CLASS[b.tone]}`}
                  >
                    {b.label}
                  </th>
                ))}
              </tr>
              <tr className="border-b border-terminal-border text-[10px] uppercase text-terminal-dim">
                <th className="whitespace-nowrap px-1.5 py-1 text-left font-medium">
                  <MetricTip id="breadthDate">Date</MetricTip>
                </th>
                {COLUMNS.map((c) => (
                  <th key={c.key} className="whitespace-nowrap px-1.5 py-1 text-right font-medium">
                    {/* One-line header: the column is as wide as its label. Tooltip explains the calculation. */}
                    <MetricTip id={METRIC_OF[c.key]} extra={FULL_LABEL[c.key]}>
                      {c.label}
                    </MetricTip>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {view.rows.map((viewRow) => (
                <tr key={viewRow.key} className="border-b border-terminal-border/50">
                  <td className="whitespace-nowrap px-1.5 py-0.5 text-terminal-muted">
                    {viewRow.date}
                    {viewRow.note ? <span className="ml-1 text-[10px] text-terminal-amber">{viewRow.note}</span> : null}
                  </td>
                  {viewRow.placeholder ? (
                    COLUMNS.map((c) => (
                      <td key={c.key} className="whitespace-nowrap px-1.5 py-0.5 text-right text-terminal-dim">
                        —
                      </td>
                    ))
                  ) : (
                    COLUMNS.map((c) => {
                      const r = viewRow.data!
                      const tone = c.key === 'universe' ? null : cellTone(c.key, r)
                      return (
                        <td key={c.key} className={`whitespace-nowrap px-1.5 py-0.5 text-right ${tone ? TONE_CLASS[tone] : 'text-terminal-fg'}`}>
                          {(c.key === 'up4' || c.key === 'down4') && typeof r[c.key === 'up4' ? 'up4Price' : 'down4Price'] === 'number' ? (
                            <>
                              {r[c.key === 'up4' ? 'up4Price' : 'down4Price']}
                              <span className="ml-1 opacity-70">({r[c.key]})</span>
                            </>
                          ) : (
                            fmt(r[c.key] as number | null, c.fmt)
                          )}
                        </td>
                      )
                    })
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <BreadthSummaryPanel snapshot={data?.result?.generatedAt ?? null} />
        </div>
      )}
      <footer className="shrink-0 border-t border-terminal-border px-3 py-1 text-[10px] leading-snug text-terminal-dim">
        Universe: all US-listed common stocks (Nasdaq Trader lists; Finviz snapshot fallback), price ≥ $5 and 20-day avg $ volume ≥ $5M per day; the Advancing/Declining and New High/Low bars use every listed stock unfiltered. Up/Down 4%: price-only, volume-rule count in brackets. Yahoo daily bars (2y); completed sessions are kept and shown while today recalculates. Only the current session and any missing day are recomputed.
        Colours: Up/Down 4% strong at ≥ {latest ? scaledThreshold(300, latest.universe) : '—'} (Stockbee's 300 scaled to this universe
        from ~6,000); 5/10-day ratio ≥ 2 green, ≤ 0.5 red; up/down pairs tint the larger side; Up 25% quarter ≤{' '}
        {latest ? scaledThreshold(200, latest.universe) : '—'} red; &gt;50/200dma ≥ 60% green, ≤ 40% red; 10x ATR ≥ 0.5% of universe amber.
        The latest row is intraday until the close. NYSE H/L and T2108 are not replicated.
      </footer>
    </div>
  )
}
