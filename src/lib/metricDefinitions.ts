/**
 * Single source for metric tooltip copy. Numbers are interpolated from the
 * same constants the scanners use. Add a metric by extending {@link METRIC_DEFS},
 * then render it with `<MetricTip id="...">` or `{...metricTipAttrs('...')}`.
 */
import { QUOTE_CACHE_TTL_MS } from './marketQuote'
import { US_EQUITY_SYMBOL_PATTERN } from './tickerSymbol'
import {
  USER_WATCHLIST_CAP,
  USER_WATCHLIST_STORAGE_KEY,
  USER_WATCHLIST_UNDO_MS,
} from './userWatchlistStore'
import { TIGHT_CONFIG } from './tightConsolidation'
import { catalystDefinitionText } from './catalyst'
import {
  BAR_WINDOWS,
  BASE_LENGTH_PROXY,
  EARNINGS_PROXIMITY,
  KYLE_SCORE_CONFIG,
  NEAR_ATH_MAX_PCT,
  NEAR_ATH_PCT,
  PRIOR_RUN_PROXY,
  REGIME_CONFIG,
  SMA_PERIODS,
  TIGHT_DAYS_PROXY,
} from './metrics'
import {
  DEFAULT_GROUP_PERIOD,
  FALLBACK_LEADER_NEAR_HIGH_PCT,
  FINVIZ_GROUPS_CACHE_MS,
  GROUP_PERIODS,
  GROUPS_POLL_MS,
  MEMBERSHIP_STALE_DAYS,
} from './groupPeriod'
import { LEADER_POOL_SIZE, PERIOD_SESSIONS } from './memberPerf'
import {
  LIQUIDITY_AVG_VOL_FLOOR,
  LIQUIDITY_DOLLAR_VOL_FLOOR,
  LIQUIDITY_FILTERS_KEY,
  LIQUIDITY_PRICE_FLOOR,
} from './liquidityFilters'
import { SCAN_MIN_AVG_VOL_DEFAULT, SCAN_MIN_PRICE_DEFAULT, SCAN_STAGE1_CAP_DEFAULT, SCAN_STAGE1_PAGE_SIZE } from './scanDefaults'
import { DEFAULT_FILTERS, DEFAULT_MIN_ADR_PCT, DEFAULT_MIN_AVG_DOLLAR_VOL, GROUP_VIEW_DEFAULT_FILTERS, MAX_EXTENSION_ADR50_PRESETS, MIN_ADR_PCT_PRESETS, NEAR_HIGHS_PRESETS } from '../types'
import { SEARCH_POOL_NOTE } from './ideaFilters'
import {
  EXTENSION_ADR50_FORMULA,
  EXTENSION_ADR50_FORMULA_EQUIV,
  EXTENSION_ADR50_MODEST,
  EXTENSION_ADR50_STRETCHED,
} from './extensionAdr'
import { CHART_RIGHT_OFFSET_BARS, VOLUME_SMA_PERIOD } from './chartData'
import { INTRADAY_RVOL_CONFIG, MIN_FULL_BASELINE_SESSIONS } from './rvolTod'
import { PREMARKET_CONFIG, RVOL_DAILY_TOOLTIP } from './premarket'
import { CHART_SMA_COLORS_KEY, CHART_SMA_PREFS_KEY, DEFAULT_SMA_COLORS } from './chartSmaColors'
import type { GroupPeriod } from '../types'
import { BREADTH_RULES as BR, STOCKBEE_UNIVERSE } from './breadth'

export interface MetricDef {
  label: string
  /** One line, shown under the label. */
  short: string
  /** How it is calculated. One to three sentences. */
  how: string
  /** Caveats, filter behavior, or thresholds that do not fit in `how`. */
  notes?: string
}

function d(label: string, short: string, how: string, notes?: string): MetricDef {
  return notes ? { label, short, how, notes } : { label, short, how }
}

/** Strict contraction rule. Numbers come from {@link TIGHT_CONFIG}. */
export function tightRuleText(): string {
  const c = TIGHT_CONFIG
  return `All of these must pass over the last ${c.recentWindow} sessions versus the prior ${c.baselineSessions}: average daily range% ratio <= ${c.rangeRatioMax}, close-to-close spread ((max close − min close) / min close × 100) <= min(${c.closeSpreadMaxMultipleOfAdr} × baseline ADR%, ${c.closeSpreadAbsMaxPct}%), and average volume / the trailing ${c.volumeAvgSessions}-session average <= ${c.volumeRatioMax}. Price must also sit within ${c.nearHighMaxPct}% of the ${c.highLookback}-session high (pctFrom52wHigh >= -${c.nearHighMaxPct}) and above both the ${c.sma50Period}-day SMA and the ${c.sma200Period}-day SMA. Shorter moving averages are not part of this rule.`
}

/** Point build. Numbers come from {@link KYLE_SCORE_CONFIG}. */
export function kyleScoreRuleText(): string {
  const k = KYLE_SCORE_CONFIG
  return `Returns ${k.below200Score} when price is not above the 200-day SMA, and that score is not clamped. Otherwise it starts at ${k.base} and adds ${k.aboveSma50} above SMA${SMA_PERIODS.sma50}, ${k.aboveSma20} above SMA${SMA_PERIODS.sma20}, ${k.aboveSma10} above SMA${SMA_PERIODS.sma10}, ${k.nearHighPoints} when pctFrom52wHigh >= -${k.nearHighPct} (else ${k.nearHighSoftPoints} when >= -${k.nearHighSoftPct}), ${k.rvolHighPoints} when effective RVOL >= ${k.rvolHigh} (else ${k.rvolMidPoints} when >= ${k.rvolMid}), ${k.priorRunHighPoints} when priorRunPct >= ${k.priorRunHigh} (else ${k.priorRunMidPoints} when >= ${k.priorRunMid}), and ${k.adrPoints} when ADR% is from ${k.adrMin} through ${k.adrMax}. The score does not read a grade. It is rounded to 2 decimals and clamped to ${k.clampMin}–${k.clampMax}.`
}

function rvolHow(): string {
  const c = INTRADAY_RVOL_CONFIG
  const n = BAR_WINDOWS.rvolSessions
  return `Effective RVOL is time-of-day RVOL when that value is present (rvolSource tod), otherwise the daily fallback. Time-of-day RVOL divides today's cumulative regular-hours volume through the last completed ${c.slotMinutes}-minute slot by the mean cumulative volume at that same slot. Completed slots only: a bar counts once now is at least ${c.slotMinutes} minutes past its start, so the in-progress bar is excluded. At least ${c.minCompletedSlots} completed slots are required. The baseline uses the last ${c.sessionsBack} full sessions, and a full session has ${c.fullSessionSlots} regular bars from 09:30 to 16:00 ET. Half-days and any session with fewer than ${c.fullSessionSlots} bars are skipped. Fewer than ${MIN_FULL_BASELINE_SESSIONS} full sessions makes the time-of-day value null. Outside weekdays 09:30–16:00 ET, or when today has no bars, it is null and the daily fallback is used. The daily fallback is the latest daily volume divided by the average of the prior ${c.dailyFallbackSessions} daily volumes. The raw 20-day ratio stays on rvol20: latest daily volume divided by the average of the prior ${n} sessions (latest bar excluded), and it is not the effective value. The scan freezes the time-of-day figure.`
}

function adrHow(): string {
  const n = BAR_WINDOWS.adrSessions
  return `Mean of (high − low) / close × 100 over the prior ${n} sessions, excluding the latest bar. A non-positive close contributes 0.`
}

function extensionAdr50How(): string {
  const n = BAR_WINDOWS.adrSessions
  return `Canonical: ${EXTENSION_ADR50_FORMULA}. Equivalent: ${EXTENSION_ADR50_FORMULA_EQUIV}. ADR% is the mean of (high − low) / close × 100 over the prior ${n} sessions, excluding the latest bar. Positive means extended above the 50 SMA; negative means below; zero when price equals the 50 SMA. Null when price ≤ 0, sma50 is missing or non-finite, or adrPct ≤ 0 (UI shows —). Stored on the idea rounded to 2 decimals.`
}

function extensionAdr50FilterHow(): string {
  return `${extensionAdr50How()} When a threshold T is selected, rows with a known extensionAdr50 > T are hidden. Ideas with extensionAdr50 == null (unknown) are kept. Names below the 50 SMA (negative extension) always pass.`
}

function dollarVolFloorM(dollars: number): string {
  return `$${dollars / 1_000_000}M`
}

function maxExtensionAdr50Label(t: number | null): string {
  return t == null ? 'Any (no filter)' : `< ${t} ADR`
}

function extensionAdr50PresetNote(): string {
  const presets = MAX_EXTENSION_ADR50_PRESETS.map((t, i) =>
    i === 0 ? `< ${t} ADR` : `< ${t}`,
  ).join(' | ')
  const scanText = maxExtensionAdr50Label(DEFAULT_FILTERS.maxExtensionAdr50)
  const groupText = maxExtensionAdr50Label(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50)
  return `Presets: Any (no filter) | ${presets}. Normal scan default: ${scanText}. Group view default: ${groupText}. A missing stored value migrates to the normal-scan default. Explicit null stays Any.`
}

