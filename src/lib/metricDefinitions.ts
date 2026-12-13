/**
 * Single source for metric tooltip copy. Numbers come from the same constants
 * the scanners use. Keep each tooltip short: one sentence in `short`, one
 * sentence in `how` (a second only for a threshold or formula), and `notes`
 * only for a real caveat. Lines in `how` that start with "• " render as a list.
 */
import { QUOTE_CACHE_TTL_MS } from './marketQuote'
import { US_EQUITY_SYMBOL_PATTERN } from './tickerSymbol'
import {
  USER_WATCHLIST_CAP,
  USER_WATCHLIST_STORAGE_KEY,
  USER_WATCHLIST_UNDO_MS,
} from './userWatchlistStore'
import { TIGHT_CONFIG } from './tightConsolidation'
import { CATALYST_CATEGORIES, CATALYST_WINDOW_HOURS } from './catalyst'
import {
  BAR_WINDOWS,
  BASE_LENGTH_PROXY,
  EARNINGS_PROXIMITY,
  KYLE_SCORE_CONFIG,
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
import { LEADING_THEMES_COUNT } from './themePerformance'
import {
  LIQUIDITY_AVG_VOL_FLOOR,
  LIQUIDITY_DOLLAR_VOL_FLOOR,
  LIQUIDITY_PRICE_FLOOR,
} from './liquidityFilters'
import { SCAN_MIN_AVG_VOL_DEFAULT, SCAN_MIN_PRICE_DEFAULT, SCAN_STAGE1_CAP_DEFAULT } from './scanDefaults'
import {
  DEFAULT_FILTERS,
  DEFAULT_MIN_ADR_PCT,
  DEFAULT_MIN_AVG_DOLLAR_VOL,
  GROUP_VIEW_DEFAULT_FILTERS,
  MAX_EXTENSION_ADR50_PRESETS,
  MIN_ADR_PCT_PRESETS,
  NEAR_HIGHS_PRESETS,
} from '../types'
import { SEARCH_POOL_NOTE } from './ideaFilters'
import {
  GRADE_BREAKOUT_CLOSE_SPREAD_PCT,
  GRADE_LONG_BASE_DAYS,
  GRADE_MAX_EXTENSION_ADR50,
  GRADE_NEAR_ATH_PCT,
} from './setupGrade'
import {
  EXTENSION_ADR50_FORMULA,
  EXTENSION_ADR50_MODEST,
  EXTENSION_ADR50_STRETCHED,
} from './extensionAdr'
import { CHART_RIGHT_OFFSET_BARS, VOLUME_SMA_PERIOD } from './chartData'
import type { GroupPeriod } from '../types'
import { BREADTH_RULES as BR } from './breadth'

export interface MetricDef {
  label: string
  /** One short sentence, shown under the label. */
  short: string
  /**
   * How it is calculated. One short sentence, plus a second when a threshold
   * or formula is needed. Newline-separated "• " lines render as a list.
   */
  how: string
  /** One short caveat, when the value can mislead. */
  notes?: string
}

function d(label: string, short: string, how: string, notes?: string): MetricDef {
  return notes ? { label, short, how, notes } : { label, short, how }
}

/** Strict 5-session box. Numbers come from {@link TIGHT_CONFIG}. */
export function tightRuleText(): string {
  const c = TIGHT_CONFIG
  return `The last ${c.recentWindow} sessions must form a box of at most ${c.boxAdrMultipleMax}× the prior ${c.adrSessions}-session ADR%, ATR of those sessions over the prior ${c.atrSessions} must be ≤ ${c.atrRatioMax}, the last ${c.shrinkRecent} ranges must average under the first ${c.shrinkFirst}, and volume must be ≤ ${c.volumeRatioMax}× the prior ${c.volumeBaselineSessions}-session average with the driest day of the last ${c.volumeLowLookback} inside the window. The last close must sit at or above ${c.closePosMin} of that box. Price must sit within ${c.nearHighMaxPct}% of the ${c.highLookback}-session high and above both the ${c.sma50Period}-day SMA and the ${c.sma200Period}-day SMA.`
}

/** Point build. Numbers come from {@link KYLE_SCORE_CONFIG}. Rendered as a list. */
export function kyleScoreRuleText(): string {
  const k = KYLE_SCORE_CONFIG
  const p = SMA_PERIODS
  return [
    `${k.below200Score} if price is not above the ${p.sma200} SMA`,
    `Otherwise starts at ${k.base}, then adds points for being above the ${p.sma50}/${p.sma20}/${p.sma10} SMAs, near the 52-week high, strong RVOL, a large prior run, and a healthy ADR%`,
    `+${k.aboveSma50} above the ${p.sma50} SMA, +${k.aboveSma20} above the ${p.sma20} SMA, +${k.aboveSma10} above the ${p.sma10} SMA`,
    `+${k.nearHighPoints} within ${k.nearHighPct}% of the 52-week high, otherwise +${k.nearHighSoftPoints} within ${k.nearHighSoftPct}%`,
    `+${k.rvolHighPoints} when RVOL is at least ${k.rvolHigh}, otherwise +${k.rvolMidPoints} when RVOL is at least ${k.rvolMid}`,
    `+${k.priorRunHighPoints} when the prior run is at least ${k.priorRunHigh}%, otherwise +${k.priorRunMidPoints} when it is at least ${k.priorRunMid}%`,
    `+${k.adrPoints} when ADR% is from ${k.adrMin} through ${k.adrMax}`,
    `Rounded to 2 decimals and clamped to ${k.clampMin}–${k.clampMax}, except the below-200 score of ${k.below200Score}`,
    `This is a heuristic, not the official Kyle rating`,
  ]
    .map((line) => `• ${line}`)
    .join('\n')
}

function adrHow(): string {
  const n = BAR_WINDOWS.adrSessions
  return `Average of (high − low) / close × 100 over the prior ${n} sessions, not counting today.`
}

function extensionAdr50How(): string {
  const n = BAR_WINDOWS.adrSessions
  return `${EXTENSION_ADR50_FORMULA}, using the prior ${n}-session ADR%`
}

function dollarVolFloorM(dollars: number): string {
  return `$${dollars / 1_000_000}M`
}

function maxExtensionAdr50Label(t: number | null): string {
  return t == null ? 'Any' : `< ${t} ADR`
}

function extensionAdr50PresetNote(): string {
  const presets = MAX_EXTENSION_ADR50_PRESETS.map((t) => `< ${t} ADR`).join(' | ')
  const scanText = maxExtensionAdr50Label(DEFAULT_FILTERS.maxExtensionAdr50)
  const groupText = maxExtensionAdr50Label(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50)
  return `Presets: Any | ${presets}. Normal scan default: ${scanText}. Group view default: ${groupText}.`
}

function highHow(): string {
  const n = BAR_WINDOWS.high52Sessions
  return `(price / highest high of the last ${n} sessions − 1) × 100`
}

function nearHighsPresetNote(): string {
  const presets = NEAR_HIGHS_PRESETS.map((t) => `${t}%`).join(' | ')
  const def = DEFAULT_FILTERS.maxPctFromHigh
  const defaultText = def == null ? 'Any' : `≤ ${def}%`
  return `Presets: Any | ${presets}. Default is ${defaultText}.`
}

function perfHow(label: string, sessions: number): string {
  return `${label} is (price / the close ${sessions} sessions ago − 1) × 100.`
}

function dolHow(): string {
  const n = BAR_WINDOWS.dolVolSessions
  return `Average of close × volume over the prior ${n} sessions, not counting today.`
}

function aboveHow(period: number): string {
  return `Passes only when price is above the average of the last ${period} closes. A price equal to the average does not pass.`
}

function distanceHow(period: number): string {
  return `(price / the ${period}-day average − 1) × 100. Above zero means price is above that average.`
}

function priorRunHow(): string {
  const p = PRIOR_RUN_PROXY
  return `Lowest low in the ${p.runLookback} sessions before the last ${p.baseLookback} sessions, then the percent from that low up to that window's high. With a short chart it uses the low from ${p.shortHistoryOffset} sessions back.`
}

function tightDaysHow(): string {
  const t = TIGHT_DAYS_PROXY
  return `In the last ${t.lookback} sessions, a day counts when its range is under ${t.rangeFactor}× the average range of the ${t.adrSessions} sessions before that window.`
}

function baseLengthHow(): string {
  const b = BASE_LENGTH_PROXY
  return `Counts backward while each day's range stays under ${b.rangeFactor}× the recent average, up to ${b.maxLookback} sessions.`
}

function earningsHow(): string {
  const e = EARNINGS_PROXIMITY
  return `Avoid when the report is within ${e.avoidMaxTradingDays} trading days, alert at ${e.alertTradingDays} trading days, and clear when it is further out, missing, or already past.`
}

function catalystHow(): string {
  const labels = CATALYST_CATEGORIES.map((c) => c.label).join(', ')
  return `Important news in the last ${CATALYST_WINDOW_HOURS} hours that matches ${labels}.`
}

function looseAbove(period: number, onByDefault: boolean): MetricDef {
  const word = onByDefault ? 'on' : 'off'
  return d(
    `> ${period} SMA`,
    `Whether price is above the ${period}-day average.`,
    aboveHow(period),
    `The filter chip defaults ${word} on a normal scan and starts off in a group view.`,
  )
}

const FINVIZ_PERF: Record<GroupPeriod, string> = {
  '1d': 'perfT (today)',
  '1w': 'perfW (week)',
  '1m': 'perfM (month)',
  '3m': 'perfQ (quarter)',
  '6m': 'perfH (half year)',
}

function groupColumn(period: GroupPeriod): MetricDef {
  const meta = GROUP_PERIODS[period]
  const sessions = PERIOD_SESSIONS[period]
  const member =
    period === '1d' ? 'today versus the prior close' : `price versus the close ${sessions} sessions earlier`
  const memberSentence =
    period === '1w'
      ? `A member's return is ${member}, and 1W is a sortable table column.`
      : `A member's return is ${member}.`
  return d(
    meta.label,
    `How this group performed over ${meta.label}.`,
    `Finviz field ${FINVIZ_PERF[period]}. ${memberSentence}`,
    `Member windows are ${PERIOD_SESSIONS['1w']}/${PERIOD_SESSIONS['1m']}/${PERIOD_SESSIONS['3m']}/${PERIOD_SESSIONS['6m']} sessions and can differ a little from Finviz.`,
  )
}

function chartSma(period: number): MetricDef {
  return d(
    `SMA ${period}`,
    `Show or hide the ${period}-session average line.`,
    `The line is the average of the last ${period} closes, the same average the scan uses.`,
  )
}

const earningsChipNote = (status: string) => `This chip shows or hides the ${status} status.`

const BREADTH_ELIGIBLE = `Eligible stocks have a close ≥ $${BR.minPrice}, and 20-day average dollar volume ≥ $${BR.minDollarVolume20 / 1e6}M.`

const dollarDefaults = `Defaults to ${dollarVolFloorM(DEFAULT_MIN_AVG_DOLLAR_VOL)} (${DEFAULT_MIN_AVG_DOLLAR_VOL} dollars) on a normal scan and ${dollarVolFloorM(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol)} (${GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol} dollars) in group view.`

export const METRIC_DEFS = {
  ticker: d('Ticker', 'The symbol on this row.', 'The ticker from the scan or the group drill-down.'),
  name: d(
    'Company',
    'The company name on this row.',
    'The quote name when the feed sent one, otherwise the name stored with the universe.',
  ),
  ideaGroup: d(
    'Finviz group',
    'The Finviz industry on this name.',
    'Taken from the membership snapshot. A ticker in more than one group uses the better-ranked group in the current top 12.',
  ),
  ideaTheme: d(
    'Theme',
    'The Finviz theme on this name.',
    'The first theme slug stored for the ticker, labeled from the theme snapshot. A sub-theme is added after a dot when it belongs to that theme and the combined label is short. The cell tooltip lists every theme and sub-theme. A name Finviz does not tag is blank.',
  ),
  ideaGroupRank: d(
    'Group rank',
    "Where this ticker's industry sits in the leading groups list.",
    'rankGroups orders the live Finviz groups by the selected period and shows that position.',
    'Hidden when the group is unknown or the groups list has not loaded.',
  ),
  price: d(
    'Price',
    'The last price used for every percent on this name.',
    'The live quote when it differs from the last daily close, otherwise that close.',
  ),
  dayPct: d('Day%', "Today's move versus yesterday's close.", '(price / previous regular close − 1) × 100.'),
  rvol: d(
    'RVOL',
    'How heavy the last completed session was versus a normal day.',
    'Volume of the last completed session divided by the average of the 10 sessions before it.',
    'This is a daily number, not an intraday print.',
  ),
  rvol20: d(
    'RVOL 20D',
    'Last completed session versus the prior 20 sessions.',
    `Last completed session's volume divided by the average of the ${BAR_WINDOWS.rvolSessions} sessions before it. Filters and the score do not use this.`,
  ),
  adrPct: d('ADR%', 'How much the price typically swings in a day.', adrHow()),
  pctFrom52wHigh: d(
    '% from 52w high',
    'How far price is from the high of the last year.',
    `${highHow()}. Negative means below that high.`,
    `The cell turns green within ${NEAR_ATH_PCT}% of the high.`,
  ),
  perf1m: d('1M', 'Price change over about one month.', perfHow('1M', BAR_WINDOWS.perf1mSessions)),
  perf3m: d(
    '3M',
    'Price change over about three months.',
    perfHow('3M', BAR_WINDOWS.perf3mSessions),
    'The sparkline is green when this is zero or higher.',
  ),
  perf6m: d('6M', 'Price change over about six months.', perfHow('6M', BAR_WINDOWS.perf6mSessions)),
  aboveSma200: d(
    'Above 200 SMA',
    'Whether price is above the 200-day average.',
    aboveHow(SMA_PERIODS.sma200),
    'Names below it stay in the scan. The >200 chip hides them until you turn it off.',
  ),
  belowSma200: d(
    'Below 200 SMA',
    'Price is not above the 200-day average.',
    `Shown when price is at or under the average of the last ${SMA_PERIODS.sma200} closes.`,
  ),
  aboveSma50: looseAbove(SMA_PERIODS.sma50, DEFAULT_FILTERS.requireSma50),
  aboveSma10: looseAbove(SMA_PERIODS.sma10, DEFAULT_FILTERS.requireSma10),
  aboveSma20: looseAbove(SMA_PERIODS.sma20, DEFAULT_FILTERS.requireSma20),
  pctAboveSma200: d(
    'vs 200 SMA',
    'How far price sits from the 200-day average.',
    distanceHow(SMA_PERIODS.sma200),
  ),
  pctAboveSma50: d(
    'vs 50 SMA',
    'How far price sits from the 50-day average.',
    distanceHow(SMA_PERIODS.sma50),
  ),
  extensionAdr50: d(
    'Ext. 50SMA',
    'How many average daily ranges price sits above the 50-day average.',
    `${extensionAdr50How()}. Positive means above the 50-day average, and the cell is blank when it cannot be computed.`,
    `Green at or below ${EXTENSION_ADR50_MODEST} ADR, amber through ${EXTENSION_ADR50_STRETCHED}, and red above that.`,
  ),
  sma200: d(
    'SMA200',
    'The 200-day average of closing prices.',
    `Average of the last ${SMA_PERIODS.sma200} closes.`,
  ),
  nearAth: d(
    'Near ATH',
    'Price is close to the 52-week high.',
    `The tag is on when price is within ${NEAR_ATH_PCT}% of that high.`,
  ),
  tightConsolidation: d(
    'Tight consolidation',
    'A quiet, contracted range near the highs.',
    tightRuleText(),
    'The Tight badge uses this flag. It is separate from the tight-days count.',
  ),
  tightBox: d(
    '5-day box',
    'How wide the last few sessions are versus the prior ADR.',
    `(highest high − lowest low) / lowest low × 100 over the last ${TIGHT_CONFIG.recentWindow} sessions, divided by the average range of the ${TIGHT_CONFIG.adrSessions} sessions before that. Passes at ${TIGHT_CONFIG.boxAdrMultipleMax}× or below.`,
  ),
  tightAtr: d(
    'ATR ratio',
    'Recent true range versus the prior true range.',
    `Average true range of the last ${TIGHT_CONFIG.recentWindow} sessions divided by the average true range of the ${TIGHT_CONFIG.atrSessions} sessions before that. True range is the widest of high−low, |high−prior close|, and |low−prior close|. Passes at ${TIGHT_CONFIG.atrRatioMax} or below.`,
  ),
  tightShrinking: d(
    'Shrinking ranges',
    'The latest bars are quieter than the ones that opened the window.',
    `Average range of the last ${TIGHT_CONFIG.shrinkRecent} sessions must be under the average range of the first ${TIGHT_CONFIG.shrinkFirst}. Equal ranges do not pass.`,
  ),
  tightVolumeRatio: d(
    'Volume ratio',
    'Recent volume versus the earlier average.',
    `Average volume of the last ${TIGHT_CONFIG.recentWindow} sessions divided by the ${TIGHT_CONFIG.volumeBaselineSessions} sessions before that window. Passes at ${TIGHT_CONFIG.volumeRatioMax} or below.`,
  ),
  tightVolumeDryUp: d(
    'Volume dry-up',
    'The quietest recent session falls inside the box.',
    `The lowest volume of the last ${TIGHT_CONFIG.volumeLowLookback} sessions has to be one of the last ${TIGHT_CONFIG.recentWindow}. A tie with an earlier day still passes.`,
  ),
  tightClosePos: d(
    'Close in box',
    'The last close sits in the top of the 5-day box.',
    `(last close − box low) / (box high − box low) must be at least ${TIGHT_CONFIG.closePosMin}. A flat box passes.`,
  ),
  tightCloseSpread: d(
    'Close spread',
    'How far the closes drifted inside the window.',
    `Over the last ${TIGHT_CONFIG.recentWindow} closes, (highest − lowest) / lowest × 100. The grade wants this at or under ${GRADE_BREAKOUT_CLOSE_SPREAD_PCT}%. It is not a tight-pass rule.`,
  ),
  tightWindowDays: d(
    'Tight window',
    'How many sessions the tight check looks at.',
    `The recent window is ${TIGHT_CONFIG.recentWindow} sessions.`,
  ),
  tightNr7: d(
    'NR7 or inside day',
    'A narrow or inside day showed up inside the box.',
    `NR7 means that day's high−low is the smallest of its own last ${TIGHT_CONFIG.nr7Sessions} sessions. An inside day has a high at or under the prior high and a low at or above the prior low. The tag does not decide the Tight flag.`,
  ),
  tightNearHigh: d(
    'Near 52-week high',
    'Whether price is close enough to the yearly high for the tight rule.',
    `Passes when price is within ${TIGHT_CONFIG.nearHighMaxPct}% of the ${TIGHT_CONFIG.highLookback}-session high.`,
  ),
  tightAboveSma50: d(
    'Above SMA50',
    'The tight rule requires price above the 50-day average.',
    `Price must be above the ${TIGHT_CONFIG.sma50Period}-day SMA. This is separate from the > 50 SMA filter.`,
  ),
  tightAboveSma200: d(
    'Above 200 DMA',
    'The tight rule requires price above the 200-day average.',
    `Price must be above the ${TIGHT_CONFIG.sma200Period}-day SMA.`,
  ),
  priorRunPct: d(
    'Prior run%',
    'How far price ran before the recent base.',
    priorRunHow(),
    "This is a proxy, not Kyle's official run percent.",
  ),
  tightDays: d(
    'Tight days',
    'How many recent sessions had a narrow range.',
    tightDaysHow(),
    'This is not the Tight badge, and the count can be high even when base length is 0.',
  ),
  baseLengthDays: d(
    'Base length',
    'How many narrow-range days in a row, ending today.',
    baseLengthHow(),
    'A wide latest day makes this 0. The bar is that window\'s own average, unlike tight days, which use the prior 20-session ADR.',
  ),
  dolVol: d(
    'DolVol',
    'Average dollar volume.',
    dolHow(),
    dollarDefaults,
  ),
  kyleScore: d(
    'kyleScore',
    'A simple quality score for the setup.',
    kyleScoreRuleText(),
  ),
  earningsStatus: d('Earnings', 'How soon the next report is.', earningsHow()),
  earningsAvoid: d(
    'Earnings avoid',
    'The next report falls in the avoid window.',
    earningsHow(),
    earningsChipNote('avoid'),
  ),
  earningsAlert: d(
    'Earnings alert',
    'The next report falls in the alert window.',
    earningsHow(),
    earningsChipNote('alert'),
  ),
  earningsClear: d(
    'Earnings clear',
    'The report is further out, unknown, or already past.',
    earningsHow(),
    earningsChipNote('clear'),
  ),
  catalyst: d(
    'Catalyst',
    'A meaningful headline in the last two days.',
    catalystHow(),
    'The company has to be the subject of the headline, and pending names are left out of the filter.',
  ),
  setupGrade: d(
    'Grade',
    'A, A+, or A++. Blank means the setup did not qualify.',
    `• A: above the 50 and 200 SMAs, tight consolidation, extension under ${GRADE_MAX_EXTENSION_ADR50} ADR, and the ${TIGHT_CONFIG.recentWindow}-day close spread at or under ${GRADE_BREAKOUT_CLOSE_SPREAD_PCT}% while near the 52-week high.\n• A+: A, plus a checked catalyst inside ${CATALYST_WINDOW_HOURS}h and within ${GRADE_NEAR_ATH_PCT}% of the 52-week high.\n• A++: A+ and a base of at least ${GRADE_LONG_BASE_DAYS} sessions.`,
    `The high is the last ${BAR_WINDOWS.high52Sessions} sessions, not a true all-time high. A catalyst that is not checked caps the grade at A and the cell reads "A · catalyst ?". Missing inputs stay blank.`,
  ),
  catalystStatus: d(
    'Catalyst status',
    'Whether news has been looked up for this name.',
    'pending is still loading, unchecked was skipped this pass, checked has a result, and error will be retried.',
  ),
  hasCatalyst: d(
    'Has catalyst',
    'Keep names with a meaningful headline.',
    catalystHow(),
    'The company has to be the subject of the headline, and pending or unchecked names stay hidden while this is on.',
  ),
  charEarnings: d(
    'Earnings tag',
    'The catalyst text mentions earnings.',
    'Added only when the headline matches earnings or EPS.',
  ),
  charGap: d(
    'GAP tag',
    'The catalyst text mentions a gap.',
    'Added only when the headline matches gap or gapped.',
  ),
  sparkline: d(
    'Sparkline',
    'The last few daily closes.',
    `The last ${BAR_WINDOWS.sparkSessions} closes. The line is red when the 3-month return is negative and green otherwise.`,
  ),
  trendGate: d(
    'Trend gate',
    'Whether price is above the 200, 50, 20, and 10-day averages.',
    `Each flag is price above that average. The trend column prints <200 or >200, and >50 when price is above the 50-day average.`,
  ),
  ideaNotes: d(
    'Notes',
    'A short note stored with this name.',
    'Live scans record which provider produced the bars. Catalyst headlines are separate.',
  ),
  filterSearch: d(
    'Search',
    'Find a ticker, name, or group.',
    'Tickers match from the start. Names, groups, and tags match anywhere in the text.',
    'When the box is not empty, matching names stay on screen even if other filters fail.',
  ),
  searchOverride: d(
    'Outside filters',
    'This match fails the other filters.',
    'A non-empty search still shows every scanned name that matches the ticker, name, or group.',
    SEARCH_POOL_NOTE,
  ),
  outsideScan: d(
    'Outside scanned groups',
    'Scored on demand, not from the leading-groups universe.',
    'A one-ticker lookup still returns a row when price is below the 200-day average.',
    'The leading-groups universe and the scan cache are unchanged.',
  ),
  filterMinRvol: d(
    'Min RVOL',
    'Hide names under a relative-volume floor.',
    `Drops a row when RVOL is below this number. A blank input is stored as ${DEFAULT_FILTERS.minRvol} and hides nothing.`,
  ),
  filterPriceGt5: d(
    'Price > $5',
    'Hide names priced at $5 or less.',
    `Drops a last price at or under $${LIQUIDITY_PRICE_FLOOR}. An unknown price is kept.`,
    `This does not change the scan. Stage 1 still uses price ≥ $${SCAN_MIN_PRICE_DEFAULT}.`,
  ),
  filterAvgVol100k: d(
    'Avg vol > 100K',
    'Hide names with thin share volume.',
    `Drops a 20-day average share volume at or under ${LIQUIDITY_AVG_VOL_FLOOR.toLocaleString('en-US')}. An unknown volume is kept.`,
    `Stage 1 still uses a looser floor of ${SCAN_MIN_AVG_VOL_DEFAULT}.`,
  ),
  filterDollarVol20m: d(
    '$Vol > $20M',
    'Hide names under $20M of average dollar volume.',
    `Drops a 20-day average below $${LIQUIDITY_DOLLAR_VOL_FLOOR / 1_000_000}M. An unknown value is kept.`,
    `Min DolVol can be stricter, and the higher floor wins.`,
  ),
  filterMinDollarVol: d(
    'Min DolVol',
    'Hide names under an average dollar-volume floor.',
    `${dolHow()} A missing average is kept.`,
    `The box is millions of dollars. ${dollarDefaults}`,
  ),
  filterMaxPctFromHigh: d(
    'Near highs ≤',
    'Hide names farther than the chosen percent under the 52-week high.',
    `${highHow()}. Rows farther under that high than the chosen percent are hidden, a print above the high counts as zero, and Any hides nothing.`,
    nearHighsPresetNote(),
  ),
  filterMaxExtensionAdr50: d(
    'Max ADR extension from 50 SMA',
    'Hide names stretched too far above the 50-day average.',
    `${extensionAdr50How()}. Rows above the chosen multiple are hidden, names below the 50-day average still pass, and a blank value is kept.`,
    extensionAdr50PresetNote(),
  ),
  filterMinAdrPct: d(
    'Min ADR%',
    `Hide names whose average daily range is below the chosen floor.`,
    `Keeps a row when adrPct >= N. ${adrHow()}`,
    `Presets are ${MIN_ADR_PCT_PRESETS.map((n) => `> ${n}`).join(', ')} or Any, the default is ${DEFAULT_MIN_ADR_PCT}, and a missing ADR% is kept.`,
  ),
  filterGroup: d(
    'Group filter',
    'Keep one industry, or all of them.',
    'All groups clears the filter. A chosen industry keeps names in that Finviz group by name, not as a partial match.',
  ),
  filterReset: d(
    'Reset filters',
    'Put the chips back to the baseline.',
    'Restores the normal scan defaults, or the group baseline while a group is open, and keeps the current group. It does not start a new scan.',
  ),
  filterShowAll: d(
    'Show all group members',
    'Show every group member, including names below the 200-day average.',
    'Turns the >200 chip off and clears the other group gates. The normal scan filters are left as they are.',
  ),
  filterMinGrade: d(
    'Grade filter',
    'Keep names at or above a grade.',
    'Any hides nothing. A or better keeps A, A+, and A++. A+ or better keeps A+ and A++. A++ keeps only A++. A blank grade fails every gate except Any.',
  ),
  filterActiveCount: d(
    'Active filters',
    'How many controls differ from the baseline.',
    'Counts search, the volume and ADR filters, the group, each SMA or tight chip, earnings, the grade filter, and catalyst.',
  ),
  watchlistPin: d(
    'Pin',
    'Add or remove this ticker on the watchlist.',
    `Writes the ticker into ${USER_WATCHLIST_STORAGE_KEY}. The list holds ${USER_WATCHLIST_CAP} names.`,
  ),
  watchlistAdd: d(
    'Add tickers',
    'Type or paste symbols onto the watchlist.',
    `Separate symbols with commas, spaces, or newlines. Each one must match ${US_EQUITY_SYMBOL_PATTERN}, and the list holds ${USER_WATCHLIST_CAP} names.`,
  ),
  watchlistClear: d(
    'Clear all',
    'Remove every ticker from the watchlist.',
    `Asks for confirmation in the panel, then writes an empty list to ${USER_WATCHLIST_STORAGE_KEY}.`,
  ),
  watchlistUndo: d(
    'Undo clear',
    'Put the list back after Clear all.',
    `Undo is available for ${USER_WATCHLIST_UNDO_MS / 1000} seconds, or until the next add or remove.`,
  ),
  watchlistRemove: d(
    'Remove',
    'Drop this ticker from the watchlist.',
    `Removes only this symbol from ${USER_WATCHLIST_STORAGE_KEY}.`,
  ),
  watchlistOrder: d(
    'Newest first',
    'The newest ticker is shown first.',
    `The list holds ${USER_WATCHLIST_CAP} names. Storage keeps the oldest first and the panel flips that order.`,
    'Saved in this browser only.',
  ),
  watchlistMissing: d(
    'Not in scan',
    'This watchlist ticker is not in the current scan.',
    `Price and the day change come from a quote cached for ${QUOTE_CACHE_TTL_MS / 1000}s. The score, RVOL, and ADR stay blank because only a scan computes them.`,
  ),
  watchlistQuoteLoading: d(
    'Loading quote',
    'Fetching a quote for a name that is not in the scan.',
    `The quote request is in flight and results are cached for ${QUOTE_CACHE_TTL_MS / 1000}s.`,
  ),
  watchlistQuoteUnavailable: d(
    'Unavailable',
    'The quote request failed.',
    'Retry asks for the quote again. The ticker stays until you remove it.',
  ),
  watchlistNoData: d(
    'No data',
    'No usable quote for this ticker.',
    'The symbol is unknown or the quote had no price. Remove drops it from the list.',
  ),
  groupRank: d(
    '#',
    'Position after sorting by the selected period.',
    'The best performance is rank 1. Missing numbers sort last.',
  ),
  groupName: d(
    'Group name',
    'The Finviz industry, or the scan group when Finviz is down.',
    'Click the row to open that industry. The link icon opens the Finviz screener for this period.',
  ),
  groupLeaders: d(
    'Leaders',
    'How many leaders are also in the scan.',
    `Of the top ${LEADER_POOL_SIZE} members with a return, how many are up on the selected period and also in the scan.`,
    `Price, share volume, and dollar volume are client-side UI toggles, and the fallback counts names within ${FALLBACK_LEADER_NEAR_HIGH_PCT}% of the high.`,
  ),
  groupPerf1d: groupColumn('1d'),
  groupPerf1w: groupColumn('1w'),
  groupPerf1m: groupColumn('1m'),
  groupPerf3m: groupColumn('3m'),
  groupPerf6m: groupColumn('6m'),
  groupSourceFinviz: d(
    'Finviz source',
    'The industry table came from Finviz.',
    `A payload younger than ${FINVIZ_GROUPS_CACHE_MS / 60000} minutes is reused. The panel re-reads about every ${GROUPS_POLL_MS / 60000} minutes.`,
  ),
  groupSourceFallback: d(
    'Fallback ranking',
    'Finviz was unavailable, so the scan built the table.',
    'Averages the current scan by industry. Nothing is copied from Finviz.',
  ),
  groupPayloadStale: d(
    'Groups stale',
    'Showing the last good Finviz groups table.',
    'Set when a refresh fails and an older payload is still in memory.',
  ),
  groupMembershipStale: d(
    'Membership stale',
    `The membership file is older than ${MEMBERSHIP_STALE_DAYS} days.`,
    'Leaders and the drill-down still run. The tag is only a reminder to rebuild the file.',
  ),
  groupMembershipSnapshot: d(
    'Membership snapshot',
    'When the industry membership file was built.',
    'The file lists Finviz members at a size floor only. The $5, 100K, and $20M rules are applied in the app.',
  ),
  groupScoreStale: d(
    'Score cache stale',
    'Showing the last good drill-down scores.',
    'Set when rebuilding the members fails and an older result is still cached.',
  ),
  groupPeriodControl: d(
    'Period',
    'Which window ranks the groups and their leaders.',
    `The choices are ${GROUP_PERIODS['1d'].label}, ${GROUP_PERIODS['1w'].label}, ${GROUP_PERIODS['1m'].label}, ${GROUP_PERIODS['3m'].label}, and ${GROUP_PERIODS['6m'].label}. The default is ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label} until you pick another, and changing it rescans the top 12.`,
  ),
  groupReset: d(
    'Reset group',
    'Leave this industry and return to the scan.',
    'Clears the selected group. It does not start a new scan.',
  ),
  groupFailedTickers: d(
    'Tickers with no data',
    'Snapshot members that could not be scored.',
    'These tickers produced no bars and are left out of the table.',
  ),
  memberPeriodPerf: d(
    'Member period performance',
    "This row's return over the selected window.",
    `1D is price versus the prior close. 1W, 1M, 3M, and 6M use ${PERIOD_SESSIONS['1w']}, ${PERIOD_SESSIONS['1m']}, ${PERIOD_SESSIONS['3m']}, and ${PERIOD_SESSIONS['6m']} sessions.`,
  ),
  marketRegime10gt20: d(
    'QQQ 10>20',
    "Whether QQQ's 10-day average is above its 20-day average.",
    `Needs at least ${REGIME_CONFIG.minBars} QQQ daily bars. On when the 10-day average is above the 20-day average.`,
  ),
  marketRegimeSpy10gt20: d(
    'SPY 10>20',
    "Whether SPY's 10-day average is above its 20-day average.",
    `Needs at least ${REGIME_CONFIG.minBars} SPY daily bars. On when the 10-day average is above the 20-day average.`,
    'Blank when SPY bars are unavailable. That is not an OFF reading.',
  ),
  marketRegimeSt: d(
    'ST direction',
    "QQQ's trend versus its 50-day average.",
    `Uptrend when price is above the 50-day average and the ${REGIME_CONFIG.slopeLookbackSessions}-session slope is at least ${REGIME_CONFIG.upSlopeMinPct}%. Downtrend when price is below it and the slope is at most ${REGIME_CONFIG.downSlopeMaxPct}%.`,
  ),
  marketRegimeWarn: d(
    'Downtrend warning',
    'A soft warning that QQQ is in a downtrend.',
    `Shown when price is below the 50-day average and the slope over ${REGIME_CONFIG.slopeLookbackSessions} sessions is at most ${REGIME_CONFIG.downSlopeMaxPct}%. Rows stay on screen.`,
  ),
  scanUniverse: d(
    'Scan size',
    'How many symbols this scan started with.',
    `The default list is the top 12 Finviz groups. If that build fails, Yahoo uses price ≥ ${SCAN_MIN_PRICE_DEFAULT}, average volume at least ${SCAN_MIN_AVG_VOL_DEFAULT}, and a cap of ${SCAN_STAGE1_CAP_DEFAULT}.`,
    'The $5, 100K, and $20M toggles filter the table after the scan.',
  ),
  stage1Universe: d(
    'Stage 1 universe',
    'Names sent into scoring.',
    `The top 12 Finviz groups for the selected period (default ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label}), or a Yahoo fallback with price ≥ ${SCAN_MIN_PRICE_DEFAULT} and average volume at least ${SCAN_MIN_AVG_VOL_DEFAULT}, capped at ${SCAN_STAGE1_CAP_DEFAULT}.`,
  ),
  leadingGroupsUniverse: d(
    'Leading groups',
    'The Finviz groups this scan was built from.',
    `The top 12 groups for the selected period, default ${GROUP_PERIODS[DEFAULT_GROUP_PERIOD].label}. Changing the period rebuilds the list and scans again.`,
  ),
  leadingThemesUniverse: d(
    'Leading themes',
    'The Finviz themes this scan was built from.',
    `The top ${LEADING_THEMES_COUNT} themes by median member return for the selected period. Changing the period or the scan source rebuilds the list.`,
  ),
  scanSource: d(
    'Scan source',
    'Groups or themes as the scan universe.',
    `Groups uses the top 12 Finviz industries. Themes uses the top ${LEADING_THEMES_COUNT} theme medians. The choice is saved in this browser.`,
  ),
  themeRank: d(
    '#',
    'Position after sorting themes by the selected period.',
    'The best median is rank 1. Missing medians sort last, the same way groups do.',
  ),
  themeName: d(
    'Theme',
    'The Finviz theme.',
    'Click the row to keep scan rows in this theme. Click again to clear that filter.',
  ),
  themeLeaders: d(
    'Leaders',
    'How many theme leaders are also in the scan.',
    `Of the top ${LEADER_POOL_SIZE} members with a return, how many are up on the selected period and also in the scan. Shown as in-scan / names with data.`,
    'Blank when the scan cache is not ready or a member return is still loading. The scan list is not limited to names above both averages.',
  ),
  themePerf: d(
    'Theme performance',
    "Median return of the theme's members over the period, from Yahoo daily bars.",
    'The figure is the median of members with a real return for that period. Each member uses the same 1D, 1W, 1M, 3M, and 6M maths as the group leaders.',
    'Blank when fewer than 3 members, or fewer than 30% of the theme, have that period.',
  ),
  themeCovered: d(
    'Theme coverage',
    'How many theme members had a real return.',
    'Shown as covered / members in the snapshot. Covered counts a member with at least one period. A single period stays blank when its own sample is under the floor.',
  ),
  universeTheme: d(
    'Universe theme',
    'The theme that put this ticker in the scan.',
    `Set in themes mode. A ticker in more than one of the top ${LEADING_THEMES_COUNT} uses the better-ranked theme. The industry group label stays on the row.`,
  ),
  stage15Sma: d(
    'Above both SMAs',
    'Scored names above both the 200-day and 50-day averages.',
    'The scan keeps names below those averages. The chips hide them until you turn the chips off.',
  ),
  stage2Deep: d(
    'Deep scan',
    'Names that went through full scoring.',
    'Names with fewer than 200 daily bars fail scoring and are counted as scan failures.',
  ),
  emergencyUniverse: d(
    'Emergency universe',
    'The live symbol list could not be built.',
    'The scan scores a fixed backup list instead of the Yahoo screen.',
  ),
  shownCount: d(
    'Shown',
    'Rows on screen after the filters.',
    'A normal scan sorts earnings-avoid last, then the Kyle score, then above the 50-day average, then RVOL.',
  ),
  asOf: d(
    'As of',
    'When this dashboard data was loaded.',
    'The scan time shown in Europe/Dublin. It is not a per-ticker quote time.',
  ),
  scanHits: d(
    'Scan hits',
    'How many ideas the deep scan returned.',
    'Includes names below the 200-day or 50-day average, before the filter bar.',
  ),
  scanBelow200: d(
    'Below 200 scored',
    'Scored names at or under the 200-day average.',
    `Counted from the ${SMA_PERIODS.sma200}-day average. They stay in the payload, and the >200 chip hides them until you turn it off.`,
  ),
  scanFails: d(
    'Scan failures',
    'Symbols whose bars could not be scored.',
    'A fetch error or fewer than 200 daily sessions. They are not shown as rows.',
  ),
  stage15Below200: d(
    'Scored below 200',
    'Scored names at or under the 200-day average.',
    'They stay in the payload. A name below both averages is counted here and in the below-50 count.',
  ),
  stage15Below50: d(
    'Scored below 50',
    'Scored names at or under the 50-day average.',
    'They stay in the payload.',
  ),
  stage15Missing: d(
    'Missing SMA count',
    'This count is no longer used.',
    'It stays 0. A name with fewer than 200 daily bars is a scan failure instead.',
  ),
  chartSma10: chartSma(SMA_PERIODS.sma10),
  chartSma20: chartSma(SMA_PERIODS.sma20),
  chartSma50: chartSma(SMA_PERIODS.sma50),
  chartSma200: chartSma(SMA_PERIODS.sma200),
  chartVolume: d(
    'Volume',
    'Share volume on the hovered day.',
    'The bar is coloured up when the close is at or above the open. This is shares, not dollars.',
  ),
  chartOhlc: d(
    'OHLC',
    "The hovered day's open, high, low, and close.",
    'Taken from the daily candle under the crosshair.',
  ),
  chartDaily: d(
    'Daily',
    'Daily candles for this symbol.',
    `The chart loads daily bars and the averages you toggle. It leaves ${CHART_RIGHT_OFFSET_BARS} empty bars to the right of the last candle.`,
  ),
  chartVolSma20: d(
    'Vol SMA 20',
    `The ${VOLUME_SMA_PERIOD}-session average of share volume.`,
    `Averages share volume over ${VOLUME_SMA_PERIOD} sessions. It is not dollar volume and it is not RVOL.`,
  ),
  chartMeasure: d(
    'Measure',
    'The percent and dollar move between two daily closes.',
    'Turn Measure on, then click two bars. Percent is (second close − first close) / first close × 100.',
    'Esc clears the points and does not close the detail sheet.',
  ),
  chartSmaColors: d(
    'SMA colours',
    'Colours and visibility for the average lines, saved in this browser.',
    'Save as default keeps your choices. Reset restores the built-in colours and does not change the scan.',
  ),
  marketCap: d(
    'Market cap',
    'Company size from the profile.',
    'The profile figure is in millions of dollars, and the screen scales it to T, B, M, or K.',
  ),
  profileIndustry: d(
    'Finnhub industry',
    'Industry label from the company profile.',
    'Shown as a secondary label. The Finviz group on the idea is the one the scan uses.',
  ),
  profileExchange: d(
    'Exchange',
    'The exchange on the company profile.',
    'Blank when the profile did not include one.',
  ),
  newsSource: d(
    'News source',
    'Where these headlines were loaded from.',
    'Finnhub company news when that call returns items, otherwise Yahoo. The list shows up to 8 headlines.',
  ),
  scanFreshness: d(
    'Scan freshness',
    'When this scan finished and which session the bars are from.',
    'The clock is the scan completion time in your local zone and in ET. The bar date is the newest daily session, which is the prior session before the open.',
    'Scans run when you open the app, hit Refresh, or change the groups period.',
  ),
  breadthDate: d(
    'Date',
    'The trading session, newest first.',
    `The newest row stays marked intraday until the close. ${BREADTH_ELIGIBLE}`,
  ),
  breadthUp4: d(
    'Up 4% Today',
    'Stocks up 4% or more today.',
    `Eligible stocks whose close is at least +${BR.movePct}% versus the prior close (price only). Strong green is scaled to this universe, and the bracketed volume is partial until the close.`,
    BREADTH_ELIGIBLE,
  ),
  breadthDown4: d(
    'Down 4% Today',
    'Stocks down 4% or more today.',
    `Eligible stocks whose close is at least −${BR.movePct}% versus the prior close (price only). The bracketed number also traded more shares than yesterday.`,
    BREADTH_ELIGIBLE,
  ),
  breadthRatio5: d(
    '5 Day Ratio',
    'Up-4% stocks divided by down-4% stocks over 5 sessions.',
    'The sum of the price-only up-4% counts divided by the down-4% counts over the last 5 sessions. Red when the ratio is ≤ 0.5.',
    BREADTH_ELIGIBLE,
  ),
  breadthRatio10: d(
    '10 Day Ratio',
    'Up-4% stocks divided by down-4% stocks over 10 sessions.',
    'The same ratio over the last 10 sessions. Red when the ratio is ≤ 0.5.',
    BREADTH_ELIGIBLE,
  ),
  breadthUp25q: d(
    'Up 25% Qtr',
    'Stocks up 25% or more in a quarter.',
    `Eligible stocks up at least ${BR.quarterPct}% versus the close ${BR.quarterSessions} sessions earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthDown25q: d(
    'Dn 25% Qtr',
    'Stocks down 25% or more in a quarter.',
    `Eligible stocks down at least ${BR.quarterPct}% versus the close ${BR.quarterSessions} sessions earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthUp25m: d(
    'Up 25% Mo',
    'Stocks up 25% or more in a month.',
    `Eligible stocks up at least ${BR.monthPct}% versus the close ${BR.monthSessions} sessions earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthDown25m: d(
    'Dn 25% Mo',
    'Stocks down 25% or more in a month.',
    `Eligible stocks down at least ${BR.monthPct}% versus the close ${BR.monthSessions} sessions earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthUp50m: d(
    'Up 50% Mo',
    'Stocks up 50% or more in a month.',
    `Eligible stocks up at least ${BR.month50Pct}% versus the close ${BR.monthSessions} sessions earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthDown50m: d(
    'Dn 50% Mo',
    'Stocks down 50% or more in a month.',
    `Eligible stocks down at least ${BR.month50Pct}% versus the close ${BR.monthSessions} sessions earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthUp13x34: d(
    'Up 13% 34D',
    'Stocks up 13% or more over 34 calendar days.',
    `Eligible stocks up at least ${BR.days34Pct}% versus the last close ${BR.days34Calendar} calendar days earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthDown13x34: d(
    'Dn 13% 34D',
    'Stocks down 13% or more over 34 calendar days.',
    `Eligible stocks down at least ${BR.days34Pct}% versus the last close ${BR.days34Calendar} calendar days earlier.`,
    BREADTH_ELIGIBLE,
  ),
  breadthAtrExt: d(
    '10x ATR',
    'Stocks stretched many ATRs above the 50-day average.',
    `Eligible stocks with (close − the 50-day average) / ATR${BR.atrPeriod} ≥ ${BR.atrExtMultiple}.`,
    BREADTH_ELIGIBLE,
  ),
  breadthAbove50: d(
    '>50dma',
    'Share of stocks above their 50-day average.',
    'Eligible stocks closing above the 50-day average, divided by those with at least 50 bars.',
    BREADTH_ELIGIBLE,
  ),
  breadthAbove200: d(
    '>200dma',
    'Share of stocks above their 200-day average.',
    'Eligible stocks closing above the 200-day average, divided by those with at least 200 bars.',
    BREADTH_ELIGIBLE,
  ),
  breadthUniverse: d(
    'Universe',
    'How many stocks were counted that day.',
    `US common stocks from Nasdaq Trader nasdaqlisted.txt and otherlisted.txt, with ETFs and warrants excluded. ${BREADTH_ELIGIBLE}`,
    'Stocks under those floors are left out of the other columns.',
  ),
  scanWorkflow: d(
    'Scan workflow',
    'How a name gets from the liquid list to a pin.',
    'Stage 1 keeps liquid names, every name is then deep-scored, the 200 and 50 SMA chips filter the table, and you pin what you want.',
    'Catalyst headlines are checked after the scan, inside a 48-hour window.',
  ),
  scanStatsGuide: d(
    'Scan stats',
    'How the universe shrinks through the scan.',
    'Univ is stage 1, SMA is names above both averages, deep is fully scored, then hits, names below the 200-day average, and failures.',
  ),
  scanColdStart: d(
    'Cold start',
    'The first scan on a free data tier is slow.',
    'A cold cache can take 30–60 seconds while the background scan fills.',
  ),
  headerTagline: d(
    'Scanner',
    'Group relative strength, then liquid leaders.',
    'US equities, ranked with Kyle-style proxies computed from daily bars.',
  ),
  statusLiveFeed: d(
    'Live data',
    'Quotes come from a live market feed.',
    'Real market data via Finnhub, then Yahoo (unofficial), then Stooq. Catalysts fill from headlines inside 48 hours after the scan.',
  ),
  statusDemoMode: d(
    'Demo mode',
    'Seed data only, not live quotes.',
    'Demo mode is explicit, so every figure is sample data.',
  ),
  statusScanWait: d(
    'Scanning',
    'A live scan is running.',
    'A free-tier cold start can take 30–60 seconds.',
  ),
  filterBarGuide: d(
    'Filter defaults',
    'Which chips start on.',
    '>200 SMA starts on. >50 SMA starts on in a normal scan and off in a group view. >10 SMA, >20 SMA, and Tight consolidation start off. Earnings starts on Clear and Alert, so Avoid is off. Grade starts at Any.',
    'Liquidity chips default on and stay visible. Badges stay on each row.',
  ),
  catalystCoverage: d(
    'Catalyst coverage',
    'How many candidates have been checked for a headline.',
    'Checked means the headline lookup finished. Unchecked ideas are still waiting, so Has catalyst can hide them.',
  ),
  liquidityGuide: d(
    'Liquidity',
    'Price, share volume, and dollar-volume floors.',
    'These chips filter the table after the scan. They default on and are shared across views.',
  ),
  themeFilterGuide: d(
    'Theme',
    'Keep names in one theme or sub-theme.',
    'Any theme and Any sub-theme show the full list. Sub-theme options follow the chosen theme.',
  ),
  groupMetaLine: d(
    'Group source',
    'Where the industry table and its members came from.',
    'Finviz is the live industry ranking. Updated is when that table was fetched. Membership is the snapshot date used to pick leaders.',
    'Fallback means Finviz was down and the scan ranked industries itself. Stale means a refresh failed and the last good copy is showing.',
  ),
  ideasGroupBanner: d(
    'Group results',
    'The table is the leaders of one industry.',
    'Rows are the top members by the selected period. Membership comes from the snapshot, and the chips can hide some of them.',
  ),
  ideasHiddenRows: d(
    'Hidden rows',
    'Some group members are off screen.',
    'The hidden count is members that failed the current chips. Show all turns the group gates off.',
  ),
  ideasFinvizNote: d(
    'Finviz performance',
    'The group return Finviz prints for this period.',
    'Member returns are computed from bars and can differ a little from the Finviz figure.',
  ),
  watchlistEmpty: d(
    'Empty watchlist',
    'No tickers are saved in this browser.',
    'Type symbols in the box, or pin a row in the results table.',
  ),
  highlightLegend: d(
    'Pass colours',
    'What the green and red boxes mean.',
    '• Active pass: the matching filter is on and this value passes it.\n• Default good: that filter is off and the value meets the scanner default.\n• Hard fail: below the 200 SMA, earnings in 0–1 days, or extended past the ADR limit.',
  ),
  chartCredit: d(
    'Chart credit',
    'The daily chart is drawn with Lightweight Charts.',
    'Lightweight Charts by TradingView. SMA overlays are computed from these bars.',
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
