import type {
  CharacteristicTag,
  EarningsStatus,
  MarketRegime,
  SparkPoint,
  StDirection,
  TradingIdea,
} from '../types'
import { extensionAdrFrom50, roundExtensionAdr50 } from './extensionAdr'
import { etParts, isTradingDay } from './etTime'
import { resolvePrevClose } from './prevClose'
import { compactTightDetail, evaluateTightConsolidation } from './tightConsolidation'

export interface DailyBar {
  /** Unix seconds */
  t: number
  o: number
  h: number
  l: number
  c: number
  v: number
}

export interface SymbolBars {
  symbol: string
  name?: string
  bars: DailyBar[]
  /** Preferred last price if quote differs from last bar close */
  price?: number
  prevClose?: number
  /** Unix seconds of the print in `price` (Yahoo `regularMarketTime`). */
  regularMarketTime?: number
  /** Exchange UTC offset in seconds (Yahoo `meta.gmtoffset`). */
  gmtoffset?: number
  exchangeTimezoneName?: string
  provider: string
}

function avg(nums: number[]): number {
  if (!nums.length) return 0
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

function pctChange(from: number, to: number): number {
  if (!from || !Number.isFinite(from)) return 0
  return ((to - from) / from) * 100
}

function barDate(t: number): string {
  return new Date(t * 1000).toISOString().slice(0, 10)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Sessions in the one RVOL ratio (last completed session vs the prior 10). */
export const RVOL_DAILY_SESSIONS = 10

/** Regular-session close. A bar dated today is still partial until this minute. */
const REGULAR_CLOSE_MINUTES = 16 * 60

function barEpochMs(t: number): number {
  return t > 1e12 ? t : t * 1000
}

/**
 * True while today's cash session can still be a partial Yahoo daily bar:
 * a trading day (weekends and NYSE full closures are not) before 16:00 ET.
 * Hours before the open count. At 16:00 the session is complete.
 */
export function cashSessionStillForming(nowMs: number): boolean {
  const parts = etParts(nowMs)
  if (!isTradingDay(parts.date)) return false
  return parts.minutes < REGULAR_CLOSE_MINUTES
}

/**
 * Volumes for RVOL and RVOL 20D. Drops the last bar when its ET date is today
 * and the regular session has not closed, so a partial today bar is not the
 * "last completed session". Other metrics keep the full bar list.
 */
export function volumesForDailyRvol(
  bars: readonly { t: number; v: number }[],
  nowMs: number,
): number[] {
  if (!bars.length) return []
  const ordered = [...bars].sort((a, b) => a.t - b.t)
  const last = ordered[ordered.length - 1]!
  const lastDate = etParts(barEpochMs(last.t)).date
  const today = etParts(nowMs).date
  const usable =
    lastDate === today && cashSessionStillForming(nowMs) ? ordered.slice(0, -1) : ordered
  return usable.map((bar) => bar.v)
}

/**
 * Last completed session vs the prior 20 and prior 10.
 * `volumes` includes that session as the last element.
 */
export function dailyRvolFromVolumes(volumes: readonly number[]): { rvol20: number; rvolDaily10: number } {
  if (volumes.length < 2) return { rvol20: 0, rvolDaily10: 0 }
  const last = volumes[volumes.length - 1]!
  const prior = volumes.slice(0, -1)
  const avg20 = avg(prior.slice(-BAR_WINDOWS.rvolSessions))
  const avg10 = avg(prior.slice(-RVOL_DAILY_SESSIONS))
  return {
    rvol20: avg20 > 0 ? round2(last / avg20) : 0,
    rvolDaily10: avg10 > 0 ? round2(last / avg10) : 0,
  }
}

/** Periods passed to {@link smaClose} for idea metrics and the QQQ/SPY regime. */
export const SMA_PERIODS = { sma10: 10, sma20: 20, sma50: 50, sma200: 200 } as const

/** Session windows used by {@link computeIdeaMetrics}. */
export const BAR_WINDOWS = {
  /** Prior sessions for raw rvol20, ADR%, and dollar volume (excludes the latest bar). */
  rvolSessions: 20,
  adrSessions: 20,
  dolVolSessions: 20,
  /** Max high over this many sessions is the 52-week high. */
  high52Sessions: 252,
  perf1mSessions: 21,
  perf3mSessions: 63,
  perf6mSessions: 126,
  sparkSessions: 40,
} as const

/**
 * priorRunPctProxy lookbacks. The short-history fallback uses
 * `shortHistoryOffset` sessions (the 3-month-style window), not `runLookback`.
 */
export const PRIOR_RUN_PROXY = {
  runLookback: 63,
  baseLookback: 15,
  /** Need run + base + this many bars or the short-history fallback is used. */
  minExtraBars: 5,
  shortHistoryOffset: 63,
} as const

/**
 * tightDaysProxy: a day counts only when its range% is under rangeFactor × ADR20.
 * ADR20 is the average range% of the adrSessions immediately before the lookback,
 * not the lookback's own mean. A close near SMA10/20 does not count.
 */
export const TIGHT_DAYS_PROXY = {
  lookback: 15,
  /** Average range% over this many sessions immediately before the lookback. */
  adrSessions: 20,
  /**
   * Return 0 when bars.length < lookback + historyExtra.
   * This is the ADR window that has to exist before the lookback.
   */
  historyExtra: 20,
  /** A day counts when (high−low)/close×100 is strictly under rangeFactor × that prior ADR%. */
  rangeFactor: 0.6,
} as const

/** baseLengthDaysProxy: trailing streak of narrow-range days. */
export const BASE_LENGTH_PROXY = {
  maxLookback: 40,
  /** Return 0 when fewer than this many bars exist. */
  minBars: 25,
  /** Window length is min(maxLookback, bars.length − historyReserve). */
  historyReserve: 20,
  rangeFactor: 0.75,
} as const

/** classifyEarningsProximity trading-day buckets. Weekends and NYSE full closures are skipped. */
export const EARNINGS_PROXIMITY = {
  /** days <= this → avoid (same calendar day is 0, next trading day is 1). */
  avoidMaxTradingDays: 1,
  /** days === this → alert. Further out, missing, or already past → clear. */
  alertTradingDays: 2,
} as const

/**
 * kyleScoreHeuristic points. Below the 200 SMA returns `below200Score` and skips
 * the 3–5 clamp. Otherwise the score starts at `base` and is clamped to
 * [clampMin, clampMax] after rounding to 2 decimals. The score does not read a grade.
 */
export const KYLE_SCORE_CONFIG = {
  below200Score: 1,
  base: 3,
  aboveSma50: 0.4,
  aboveSma20: 0.3,
  aboveSma10: 0.3,
  nearHighPct: 5,
  nearHighPoints: 0.5,
  nearHighSoftPct: 10,
  nearHighSoftPoints: 0.25,
  rvolHigh: 1.5,
  rvolHighPoints: 0.3,
  rvolMid: 1.2,
  rvolMidPoints: 0.15,
  priorRunHigh: 40,
  priorRunHighPoints: 0.25,
  priorRunMid: 25,
  priorRunMidPoints: 0.1,
  adrMin: 2.5,
  adrMax: 8,
  adrPoints: 0.15,
  clampMin: 3,
  clampMax: 5,
} as const

/** deriveCharacteristics "near ATH" band: pctFrom52wHigh >= -this. */
export const NEAR_ATH_PCT = 5

/**
 * Same band as the "near ATH" tag and the green "% 52w Hi" cell.
 * pctFrom52wHigh >= -NEAR_ATH_MAX_PCT. Alias of {@link NEAR_ATH_PCT}.
 */
export const NEAR_ATH_MAX_PCT = NEAR_ATH_PCT

/** computeMarketRegime / index10gt20 thresholds on QQQ and SPY daily bars. */
export const REGIME_CONFIG = {
  minBars: 55,
  /** SMA50 slope compares the current SMA50 with SMA50 on closes dropping this many sessions. */
  slopeLookbackSessions: 5,
  upSlopeMinPct: 0.15,
  downSlopeMaxPct: -0.15,
} as const

/** True if local calendar day is Sat/Sun. */
export function isWeekend(d: Date): boolean {
  const day = d.getUTCDay()
  return day === 0 || day === 6
}

/** Advance a UTC date by one calendar day (mutates copy). */
function addUtcDays(d: Date, n: number): Date {
  const x = new Date(d.getTime())
  x.setUTCDate(x.getUTCDate() + n)
  return x
}

/**
 * Trading sessions strictly after `fromIsoDate` through `toIsoDate`, inclusive.
 * Same calendar day is 0. A target before `from` is -1. The walk stops on the
 * target date. Weekends and NYSE full-day closures (see `isTradingDay`) are
 * not counted, so the target itself counts only when it is a trading day.
 */
export function tradingDaysUntil(fromIsoDate: string, toIsoDate: string): number {
  const from = new Date(`${fromIsoDate}T12:00:00Z`)
  const to = new Date(`${toIsoDate}T12:00:00Z`)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return -1
  // Same calendar day → 0 trading days out
  if (fromIsoDate === toIsoDate) return 0
  let count = 0
  let cur = addUtcDays(from, 1)
  while (cur <= to) {
    const iso = cur.toISOString().slice(0, 10)
    if (isTradingDay(iso)) count += 1
    if (iso === toIsoDate) break
    cur = addUtcDays(cur, 1)
    if (count > 400) break
  }
  return count
}

/**
 * Classify earnings proximity.
 * - avoid: same day or next trading day (≤1 trading day)
 * - alert: about 2 trading days out
 * - clear: further / unknown
 * Weekends and NYSE full closures are not trading days.
 */
export function classifyEarningsProximity(
  earningsDate: string | null,
  todayIso?: string,
): { daysToEarnings: number | null; earningsStatus: EarningsStatus } {
  if (!earningsDate) {
    return { daysToEarnings: null, earningsStatus: 'clear' }
  }
  const today =
    todayIso ??
    new Date().toISOString().slice(0, 10)
  const days = tradingDaysUntil(today, earningsDate)
  if (days < 0) {
    // Past date — treat as clear (already reported)
    return { daysToEarnings: null, earningsStatus: 'clear' }
  }
  if (days <= EARNINGS_PROXIMITY.avoidMaxTradingDays) {
    return { daysToEarnings: days, earningsStatus: 'avoid' }
  }
  if (days === EARNINGS_PROXIMITY.alertTradingDays) {
    return { daysToEarnings: days, earningsStatus: 'alert' }
  }
  return { daysToEarnings: days, earningsStatus: 'clear' }
}

/** Simple moving average of the last `period` closes, or null if insufficient history. */
export function smaClose(closes: number[], period: number): number | null {
  if (closes.length < period || period <= 0) return null
  return avg(closes.slice(-period))
}

/**
 * Mean of (high − low) / close × 100 over the prior `sessions` bars,
 * excluding the latest bar. A non-positive close contributes 0.
 * Empty lookback yields 0 (same as the previous inline average).
 */
export function adrPctFromBars(
  bars: DailyBar[],
  sessions = BAR_WINDOWS.adrSessions,
): number {
  const lookback = bars.slice(-(sessions + 1), -1)
  return avg(lookback.map((b) => (b.c > 0 ? ((b.h - b.l) / b.c) * 100 : 0)))
}

/**
 * Prior-run / Inc% BBO proxy.
 * Lookback: find the lowest low in bars[-(baseLookback+runLookback) .. -baseLookback]
 * (default run=63, base=15), then measure % from that low into the high of the
 * recent base window. Clear documented proxy — not Kyle's exact Inc%.
 */
export function priorRunPctProxy(
  bars: DailyBar[],
  runLookback = PRIOR_RUN_PROXY.runLookback,
  baseLookback = PRIOR_RUN_PROXY.baseLookback,
): number {
  if (bars.length < runLookback + baseLookback + PRIOR_RUN_PROXY.minExtraBars) {
    // Fallback: 3M perf-style when history is short
    const last = bars[bars.length - 1]!
    const older = bars[Math.max(0, bars.length - 1 - PRIOR_RUN_PROXY.shortHistoryOffset)]!
    return round2(pctChange(older.l, last.h))
  }
  const baseStart = bars.length - baseLookback
  const runStart = Math.max(0, baseStart - runLookback)
  const runBars = bars.slice(runStart, baseStart)
  const baseBars = bars.slice(baseStart)
  const low = Math.min(...runBars.map((b) => b.l))
  const baseHigh = Math.max(...baseBars.map((b) => b.h))
  return round2(pctChange(low, baseHigh))
}

/**
 * Tight-days proxy: in the last `lookback` sessions, count days whose range%
 * is strictly under {@link TIGHT_DAYS_PROXY.rangeFactor} × the average range%
 * of the {@link TIGHT_DAYS_PROXY.adrSessions} sessions before that window.
 * Proximity to SMA10 or SMA20 does not count.
 */
export function tightDaysProxy(bars: DailyBar[], lookback = TIGHT_DAYS_PROXY.lookback): number {
  const extra = Math.max(TIGHT_DAYS_PROXY.historyExtra, TIGHT_DAYS_PROXY.adrSessions)
  if (!Array.isArray(bars) || bars.length < lookback + extra) return 0
  const prior = bars.slice(-(lookback + TIGHT_DAYS_PROXY.adrSessions), -lookback)
  if (prior.length < TIGHT_DAYS_PROXY.adrSessions) return 0
  const adr = avg(prior.map((b) => (b.c > 0 ? ((b.h - b.l) / b.c) * 100 : 0)))
  if (!(adr > 0)) return 0
  const threshold = adr * TIGHT_DAYS_PROXY.rangeFactor
  let count = 0
  for (const b of bars.slice(-lookback)) {
    if (!(b.c > 0) || !Number.isFinite(b.h) || !Number.isFinite(b.l)) continue
    const rangePct = ((b.h - b.l) / b.c) * 100
    if (rangePct < threshold) count += 1
  }
  return count
}

/**
 * Base-length / Over Days proxy: consecutive trailing days (from most recent)
 * that pass the tight heuristic, looking back up to `maxLookback`.
 */
export function baseLengthDaysProxy(
  bars: DailyBar[],
  maxLookback = BASE_LENGTH_PROXY.maxLookback,
): number {
  if (bars.length < BASE_LENGTH_PROXY.minBars) return 0
  const n = Math.min(maxLookback, bars.length - BASE_LENGTH_PROXY.historyReserve)
  const window = bars.slice(-n)
  const ranges = window.map((b) => (b.c > 0 ? ((b.h - b.l) / b.c) * 100 : 0))
  const meanRange = avg(ranges)
  const threshold = meanRange * BASE_LENGTH_PROXY.rangeFactor
  let streak = 0
  for (let i = window.length - 1; i >= 0; i--) {
    if (ranges[i]! < threshold) streak += 1
    else break
  }
  return streak
}

/**
 * Kyle-style quality score 3–5 (heuristic, not official Rating).
 * Starts at 3 when above the 200-day SMA. Adds points for price above the
 * 50/20/10 SMAs, near the 52-week high, effective RVOL, priorRunPct, and ADR%.
 * The 10- and 20-day points use the loose above-SMA flags.
 */
export function kyleScoreHeuristic(m: {
  aboveSma200: boolean
  aboveSma50: boolean
  aboveSma10: boolean
  aboveSma20: boolean
  pctFrom52wHigh: number
  rvol: number
  adrPct: number
  priorRunPct: number
}): number {
  const k = KYLE_SCORE_CONFIG
  if (!m.aboveSma200) return k.below200Score
  // `base` is a numeric literal under `as const`; the running total is a number.
  let score: number = k.base
  if (m.aboveSma50) score += k.aboveSma50
  if (m.aboveSma20) score += k.aboveSma20
  if (m.aboveSma10) score += k.aboveSma10
  if (m.pctFrom52wHigh >= -k.nearHighPct) score += k.nearHighPoints
  else if (m.pctFrom52wHigh >= -k.nearHighSoftPct) score += k.nearHighSoftPoints
  if (m.rvol >= k.rvolHigh) score += k.rvolHighPoints
  else if (m.rvol >= k.rvolMid) score += k.rvolMidPoints
  if (m.priorRunPct >= k.priorRunHigh) score += k.priorRunHighPoints
  else if (m.priorRunPct >= k.priorRunMid) score += k.priorRunMidPoints
  if (m.adrPct >= k.adrMin && m.adrPct <= k.adrMax) score += k.adrPoints
  score = round2(score)
  return Math.min(k.clampMax, Math.max(k.clampMin, score))
}

/**
 * Characteristics badges. Earnings/GAP only if catalyst text mentions them —
 * never invent.
 */
export function deriveCharacteristics(m: {
  aboveSma200: boolean
  pctFrom52wHigh: number
  catalyst: string | null
}): CharacteristicTag[] {
  const tags: CharacteristicTag[] = []
  if (!m.aboveSma200) tags.push('Below 200MA')
  if (m.pctFrom52wHigh >= -NEAR_ATH_MAX_PCT) tags.push('near ATH')
  const cat = (m.catalyst ?? '').toLowerCase()
  if (cat && /\bearnings?\b|\beps\b/.test(cat)) tags.push('Earnings')
  if (cat && /\bgap\b|\bgapped?\b/.test(cat)) tags.push('GAP')
  return tags
}

/**
 * SMA10 > SMA20 on daily closes.
 * Null when there are fewer than {@link REGIME_CONFIG.minBars} bars or either
 * average cannot be computed. The same rule as QQQ 10>20. A tie is false (not above),
 * not null.
 */
export function index10gt20(bars: DailyBar[]): boolean | null {
  if (bars.length < REGIME_CONFIG.minBars) return null
  const closes = [...bars].sort((a, b) => a.t - b.t).map((b) => b.c)
  const sma10 = smaClose(closes, SMA_PERIODS.sma10)
  const sma20 = smaClose(closes, SMA_PERIODS.sma20)
  if (sma10 == null || sma20 == null) return null
  return sma10 > sma20
}

/**
 * Copy a QQQ regime and set SPY 10>20 from SPY daily bars.
 * Null bars, a failed fetch, or short history become `spy10gt20: null` (unknown, not OFF).
 * A null regime stays null. Does not invent a QQQ reading.
 */
export function attachSpy10gt20(
  regime: MarketRegime | null,
  spyBars: DailyBar[] | null | undefined,
): MarketRegime | null {
  if (!regime) return null
  if (!spyBars) return { ...regime, spy10gt20: null }
  return { ...regime, spy10gt20: index10gt20(spyBars) }
}

/**
 * QQQ regime: 10>20 from SMA10 vs SMA20; ST direction from price vs SMA50 + SMA50 slope.
 */
export function computeMarketRegime(bars: DailyBar[]): MarketRegime | null {
  if (bars.length < REGIME_CONFIG.minBars) return null
  const sorted = [...bars].sort((a, b) => a.t - b.t)
  const closes = sorted.map((b) => b.c)
  const price = closes[closes.length - 1]!
  const sma10 = smaClose(closes, SMA_PERIODS.sma10)
  const sma20 = smaClose(closes, SMA_PERIODS.sma20)
  const sma50 = smaClose(closes, SMA_PERIODS.sma50)
  const qqq10gt20 = index10gt20(bars)
  if (qqq10gt20 == null || sma10 == null || sma20 == null || sma50 == null) return null
  const sma50Prev = smaClose(closes.slice(0, -REGIME_CONFIG.slopeLookbackSessions), 50)
  const slopePct = sma50Prev != null ? pctChange(sma50Prev, sma50) : 0
  const vs50 = pctChange(sma50, price)

  let stDirection: StDirection
  if (price > sma50 && slopePct >= REGIME_CONFIG.upSlopeMinPct) stDirection = 'Uptrend'
  else if (price < sma50 && slopePct <= REGIME_CONFIG.downSlopeMaxPct) stDirection = 'Downtrend'
  else stDirection = 'Sideways'

  return {
    qqq10gt20,
    stDirection,
    detail: `QQQ vs SMA50 ${round2(vs50)}% · SMA50 slope(5d) ${round2(slopePct)}% · SMA10 ${round2(sma10)} / SMA20 ${round2(sma20)}`,
  }
}

/** Recompute kyleScore from the idea's current SMA, RVOL, ADR, and prior-run fields. */
export function applyScoreFlags(idea: TradingIdea): TradingIdea {
  const pctFrom52wHigh =
    typeof idea.pctFrom52wHigh === 'number' && Number.isFinite(idea.pctFrom52wHigh) ? idea.pctFrom52wHigh : 0
  const adrPct = typeof idea.adrPct === 'number' && Number.isFinite(idea.adrPct) ? idea.adrPct : 0
  const kyleScore = kyleScoreHeuristic({
    aboveSma200: idea.aboveSma200 === true,
    aboveSma50: idea.aboveSma50 === true,
    aboveSma10: idea.aboveSma10 === true,
    aboveSma20: idea.aboveSma20 === true,
    pctFrom52wHigh,
    rvol: typeof idea.rvol === 'number' && Number.isFinite(idea.rvol) ? idea.rvol : 0,
    adrPct,
    priorRunPct: typeof idea.priorRunPct === 'number' && Number.isFinite(idea.priorRunPct) ? idea.priorRunPct : 0,
  })
  return { ...idea, kyleScore }
}

/**
 * True when bar flags say price is above both the 200-day and 50-day SMAs.
 * Only these names get a catalyst lookup.
 */
export function aboveBothSma(idea: { aboveSma200?: boolean; aboveSma50?: boolean }): boolean {
  return idea.aboveSma200 === true && idea.aboveSma50 === true
}

/**
 * Compute idea metrics from daily bars.
 * Requires ≥200 daily bars so the 200-day and 50-day SMA flags can be evaluated.
 * Names below either average are still returned. The scan keeps them and the
 * client chips hide them by default.
 */
export function computeIdeaMetrics(
  entry: { ticker: string; name: string; groupId: string; groupName: string },
  snap: SymbolBars,
  earnings?: { earningsDate: string | null } | null,
  nowMs: number = Date.now(),
): TradingIdea | null {
  const bars = [...snap.bars].sort((a, b) => a.t - b.t)
  // Need 200 sessions for SMA200.
  if (bars.length < 200) return null

  const last = bars[bars.length - 1]!
  const prev = bars[bars.length - 2]!
  const price = snap.price ?? last.c
  // Re-resolve so a provider previous close that is really a pre-range
  // chartPreviousClose cannot survive into dayPct.
  const prevClose =
    resolvePrevClose({
      bars,
      price,
      metaPreviousClose: snap.prevClose,
      range: '1y',
      regularMarketTime: snap.regularMarketTime,
      gmtoffset: snap.gmtoffset,
      exchangeTimezoneName: snap.exchangeTimezoneName,
    }) ?? prev.c
  const dayPct = pctChange(prevClose, price)

  const { rvol20, rvolDaily10 } = dailyRvolFromVolumes(volumesForDailyRvol(bars, nowMs))
  // One RVOL: last completed session vs the prior 10. Same number as rvolDaily10.
  const rvol = rvolDaily10

  const adrPct = adrPctFromBars(bars)

  const yearBars = bars.slice(-BAR_WINDOWS.high52Sessions)
  const high52 = Math.max(...yearBars.map((b) => b.h))
  const pctFrom52wHigh = high52 > 0 ? ((price / high52) - 1) * 100 : 0

  const closes = bars.map((b) => b.c)
  const sma200 = smaClose(closes, SMA_PERIODS.sma200)
  const sma50 = smaClose(closes, SMA_PERIODS.sma50)
  const sma20 = smaClose(closes, SMA_PERIODS.sma20)
  const sma10 = smaClose(closes, SMA_PERIODS.sma10)
  if (sma200 == null || sma50 == null || sma20 == null || sma10 == null) return null

  const aboveSma200 = price > sma200
  const aboveSma50 = price > sma50
  const aboveSma20 = price > sma20
  const aboveSma10 = price > sma10
  const pctAboveSma200 = pctChange(sma200, price)
  const pctAboveSma50 = pctChange(sma50, price)
  const extensionAdr50 = roundExtensionAdr50(extensionAdrFrom50(price, sma50, adrPct))

  const closeAt = (offset: number): number => {
    const idx = bars.length - 1 - offset
    return bars[Math.max(0, idx)]!.c
  }
  const perf1M = pctChange(closeAt(BAR_WINDOWS.perf1mSessions), price)
  const perf3M = pctChange(closeAt(BAR_WINDOWS.perf3mSessions), price)
  const perf6M = pctChange(closeAt(BAR_WINDOWS.perf6mSessions), price)

  const lookbackDol = bars.slice(-(BAR_WINDOWS.dolVolSessions + 1), -1)
  const avgDollarVol = avg(lookbackDol.map((b) => b.c * b.v))
  const priorRunPct = priorRunPctProxy(bars)
  const tightDays = tightDaysProxy(bars)
  const baseLengthDays = baseLengthDaysProxy(bars)
  const tightEval = evaluateTightConsolidation(bars, price)
  const tightConsolidation = tightEval.ok
  const tightDetail = compactTightDetail(tightEval)

  const sparkSrc = bars.slice(-BAR_WINDOWS.sparkSessions)
  const sparkline: SparkPoint[] = sparkSrc.map((b) => ({
    d: barDate(b.t),
    c: Math.round(b.c * 100) / 100,
  }))

  const catalyst: string | null = null

  const earningsDate = earnings?.earningsDate ?? null
  const { daysToEarnings, earningsStatus } = classifyEarningsProximity(earningsDate)

  const characteristics = deriveCharacteristics({
    aboveSma200,
    pctFrom52wHigh: round2(pctFrom52wHigh),
    catalyst,
  })

  return applyScoreFlags({
    ticker: entry.ticker,
    name: snap.name?.trim() || entry.name,
    groupId: entry.groupId,
    groupName: entry.groupName,
    price: round2(price),
    dayPct: round2(dayPct),
    rvol: round2(rvol),
    rvol20,
    rvolDaily10,
    adrPct: round2(adrPct),
    pctFrom52wHigh: round2(pctFrom52wHigh),
    perf1M: round2(perf1M),
    perf3M: round2(perf3M),
    perf6M: round2(perf6M),
    avgDollarVol: Math.round(avgDollarVol),
    sma200: round2(sma200),
    sma50: round2(sma50),
    aboveSma200,
    aboveSma50,
    pctAboveSma200: round2(pctAboveSma200),
    pctAboveSma50: round2(pctAboveSma50),
    extensionAdr50,
    catalyst,
    notes: `Live metrics via ${snap.provider}. Catalyst is filled after the scan from news inside 48 hours. Kyle-style proxies from bars only.`,
    suggestedEntry: null,
    suggestedStop: null,
    sparkline,
    sma10: round2(sma10),
    sma20: round2(sma20),
    aboveSma10,
    aboveSma20,
    priorRunPct,
    tightDays,
    baseLengthDays,
    dollarVolume: Math.round(avgDollarVol),
    kyleScore: 0,
    characteristics,
    earningsDate,
    daysToEarnings,
    earningsStatus,
    tightConsolidation,
    tightDetail,
  })
}

/** Re-apply earnings fields after the calendar fetch. Earnings do not change kyleScore. */
export function applyEarningsToIdea(
  idea: TradingIdea,
  earningsDate: string | null,
): TradingIdea {
  const { daysToEarnings, earningsStatus } = classifyEarningsProximity(earningsDate)
  return {
    ...idea,
    earningsDate,
    daysToEarnings,
    earningsStatus,
  }
}