function highHow(): string {
  const n = BAR_WINDOWS.high52Sessions
  return `(price / maximum high of the last ${n} sessions − 1) × 100. Negative means below that high. A non-positive high yields 0.`
}

function nearHighsFilterHow(): string {
  return `${highHow()} The filter distance is the absolute value of min(0, pctFrom52wHigh), so a print above the high counts as 0. When maxPctFromHigh is a number, rows with distance > maxPctFromHigh are hidden. null is Any and hides nothing on distance.`
}

function nearHighsPresetNote(): string {
  const presets = NEAR_HIGHS_PRESETS.map((t) => `${t}%`).join(' | ')
  const def = DEFAULT_FILTERS.maxPctFromHigh
  const defaultText = def == null ? 'Any (no filter)' : `≤ ${def}%`
  return `Presets: Any (no filter) | ${presets}. Default: ${defaultText}. Select only. A stored 100 or any value >= 100 migrates to Any; exact presets are kept; any other finite number snaps to the nearest preset (the lower preset when two are equally close).`
}

function dayHow(): string {
  return `Day% is (price / previous regular-session close − 1) × 100. resolvePrevClose picks the close of the session before the one that printed price. Yahoo chartPreviousClose on a 1-year chart is the close before that range, about a year ago, and is not used.`
}

function perfHow(label: string, sessions: number): string {
  return `${label} is (price / close ${sessions} sessions earlier − 1) × 100. The anchor is bars[max(0, length − 1 − ${sessions})].c.`
}

function dolHow(): string {
  const n = BAR_WINDOWS.dolVolSessions
  return `Average of close × volume over the prior ${n} sessions, excluding the latest bar. The cell formats that average with K, M, or B.`
}

function smaHow(period: number): string {
  return `Simple average of the last ${period} closes. "Above" means price > that average, so a price equal to the average is not above. Distance percent is (price / SMA − 1) × 100.`
}

function priorRunHow(): string {
  const p = PRIOR_RUN_PROXY
  return `Lowest low in the ${p.runLookback} sessions before the recent ${p.baseLookback}-session base, then percent from that low to the base high. With fewer than run + base + ${p.minExtraBars} bars, it uses percent from the low ${p.shortHistoryOffset} sessions back to the latest high. Proxy only, not Kyle's Inc%.`
}

function tightDaysHow(): string {
  const t = TIGHT_DAYS_PROXY
  return `In the last ${t.lookback} sessions, count days whose (high − low) / close is below ${t.rangeFactor} × that window's average range, or whose close is within ${t.maProximityPct}% of that bar's SMA${SMA_PERIODS.sma10} or SMA${SMA_PERIODS.sma20}. Returns 0 when history is shorter than lookback + ${t.historyExtra}. This is not the strict tight-consolidation flag.`
}

function baseLengthHow(): string {
  const b = BASE_LENGTH_PROXY
  return `Trailing streak of sessions whose (high − low) / close is below ${b.rangeFactor} × the mean range of a window of up to ${b.maxLookback} sessions (length min(maxLookback, bars − ${b.historyReserve})). Returns 0 below ${b.minBars} bars. The MA-proximity test used by tight days is not applied.`
}

function earningsHow(): string {
  const e = EARNINGS_PROXIMITY
  return `classifyEarningsProximity counts weekdays from today to the earnings date (weekends skipped, exchange holidays not). avoid when that count is <= ${e.avoidMaxTradingDays} (same day is 0, next trading day is 1). alert when the count is ${e.alertTradingDays}. clear when the date is further out, missing, or already past.`
}

function regimeHow(): string {
  const r = REGIME_CONFIG
  return `Needs at least ${r.minBars} QQQ daily bars. 10>20 is ON when SMA${SMA_PERIODS.sma10} > SMA${SMA_PERIODS.sma20}. ST is Uptrend when price > SMA${SMA_PERIODS.sma50} and the SMA50 slope over ${r.slopeLookbackSessions} sessions is >= ${r.upSlopeMinPct}%, Downtrend when price < SMA${SMA_PERIODS.sma50} and the slope is <= ${r.downSlopeMaxPct}%, otherwise Sideways. Slope is (SMA50 now / SMA50 after dropping the last ${r.slopeLookbackSessions} closes − 1) × 100.`
}

const FINVIZ_PERF: Record<GroupPeriod, string> = {
  '1d': 'perfT (today change), stored as dayPct',
  '1w': 'perfW (Perf Week), stored as weekPct',
  '1m': 'perfM (Perf Month), stored as perf1m',
  '3m': 'perfQ (Perf Quart, 13-week), stored as perf3m',
  '6m': 'perfH (Perf Half), stored as perf6m',
}

const FALLBACK_PERF: Record<GroupPeriod, string> = {
  '1d': "the average of scan members' dayPct",
  '1w': "the average of scan members' 1-month performance divided by 4 (not a 5-session return)",
  '1m': `the average of scan members' perf1M (${BAR_WINDOWS.perf1mSessions} sessions)`,
  '3m': `the average of scan members' perf3M (${BAR_WINDOWS.perf3mSessions} sessions)`,
  '6m': `the average of scan members' perf6M (${BAR_WINDOWS.perf6mSessions} sessions)`,
}

function groupColumn(period: GroupPeriod): MetricDef {
  const meta = GROUP_PERIODS[period]
  const sessions = PERIOD_SESSIONS[period]
  const member =
    period === '1d'
      ? 'price / prevClose − 1, with prevClose from resolvePrevClose'
      : `price versus the close ${sessions} completed sessions before the price session`
  return d(
    meta.label,
    `Group ${meta.label} performance.`,
    `Finviz groups page field ${FINVIZ_PERF[period]}. Screener order token is ${meta.order}. The internal fallback writes this field as ${FALLBACK_PERF[period]}. Leader and drill-down member returns use ${member}.`,
    `Selecting ${meta.label} re-ranks with rankGroups (this field descending, then ${meta.tieBreak.join(', ')}), saves localStorage qm-groups-period, rebuilds the Stage-1 universe from the new top 12 snapshot members, and rescans. It also reloads leaders plus an open drill-down. Finviz week/month/quarter/half windows are about 5/20/65/130 sessions, so member figures (${PERIOD_SESSIONS['1w']}/${PERIOD_SESSIONS['1m']}/${PERIOD_SESSIONS['3m']}/${PERIOD_SESSIONS['6m']}) can differ by a few points. 1W is a sortable table column (Finviz perfW → weekPct).`,
  )
}

function chartSma(period: number): MetricDef {
  return d(
    `SMA ${period}`,
    `Toggle the ${period}-session average line.`,
    `smaSeries is the average of the last ${period} closes on the daily bars loaded for this chart. The first ${period - 1} points are null. The chip shows or hides that line. Same average as the scan's SMA${period}.`,
  )
}

const looseAboveNote = (period: number, flag: string) =>
  `The FiltersBar chip keeps rows where ${flag} is true (price > SMA${period}). Default for the 50-day chip on a normal scan is ${DEFAULT_FILTERS.requireSma50 ? 'on' : 'off'}; 10- and 20-day chips default off. Group view does not require the 10, 20, or 50 chips.`

const earningsChipNote = (status: string) =>
  `The earnings chip includes or excludes status "${status}". Clearing the last chip selects every status again.`

const BREADTH_UNIVERSE_TEXT = `Universe: all US-listed common stocks from Nasdaq Trader's nasdaqlisted.txt + otherlisted.txt (ETFs, test issues, warrants, units, rights, preferreds and notes excluded; refreshed daily; falls back to the Finviz membership snapshot if the lists cannot be fetched); a stock counts on a day only if that day's close ≥ $${BR.minPrice}, its 20-session average dollar volume (close × volume) ≥ $${BR.minDollarVolume20 / 1e6}M, and it has ≥ 21 prior daily bars. Yahoo 2y daily bars. The newest row uses today's partial (intraday) bar until the close.`
const BREADTH_SCALE_TEXT = `Colour thresholds for counts are Stockbee's (built on ~${STOCKBEE_UNIVERSE.toLocaleString('en-US')} stocks) scaled by universe ÷ ${STOCKBEE_UNIVERSE}.`

