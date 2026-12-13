import type { ReactNode } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { formatExtensionAdr50 } from '../lib/extensionAdr'
import { GRADE_BREAKOUT_CLOSE_SPREAD_PCT, formatSetupGrade } from '../lib/setupGrade'
import type { LiquidityFilters } from '../lib/liquidityFilters'
import {
  metricHighlightSurfaceClass,
  metricHighlightValueClass,
  metricHighlights,
  type HighlightTone,
} from '../lib/metricHighlights'
import { metricTipAttrs, type MetricId } from '../lib/metricDefinitions'
import type { IdeaFilters, TradingIdea } from '../types'
import { formatIdeaGroupRank, type IdeaGroupRank } from '../lib/groupPeriod'
import { TIGHT_CONFIG } from '../lib/tightConsolidation'
import { fmtDollarVol, fmtPct, fmtPrice, fmtRvol, pctClass } from '../utils/format'
import { InfoTip } from './InfoTip'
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
  /** Pass colour. Omitted cells stay neutral. */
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
    <div className="flex items-center gap-1.5" aria-label="Pass colours">
      <span className={swatch('active')} aria-hidden />
      <span className={swatch('default')} aria-hidden />
      <span className={swatch('fail')} aria-hidden />
      <InfoTip id="highlightLegend" />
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

