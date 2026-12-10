import { RefreshCw } from 'lucide-react'
import type { MarketRegime } from '../types'
import { InfoTip } from './InfoTip'
import { MetricTip } from './MetricTip'

interface HeaderProps {
  asOf: string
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
}

export function Header({
  asOf,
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
}: HeaderProps) {
  const downtrend = marketRegime?.stDirection === 'Downtrend'
  const asOfLabel = (() => {
    try {
      return new Date(asOf).toLocaleString('en-IE', {
        timeZone: 'Europe/Dublin',
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    } catch {
      return asOf
    }
  })()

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
          <div className="qm-header-stats hidden sm:flex items-center gap-3 font-mono text-terminal-muted">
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
            <MetricTip id="asOf" extra={source === 'live' ? 'Live' : source}>
              As of {asOfLabel} IST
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
                className="qm-header-span rounded border border-terminal-amber/40 bg-terminal-amber-dim px-1.5 py-0.5 text-[10px] text-terminal-amber"
              >
                Soft warn · QQQ downtrend
              </MetricTip>
            ) : null}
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
        <MetricTip id="asOf" extra={source === 'live' ? 'Live' : source} className="qm-asof">
          As of {asOfLabel} IST
        </MetricTip>
      </div>
    </header>
  )
}