export const METRIC_DEFS = {
  ticker: d(
    'Ticker',
    'Symbol on the scan row.',
    'The ticker string from the scan or group drill-down. It is not a calculated metric.',
  ),
  name: d(
    'Name',
    'Company name on the row.',
    'Quote long or short name when the feed sent one, otherwise the name stored with the universe entry.',
  ),
  ideaGroup: d(
    'Finviz group',
    'Finviz industry on the idea.',
    'The scan sets groupId and groupName from the membership snapshot. A ticker in more than one group uses the current top-12 group with the best rank on the selected period. The detail header prefixes this label with Finviz. Yahoo sector/industry and WATCHLIST_GROUPS are used only when the snapshot has no row. The rank next to it (ideaGroupRank) is the Leading groups position on the selected period.',
  ),
  ideaGroupRank: d(
    'Group rank',
    "Position of this ticker's Finviz group in the Leading groups ranking for the selected period.",
    'ideaGroupRank sorts the live Finviz groups with rankGroups on the period selected in the Leading groups panel (1D / 1W / 1M / 3M / 6M; that field descending, then the panel tie-breaks) and shows #rank/total plus the period label. The group is matched by normalized id/slug/name (ideaMatchesFinvizGroup). Changing the period updates it. Hidden when the group is Other/unknown, the groups list is not loaded, or no live group matches. Lookup rows outside the scanned groups still get a rank when their group is in the live list.',
  ),
  price: d(
    'Price',
    'Last price used for every percent.',
    'snap.price when the quote price differs from the last daily bar, otherwise that bar\'s close. Rounded to cents in the idea payload.',
  ),
  dayPct: d('Day%', 'Session change versus the prior close.', dayHow(), 'Ideas table, detail, watchlist, and the chart header all use this field.'),
  rvol: d(
    'RVOL',
    'Effective relative volume: time-of-day, or the 10-day daily fallback.',
    rvolHow(),
    `Finviz relative volume uses about a 3-month average, so these values differ. Min RVOL, kyleScore, catalyst candidates (CATALYST_FETCH.rvolMin), and the table sort all read this effective rvol. A blank Min RVOL input is stored as ${DEFAULT_FILTERS.minRvol}. The amber cell color starts at RVOL >= ${KYLE_SCORE_CONFIG.rvolHigh}. TOD is the intraday print. prev is the last session's daily RVOL, not a live print. ${RVOL_DAILY_TOOLTIP} The column header reads live when intradayRvolMeta.asOf falls inside a weekday 09:30–16:00 ET, and prev otherwise. That uses the scan timestamp, not the browser clock. The full scan computes time-of-day RVOL only for names above both the 200-day and 50-day SMAs. Names below either average stay on the daily fallback. A name above both averages stays on the daily fallback when the scan ran outside that window or the intraday lookup failed. Frozen at scan time. Group view stays on the daily fallback and uses the same prev label.`,
  ),
  rvolTod: d(
    'RVOL TOD',
    'Time-of-day relative volume at the last completed slot.',
    rvolHow(),
    'Null when the scan fell back to daily. The table tag TOD means rvolSource is tod.',
  ),
  rvolDaily10: d(
    'RVOL 10D',
    'Daily fallback: latest volume versus the prior 10 sessions.',
    `Latest daily volume divided by the average of the prior ${INTRADAY_RVOL_CONFIG.dailyFallbackSessions} daily volumes. This is idea.rvol when rvolSource is daily.`,
  ),
  rvol20: d(
    'RVOL 20D',
    'Raw 20-day ratio, kept beside the effective value.',
    `Latest daily volume divided by the average of the prior ${BAR_WINDOWS.rvolSessions} sessions, latest bar excluded. Zero when that average is 0. Not used for filters or the score.`,
  ),
  pmGapPct: d(
    'PM gap',
    'Pre-market price versus the prior regular close.',
    'pmGapPct = (pmPrice / prior regular close − 1) × 100. pmPrice is the close of the last Yahoo 5-minute bar with a non-null close from 04:00 to 09:30 ET (interval=5m, range=2d, includePrePost=true). The prior regular close is the close of the last daily bar whose America/New_York date is strictly before pmSessionDate. chartPreviousClose is not used. Null when that close cannot be determined, when the name is not above both the 200-day and 50-day SMAs, or when the lookup fails.',
    'Yahoo pre-market bars carry no volume: every pre-market bar volume is 0, so this field is price only. PM RVOL was not built. No free source gives per-time-of-day pre-market volume history for the last ~10 sessions. The scan attaches a cached value and does not wait on the network. A background fill updates later dashboard reads. After 09:30 ET the Gap column shows the open gap instead while the regular session is on.',
  ),
  pmPrice: d(
    'PM price',
    'Last pre-market print.',
    'Close of the latest Yahoo 5-minute bar between 04:00 and 09:30 ET with a non-null close (interval=5m&range=2d&includePrePost=true). Thin names may have only one to five bars. Null when the name is not above both SMAs or there is no pre-market print.',
    'The existing regular-hours chart calls stay includePrePost=false. This price uses a separate call.',
  ),
  pmVolume: d(
    'PM volume',
    'Cumulative pre-market shares.',
    'Nasdaq extended-trading (markettype=pre, assetclass=stocks) cumulative share volume. Commas are stripped. N/A, blank, and null become null. The string 0 is the only zero. Tickers with a dot or dash are skipped and stay null. Null when the name is not above both the 200-day and 50-day SMAs or the lookup fails.',
    'Yahoo chart volume is not used: every pre-market bar volume is 0. PM RVOL against the last ~10 sessions was not built, because no free source publishes per-time-of-day pre-market volume history. The scan attaches a cached value and does not wait on the network. A background fill updates later dashboard reads. The Nasdaq payload has no date. Volume is attached when the Yahoo pre-market session date matches the clock, or, when Yahoo has no pre-market bars, dated from the clock and counted as volumeDateAssumed.',
  ),
  pmVolPctAdv20: d(
    'PM vol % of 20d ADV',
    'Pre-market shares as a percent of 20-day average daily share volume.',
    `pmVolume / the average of up to ${PREMARKET_CONFIG.advSessions} prior daily share volumes (the latest daily bar excluded, the same window as dollar volume) × 100. Computed from the daily bars already used for scoring. No extra network call. Null when volume or that average is missing.`,
    'This is not PM RVOL. PM RVOL was not built: Yahoo pre-market bars have no volume, and no free source has per-time-of-day pre-market volume for prior sessions.',
  ),
  openGapPct: d(
    'Open gap',
    'Regular-session open versus the prior close.',
    'openGapPct = (first regular-session 5-minute bar open at or after 09:30 ET / prior regular close − 1) × 100. Computed only once 09:30 ET has passed on that session date. The prior close is the last daily bar strictly before that date, not chartPreviousClose. Null before the open.',
    'The Gap column shows this value, labelled open, while the regular session (09:30–16:00 ET) is on and the open gap is for today. After hours, on weekends, overnight, and before 04:00 ET the column returns to the pre-market gap.',
  ),
  pmSessionDate: d(
    'PM session',
    'ET date the pre-market numbers belong to.',
    'The America/New_York date of the most recent session that has pre-market bars in the 2-day Yahoo chart. On a weekend or holiday, or before 04:00 ET on a trading day, that is the previous trading day when the chart has no newer bars. When the chart has no pre-market bars but Nasdaq returns a volume, the date is the clock\'s latest trading day whose pre-market has started.',
    'Nasdaq does not send a date, so a volume kept without Yahoo pre-market bars is a clock assumption (volumeDateAssumed on the scan meta).',
  ),
  pmAsOf: d(
    'PM as of',
    'Time of the last pre-market bar used.',
    'Epoch time of that Yahoo bar, shown in America/New_York. It is the bar close time, not a live quote clock. A later warm pass can replace it. The Gap chip uses premarketMeta.asOf, not the browser clock.',
  ),
  pmLive: d(
    'PM live',
    'Whether the scan ran inside this session\'s pre-market.',
    'True only when the scan ran on a trading weekday from 04:00 until 09:30 ET and the numbers belong to that same session. False for a later look at the same session. Null when the name was not fetched. A full-day holiday is not live.',
    'The Gap column uses a PM chip only while that window is still open. After it closes the same numbers are labelled with the weekday and drawn muted.',
  ),
  gapColumn: d(
    'Gap',
    'Pre-market gap, or the opening gap after the open.',
    'While pre-market is live (04:00–09:30 ET and pmLive), the cell shows pmGapPct with a PM chip. During the regular session, when openGapPct is for today, the cell shows that open gap labelled open. After hours, on weekends, overnight, and before 04:00 ET it shows the last pre-market gap labelled PM plus the weekday of pmSessionDate (for example PM Fri), muted, and never as live. Blank (-) when null.',
    'Only names above both the 200-day and 50-day SMAs are fetched. Everyone else is blank. Price is the Yahoo extended chart (includePrePost=true). The column is not volume. The chip clock is premarketMeta.asOf from the server, not the browser clock. PM RVOL is not shown and was not built, because Yahoo pre-market bars have no volume and no free source has the history a time-of-day ratio needs. The first header click sorts descending. Nulls sort last.',
  ),
  pmVolColumn: d(
    'PM vol',
    'Pre-market share volume and its percent of 20-day average daily volume.',
    `Compact shares and pmVolPctAdv20. Muted, with a weekday chip, when the print is not live. Blank (-) when null. The percent uses up to ${PREMARKET_CONFIG.advSessions} prior daily share volumes already on the scan, latest bar excluded.`,
    'Source is Nasdaq extended-trading. Yahoo pre-market bars contribute no volume (each bar volume is 0). PM RVOL was not built. Only names above both SMAs are fetched. The scan attaches a cached value. A background fill updates later dashboard reads. The first header click sorts descending. Nulls sort last.',
  ),
  adrPct: d('ADR%', 'Average daily range of the prior sessions.', adrHow()),
  pctFrom52wHigh: d(
    '% from 52w high',
    'Distance from the 252-session high.',
    highHow(),
    `The near ATH characteristic is pctFrom52wHigh >= -${NEAR_ATH_PCT}. The ideas cell turns green when the absolute value is within ${NEAR_ATH_PCT}.`,
  ),
  perf1m: d('1M', 'Idea return over about one month.', perfHow('1M', BAR_WINDOWS.perf1mSessions)),
  perf3m: d('3M', 'Idea return over about three months.', perfHow('3M', BAR_WINDOWS.perf3mSessions), 'The detail sparkline is green when this value is >= 0.'),
  perf6m: d('6M', 'Idea return over about six months.', perfHow('6M', BAR_WINDOWS.perf6mSessions)),
  aboveSma200: d(
    'Above 200 SMA',
    'Hard trend gate.',
    smaHow(SMA_PERIODS.sma200),
    'The scan scores names below the 200-day SMA and keeps them in the payload. The > 200 SMA chip (requireAbove200, default on) hides them in the table. Turn it off to show them. Group view includes below-200 members and the chip hides them until it is turned off.',
  ),
  belowSma200: d(
    'Below 200 SMA',
    'Fails the hard trend gate.',
    `Shown when aboveSma200 is false, which is price <= the ${SMA_PERIODS.sma200}-day SMA (price > average is the only pass). The characteristic tag is Below 200MA. The Trend column prints <200.`,
  ),
  aboveSma50: d(
    '> 50 SMA',
    'Loose price versus the 50-day average.',
    smaHow(SMA_PERIODS.sma50),
    looseAboveNote(SMA_PERIODS.sma50, 'aboveSma50'),
  ),
  aboveSma10: d(
    '> 10 SMA',
    'Loose price versus the 10-day average.',
    smaHow(SMA_PERIODS.sma10),
    looseAboveNote(SMA_PERIODS.sma10, 'aboveSma10'),
  ),
  aboveSma20: d(
    '> 20 SMA',
    'Loose price versus the 20-day average.',
    smaHow(SMA_PERIODS.sma20),
    looseAboveNote(SMA_PERIODS.sma20, 'aboveSma20'),
  ),
  pctAboveSma200: d(
    'vs 200 SMA',
    'Percent the price sits above or below SMA200.',
    smaHow(SMA_PERIODS.sma200),
  ),
  pctAboveSma50: d(
    'vs 50 SMA',
    'Percent the price sits above or below SMA50.',
    smaHow(SMA_PERIODS.sma50),
  ),
  extensionAdr50: d(
    'Ext. 50SMA',
    'How many ADRs the price sits above the 50-day SMA.',
    extensionAdr50How(),
    `This is the ADR-multiple form. TradingIdea.pctAboveSma50 stays (price / SMA50 − 1) × 100 and is not divided by ADR% to produce this field. Colour: green at or below ${EXTENSION_ADR50_MODEST} ADR (including negative), amber through ${EXTENSION_ADR50_STRETCHED}, red above that.`,
  ),
  sma200: d('SMA200', '200-session average of closes.', smaHow(SMA_PERIODS.sma200)),
  nearAth: d(
    'Near ATH',
    'Within a few percent of the 52-week high.',
    `Characteristic "near ATH" when pctFrom52wHigh >= -${NEAR_ATH_MAX_PCT}. NEAR_ATH_MAX_PCT is ${NEAR_ATH_MAX_PCT}, the same number as NEAR_ATH_PCT (${NEAR_ATH_PCT}). The percent itself is ${highHow()} The % 52w Hi cell turns green inside that band.`,
  ),
  tightConsolidation: d(
    'Tight consolidation',
    'Range and volume contraction near the highs.',
    tightRuleText(),
    'The Tight badge in the Tight column and the Tight consolidation chip use this flag (requireTight). It is independent of the tightDays proxy. The badge sits next to the tightDays/baseLengthDays counts.',
  ),
  tightRangeRatio: d(
    'Range contraction',
    'Recent range versus the baseline range.',
    `recent ${TIGHT_CONFIG.recentWindow}-session average of (high−low)/close, divided by the same average over the prior ${TIGHT_CONFIG.baselineSessions} sessions. Passes at <= ${TIGHT_CONFIG.rangeRatioMax}.`,
  ),
  tightVolumeRatio: d(
    'Volume ratio',
    'Recent volume versus the longer average.',
    `Average volume of the last ${TIGHT_CONFIG.recentWindow} sessions divided by the average of the last ${TIGHT_CONFIG.volumeAvgSessions} sessions (the recent window is included in that average). Passes at <= ${TIGHT_CONFIG.volumeRatioMax}.`,
  ),
  tightCloseSpread: d(
    'Close spread',
    'How far closes drifted inside the window.',
    `Over the last ${TIGHT_CONFIG.recentWindow} closes, (max − min) / min × 100. The cap is the minimum of ${TIGHT_CONFIG.closeSpreadMaxMultipleOfAdr} × baseline ADR% and ${TIGHT_CONFIG.closeSpreadAbsMaxPct}%.`,
  ),
  tightWindowDays: d(
    'Tight window',
    'How many sessions the contraction looks at.',
    `The recent window is ${TIGHT_CONFIG.recentWindow} sessions (TIGHT_CONFIG.recentWindow). The stored detail.days is that same length.`,
  ),
  tightNearHigh: d(
    'Near 52-week high',
    'Tight rule distance from the high.',
    `${highHow()} The tight rule passes this part when the percent is >= -${TIGHT_CONFIG.nearHighMaxPct}.`,
  ),
  tightAboveSma50: d(
    'Above SMA50',
    'Tight rule versus the 50-day average.',
    `Price must be above the ${TIGHT_CONFIG.sma50Period}-day SMA. This is the tight-consolidation gate, not the > 50 SMA filter.`,
  ),
  tightAboveSma200: d(
    'Above 200 DMA',
    'Tight rule versus the 200-day average.',
    `Price must be above the ${TIGHT_CONFIG.sma200Period}-day SMA. This is the tight-consolidation gate. Shorter averages are not required.`,
  ),
  priorRunPct: d(
    'Prior run%',
    'Percent from the prior low into the base high.',
    priorRunHow(),
  ),
  tightDays: d('Tight days', 'Sessions that were quiet or pinned to a short SMA.', tightDaysHow(), 'The cell prints tightDays/baseLengthDays. The number after the slash is base length.'),
  baseLengthDays: d('Base length', 'Trailing streak of narrow-range days.', baseLengthHow()),
  dolVol: d(
    'DolVol',
    'Average dollar volume.',
    dolHow(),
    `The Min DolVol box compares this average with minAvgDollarVol. A normal scan starts at ${dollarVolFloorM(DEFAULT_MIN_AVG_DOLLAR_VOL)}. Group view starts at ${dollarVolFloorM(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol)}.`,
  ),
  kyleScore: d(
    'kyleScore',
    'Heuristic quality score, not the official Rating.',
    kyleScoreRuleText(),
    'The 10-day and 20-day points use the loose above-SMA flags. The score does not read a grade. Pinning a row writes the ticker into the manual watchlist (same list as the Watchlist panel).',
  ),
  earningsStatus: d(
    'Earnings',
    'How close the next report is.',
    earningsHow(),
    'The column badge prints the status or the trading-day count. Earnings avoid sorts to the bottom of the scanner table.',
  ),
  earningsAvoid: d('Earnings avoid', 'Same day or next trading day.', earningsHow(), earningsChipNote('avoid')),
  earningsAlert: d('Earnings alert', 'Two trading days out.', earningsHow(), earningsChipNote('alert')),
  earningsClear: d('Earnings clear', 'Further out, unknown, or already reported.', earningsHow(), earningsChipNote('clear')),
  catalyst: d(
    'Catalyst',
    'Important news inside the rolling 48h window.',
    catalystDefinitionText(),
    'The scan file stores null. The server merges a checked result onto the response. The Has catalyst chip keeps rows where hasCatalyst is true (or, on an older payload, where the display string is non-null). Pending and unchecked names are excluded and counted separately. Earnings and GAP tags are added only when the headline matches earnings/eps or gap/gapped. Future earnings avoid is a separate gate.',
  ),
  catalystStatus: d(
    'Catalyst status',
    'Whether this name has been looked up.',
    'checked means a news lookup finished (a catalyst or an honest miss). pending means the name is a candidate and the lookup has not finished. unchecked means it was not a candidate this pass. error means the lookup failed and will be retried after the short negative cache.',
  ),
  hasCatalyst: d(
    'Has catalyst',
    'Filter for a volume-moving headline.',
    catalystDefinitionText(),
    'Counts positive and negative direction. Pending and unchecked ideas are hidden while this is on, and the bar reports how many of those are not yet checked.',
  ),
  charEarnings: d(
    'Earnings tag',
    'Catalyst text mentions earnings.',
    'Added only when the catalyst matches /\\bearnings?\\b|\\beps\\b/i. An empty catalyst never invents the tag.',
  ),
  charGap: d(
    'GAP tag',
    'Catalyst text mentions a gap.',
    'Added only when the catalyst matches /\\bgap\\b|\\bgapped?\\b/i. An empty catalyst never invents the tag.',
  ),
  sparkline: d(
    'Sparkline',
    'Recent daily closes.',
    `The last ${BAR_WINDOWS.sparkSessions} closes, rounded to cents. The line is red when 3M performance is negative and green otherwise.`,
  ),
  trendGate: d(
    'Trend gate',
    'The four loose above-SMA flags.',
    `aboveSma200/50/20/10 are price > SMA${SMA_PERIODS.sma200}/${SMA_PERIODS.sma50}/${SMA_PERIODS.sma20}/${SMA_PERIODS.sma10}. The Trend column prints <200 or >200, and >50 when price is above the 50-day average.`,
  ),
  ideaNotes: d(
    'Notes',
    'Provider note stored on the idea.',
    'Live scans store which provider produced the bars. Catalyst headlines are merged after the scan from news inside 48 hours. It is not a second score.',
  ),
  filterSearch: d(
    'Search',
    'Ticker prefix or exact, plus name and group.',
    'Ticker matches prefix or exact (case-insensitive). Name, group name, and characteristic tags use the haystack includes(). An empty box matches everything. When the box is non-empty, the table shows every scanned-pool match even if other filters fail (search intent wins).',
  ),
  searchOverride: d(
    'Outside filters',
    'Search match that fails the other chips.',
    'When search is non-empty, selectVisibleIdeas shows every scanned idea that matches ticker/name/group even if it fails dollar volume or any other gate. Those rows carry searchOverride and this tag. passesFilters itself stays the strict AND of every filter.',
    SEARCH_POOL_NOTE,
  ),
  outsideScan: d(
    'Outside scanned groups',
    'Scored on demand; not in the leading-groups universe.',
    'GET /api/market/idea/:symbol runs scoreTickers on that one ticker and keeps the row even when price is below the 200-day SMA. The leading-groups top-12 universe, scan caps, and scan cache are unchanged. The row is appended with outsideScan and bypasses the filter bar the same way other search matches do. Cache 10 minutes per symbol.',
  ),
  filterMinRvol: d(
    'Min RVOL',
    'Hide names under a relative-volume floor.',
    `${rvolHow()} passesFilters drops the row when effective rvol < minRvol.`,
    `A blank or non-numeric input is stored as ${DEFAULT_FILTERS.minRvol}, which hides nothing. Finviz uses about a 3-month average, so this RVOL will not match Finviz.`,
  ),
  filterPriceGt5: d(
    'Price > $5',
    'Hide names at or under $5.',
    `Client-side liquidity toggle. A finite last price at or under $${LIQUIDITY_PRICE_FLOOR} is dropped when this is on. Unknown price is kept and shown as "?" — never guessed. Default on. Shared with Market Pulse (${LIQUIDITY_FILTERS_KEY}).`,
    `Scanner Stage 1 still uses a looser universe floor (price ≥ $${SCAN_MIN_PRICE_DEFAULT}). This toggle does not change the server universe.`,
  ),
  filterAvgVol100k: d(
    'Avg vol > 100K',
    'Hide names at or under 100K average shares.',
    `Client-side liquidity toggle. 20-day average share volume; derived as 20d dollar volume ÷ price when that pair is known. A finite value at or under ${LIQUIDITY_AVG_VOL_FLOOR.toLocaleString('en-US')} is dropped when this is on. Unknown is kept. Default on.`,
    `Scanner Stage 1 still uses a looser universe floor (avg vol ≥ ${SCAN_MIN_AVG_VOL_DEFAULT.toLocaleString('en-US')}).`,
  ),
  filterDollarVol20m: d(
    '$Vol > $20M',
    'Hide names under $20M 20-day average dollar volume.',
    `Client-side liquidity toggle. 20-session average of close × volume. A finite value below $${LIQUIDITY_DOLLAR_VOL_FLOOR / 1_000_000}M is dropped when this is on. Unknown is kept. Default on.`,
    `On the scanner this sits next to Min DolVol (default $${DEFAULT_MIN_AVG_DOLLAR_VOL / 1_000_000}M). The stricter of the two floors applies. Breadth keeps its own $5 + $5M universe and does not use these toggles.`,
  ),
  filterMinDollarVol: d(
    'Min DolVol',
    'Hide names under an average dollar-volume floor.',
    `${dolHow()} passesFilters drops the row when that average is a finite number below minAvgDollarVol. A missing average is kept.`,
    `The box is millions of dollars. Default on a normal scan is ${dollarVolFloorM(DEFAULT_MIN_AVG_DOLLAR_VOL)} (${DEFAULT_MIN_AVG_DOLLAR_VOL} dollars). Group view defaults to ${dollarVolFloorM(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol)} (${GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol} dollars). A blank input is stored as 0. migrateStoredFilters fills a missing value with the normal-scan default. The shared $Vol > $20M toggle is independent; when both are on, the stricter (higher) floor applies.`,
  ),
  filterMaxPctFromHigh: d(
    'Near highs ≤',
    'Hide names farther than T percent under the 52-week high.',
    nearHighsFilterHow(),
    nearHighsPresetNote(),
  ),
  filterMaxExtensionAdr50: d(
    'Max ADR extension from 50 SMA',
    'Hide names stretched more than T ADRs above the 50-day SMA.',
    extensionAdr50FilterHow(),
    extensionAdr50PresetNote(),
  ),
  filterMinAdrPct: d(
    'Min ADR%',
    `Hide names whose ADR% is below N. Default > ${DEFAULT_MIN_ADR_PCT}.`,
    `Keeps a row when adrPct >= N (inclusive, although the label reads "> N"). ADR%: ${adrHow()} A row without a finite ADR% is kept. Any turns the filter off.`,
    `Presets ${MIN_ADR_PCT_PRESETS.map((n) => `> ${n}`).join(', ')} or Any. Default ${DEFAULT_MIN_ADR_PCT} on the normal scan and in group view. Saved filters older than v4 take the default once.`,
  ),
  filterGroup: d(
    'Group filter',
    'Keep one industry, or all of them.',
    'All groups clears groupId. On a normal scan, a chosen id keeps ideas with that groupId. When the groups source is Finviz, the match is normalized name equality (ideaMatchesFinvizGroup: lowercase, non-alphanumerics removed) against the group id, slug, and name — not a substring. Changing the selection resets group-view filters to the group baseline and does not copy those fields onto the scan filters.',
  ),
  filterReset: d(
    'Reset filters',
    'Put the chips back to the baseline.',
    'applyFilterReset restores the scan filters to DEFAULT_FILTERS but keeps the current groupId, and restores group-view filters to the group baseline (the > 200 SMA chip still on, 10/20/50 and tight not required). It does not start a new scan.',
  ),
  filterShowAll: d(
    'Show all group members',
    'Drop the group-view gates, including below the 200-day SMA.',
    'applyShowAllGroup replaces group filters with every earnings status, the > 200 SMA chip off, SMA and tight requirements off, min RVOL 0, min dollar volume $0, Near highs ≤ Any, max ADR extension from 50 SMA Any, min ADR% Any, catalyst off, and search cleared. Scan filters are left as they are.',
  ),
  filterActiveCount: d(
    'Active filters',
    'How many controls differ from the baseline.',
    'countActiveFilters increments once per field that differs from the baseline: search, min RVOL, min dollar volume, near highs, max ADR extension from 50 SMA, min ADR%, group, each SMA / tight / > 200 SMA flag, earnings statuses, and catalyst. The baseline is the normal defaults, or the group-view baseline while a group is open. The > 200 SMA chip counts when it is off against a baseline that has it on.',
  ),
  watchlistPin: d(
    'Pin',
    'Add or remove this ticker on the manual watchlist.',
    `Pin writes the ticker into ${USER_WATCHLIST_STORAGE_KEY} (cap ${USER_WATCHLIST_CAP}). Unpin or the row remove button drops it. The ideas table, detail panel, and Watchlist panel share this list.`,
  ),
  watchlistAdd: d(
    'Add tickers',
    'Type or paste symbols onto the manual watchlist.',
    `Enter or Add accepts one or many tickers separated by commas, spaces, semicolons, or newlines. A leading $ is stripped. Symbols must match ${US_EQUITY_SYMBOL_PATTERN}. Duplicates are skipped. Adding past ${USER_WATCHLIST_CAP} names is refused.`,
  ),
  watchlistClear: d(
    'Clear all',
    'Remove every ticker from the watchlist.',
    `Asks "Clear all N? Yes / No" in the panel (no window.confirm). Disabled when the list is empty. Yes writes an empty list to ${USER_WATCHLIST_STORAGE_KEY}.`,
  ),
  watchlistUndo: d(
    'Undo clear',
    'Restore the list after Clear all.',
    `Shows "Cleared N tickers — Undo" until the next add/remove/pin or ${USER_WATCHLIST_UNDO_MS / 1000} seconds. Undo writes the previous tickers back in insertion order.`,
  ),
  watchlistRemove: d(
    'Remove',
    'Drop this ticker from the watchlist.',
    `The row X button removes only this symbol from ${USER_WATCHLIST_STORAGE_KEY}. Pin in the ideas table or detail panel does the same.`,
  ),
  watchlistOrder: d(
    'Newest first',
    'The panel shows the most recently added ticker at the top.',
    `Storage keeps insertion order (oldest first). The panel reverses that list so the newest name is first. Cap ${USER_WATCHLIST_CAP}. localStorage key ${USER_WATCHLIST_STORAGE_KEY} is per browser and per device.`,
  ),
  watchlistMissing: d(
    'Not in scan',
    'This watchlist ticker is not in the current scan results.',
    `Price and 1D % then come from GET /api/market/quote/:symbol (cache ${QUOTE_CACHE_TTL_MS / 1000}s). Stage, RVOL, ADR%, and kyleScore stay "-" because only the scan computes them.`,
  ),
  watchlistQuoteLoading: d(
    'Loading quote',
    'Fetching a live quote for a name not in the scan.',
    `GET /api/market/quote/:symbol is in flight. The panel stays usable; row order does not wait on the fetch. At most 3 quote requests run at once. Cache TTL ${QUOTE_CACHE_TTL_MS / 1000}s on the server; the tab also keeps a session cache.`,
  ),
  watchlistQuoteUnavailable: d(
    'Unavailable',
    'The quote request failed.',
    'The provider cascade returned an error. Retry runs GET /api/market/quote/:symbol again. The ticker stays on the list until you remove it.',
  ),
  watchlistNoData: d(
    'No data',
    'No usable quote for this ticker.',
    'The symbol is invalid for the quote route or the cascade returned no price/prevClose (delisted or unknown). Remove drops it from the watchlist.',
  ),
  groupRank: d(
    '#',
    'Rank after the selected period sort.',
    'rankGroups sorts by the selected period descending, breaks ties with the next-longer periods and then the other performance fields, puts missing numbers last, and rewrites rsRank as 1..n. Clicking this header sorts by that rank (first click ascending) instead of by a performance field.',
  ),
  groupName: d(
    'Group name',
    'Finviz industry, or the scan group on fallback.',
    'Finviz label from the groups page, or the scan idea groupName when the panel fell back to buildDynamicGroups. Clicking the row loads that industry\'s drill-down when the source is Finviz, and filters by groupId on the internal fallback.',
    'The detail line can include 1W (Finviz perfW), 1Y (perfY), and YTD (perfYtd) when those numbers exist. They are not table columns. The fallback builder does not set 1Y or YTD. The external-link icon opens the Finviz screener for the slug at the selected period order; it is not a metric.',
  ),
  groupLeaders: d(
    'Leaders',
    'In-scan leaders over names with a number.',
    `countGroupLeaders: N is how many of the pool have selected-period performance > 0 and also appear in the current scan. D is parsedCount, the pool rows that were passed in. The pool is the top ${LEADER_POOL_SIZE} snapshot members that have a real performance number. The membership file is a size floor only; Price > $5 / Avg vol > 100K / $Vol > $20M are client-side UI toggles, not a hard-coded rebuild filter. Scan membership stands in for above the 200-day and 50-day SMAs. inScanCount is null when the scan cache is not ready.`,
    `On the internal fallback the cell is leaderCount instead: scan members in the group with pctFrom52wHigh >= -${FALLBACK_LEADER_NEAR_HIGH_PCT}. Leaders are requested for the first 25 groups in the current sort, plus the selected group. The amber line under the count lists the top names and whether each is in the scan.`,
  ),
  groupPerf1d: groupColumn('1d'),
  groupPerf1w: groupColumn('1w'),
  groupPerf1m: groupColumn('1m'),
  groupPerf3m: groupColumn('3m'),
  groupPerf6m: groupColumn('6m'),
  groupSourceFinviz: d(
    'Finviz source',
    'Industry table came from the Finviz groups page.',
    `GET /api/groups parsed FinvizInitGroupsPerformance. A payload younger than ${FINVIZ_GROUPS_CACHE_MS / 60000} minutes is served from cache. The panel re-reads about every ${GROUPS_POLL_MS / 60000} minutes and keeps the last good payload if a request fails.`,
  ),
  groupSourceFallback: d(
    'Fallback ranking',
    'Finviz groups were unavailable, so the scan built the table.',
    'Used when Finviz is blocked or unparseable and no cached groups payload exists. buildDynamicGroups averages dayPct, perf1M, perf3M, and perf6M of current scan ideas by industry, and sets weekPct to the average of perf1M/4. Nothing is copied from Finviz.',
  ),
  groupPayloadStale: d(
    'Groups stale',
    'Last good Finviz groups payload.',
    `Set when a refetch of the groups page fails and an older payload is still in memory. A cache hit younger than ${FINVIZ_GROUPS_CACHE_MS / 60000} minutes is not marked stale.`,
  ),
  groupMembershipStale: d(
    'Membership stale',
    'The snapshot file is old.',
    `isMembershipStale is true when generatedAt is older than ${MEMBERSHIP_STALE_DAYS} days. Leaders and drill-down still run; the tag is only a reminder to rebuild the file.`,
  ),
  groupMembershipSnapshot: d(
    'Membership snapshot',
    'Date the industry membership file was built.',
    `The YYYY-MM-DD prefix of membership.generatedAt. That file lists Finviz screener members at a size floor only (currently price > $1 and average volume > 50K on rebuild; older files may still carry a tighter stored floor). The $5 / 100K / $20M liquidity rules are client-side UI toggles. The file is read at request time and is not rebuilt on the server.`,
  ),
  groupScoreStale: d(
    'Score cache stale',
    'Last good scored drill-down.',
    `The group-stocks response sets stale when rebuilding the scored members throws and a previous cache entry exists. That is separate from the ${MEMBERSHIP_STALE_DAYS}-day membership flag. A fresh snapshot build stores stale: false.`,
  ),
  groupPeriodControl: d(
    'Period',
    'Which window ranks groups and leaders.',
    `The segments are ${GROUP_PERIODS['1d'].label}, ${GROUP_PERIODS['1w'].label}, ${GROUP_PERIODS['1m'].label}, ${GROUP_PERIODS['3m'].label}, and ${GROUP_PERIODS['6m'].label}. The choice is stored in localStorage qm-groups-period (default ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label} when the key is missing). It re-ranks the table, highlights the matching column when one exists, reloads leaders and an open drill-down, and rebuilds the Stage-1 universe from the new top 12 then rescans.`,
  ),
  groupReset: d(
    'Reset group',
    'Leave the industry drill-down.',
    'Clears the selected group and puts the existing dashboard scan back in the ideas table. It does not start a new scan. The next group starts from the group-view filter baseline.',
  ),
  groupFailedTickers: d(
    'Tickers with no data',
    'Snapshot members that could not be scored.',
    'The drill-down lists tickers that produced no bars in failed: [{ ticker, reason }]. They are omitted from the table. The count is failed.length of parsedCount.',
  ),
  memberPeriodPerf: d(
    'Member period performance',
    'Selected-window return for this drill-down row.',
    `On a snapshot drill-down, finvizPerf is the computed member return for the selected period (1D is price/prevClose via resolvePrevClose; 1W/1M/3M/6M are ${PERIOD_SESSIONS['1w']}/${PERIOD_SESSIONS['1m']}/${PERIOD_SESSIONS['3m']}/${PERIOD_SESSIONS['6m']} completed sessions). When the live Finviz screener path is on, the same map is that page's period percent. It is not copied onto the idea's 1M/3M columns.`,
  ),
  marketRegime10gt20: d(
    'QQQ 10>20',
    'Short average versus the 20-day on QQQ.',
    regimeHow(),
  ),
  marketRegimeSt: d(
    'ST direction',
    'QQQ versus its 50-day average and slope.',
    regimeHow(),
    'Downtrend shows the soft warning. It does not remove rows and it does not change the sort.',
  ),
  marketRegimeWarn: d(
    'Downtrend warning',
    'Soft warning only.',
    `Shown when ST is Downtrend (price < SMA${SMA_PERIODS.sma50} and SMA50 slope over ${REGIME_CONFIG.slopeLookbackSessions} sessions <= ${REGIME_CONFIG.downSlopeMaxPct}%). Rows stay on screen. The scanner sort is earnings-avoid last, then kyleScore, above the 50-day SMA, then RVOL.`,
  ),
  scanUniverse: d(
    'Scan size',
    'How many symbols the run started with.',
    `scanUniverseSize is the Stage 1 list length after the cap. The default universe is the members of the top 12 Finviz industry groups for the selected period (default ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label}). If that build fails, Stage 1 asks Yahoo for US equities (quote type EQUITY) on NMS, NYQ, NGM, and NCM, universe floor price ≥ ${SCAN_MIN_PRICE_DEFAULT} and average 3-month volume at least ${SCAN_MIN_AVG_VOL_DEFAULT}, page size ${SCAN_STAGE1_PAGE_SIZE}, cap default ${SCAN_STAGE1_CAP_DEFAULT}. The $5 / 100K / $20M liquidity rules are client-side UI toggles on the returned ideas. The same cap applies to the leading-groups list. Env overrides of the Yahoo price, volume, and cap are applied on the server and are not shown here.`,
  ),
  stage1Universe: d(
    'Stage 1 universe',
    'Names sent to deep scoring.',
    `stage1Count is the leading-groups list (members of the top 12 Finviz industries for the selected period, default ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label}) or, when that build fails, the Yahoo screener (or the predefined-screen fallback, or the emergency fixed list). Yahoo fallback uses a universe floor of price ≥ ${SCAN_MIN_PRICE_DEFAULT} and average volume at least ${SCAN_MIN_AVG_VOL_DEFAULT}, cap ${SCAN_STAGE1_CAP_DEFAULT}. The $5 / 100K / $20M liquidity rules are client-side. The cap also applies to the leading-groups list.`,
  ),
  leadingGroupsUniverse: d(
    'Leading groups',
    'Top Finviz groups in this scan.',
    `leadingGroupsMeta lists the groups taken for Stage 1 (default 12, ranked by the selected period, default ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label}), each group's snapshot member count, symbolCount after the cap, snapshotGeneratedAt, and period. Changing the groups period rebuilds this list from the new top 12 and rescans. stage1Source leading-groups-top12 means this list was the universe. Null means Stage 1 used Yahoo or the emergency list.`,
  ),
  stage15Sma: d(
    'Above both SMAs',
    'Scored names above both the 200- and 50-day averages.',
    'stage15Count is how many scored ideas have price above both the 200-day and 50-day SMAs. The flags come from the same daily bars as computeIdeaMetrics. The scan does not drop names below those averages. The client chips hide them by default.',
  ),
  stage2Deep: d(
    'Deep scan',
    'Names sent through full scoring.',
    'shortlistCount is how many Stage 1 names were sent through full bar history, computeIdeaMetrics, and the earnings overlay. It matches the Stage 1 list. Names with fewer than 200 daily bars fail scoring and are counted in scanFailCount.',
  ),
  emergencyUniverse: d(
    'Emergency universe',
    'Stage 1 could not build a Yahoo list.',
    'Shown when the Yahoo screener and the predefined screens fail or come back too thin. The run then scores the fixed SCAN_UNIVERSE list instead of the live liquid screen.',
  ),
  shownCount: d(
    'Shown',
    'Rows on screen after filters.',
    'filteredIdeas.length. On a normal scan that is the cached ideas that pass the filter bar, sorted by earnings-avoid last, then kyleScore, above the 50-day SMA, then RVOL. In group view it is the drill-down rows that pass the group filters. Group view sort is unchanged.',
  ),
  asOf: d(
    'As of',
    'Timestamp of the loaded dashboard.',
    'data.asOf formatted in the Europe/Dublin zone. Live mode is the scan cache time; it is not a per-ticker quote time.',
  ),
  scanHits: d(
    'Scan hits',
    'Ideas the deep scan returned.',
    'scanHitCount is the number of ideas written by deep scoring, including names below the 200-day or 50-day SMA, before the client filters. The ideas table can show fewer after the filter bar.',
  ),
  scanBelow200: d(
    'Below 200 scored',
    'Scored names at or under the 200-day average.',
    `scanBelow200Count counts scored ideas whose bar-based price is not above the ${SMA_PERIODS.sma200}-day SMA. Those ideas stay in the payload. The > 200 SMA chip hides them until it is turned off.`,
  ),
  scanFails: d(
    'Scan failures',
    'Symbols whose bars could not be scored.',
    'scanFailCount counts Stage 2 symbols that threw or returned no metrics (fetch or history shorter than 200 sessions). They are not invented as rows.',
  ),
  stage15Below200: d(
    'Scored below 200',
    'Scored names at or under the 200-day average.',
    'stage15BelowSma200Count is how many scored ideas have price at or under the 200-day SMA from the daily bars. They stay in the payload. A name below both averages is counted here and in the below-50 count.',
  ),
  stage15Below50: d(
    'Scored below 50',
    'Scored names at or under the 50-day average.',
    'stage15BelowSma50Count is how many scored ideas have price at or under the 50-day SMA from the daily bars. They stay in the payload.',
  ),
  stage15Missing: d(
    'Missing SMA count',
    'No longer a quote-prefilter drop.',
    'stage15MissingSmaCount stays 0. A name with fewer than 200 daily bars fails scoring and is counted in scanFailCount instead of a missing-average drop.',
  ),
  chartSma10: chartSma(SMA_PERIODS.sma10),
  chartSma20: chartSma(SMA_PERIODS.sma20),
  chartSma50: chartSma(SMA_PERIODS.sma50),
  chartSma200: chartSma(SMA_PERIODS.sma200),
  chartVolume: d(
    'Volume',
    'Share volume of the hovered daily bar.',
    'toVolume uses that session\'s share volume. The bar is tinted with the up color when close >= open, and the down color otherwise. It is not dollar volume.',
  ),
  chartOhlc: d(
    'OHLC',
    'Hovered daily bar.',
    'Open, high, low, and close from the daily candles drawn for this symbol. The date is that bar\'s session.',
  ),
  chartDaily: d(
    'Daily',
    'The chart timeframe.',
    'The panel loads daily OHLCV (about the last 260 sessions, capped at 500) and overlays the SMA lines you toggle. It does not draw intraday bars.',
    `The time scale keeps ${CHART_RIGHT_OFFSET_BARS} empty bars to the right of the last candle (rightOffset) so that print does not sit on the price axis.`,
  ),
  chartVolSma20: d(
    'Vol SMA 20',
    `Toggle the ${VOLUME_SMA_PERIOD}-session average of share volume.`,
    `volumeSmaSeries averages share volume over ${VOLUME_SMA_PERIOD} sessions. A missing, non-finite, or negative volume counts as 0 so the window stays aligned with those bars. The first ${VOLUME_SMA_PERIOD - 1} points are null. The line is solid ${DEFAULT_SMA_COLORS.vol20} on the volume scale. Price SMA ${SMA_PERIODS.sma20} stays ${DEFAULT_SMA_COLORS['20']} on the price scale.`,
    'The chip defaults on. It is share volume, not dollar volume, and it is not the scan RVOL ratio.',
  ),
  chartMeasure: d(
    'Measure',
    'Percent and dollar move between two daily closes.',
    'Turn Measure on, then click two bars. Each click uses that bar\'s close, not the cursor Y price, so the reading stays on a real print. Percent is (close B − close A) / close A × 100. Dollar change is close B − close A. A live preview uses the crosshair bar\'s close until the second click. A third click does not replace the pair. Esc turns Measure off and clears the points. Clear drops the points and leaves Measure on. Clicking Measure while it is on clears the points and turns it off.',
    'If close A is not above 0 the percent is omitted. The OHLC readout still follows the crosshair. Esc while Measure is on does not close the detail sheet. A colour input keeps Esc for its own popup.',
  ),
  chartSmaColors: d(
    'SMA colours',
    'Saved colours for the moving-average lines.',
    `Each SMA chip, including Vol SMA ${VOLUME_SMA_PERIOD}, has a colour input and an on/off toggle. Save as default writes localStorage ${CHART_SMA_PREFS_KEY} as { colors, enabled } for 10, 20, 50, 200, and vol20. A bad colour or a non-boolean enabled entry keeps that key's default. A partial object keeps the default for the missing key. If that v2 key is absent and ${CHART_SMA_COLORS_KEY} is present, its colours are copied, enabled stays at the code defaults, and v2 is written. Reset writes the code defaults for colours and enabled. Colour defaults are ${DEFAULT_SMA_COLORS['10']} (10), ${DEFAULT_SMA_COLORS['20']} (20), ${DEFAULT_SMA_COLORS['50']} (50), ${DEFAULT_SMA_COLORS['200']} (200), and ${DEFAULT_SMA_COLORS.vol20} (volume). Price SMA 10, 20, 50, and 200 and Vol SMA 20 default on.`,
    'The map is per browser. Session colour and toggle changes stay until Save as default or Reset. It does not change the scan payload. Vol SMA 20 has no last-value label on the axis. Each visible price SMA shows its current value on the right price axis.',
  ),
  marketCap: d(
    'Market cap',
    'Finnhub profile figure, scaled to dollars.',
    'profile2 marketCapitalization is in millions of USD. The server multiplies by 1,000,000 and the client formats the dollars with T, B, M, or K (one decimal above one thousand).',
  ),
  profileIndustry: d(
    'Finnhub industry',
    'Secondary industry label from Finnhub.',
    'finnhubIndustry from profile2, prefixed Finnhub on the company block. It is secondary to the Finviz group on the idea and is not the Finviz group slug.',
  ),
  profileExchange: d(
    'Exchange',
    'Finnhub exchange code.',
    'The exchange string on the Finnhub profile2 payload. Empty when the profile call did not return one.',
  ),
  newsSource: d(
    'News source',
    'Where the headlines were loaded from.',
    'Finnhub company-news when that call returns items, otherwise Yahoo search. The panel list is capped at 8 headlines. A separate 48h lookup classifies important headlines into catalyst categories.',
  ),
  scanFreshness: d(
    'Scan freshness',
    'When this scan finished, which session the bars are from, and how big the universe was.',
    'scanFreshness.asOf is the scan completion time, the same instant as the dashboard asOf. The line shows that clock in local time with the short zone name and again in ET. barsAsOf is the America/New_York date of the newest daily bar used (the max last-bar timestamp across scored ideas). A pre-market scan shows the prior session, because that session is the latest daily bar. universeSize is the top-12 Finviz group member count for groupsPeriod before the stage-1 cap. scannedCount is how many tickers were sent to deep scoring, including names below the 200-day and 50-day SMAs. passedCount is the ideas returned (scan hits). groupsFetchedAt is the ISO time the Finviz groups payload used for the universe was fetched. membershipSnapshotDate is generatedAt of server/data/finviz-group-members.json, shown as that instant\'s ET calendar date.',
    'Scans run on boot, Refresh, and a groups-period change only (no background interval). The universe is the members of the top 12 Finviz groups for the selected period. The membership snapshot is refreshed manually (npm run build:groups). A missing piece is left off the line.',
  ),

  // Breadth Market Monitor columns (src/lib/breadth.ts).
  breadthDate: d('Date', 'Trading session (America/New_York date), newest first.', `The newest row is marked “intraday · as of HH:MM ET” while the US session is open (before 16:05 ET); it is replaced by the final row after the close. One row per session that has bars for at least half of the largest daily universe. ${BREADTH_UNIVERSE_TEXT}`),
  breadthUp4: d(
    'Up 4% Today',
    'Stocks up 4% or more today; in brackets, those also on higher volume.',
    `Main number: eligible stocks with close ≥ +${BR.movePct}% vs the prior close (price only). Bracketed “(N)”: the subset whose volume is also above the prior day's volume (Stockbee 4% breakout). ${BREADTH_UNIVERSE_TEXT}`,
    `Strong green when ≥ 300 scaled to the universe (scaledThreshold); otherwise green when it exceeds Down 4%. ${BREADTH_SCALE_TEXT} Colours and the 5/10-day ratios use the price-only count. Intraday the bracketed volume test compares today's partial volume with yesterday's full volume, so it undercounts until late in the session; that row is flagged “intraday · as of HH:MM ET” and finalised by the refresh after the 16:05 ET close.`,
  ),
  breadthDown4: d(
    'Down 4% Today',
    'Stocks down 4% or more today; in brackets, those also on higher volume.',
    `Main number: eligible stocks with close ≤ −${BR.movePct}% vs the prior close (price only). Bracketed “(N)”: the subset whose volume is also above the prior day's volume. ${BREADTH_UNIVERSE_TEXT}`,
    `Strong red when ≥ 300 scaled to the universe; otherwise red when it exceeds Up 4%. ${BREADTH_SCALE_TEXT} Same price-only colours / ratios and intraday volume caveat as Up 4%.`,
  ),
  breadthRatio5: d(
    '5 Day Ratio',
    'Up-4% total ÷ down-4% total over 5 sessions.',
    `Σ price-only Up 4% counts ÷ Σ price-only Down 4% counts over the latest 5 rows (this row and the 4 before it). ∞ when the down total is 0; blank until 5 rows exist. ${BREADTH_UNIVERSE_TEXT}`,
    `Green ≥ 2 (strong ≥ 3), red ≤ 0.5 (strong ≤ 0.33).`,
  ),
  breadthRatio10: d(
    '10 Day Ratio',
    'Up-4% total ÷ down-4% total over 10 sessions.',
    `Σ price-only Up 4% counts ÷ Σ price-only Down 4% counts over the latest 10 rows. ∞ when the down total is 0; blank until 10 rows exist. ${BREADTH_UNIVERSE_TEXT}`,
    `Green ≥ 2 (strong ≥ 3), red ≤ 0.5 (strong ≤ 0.33).`,
  ),
  breadthUp25q: d(
    'Up 25% Qtr',
    'Stocks up 25% or more in a quarter.',
    `Count of eligible stocks whose close is ≥ +${BR.quarterPct}% vs the close ${BR.quarterSessions} sessions earlier. ${BREADTH_UNIVERSE_TEXT}`,
    `Red when ≤ 200 scaled to the universe (weak tape); otherwise green when it exceeds Down 25% Qtr. ${BREADTH_SCALE_TEXT}`,
  ),
  breadthDown25q: d(
    'Dn 25% Qtr',
    'Stocks down 25% or more in a quarter.',
    `Count of eligible stocks whose close is ≤ −${BR.quarterPct}% vs the close ${BR.quarterSessions} sessions earlier. ${BREADTH_UNIVERSE_TEXT}`,
    `Red when it exceeds Up 25% Qtr.`,
  ),
  breadthUp25m: d(
    'Up 25% Mo',
    'Stocks up 25% or more in a month.',
    `Count of eligible stocks whose close is ≥ +${BR.monthPct}% vs the close ${BR.monthSessions} sessions earlier. ${BREADTH_UNIVERSE_TEXT}`,
    `Green when it exceeds Down 25% Mo.`,
  ),
  breadthDown25m: d(
    'Dn 25% Mo',
    'Stocks down 25% or more in a month.',
    `Count of eligible stocks whose close is ≤ −${BR.monthPct}% vs the close ${BR.monthSessions} sessions earlier. ${BREADTH_UNIVERSE_TEXT}`,
    `Red when it exceeds Up 25% Mo.`,
  ),
  breadthUp50m: d(
    'Up 50% Mo',
    'Stocks up 50% or more in a month.',
    `Count of eligible stocks whose close is ≥ +${BR.month50Pct}% vs the close ${BR.monthSessions} sessions earlier. ${BREADTH_UNIVERSE_TEXT}`,
    `Green when it exceeds Down 50% Mo.`,
  ),
  breadthDown50m: d(
    'Dn 50% Mo',
    'Stocks down 50% or more in a month.',
    `Count of eligible stocks whose close is ≤ −${BR.month50Pct}% vs the close ${BR.monthSessions} sessions earlier. ${BREADTH_UNIVERSE_TEXT}`,
    `Red when it exceeds Up 50% Mo.`,
  ),
  breadthUp13x34: d(
    'Up 13% 34D',
    'Stocks up 13% or more in 34 calendar days.',
    `Count of eligible stocks whose close is ≥ +${BR.days34Pct}% vs the last close on or before ${BR.days34Calendar} calendar days earlier (≈ 23 sessions). ${BREADTH_UNIVERSE_TEXT}`,
    `Green when it exceeds Down 13% 34D.`,
  ),
  breadthDown13x34: d(
    'Dn 13% 34D',
    'Stocks down 13% or more in 34 calendar days.',
    `Count of eligible stocks whose close is ≤ −${BR.days34Pct}% vs the last close on or before ${BR.days34Calendar} calendar days earlier (≈ 23 sessions). ${BREADTH_UNIVERSE_TEXT}`,
    `Red when it exceeds Up 13% 34D.`,
  ),
  breadthAtrExt: d(
    '10x ATR',
    'Stocks extended 10× ATR above the 50-day SMA.',
    `Count of eligible stocks with (close − SMA50) ÷ ATR${BR.atrPeriod} ≥ ${BR.atrExtMultiple}. ATR is the simple mean of true range over ${BR.atrPeriod} sessions; needs 50 bars. ${BREADTH_UNIVERSE_TEXT}`,
    `Amber when ≥ 0.5% of the universe (an extended, frothy tape).`,
  ),
  breadthAbove50: d(
    '>50dma',
    'Percent of stocks above their 50-day SMA.',
    `Eligible stocks closing above their 50-session simple moving average ÷ eligible stocks with at least 50 bars, × 100. ${BREADTH_UNIVERSE_TEXT}`,
    `Strong green ≥ 80%, green ≥ 60%, red ≤ 40%, strong red ≤ 20%.`,
  ),
  breadthAbove200: d(
    '>200dma',
    'Percent of stocks above their 200-day SMA.',
    `Eligible stocks closing above their 200-session simple moving average ÷ eligible stocks with at least 200 bars, × 100. ${BREADTH_UNIVERSE_TEXT}`,
    `Strong green ≥ 80%, green ≥ 60%, red ≤ 40%, strong red ≤ 20%.`,
  ),
  breadthUniverse: d(
    'Universe',
    'Eligible stocks counted that day.',
    `Number of listed common stocks that pass the day's price and liquidity filter. ${BREADTH_UNIVERSE_TEXT}`,
    `Not coloured. Smaller than the “fetched” / “listed” numbers on the Computed line by design: about half of all listed stocks trade under $5 or under $5M a day and are left out of every column except the unfiltered Advancing/Declining and New High/Low bars. Tickers Yahoo cannot serve are skipped (see the job's failed count).`,
  ),
} as const satisfies Record<string, MetricDef>

export type MetricId = keyof typeof METRIC_DEFS

const METRIC_ID_SET: ReadonlySet<string> = new Set(Object.keys(METRIC_DEFS))

export function isMetricId(value: string): value is MetricId {
  return METRIC_ID_SET.has(value)
}

export function getMetricDef(id: MetricId): MetricDef {
  return METRIC_DEFS[id]
}

/** Label, one-line summary, calculation, notes, then an optional per-row extra. */
export function metricTooltipText(id: MetricId, params?: { extra?: string }): string {
  const def = METRIC_DEFS[id]
  const lines = [def.label, def.short, def.how]
  if (def.notes) lines.push(def.notes)
  const extra = params?.extra?.trim()
  if (extra) lines.push(extra)
  return lines.join('\n')
}

/** Attributes for a control that is already focusable (button, input, label, link). */
export function metricTipAttrs(
  id: MetricId,
  extra?: string,
): { 'data-metric': MetricId; 'data-metric-extra'?: string } {
  return extra ? { 'data-metric': id, 'data-metric-extra': extra } : { 'data-metric': id }
}
