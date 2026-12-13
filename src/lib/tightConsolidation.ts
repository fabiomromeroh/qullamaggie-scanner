/**
 * Tight consolidation: a 5-session box near the highs.
 *
 * ADR20 is the average of (high−low)/close×100 over the sessions immediately
 * before the window. ATR uses true range:
 * max(high−low, |high−prevClose|, |low−prevClose|). The first bar of an ATR
 * window uses the previous bar's close.
 *
 * All thresholds live on {@link TIGHT_CONFIG}. `ok` requires every criterion.
 * An NR7 or inside day is a tag only. This is independent of `tightDays`.
 */
import type { DailyBar } from './metrics'

export interface TightConfig {
  /** Sessions in the box. */
  recentWindow: number
  /** ADR% sessions immediately before the window. */
  adrSessions: number
  /** Box percent must be at or under this multiple of ADR%. */
  boxAdrMultipleMax: number
  /** ATR sessions immediately before the window. */
  atrSessions: number
  /** ATR(window) / ATR(prior) must be at or under this. */
  atrRatioMax: number
  /** Average range% of this many latest window bars must be under the earlier ones. */
  shrinkRecent: number
  /** Earlier window bars used as the shrinking baseline (the first N). */
  shrinkFirst: number
  /** Volume-average sessions immediately before the window. */
  volumeBaselineSessions: number
  /** Window average volume / that baseline must be at or under this. */
  volumeRatioMax: number
  /** The driest session of this many latest bars must fall inside the window. */
  volumeLowLookback: number
  /** Last close position in the box. 0 is the low, 1 is the high. */
  closePosMin: number
  /**
   * Price within this many percent of the 52-week high
   * (`pctFrom52wHigh >= -nearHighMaxPct`, same sign convention as metrics.ts).
   */
  nearHighMaxPct: number
  /** Bars used as the 52-week high window (same 252-session convention). */
  highLookback: number
  sma50Period: number
  sma200Period: number
  /** NR7 compares a bar with this many sessions ending on that bar. Tag only. */
  nr7Sessions: number
}

export const TIGHT_CONFIG: TightConfig = {
  recentWindow: 5,
  adrSessions: 20,
  boxAdrMultipleMax: 1.5,
  atrSessions: 20,
  atrRatioMax: 0.7,
  shrinkRecent: 2,
  shrinkFirst: 3,
  volumeBaselineSessions: 50,
  volumeRatioMax: 0.8,
  volumeLowLookback: 10,
  closePosMin: 0.667,
  nearHighMaxPct: 10,
  highLookback: 252,
  sma50Period: 50,
  sma200Period: 200,
  nr7Sessions: 7,
}

export type Nr7OrInsideKind = 'NR7' | 'Inside' | 'Both'

export interface TightResult {
  ok: boolean
  boxPct: number
  boxAdrMultiple: number
  atrRatio: number
  shrinking: boolean
  volumeRatio: number
  volDryUpLowInWindow: boolean
  closePosInBox: number
  nr7OrInside: boolean
  nr7OrInsideKind?: Nr7OrInsideKind
  nearHigh: boolean
  aboveSma50: boolean
  aboveSma200: boolean
  days: number
  failedReasons: string[]
  /** (max close − min close) / min close × 100 over the window. Not a pass rule. */
  closeSpreadPct: number
}

/**
 * Stored on an idea. New fields are optional so a payload from the previous
 * rule (or a partial object) still type-checks. `rangeRatio` is that older
 * field and is not written anymore.
 */
export interface TightDetail {
  boxPct?: number
  boxAdrMultiple?: number
  atrRatio?: number
  shrinking?: boolean
  volumeRatio?: number
  volDryUpLowInWindow?: boolean
  closePosInBox?: number
  nr7OrInside?: boolean
  nr7OrInsideKind?: Nr7OrInsideKind
  nearHigh?: boolean
  aboveSma50?: boolean
  aboveSma200?: boolean
  days?: number
  failedReasons?: string[]
  closeSpreadPct?: number
  rangeRatio?: number
}