function finiteDetail(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nr7Note(detail: TradingIdea['tightDetail']): string | null {
  if (!detail?.nr7OrInside) return null
  if (detail.nr7OrInsideKind === 'Both') return 'NR7 · Inside'
  if (detail.nr7OrInsideKind === 'Inside') return 'Inside'
  return 'NR7'
}

function TightDetailSection({ idea, tone }: { idea: TradingIdea; tone: HighlightTone }) {
  const d = idea.tightDetail
  const reasons = Array.isArray(d?.failedReasons) ? d.failedReasons.filter((r) => typeof r === 'string') : []
  const closed = reasons.some((r) => r === 'insufficient-bars' || r === 'bad-price')
  const has = (needle: string) => reasons.some((r) => r.includes(needle))
  const rowOk = (valueOk: boolean, needles: string[]) =>
    !closed && !needles.some((needle) => has(needle)) && valueOk
  const boxPct = finiteDetail(d?.boxPct)
  const boxMult = finiteDetail(d?.boxAdrMultiple)
  const atr = finiteDetail(d?.atrRatio)
  const vol = finiteDetail(d?.volumeRatio)
  const closePos = finiteDetail(d?.closePosInBox)
  const spread = finiteDetail(d?.closeSpreadPct)
  const days = finiteDetail(d?.days)
  const nearHigh =
    d?.nearHigh ??
    (Number.isFinite(idea.pctFrom52wHigh) && idea.pctFrom52wHigh >= -TIGHT_CONFIG.nearHighMaxPct)
  const above50 = d?.aboveSma50 ?? idea.aboveSma50
  const above200 = d?.aboveSma200 ?? idea.aboveSma200
  const note = nr7Note(d)
  const windowLabel = days != null ? `${days}d window` : `${TIGHT_CONFIG.recentWindow}d window`
  const boxValue =
    boxPct != null && boxMult != null ? `${boxPct.toFixed(1)}% (${boxMult.toFixed(2)}× ADR)` : '—'
  const shrinkValue = d?.shrinking === true ? 'yes' : d?.shrinking === false ? 'no' : '—'
  const dryValue =
    d?.volDryUpLowInWindow === true ? 'in window' : d?.volDryUpLowInWindow === false ? 'outside' : '—'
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
        {idea.tightConsolidation ? 'Passes' : 'Does not pass'} the 5-day box
        {d ? ` (${windowLabel})` : ''}.
        {note ? (
          <MetricTip
            id="tightNr7"
            className="ml-2 inline-block rounded border border-terminal-border px-1.5 py-0.5 font-mono text-[10px] text-terminal-fg"
          >
            {note}
          </MetricTip>
        ) : null}
      </p>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        <MetricTip
          id="tightBox"
          extra={`≤ ${TIGHT_CONFIG.boxAdrMultipleMax}× prior ${TIGHT_CONFIG.adrSessions}d ADR`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: '5-day box',
            value: boxValue,
            ok: rowOk(boxMult != null && boxMult <= TIGHT_CONFIG.boxAdrMultipleMax, ['box', 'adr20']),
          })}
        </MetricTip>
        <MetricTip
          id="tightAtr"
          extra={`≤ ${TIGHT_CONFIG.atrRatioMax} vs prior ${TIGHT_CONFIG.atrSessions}d`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'ATR ratio',
            value: atr != null ? `${atr.toFixed(2)}×` : '—',
            ok: rowOk(atr != null && atr <= TIGHT_CONFIG.atrRatioMax, ['atr-ratio']),
          })}
        </MetricTip>
        <MetricTip
          id="tightShrinking"
          extra={`last ${TIGHT_CONFIG.shrinkRecent} under first ${TIGHT_CONFIG.shrinkFirst}`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'Shrinking ranges',
            value: shrinkValue,
            ok: rowOk(d?.shrinking === true, ['shrinking']),
          })}
        </MetricTip>
        <MetricTip
          id="tightVolumeRatio"
          extra={`≤ ${TIGHT_CONFIG.volumeRatioMax} vs prior ${TIGHT_CONFIG.volumeBaselineSessions}d`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'Volume ratio',
            value: vol != null ? `${vol.toFixed(2)}×` : '—',
            ok: rowOk(vol != null && vol <= TIGHT_CONFIG.volumeRatioMax, ['volume-ratio']),
          })}
        </MetricTip>
        <MetricTip
          id="tightVolumeDryUp"
          extra={`driest of last ${TIGHT_CONFIG.volumeLowLookback} inside the ${TIGHT_CONFIG.recentWindow}d`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'Volume dry-up',
            value: dryValue,
            ok: rowOk(d?.volDryUpLowInWindow === true, ['volume-dryup']),
          })}
        </MetricTip>
        <MetricTip
          id="tightClosePos"
          extra={`≥ ${TIGHT_CONFIG.closePosMin} of the box`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'Close in box',
            value: closePos != null ? `${Math.round(closePos * 100)}%` : '—',
            ok: rowOk(closePos != null && closePos >= TIGHT_CONFIG.closePosMin, ['close-pos']),
          })}
        </MetricTip>
        <MetricTip
          id="tightCloseSpread"
          extra={`grade cap ${GRADE_BREAKOUT_CLOSE_SPREAD_PCT}% over ${TIGHT_CONFIG.recentWindow} closes`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'Close spread',
            value: spread != null ? `${spread}%` : '—',
            ok: rowOk(spread != null && spread <= GRADE_BREAKOUT_CLOSE_SPREAD_PCT, []),
          })}
        </MetricTip>
        <MetricTip id="tightWindowDays" extra="recent window" className={tightCardClass}>
          {tightRowBody({
            label: 'Days',
            value: days != null ? String(days) : d ? '—' : String(TIGHT_CONFIG.recentWindow),
            ok: !closed && days != null,
          })}
        </MetricTip>
        <MetricTip
          id="tightNearHigh"
          extra={`within ${TIGHT_CONFIG.nearHighMaxPct}%`}
          className={tightCardClass}
        >
          {tightRowBody({
            label: 'Near 52w high',
            value: Number.isFinite(idea.pctFrom52wHigh) ? fmtPct(idea.pctFrom52wHigh) : '—',
            ok: !closed && nearHigh === true,
          })}
        </MetricTip>
        <MetricTip id="tightAboveSma50" extra="price above the 50-day SMA" className={tightCardClass}>
          {tightRowBody({
            label: 'Above SMA50',
            value: above50 ? 'yes' : 'no',
            ok: !closed && above50 === true,
          })}
        </MetricTip>
        <MetricTip id="tightAboveSma200" extra="price above the 200-day SMA" className={tightCardClass}>
          {tightRowBody({
            label: 'Above 200 DMA',
            value: above200 ? 'yes' : 'no',
            ok: !closed && above200 === true,
          })}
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
  filters,
  liquidity,
}: Props) {
  const highlights = metricHighlights(idea, filters, liquidity)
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
            <MetricTip
              id="setupGrade"
              className="rounded border border-terminal-border px-1.5 py-0.5 text-[10px] font-mono text-terminal-fg"
            >
              {formatSetupGrade(idea)}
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
            {idea.universeThemeName ? (
              <>
                {' · '}
                <MetricTip id="universeTheme">{idea.universeThemeName}</MetricTip>
              </>
            ) : null}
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
          <MetricCell id="rvol" label="RVOL" value={fmtRvol(idea.rvol)} tone={highlights.rvol} />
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
          <MetricCell id="priorRunPct" label="Prior run%" value={fmtPct(idea.priorRunPct, 0)} />
          <MetricCell id="tightDays" label="Tight days" value={String(idea.tightDays)} tone={highlights.tight} />
          <MetricCell id="baseLengthDays" label="Base length" value={`${idea.baseLengthDays}d`} />
          <MetricCell id="dolVol" label="DolVol" value={fmtDollarVol(idea.dollarVolume || idea.avgDollarVol)} tone={highlights.dolVol} />
          <MetricCell id="kyleScore" label="kyleScore" value={String(idea.kyleScore)} />
        </div>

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
          <h3 className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-terminal-dim">
            Notes
            <InfoTip id="ideaNotes" extra={idea.notes || 'No note on this row.'} label="Notes" />
          </h3>
        </section>

        <TickerProfile key={`profile-${idea.ticker}`} symbol={idea.ticker} />
        <TickerNews key={`news-${idea.ticker}`} symbol={idea.ticker} />
      </div>
    </div>
  )
}
