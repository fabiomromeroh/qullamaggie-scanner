import type { ReactNode } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { formatExtensionAdr50 } from '../lib/extensionAdr'
import type { LiquidityFilters } from '../lib/liquidityFilters'
import {
  metricHighlightSurfaceClass,
  metricHighlightValueClass,
  metricHighlights,
  type HighlightTone,
} from '../lib/metricHighlights'
import { metricTipAttrs, type MetricId } from '../lib/metricDefinitions'
import type { IdeaFilters, IntradayRvolMeta, TradingIdea } from '../types'
import { formatIdeaGroupRank, type IdeaGroupRank } from '../lib/groupPeriod'
import { TIGHT_CONFIG } from '../lib/tightConsolidation'
import {
  RVOL_DAILY_TOOLTIP,
  formatEtClock,
  formatShareCount,
  rvolDailyReason,
  rvolDailyReasonText,
} from '../lib/premarket'
import { fmtDollarVol, fmtPct, fmtPrice, fmtRvol, pctClass } from '../utils/format'
import { MetricTip } from './MetricTip'
import { MiniSparkline } from './MiniSparkline'
import { TickerNews } from './TickerNews'
import { TickerProfile } from './TickerProfile'

interface Props {
  idea: TradingIdea
  source?: 'live' | 'demo'
  isPinned?: boolean
  onTogglePin?: () => void
  /**
   * Rank of the idea's group in the Leading groups panel for the selected
   * period. Null/undefined hides the rank (Other, unknown, or groups not loaded).
   */
  groupRank?: IdeaGroupRank | null
  /** Scan intraday meta. Null in group view so a daily RVOL is labelled as the fallback. */
  intradayRvolMeta?: IntradayRvolMeta | null
  /** IdeaFilters currently applied to the visible table (scan or group view). */
  filters: IdeaFilters
  /** Shared Price > $5 / Avg vol > 100k / $Vol > $20M toggles the table uses. */
  liquidity: LiquidityFilters
}

function passFail(ok: boolean): string {
  return ok ? 'pass' : 'fail'
}

function ext50ChipClass(tone: HighlightTone): string {
  const base = 'rounded border px-1.5 py-0.5 text-[10px] font-mono'
  if (tone === 'none') return `${base} border-terminal-border text-terminal-dim`
  return `${base} ${metricHighlightSurfaceClass(tone)} ${metricHighlightValueClass(tone)}`
}

function MetricCell({
  id,
  label,
  value,
  extra,
  tone = 'none',
}: {
  id: MetricId
  label: string
  value: string
  extra?: string
  /** Pass colour. Omitted cells, including every pre-market field, stay neutral. */
  tone?: HighlightTone
}) {
  return (
    <MetricTip
      id={id}
      extra={extra}
      className={`block rounded border px-2 py-2 ${metricHighlightSurfaceClass(tone)}`}
    >
      <div className="text-[9px] uppercase tracking-wide text-terminal-dim">{label}</div>
      <div className={`mt-0.5 truncate font-mono text-xs ${metricHighlightValueClass(tone)}`}>{value}</div>
    </MetricTip>
  )
}

function HighlightLegend() {
  const swatch = (tone: HighlightTone) =>
    `inline-block h-2 w-2 rounded-sm border ${metricHighlightSurfaceClass(tone)}`
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-terminal-dim"
      title="Clear green: the matching filter is on and this value passes it. Pale green: that filter is off and the value meets the scanner default. Red: below the 200 SMA, earnings in 0–1 days, or extended past the ADR limit."
    >
      <span className="inline-flex items-center gap-1">
        <span className={swatch('active')} />
        Active pass
      </span>
      <span className="inline-flex items-center gap-1">
        <span className={swatch('default')} />
        Default good
      </span>
      <span className="inline-flex items-center gap-1">
        <span className={swatch('fail')} />
        Hard fail
      </span>
    </div>
  )
}

