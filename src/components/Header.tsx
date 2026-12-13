import { RefreshCw } from 'lucide-react'
import type { MarketRegime } from '../types'
import { useIndexQuotes, type IndexQuoteMap } from '../hooks/useIndexQuotes'
import {
  format10gt20,
  formatIndexChip,
  INDEX_CHIP_SYMBOLS,
  indexChipSelection,
  tone10gt20,
} from '../lib/indexChips'
import { InfoTip } from './InfoTip'
import { MetricTip } from './MetricTip'

interface HeaderProps {
  /** Full clock line, including the "As of" prefix. Never a fabricated timestamp. */
  asOfText: string
  asOfExtra?: string
  ideaCount: number
  onRefresh: () => void
  loading: boolean
  source?: 'live' | 'demo'
  marketRegime?: MarketRegime | null
  scanUniverseSize?: number
  stage1Count?: number
  stage15Count?: number
  shortlistCount?: number
  emergencyFallback?: boolean
  /** Opens the scanner chart the same way an off-scan watchlist ticker does. */
  onSelectTicker: (ticker: string) => void
  selectedTicker?: string | null
}

function SpyTenTwenty({ value }: { value: boolean | null | undefined }) {
  const text = format10gt20(value)
  const known = value === true || value === false
  return (
    <MetricTip id="marketRegimeSpy10gt20" className={tone10gt20(value)}>
      SPY 10&gt;20 <span className={known ? 'text-terminal-fg' : 'text-terminal-dim'}>{text}</span>
    </MetricTip>
  )
}

function IndexChipRow({
  quotes,
  selectedTicker,
  onSelectTicker,
}: {
  quotes: IndexQuoteMap
  selectedTicker: string | null
  onSelectTicker: (ticker: string) => void
}) {
  const selected = selectedTicker?.trim().toUpperCase() ?? ''
  return (
    <>
      {INDEX_CHIP_SYMBOLS.map((symbol) => {
        const model = formatIndexChip(symbol, quotes[symbol])
        const open = selected === symbol
        return (
          <button
            key={symbol}
            type="button"
            data-index-chip={symbol}
            aria-label={model.ariaLabel}
            aria-pressed={open}
            onClick={() => {
              const next = indexChipSelection(symbol)
              if (next) onSelectTicker(next)
            }}
            className={`qm-index-chip inline-flex max-w-full min-w-0 flex-wrap items-baseline gap-x-1 whitespace-normal rounded border px-1.5 py-0.5 text-left font-mono text-[11px] leading-tight focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-terminal-blue sm:text-xs ${
              open
                ? 'border-terminal-blue bg-terminal-elevated text-terminal-fg'
                : 'border-terminal-border-bright bg-terminal-elevated/70 text-terminal-muted hover:border-terminal-blue hover:text-terminal-fg'
            }`}
          >
            <span className="font-semibold text-terminal-fg">{model.symbol}</span>
            <span className={model.dayPctClass || 'text-terminal-dim'}>{model.dayPctText}</span>
            <span className={model.ready ? 'text-terminal-fg' : 'text-terminal-dim'}>{model.priceText}</span>
          </button>
        )
      })}
    </>
  )
}