function avg(nums: number[]): number {
  if (!nums.length) return 0
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function clean(n: number, round: (value: number) => number): number {
  if (!Number.isFinite(n)) return 0
  const rounded = round(n)
  return Number.isFinite(rounded) ? rounded : 0
}

function smaClose(closes: number[], period: number): number | null {
  if (closes.length < period || period <= 0) return null
  return avg(closes.slice(-period))
}

function rangePct(bar: DailyBar): number {
  if (!(bar.c > 0)) return 0
  const pct = ((bar.h - bar.l) / bar.c) * 100
  return Number.isFinite(pct) ? pct : 0
}

function trueRange(bar: DailyBar, prevClose: number): number {
  const tr = Math.max(bar.h - bar.l, Math.abs(bar.h - prevClose), Math.abs(bar.l - prevClose))
  return Number.isFinite(tr) ? tr : 0
}

function barsNeeded(config: TightConfig): number {
  return Math.max(
    config.sma200Period,
    config.volumeBaselineSessions + config.recentWindow,
    config.adrSessions + config.recentWindow,
    config.atrSessions + config.recentWindow + 1,
    config.volumeLowLookback,
    config.recentWindow,
  )
}

function emptyResult(days: number, reason: string): TightResult {
  return {
    ok: false,
    boxPct: 0,
    boxAdrMultiple: 0,
    atrRatio: 0,
    shrinking: false,
    volumeRatio: 0,
    volDryUpLowInWindow: false,
    closePosInBox: 0,
    nr7OrInside: false,
    nearHigh: false,
    aboveSma50: false,
    aboveSma200: false,
    days,
    failedReasons: [reason],
    closeSpreadPct: 0,
  }
}

function usableBar(bar: DailyBar | null | undefined): bar is DailyBar {
  if (!bar || typeof bar !== 'object') return false
  const nums = [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v]
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return false
  return bar.o > 0 && bar.h > 0 && bar.l > 0 && bar.c > 0 && bar.v >= 0
}

/** NR7: this bar's high−low is strictly the smallest of itself plus the prior 6. */
function isNr7(bars: DailyBar[], index: number, sessions: number): boolean {
  const start = index - (sessions - 1)
  if (start < 0 || sessions < 2) return false
  const range = bars[index]!.h - bars[index]!.l
  if (!Number.isFinite(range)) return false
  for (let j = start; j < index; j++) {
    const other = bars[j]!.h - bars[j]!.l
    if (!(range < other)) return false
  }
  return true
}

/** Inside day: high does not exceed the prior high and low does not undercut the prior low. */
function isInside(bars: DailyBar[], index: number): boolean {
  if (index <= 0) return false
  const bar = bars[index]!
  const prev = bars[index - 1]!
  return bar.h <= prev.h && bar.l >= prev.l
}

function averageTrueRange(bars: DailyBar[], start: number, end: number): number {
  if (start < 1 || end <= start) return 0
  let sum = 0
  let count = 0
  for (let i = start; i < end; i++) {
    const prev = bars[i - 1]
    const bar = bars[i]
    if (!prev || !bar) return 0
    sum += trueRange(bar, prev.c)
    count += 1
  }
  return count ? sum / count : 0
}

export function evaluateTightConsolidation(
  barsIn: readonly DailyBar[] | null | undefined,
  price?: number,
  config: TightConfig = TIGHT_CONFIG,
): TightResult {
  const days = config.recentWindow
  if (!Array.isArray(barsIn)) return emptyResult(days, 'insufficient-bars')
  if (price != null && Number.isFinite(price) && !(price > 0)) return emptyResult(days, 'bad-price')

  const bars = [...barsIn].sort((a, b) => a.t - b.t)
  if (bars.length < barsNeeded(config)) return emptyResult(days, 'insufficient-bars')
  if (!bars.every((bar) => usableBar(bar))) return emptyResult(days, 'bad-price')

  const n = bars.length
  const window = config.recentWindow
  const last = bars[n - 1]!
  const px = price != null && Number.isFinite(price) ? price : last.c
  const recent = bars.slice(-window)
  const adrBars = bars.slice(-(window + config.adrSessions), -window)
  const volBars = bars.slice(-(window + config.volumeBaselineSessions), -window)
  const adr20 = avg(adrBars.map(rangePct))
  const atrStart = n - window - config.atrSessions
  const atr5 = averageTrueRange(bars, n - window, n)
  const atr20 = averageTrueRange(bars, atrStart, n - window)
  const atrRatio = atr20 > 0 ? atr5 / atr20 : 0

  const boxHigh = Math.max(...recent.map((bar) => bar.h))
  const boxLow = Math.min(...recent.map((bar) => bar.l))
  const boxPct = boxLow > 0 ? ((boxHigh - boxLow) / boxLow) * 100 : 0
  const adrOk = adr20 > 0 && Number.isFinite(adr20)
  const boxAdrMultiple = adrOk && Number.isFinite(boxPct) ? boxPct / adr20 : 0
  const boxOk = adrOk && boxLow > 0 && Number.isFinite(boxPct) && boxPct <= config.boxAdrMultipleMax * adr20

  const first = recent.slice(0, config.shrinkFirst)
  const lastPart = recent.slice(-config.shrinkRecent)
  const shrinking =
    first.length > 0 &&
    lastPart.length > 0 &&
    avg(lastPart.map(rangePct)) < avg(first.map(rangePct))

  const recentVol = avg(recent.map((bar) => bar.v))
  const baselineVol = avg(volBars.map((bar) => bar.v))
  const volumeRatio = baselineVol > 0 ? recentVol / baselineVol : 0
  const volumeRatioOk = baselineVol > 0 && Number.isFinite(volumeRatio) && volumeRatio <= config.volumeRatioMax

  const lookback = bars.slice(-config.volumeLowLookback)
  const winCount = Math.min(window, lookback.length)
  const outside = lookback.slice(0, lookback.length - winCount)
  const inside = lookback.slice(lookback.length - winCount)
  const minInside = inside.length ? Math.min(...inside.map((bar) => bar.v)) : Number.POSITIVE_INFINITY
  const minOutside = outside.length ? Math.min(...outside.map((bar) => bar.v)) : Number.POSITIVE_INFINITY
  const volDryUpLowInWindow = Number.isFinite(minInside) && minInside <= minOutside

  let closePosInBox = 0
  let closePosOk = false
  if (boxHigh === boxLow) {
    closePosInBox = 1
    closePosOk = true
  } else if (boxHigh > boxLow) {
    closePosInBox = (last.c - boxLow) / (boxHigh - boxLow)
    closePosOk = Number.isFinite(closePosInBox) && closePosInBox >= config.closePosMin
  }

  const closes = recent.map((bar) => bar.c)
  const minClose = Math.min(...closes)
  const maxClose = Math.max(...closes)
  const closeSpreadPct = minClose > 0 ? ((maxClose - minClose) / minClose) * 100 : 0

  const yearBars = bars.slice(-config.highLookback)
  const high52 = Math.max(...yearBars.map((bar) => bar.h))
  const pctFrom52wHigh = high52 > 0 ? (px / high52 - 1) * 100 : 0
  const nearHigh = Number.isFinite(pctFrom52wHigh) && pctFrom52wHigh >= -config.nearHighMaxPct

  const allCloses = bars.map((bar) => bar.c)
  const sma50 = smaClose(allCloses, config.sma50Period)
  const sma200 = smaClose(allCloses, config.sma200Period)
  const aboveSma50 = sma50 != null && px > sma50
  const aboveSma200 = sma200 != null && px > sma200

  let sawNr7 = false
  let sawInside = false
  for (let i = n - window; i < n; i++) {
    if (isNr7(bars, i, config.nr7Sessions)) sawNr7 = true
    if (isInside(bars, i)) sawInside = true
  }
  const nr7OrInside = sawNr7 || sawInside
  let nr7OrInsideKind: Nr7OrInsideKind | undefined
  if (sawNr7 && sawInside) nr7OrInsideKind = 'Both'
  else if (sawNr7) nr7OrInsideKind = 'NR7'
  else if (sawInside) nr7OrInsideKind = 'Inside'

  const failedReasons: string[] = []
  if (!adrOk) failedReasons.push('adr20')
  if (!boxOk) failedReasons.push('box')
  if (!(atr20 > 0) || !Number.isFinite(atrRatio) || atrRatio > config.atrRatioMax) failedReasons.push('atr-ratio')
  if (!shrinking) failedReasons.push('shrinking')
  if (!volumeRatioOk) failedReasons.push('volume-ratio')
  if (!volDryUpLowInWindow) failedReasons.push('volume-dryup')
  if (!closePosOk) failedReasons.push('close-pos')
  if (!nearHigh) failedReasons.push(`far-from-high (${round2(Number.isFinite(pctFrom52wHigh) ? pctFrom52wHigh : 0)}%)`)
  if (!aboveSma50) failedReasons.push('below-sma50')
  if (!aboveSma200) failedReasons.push('below-sma200')

  const result: TightResult = {
    ok: failedReasons.length === 0,
    boxPct: clean(boxPct, round2),
    boxAdrMultiple: clean(boxAdrMultiple, round4),
    atrRatio: clean(atrRatio, round4),
    shrinking,
    volumeRatio: clean(volumeRatio, round4),
    volDryUpLowInWindow,
    closePosInBox: clean(closePosInBox, round4),
    nr7OrInside,
    nearHigh,
    aboveSma50,
    aboveSma200,
    days,
    failedReasons,
    closeSpreadPct: clean(closeSpreadPct, round2),
  }
  if (nr7OrInsideKind) result.nr7OrInsideKind = nr7OrInsideKind
  return result
}

export function compactTightDetail(result: TightResult): TightDetail {
  const detail: TightDetail = {
    boxPct: result.boxPct,
    boxAdrMultiple: result.boxAdrMultiple,
    atrRatio: result.atrRatio,
    shrinking: result.shrinking,
    volumeRatio: result.volumeRatio,
    volDryUpLowInWindow: result.volDryUpLowInWindow,
    closePosInBox: result.closePosInBox,
    nr7OrInside: result.nr7OrInside,
    nearHigh: result.nearHigh,
    aboveSma50: result.aboveSma50,
    aboveSma200: result.aboveSma200,
    days: result.days,
    failedReasons: result.failedReasons,
    closeSpreadPct: result.closeSpreadPct,
  }
  if (result.nr7OrInsideKind) detail.nr7OrInsideKind = result.nr7OrInsideKind
  return detail
}

function finiteNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function fixed(value: number, digits: number): string {
  return value.toFixed(digits)
}

function nr7Suffix(detail: TightDetail): string {
  if (detail.nr7OrInsideKind === 'Both') return ' · NR7 · Inside'
  if (detail.nr7OrInsideKind === 'Inside') return ' · Inside'
  if (detail.nr7OrInsideKind === 'NR7' || detail.nr7OrInside === true) return ' · NR7'
  return ''
}

export function tightBadgeTitle(detail: TightDetail | null | undefined): string {
  if (!detail || typeof detail !== 'object') return 'Tight consolidation (5-day box near highs)'
  const box = finiteNum(detail.boxPct)
  const mult = finiteNum(detail.boxAdrMultiple)
  const atr = finiteNum(detail.atrRatio)
  const vol = finiteNum(detail.volumeRatio)
  const pos = finiteNum(detail.closePosInBox)
  const spread = finiteNum(detail.closeSpreadPct)
  const days = finiteNum(detail.days)
  const parts: string[] = []
  if (box != null) {
    const boxText = `${fixed(box, 1)}%`
    parts.push(mult != null ? `box ${boxText} (${fixed(mult, 1)}x ADR)` : `box ${boxText}`)
  }
  if (atr != null) parts.push(`ATR ${fixed(atr, 2)}x`)
  if (vol != null) parts.push(`vol ${fixed(vol, 2)}x`)
  if (pos != null) parts.push(`close ${Math.round(pos * 100)}% of box`)
  if (spread != null) parts.push(`spread ${fixed(spread, 1)}%`)
  if (!parts.length) return 'Tight consolidation (5-day box near highs)'
  const prefix = days != null ? `Tight ${days}d` : 'Tight'
  return `${prefix}: ${parts.join(', ')}${nr7Suffix(detail)}`
}