const tightCardClass = 'block rounded border border-terminal-border bg-terminal-bg px-2 py-2'

function tightRowBody(row: { label: string; value: string; ok: boolean }): ReactNode {
  return (
    <>
      <div className="text-[9px] uppercase tracking-wide text-terminal-dim">{row.label}</div>
      <div className="mt-0.5 font-mono text-xs text-terminal-fg">{row.value}</div>
      <div className={`text-[10px] ${row.ok ? 'text-terminal-green' : 'text-terminal-dim'}`}>
        {passFail(row.ok)}
      </div>
    </>
  )
}

function TightDetailSection({ idea, tone }: { idea: TradingIdea; tone: HighlightTone }) {
  const d = idea.tightDetail
  const reasons = d?.failedReasons ?? []
  const has = (needle: string) => reasons.some((r) => r.includes(needle))
  const rangeOk = d != null && d.rangeRatio <= TIGHT_CONFIG.rangeRatioMax
  const volumeOk = d != null && d.volumeRatio <= TIGHT_CONFIG.volumeRatioMax
  const spreadOk = reasons.length
    ? !has('close-spread')
    : d != null && d.closeSpreadPct <= TIGHT_CONFIG.closeSpreadAbsMaxPct
  const nearHigh = d?.nearHigh ?? idea.pctFrom52wHigh >= -TIGHT_CONFIG.nearHighMaxPct
  const above50 = d?.aboveSma50 ?? idea.aboveSma50
  const above200 = d?.aboveSma200 ?? idea.aboveSma200
  const rows: { label: string; value: string; ok: boolean; hint: string; id: MetricId }[] = [
    {
      label: 'Range contraction',
      value: d ? `${d.rangeRatio}×` : '—',
      ok: rangeOk,
      hint: `≤ ${TIGHT_CONFIG.rangeRatioMax} vs prior ${TIGHT_CONFIG.baselineSessions}d`,
      id: 'tightRangeRatio',
    },
    {
      label: 'Volume ratio',
      value: d ? `${d.volumeRatio}×` : '—',
      ok: volumeOk,
      hint: `≤ ${TIGHT_CONFIG.volumeRatioMax} vs ${TIGHT_CONFIG.volumeAvgSessions}d avg`,
      id: 'tightVolumeRatio',
    },
    {
      label: 'Close spread',
      value: d ? `${d.closeSpreadPct}%` : '—',
      ok: spreadOk,
      hint: `cap ${TIGHT_CONFIG.closeSpreadAbsMaxPct}% and ${TIGHT_CONFIG.closeSpreadMaxMultipleOfAdr}× baseline ADR`,
      id: 'tightCloseSpread',
    },
    {
      label: 'Days',
      value: d ? String(d.days) : String(TIGHT_CONFIG.recentWindow),
      ok: Boolean(d),
      hint: 'recent window',
      id: 'tightWindowDays',
    },
    {
      label: 'Near 52w high',
      value: fmtPct(idea.pctFrom52wHigh),
      ok: nearHigh,
      hint: `within ${TIGHT_CONFIG.nearHighMaxPct}%`,
      id: 'tightNearHigh',
    },
    {
      label: 'Above SMA50',
      value: above50 ? 'yes' : 'no',
      ok: above50,
      hint: 'price above the 50-day SMA',
      id: 'tightAboveSma50',
    },
    {
      label: 'Above 200 DMA',
      value: above200 ? 'yes' : 'no',
      ok: above200,
      hint: 'price above the 200-day SMA',
      id: 'tightAboveSma200',
    },
  ]
  return (
    <section>
      <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-dim">
        <MetricTip id="tightConsolidation">Tight consolidation</MetricTip>
      </h3>
      <p
        className={`mb-2 rounded border px-2 py-1 text-[11px] ${
          tone === 'none'
            ? 'border-terminal-border bg-terminal-bg text-terminal-dim'
            : `${metricHighlightSurfaceClass(tone)} ${metricHighlightValueClass(tone)}`
        }`}
      >
        {idea.tightConsolidation ? 'Passes' : 'Does not pass'} the strict contraction rule
        {d ? ` (${d.days}d window)` : ''}.
      </p>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        <MetricTip id="tightRangeRatio" extra={rows[0]!.hint} className={tightCardClass}>
          {tightRowBody(rows[0]!)}
        </MetricTip>
        <MetricTip id="tightVolumeRatio" extra={rows[1]!.hint} className={tightCardClass}>
          {tightRowBody(rows[1]!)}
        </MetricTip>
        <MetricTip id="tightCloseSpread" extra={rows[2]!.hint} className={tightCardClass}>
          {tightRowBody(rows[2]!)}
        </MetricTip>
        <MetricTip id="tightWindowDays" extra={rows[3]!.hint} className={tightCardClass}>
          {tightRowBody(rows[3]!)}
        </MetricTip>
        <MetricTip id="tightNearHigh" extra={rows[4]!.hint} className={tightCardClass}>
          {tightRowBody(rows[4]!)}
        </MetricTip>
        <MetricTip id="tightAboveSma50" extra={rows[5]!.hint} className={tightCardClass}>
          {tightRowBody(rows[5]!)}
        </MetricTip>
        <MetricTip id="tightAboveSma200" extra={rows[6]!.hint} className={tightCardClass}>
          {tightRowBody(rows[6]!)}
        </MetricTip>
      </div>
    </section>
  )
}