export function Header({
  asOfText,
  asOfExtra,
  ideaCount,
  onRefresh,
  loading,
  source,
  marketRegime,
  scanUniverseSize,
  stage1Count,
  stage15Count,
  shortlistCount,
  emergencyFallback,
  onSelectTicker,
  selectedTicker = null,
}: HeaderProps) {
  const indexQuotes = useIndexQuotes()
  const downtrend = marketRegime?.stDirection === 'Downtrend'
  const asOfTip = asOfExtra ?? (source === 'live' ? 'Live' : source)

  return (
    <header className="qm-header shrink-0 border-b border-terminal-border bg-terminal-panel px-3 py-2 sm:px-4">
      <div className="qm-header-row flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <img
            src="/icon-192.png"
            alt=""
            width={32}
            height={32}
            className="h-8 w-8 shrink-0 rounded-lg border border-terminal-border-bright object-cover overflow-hidden"
          />
          <div className="min-w-0">
            <h1 className="flex items-center gap-1 text-sm font-semibold tracking-tight text-terminal-fg">
              Qullamaggie Ideas
              <InfoTip id="headerTagline" />
            </h1>
          </div>
        </div>

        <div className="qm-header-cluster flex items-center gap-2 sm:gap-4 text-xs">
          {downtrend ? (
            <MetricTip
              id="marketRegimeWarn"
              className="qm-phone-warn lg:hidden shrink-0 whitespace-nowrap rounded border border-terminal-amber/40 bg-terminal-amber-dim px-1.5 py-0.5 text-[10px] text-terminal-amber"
            >
              Soft warn · QQQ downtrend
            </MetricTip>
          ) : null}
          <div className="qm-header-stats hidden sm:flex flex-wrap items-center gap-3 font-mono text-terminal-muted">
            {marketRegime ? (
              <>
                <MetricTip
                  id="marketRegime10gt20"
                  extra={marketRegime.detail}
                  className={marketRegime.qqq10gt20 ? 'text-terminal-green' : 'text-terminal-amber'}
                >
                  QQQ 10&gt;20{' '}
                  <span className="text-terminal-fg">{marketRegime.qqq10gt20 ? 'ON' : 'OFF'}</span>
                </MetricTip>
                <SpyTenTwenty value={marketRegime.spy10gt20} />
              </>
            ) : null}
            <IndexChipRow
              quotes={indexQuotes}
              selectedTicker={selectedTicker}
              onSelectTicker={onSelectTicker}
            />
            {marketRegime ? (
              <>
                <span className="text-terminal-border-bright">|</span>
                <MetricTip
                  id="marketRegimeSt"
                  extra={marketRegime.detail}
                  className={
                    marketRegime.stDirection === 'Uptrend'
                      ? 'text-terminal-green'
                      : marketRegime.stDirection === 'Downtrend'
                        ? 'text-terminal-red'
                        : 'text-terminal-amber'
                  }
                >
                  ST <span className="text-terminal-fg">{marketRegime.stDirection}</span>
                </MetricTip>
                {downtrend ? (
                  <MetricTip
                    id="marketRegimeWarn"
                    className="rounded border border-terminal-amber/40 bg-terminal-amber-dim px-1.5 py-0.5 text-[10px] text-terminal-amber"
                  >
                    Soft warn · QQQ downtrend
                  </MetricTip>
                ) : null}
                <span className="text-terminal-border-bright">|</span>
              </>
            ) : null}
            {typeof scanUniverseSize === 'number' ? (
              <>
                <MetricTip id="scanUniverse">
                  Scan <span className="text-terminal-fg">{scanUniverseSize}</span>
                </MetricTip>
                <span className="text-terminal-border-bright">|</span>
              </>
            ) : null}
            {typeof stage1Count === 'number' ? (
              <>
                <span className="text-terminal-border-bright">|</span>
                <MetricTip id="stage1Universe">
                  Univ <span className="text-terminal-fg">{stage1Count}</span>
                </MetricTip>
              </>
            ) : null}
            {typeof stage15Count === 'number' ? (
              <>
                <span className="text-terminal-border-bright">|</span>
                <MetricTip id="stage15Sma">
                  SMA <span className="text-terminal-fg">{stage15Count}</span>
                </MetricTip>
              </>
            ) : null}
            {typeof shortlistCount === 'number' ? (
              <>
                <span className="text-terminal-border-bright">|</span>
                <MetricTip id="stage2Deep">
                  Deep <span className="text-terminal-fg">{shortlistCount}</span>
                </MetricTip>
              </>
            ) : null}
            {emergencyFallback ? (
              <>
                <span className="text-terminal-border-bright">|</span>
                <MetricTip id="emergencyUniverse" className="text-terminal-amber">
                  Emergency universe
                </MetricTip>
              </>
            ) : null}
            <MetricTip id="shownCount">
              Shown <span className="text-terminal-fg">{ideaCount}</span>
            </MetricTip>
            <span className="text-terminal-border-bright">|</span>
            <MetricTip id="asOf" extra={asOfTip} className="whitespace-normal">
              {asOfText}
            </MetricTip>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-terminal-border-bright bg-terminal-elevated px-2.5 py-1.5 text-terminal-muted hover:border-terminal-blue hover:text-terminal-fg disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden xs:inline sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Below lg only. lg:hidden keeps this out of the desktop layout. */}
      <div className="qm-header-mobile-stats mt-2 font-mono text-[11px] text-terminal-muted lg:hidden">
        {marketRegime ? (
          <>
            <MetricTip
              id="marketRegime10gt20"
              extra={marketRegime.detail}
              className={marketRegime.qqq10gt20 ? 'text-terminal-green' : 'text-terminal-amber'}
            >
              QQQ 10&gt;20{' '}
              <span className="text-terminal-fg">{marketRegime.qqq10gt20 ? 'ON' : 'OFF'}</span>
            </MetricTip>
            <SpyTenTwenty value={marketRegime.spy10gt20} />
          </>
        ) : null}
        <IndexChipRow
          quotes={indexQuotes}
          selectedTicker={selectedTicker}
          onSelectTicker={onSelectTicker}
        />
        {marketRegime ? (
          <>
            <MetricTip
              id="marketRegimeSt"
              extra={marketRegime.detail}
              className={
                marketRegime.stDirection === 'Uptrend'
                  ? 'text-terminal-green'
                  : marketRegime.stDirection === 'Downtrend'
                    ? 'text-terminal-red'
                    : 'text-terminal-amber'
              }
            >
              ST <span className="text-terminal-fg">{marketRegime.stDirection}</span>
            </MetricTip>
          </>
        ) : null}
        {typeof scanUniverseSize === 'number' ? (
          <MetricTip id="scanUniverse">
            Scan <span className="text-terminal-fg">{scanUniverseSize}</span>
          </MetricTip>
        ) : null}
        {typeof stage1Count === 'number' ? (
          <MetricTip id="stage1Universe">
            Univ <span className="text-terminal-fg">{stage1Count}</span>
          </MetricTip>
        ) : null}
        {typeof stage15Count === 'number' ? (
          <MetricTip id="stage15Sma">
            SMA <span className="text-terminal-fg">{stage15Count}</span>
          </MetricTip>
        ) : null}
        {typeof shortlistCount === 'number' ? (
          <MetricTip id="stage2Deep">
            Deep <span className="text-terminal-fg">{shortlistCount}</span>
          </MetricTip>
        ) : null}
        {emergencyFallback ? (
          <MetricTip id="emergencyUniverse" className="text-terminal-amber">
            Emergency universe
          </MetricTip>
        ) : null}
        <MetricTip id="shownCount">
          Shown <span className="text-terminal-fg">{ideaCount}</span>
        </MetricTip>
        <MetricTip id="asOf" extra={asOfTip} className="qm-asof inline max-w-full whitespace-nowrap text-left">
          {asOfText}
        </MetricTip>
      </div>
    </header>
  )
}