export function DetailDrawer({
  idea,
  source = 'live',
  isPinned,
  onTogglePin,
  groupRank,
  intradayRvolMeta = null,
  filters,
  liquidity,
}: Props) {
  const highlights = metricHighlights(idea, filters, liquidity)
  const rvolReason = rvolDailyReason(idea, intradayRvolMeta)
  const rvolMark = idea.rvolSource === 'tod' ? 'TOD' : 'prev'
  const rvolExtra = rvolReason ? `${RVOL_DAILY_TOOLTIP} ${rvolDailyReasonText(rvolReason)}` : undefined
  const pmLiveLabel = idea.pmLive === true ? 'Live' : idea.pmLive === false ? 'Last session' : '—'
  return (
    <div className="flex flex-col bg-terminal-panel">
      <div className="border-b border-terminal-border px-4 py-3">
        <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <MetricTip id="ticker" className="font-mono text-lg font-bold text-terminal-fg">
              {idea.ticker}
            </MetricTip>
            {idea.earningsStatus === 'avoid' ? (
              <MetricTip
                id="earningsAvoid"
                className="rounded border border-terminal-red/50 bg-terminal-red-dim px-1.5 py-0.5 text-[10px] font-bold text-terminal-red"
              >
                AVOID EARNINGS
              </MetricTip>
            ) : null}
            <MetricTip
              id="kyleScore"
              extra={`kyleScore ${idea.kyleScore}`}
              className="rounded border border-terminal-amber/40 bg-terminal-amber-dim px-1.5 py-0.5 text-[10px] font-mono text-terminal-amber"
            >
              ★ {idea.kyleScore}
            </MetricTip>
            {idea.aboveSma200 ? (
              <MetricTip
                id="aboveSma200"
                extra={`Price ${fmtPct(idea.pctAboveSma200)} vs 200 SMA (${fmtPrice(idea.sma200)})`}
                className="rounded border border-terminal-green/30 bg-terminal-green/15 px-1.5 py-0.5 text-[10px] text-terminal-green"
              >
                &gt;200 SMA
              </MetricTip>
            ) : (
              <MetricTip
                id="belowSma200"
                extra={`Price ${fmtPct(idea.pctAboveSma200)} vs 200 SMA (${fmtPrice(idea.sma200)})`}
                className="rounded border border-terminal-red/40 bg-terminal-red-dim px-1.5 py-0.5 text-[10px] text-terminal-red"
              >
                Below 200
              </MetricTip>
            )}
            {idea.aboveSma50 && (
              <MetricTip
                id="aboveSma50"
                extra={`${fmtPct(idea.pctAboveSma50)} vs 50 (${fmtPrice(idea.sma50)})`}
                className="rounded border border-terminal-blue/30 bg-terminal-blue/15 px-1.5 py-0.5 text-[10px] text-terminal-blue"
              >
                above 50 SMA
              </MetricTip>
            )}
            <MetricTip
              id="extensionAdr50"
              extra={`${formatExtensionAdr50(idea.extensionAdr50)} ADR · price ${fmtPrice(idea.price)} · SMA50 ${fmtPrice(idea.sma50)} · ADR% ${idea.adrPct.toFixed(1)}`}
              className={ext50ChipClass(highlights.extensionAdr50)}
            >
              Ext. 50SMA: {formatExtensionAdr50(idea.extensionAdr50)} ADR
            </MetricTip>
            {source === 'demo' && (
              <span className="rounded bg-terminal-amber-dim px-1.5 py-0.5 text-[10px] font-mono text-terminal-amber">
                DEMO
              </span>
            )}
          </div>
          <p className="truncate text-xs text-terminal-muted">
            <MetricTip id="name">{idea.name}</MetricTip>
          </p>
          <p className="text-[11px] text-terminal-dim">
            <MetricTip id="ideaGroup">Finviz · {idea.groupName}</MetricTip>
            {groupRank ? (
              <>
                {' · '}
                <MetricTip id="ideaGroupRank" className="font-mono text-terminal-fg">
                  {formatIdeaGroupRank(groupRank)}
                </MetricTip>
              </>
            ) : null}
          </p>
        </div>
        {onTogglePin ? (
          <button
            type="button"
            title={isPinned ? 'Remove from watchlist' : 'Pin to watchlist'}
            aria-label={isPinned ? 'Remove from watchlist' : 'Pin to watchlist'}
            {...metricTipAttrs('watchlistPin')}
            onClick={onTogglePin}
            className={`min-h-9 min-w-9 shrink-0 rounded p-2 ${
              isPinned
                ? 'text-terminal-amber hover:bg-terminal-bg'
                : 'text-terminal-dim hover:bg-terminal-bg hover:text-terminal-amber'
            }`}
          >
            {isPinned ? <Pin className="h-4 w-4" /> : <PinOff className="h-4 w-4" />}
          </button>
        ) : null}
        </div>
      </div>

      <div className="space-y-4 px-4 py-4">
        <div className="flex items-center justify-between gap-2 rounded-lg border border-terminal-border bg-terminal-elevated px-3 py-2">
          <div>
            <div className="font-mono text-xl">
              <MetricTip
                id="price"
                className={
                  highlights.price === 'none'
                    ? 'text-terminal-fg'
                    : `rounded border px-1 ${metricHighlightSurfaceClass(highlights.price)} ${metricHighlightValueClass(highlights.price)}`
                }
              >
                {fmtPrice(idea.price)}
              </MetricTip>
            </div>
            <div className={`font-mono text-sm ${pctClass(idea.dayPct)}`}>
              <MetricTip id="dayPct">{fmtPct(idea.dayPct)} today</MetricTip>
            </div>
          </div>
          <MetricTip id="sparkline" extra={`3M ${fmtPct(idea.perf3M, 0)}`} className="shrink-0">
            <MiniSparkline data={idea.sparkline} positive={idea.perf3M >= 0} />
          </MetricTip>
        </div>

        {idea.characteristics.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {idea.characteristics.map((t) => (
              <MetricTip
                key={t}
                id={
                  t === 'near ATH'
                    ? 'nearAth'
                    : t === 'Earnings'
                      ? 'charEarnings'
                      : t === 'GAP'
                        ? 'charGap'
                        : 'belowSma200'
                }
                className="rounded border border-terminal-purple/30 bg-terminal-purple/10 px-1.5 py-0.5 text-[10px] text-terminal-purple"
              >
                {t}
              </MetricTip>
            ))}
          </div>
        )}

        <HighlightLegend />
        <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-3">
          <MetricCell
            id="rvol"
            label="RVOL"
            value={`${fmtRvol(idea.rvol)} ${rvolMark}`}
            extra={rvolExtra}
            tone={highlights.rvol}
          />
          <MetricCell id="rvolTod" label="RVOL TOD" value={idea.rvolTod == null ? '—' : fmtRvol(idea.rvolTod)} />
          <MetricCell id="rvolDaily10" label="RVOL 10D" value={fmtRvol(idea.rvolDaily10)} />
          <MetricCell id="rvol20" label="RVOL 20D" value={fmtRvol(idea.rvol20)} />
          <MetricCell id="adrPct" label="ADR%" value={`${idea.adrPct.toFixed(1)}%`} tone={highlights.adrPct} />
          <MetricCell id="pctFrom52wHigh" label="vs 52w" value={fmtPct(idea.pctFrom52wHigh)} tone={highlights.pctFrom52wHigh} />
          <MetricCell id="perf1m" label="1M" value={fmtPct(idea.perf1M, 0)} />
          <MetricCell id="perf3m" label="3M" value={fmtPct(idea.perf3M, 0)} />
          <MetricCell id="perf6m" label="6M" value={fmtPct(idea.perf6M, 0)} />
          <MetricCell id="pctAboveSma200" label="vs 200 SMA" value={fmtPct(idea.pctAboveSma200)} tone={highlights.pctAboveSma200} />
          <MetricCell id="pctAboveSma50" label="vs 50 SMA" value={fmtPct(idea.pctAboveSma50)} tone={highlights.pctAboveSma50} />
          <MetricCell
            id="extensionAdr50"
            label="Ext. 50SMA"
            value={`${formatExtensionAdr50(idea.extensionAdr50)} ADR`}
            tone={highlights.extensionAdr50}
          />
          <MetricCell id="sma200" label="SMA200" value={fmtPrice(idea.sma200)} />
          <MetricCell id="priorRunPct" label="Prior run%" value={fmtPct(idea.priorRunPct, 0)} />
          <MetricCell id="tightDays" label="Tight days" value={String(idea.tightDays)} tone={highlights.tight} />
          <MetricCell id="baseLengthDays" label="Base length" value={`${idea.baseLengthDays}d`} />
          <MetricCell id="dolVol" label="DolVol" value={fmtDollarVol(idea.dollarVolume || idea.avgDollarVol)} tone={highlights.dolVol} />
          <MetricCell id="kyleScore" label="kyleScore" value={String(idea.kyleScore)} />
        </div>

        <section>
          <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-dim">
            <MetricTip id="pmLive">Pre-market</MetricTip>
            <span className="ml-2 font-normal normal-case tracking-normal text-terminal-muted">{pmLiveLabel}</span>
          </h3>
          <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-3">
            <MetricCell id="pmPrice" label="PM price" value={idea.pmPrice == null ? '—' : fmtPrice(idea.pmPrice)} />
            <MetricCell id="pmGapPct" label="PM gap" value={idea.pmGapPct == null ? '—' : fmtPct(idea.pmGapPct)} />
            <MetricCell
              id="openGapPct"
              label="Open gap"
              value={idea.openGapPct == null ? '—' : fmtPct(idea.openGapPct)}
            />
            <MetricCell
              id="pmVolume"
              label="PM volume"
              value={idea.pmVolume == null ? '—' : formatShareCount(idea.pmVolume)}
            />
            <MetricCell id="pmSessionDate" label="Session" value={idea.pmSessionDate ?? '—'} />
            <MetricCell id="pmAsOf" label="As of" value={idea.pmAsOf == null ? '—' : formatEtClock(idea.pmAsOf)} />
          </div>
        </section>

        <TightDetailSection idea={idea} tone={highlights.tight} />

        <section>
          <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-dim">
            <MetricTip
              id="earningsStatus"
              extra={
                idea.earningsDate != null
                  ? `Next earnings ${idea.earningsDate} · ${idea.daysToEarnings ?? '?'} trading days · ${idea.earningsStatus}`
                  : 'No upcoming earnings in calendar window · status clear'
              }
            >
              Earnings proximity
            </MetricTip>
          </h3>
          <p
            className={`rounded border px-3 py-2 text-sm ${
              highlights.earnings === 'none'
                ? 'border-terminal-border bg-terminal-bg text-terminal-muted'
                : `${metricHighlightSurfaceClass(highlights.earnings)} ${metricHighlightValueClass(highlights.earnings)}`
            }`}
          >
            {idea.earningsDate != null ? (
              <>
                Next earnings <span className="font-mono">{idea.earningsDate}</span>
                {idea.daysToEarnings != null ? (
                  <>
                    {' '}
                    · <span className="font-mono">{idea.daysToEarnings}</span> trading day
                    {idea.daysToEarnings === 1 ? '' : 's'}
                  </>
                ) : null}
                {' '}
                · status <span className="font-mono uppercase">{idea.earningsStatus}</span>
                {idea.earningsStatus === 'avoid'
                  ? ' — hard fail for entry (same day / next trading day)'
                  : idea.earningsStatus === 'alert'
                    ? ' — flagged (~2 trading days out)'
                    : ''}
              </>
            ) : (
              <>No upcoming earnings in calendar window · status clear</>
            )}
          </p>
        </section>

        <section>
          <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-dim">
            <MetricTip id="catalyst">Catalyst</MetricTip>
          </h3>
          <div
            className={`rounded border px-3 py-2 text-sm text-terminal-fg ${
              highlights.catalyst === 'none'
                ? 'border-terminal-border bg-terminal-bg'
                : metricHighlightSurfaceClass(highlights.catalyst)
            }`}
          >
            <p className="text-[11px] text-terminal-dim">
              <MetricTip id="catalystStatus">{idea.catalystStatus ?? 'unchecked'}</MetricTip>
              {idea.catalystDirection ? ` · ${idea.catalystDirection}` : ''}
              {idea.catalystCount != null ? ` · ${idea.catalystCount} important` : ''}
              {idea.catalystAgeHours != null ? ` · ${idea.catalystAgeHours}h ago` : ''}
              {idea.catalystSource ? ` · ${idea.catalystSource}` : ''}
            </p>
            {idea.catalystCategories?.length ? (
              <p className="mt-1 text-[11px] text-terminal-muted">{idea.catalystCategories.join(' · ')}</p>
            ) : null}
            {idea.catalystHeadline || idea.catalyst ? (
              idea.catalystUrl ? (
                <a
                  href={idea.catalystUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 block text-terminal-blue underline"
                >
                  {idea.catalystHeadline ?? idea.catalyst}
                </a>
              ) : (
                <p className="mt-1">{idea.catalystHeadline ?? idea.catalyst}</p>
              )
            ) : (
              <p className="mt-1 text-terminal-dim">No important headline inside the 48h window.</p>
            )}
          </div>
        </section>

        <section>
          <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-dim">
            <MetricTip id="ideaNotes">Notes</MetricTip>
          </h3>
          <p className="text-sm leading-relaxed text-terminal-muted">
            <MetricTip id="ideaNotes">{idea.notes}</MetricTip>
          </p>
        </section>

        <TickerProfile key={`profile-${idea.ticker}`} symbol={idea.ticker} />
        <TickerNews key={`news-${idea.ticker}`} symbol={idea.ticker} />
      </div>
    </div>
  )
}
