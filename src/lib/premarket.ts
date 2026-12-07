/**
 * Pre-market gap and volume.
 *
 * Price comes from the Yahoo 5-minute chart with includePrePost=true.
 * Those bars start at 04:00 ET and carry a close, but every pre-market bar's
 * volume is 0, so Yahoo is not a volume source.
 *
 * Cumulative pre-market share volume comes from Nasdaq's public
 * extended-trading endpoint. That payload has no date.
 *
 * PM RVOL (pre-market volume versus the same minute over the last ~10
 * sessions) is not implemented. No free source publishes per-time-of-day
 * pre-market volume history, and the Yahoo bars cannot supply it. The scan
 * stores the raw Nasdaq share volume only (not a percent of 20-day average
 * daily volume).
 *
 * Pure helpers only. HTTP lives in server/premarket.ts.
 */
import type { TradingIdea } from '../types'
import { etParts, isRegularSession } from './rvolTod'

export const PREMARKET_CONFIG = {
  /**
   * Cache TTL while the scan is inside 04:00–09:30 ET on a trading day, for a
   * quote that already has a clock-session print. 90s refreshes those names
   * without putting them back in front of names that have not printed yet.
   */
  liveTtlMs: 90_000,
  /** Cache TTL once that session's pre-market numbers are final. */
  finalTtlMs: 6 * 60 * 60 * 1000,
  /** Worker count for the enrichWithPremarket helper. The background warm uses PREMARKET_WARM. */
  concurrency: 5,
  /** Pause between Yahoo/Nasdaq calls so a scan does not burst the hosts. */
  gapMs: 100,
  retries: 2,
  backoffMs: [500, 1500] as const,
  /**
   * Batch cap for enrichWithPremarket only. The scan does not call that helper,
   * and the background warm has no batch timeout.
   */
  phaseTimeoutMs: 20_000,
  source: 'yahoo-chart+nasdaq' as const,
}

/** Client soft-reload while the background warm is filling or pre-market is live. */
export const PREMARKET_POLL_MS = {
  warming: 25_000,
  live: 45_000,
} as const

const PM_OPEN_MINUTES = 4 * 60
const REGULAR_OPEN_MINUTES = 9 * 60 + 30
const REGULAR_CLOSE_MINUTES = 16 * 60

/**
 * NYSE full-day closures, 2025–2027. Weekends are handled separately.
 * Early closes are not listed: those sessions still have a pre-market.
 * A holiday that is missing here is treated as a trading day.
 */
export const NYSE_FULL_CLOSURES: ReadonlySet<string> = new Set([
  '2025-01-01',
  '2025-01-09',
  '2025-01-20',
  '2025-02-17',
  '2025-04-18',
  '2025-05-26',
  '2025-06-19',
  '2025-07-04',
  '2025-09-01',
  '2025-11-27',
  '2025-12-25',
  '2026-01-01',
  '2026-01-19',
  '2026-02-16',
  '2026-04-03',
  '2026-05-25',
  '2026-06-19',
  '2026-07-03',
  '2026-09-07',
  '2026-11-26',
  '2026-12-25',
  '2027-01-01',
  '2027-01-18',
  '2027-02-15',
  '2027-03-26',
  '2027-05-31',
  '2027-06-18',
  '2027-07-05',
  '2027-09-06',
  '2027-11-25',
  '2027-12-24',
])

export interface YahooPmBar {
  /** Unix milliseconds. */
  t: number
  open: number | null
  close: number | null
}

export interface PremarketIdeaFields {
  pmGapPct: number | null
  pmPrice: number | null
  pmVolume: number | null
  /** ET date YYYY-MM-DD of the pre-market session these numbers belong to. */
  pmSessionDate: string | null
  /** Epoch ms of the last pre-market bar used for pmPrice. */
  pmAsOf: number | null
  /** True only when the scan ran inside this same session's 04:00–09:30 ET window. */
  pmLive: boolean | null
  openGapPct: number | null
  /** ET date of the regular session whose open produced openGapPct. */
  openGapDate: string | null
}

export interface PremarketQuote extends PremarketIdeaFields {
  /**
   * Kept so older rows still parse. assemblePremarket no longer sets this.
   * Nasdaq volume is attached only when Yahoo has a print for the clock
   * session. A Nasdaq-only volume is left blank instead of dated from the clock.
   */
  volumeDateAssumed: boolean
}

export interface DailyShareBar {
  /** Unix seconds (or milliseconds when the value is already > 1e12). */
  t: number
  c: number
  v: number
}

export function emptyPremarketFields(): PremarketIdeaFields {
  return {
    pmGapPct: null,
    pmPrice: null,
    pmVolume: null,
    pmSessionDate: null,
    pmAsOf: null,
    pmLive: null,
    openGapPct: null,
    openGapDate: null,
  }
}

export function emptyPremarketQuote(): PremarketQuote {
  return { ...emptyPremarketFields(), volumeDateAssumed: false }
}

export function applyPremarket<T extends PremarketIdeaFields>(
  idea: T,
  quote: PremarketQuote | null,
): T {
  const fields: PremarketIdeaFields = quote
    ? {
        pmGapPct: quote.pmGapPct,
        pmPrice: quote.pmPrice,
        pmVolume: quote.pmVolume,
        pmSessionDate: quote.pmSessionDate,
        pmAsOf: quote.pmAsOf,
        pmLive: quote.pmLive,
        openGapPct: quote.openGapPct,
        openGapDate: quote.openGapDate,
      }
    : emptyPremarketFields()
  return { ...idea, ...fields }
}

/** TradingIdea overlay. Does not recompute kyleScore or RVOL. */
export function applyPremarketToIdea(idea: TradingIdea, quote: PremarketQuote | null): TradingIdea {
  return applyPremarket(idea, quote)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function isoShift(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const utc = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1))
  utc.setUTCDate(utc.getUTCDate() + days)
  const yy = utc.getUTCFullYear()
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(utc.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

/** Short weekday (Mon, Fri) for a YYYY-MM-DD calendar date. */
export function weekdayAbbrev(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  if (!y || !m || !d) return ''
  // 17:00 UTC is still that calendar date in both EST (UTC−5) and EDT (UTC−4).
  return etParts(Date.UTC(y, m - 1, d, 17, 0, 0)).weekday
}

export function isNyseHoliday(isoDate: string): boolean {
  return NYSE_FULL_CLOSURES.has(isoDate)
}

export function isTradingDay(isoDate: string): boolean {
  const weekday = weekdayAbbrev(isoDate)
  if (weekday === 'Sat' || weekday === 'Sun' || weekday === '') return false
  return !NYSE_FULL_CLOSURES.has(isoDate)
}

function previousTradingDay(isoDate: string): string {
  let cursor = isoShift(isoDate, -1)
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(cursor)) return cursor
    cursor = isoShift(cursor, -1)
  }
  return cursor
}

/**
 * Weekday trading day and 04:00 <= ET < 09:30.
 * A full-day holiday is not live even when it falls on a weekday.
 */
export function isPremarketWindow(epochMs: number): boolean {
  const parts = etParts(epochMs)
  if (!isTradingDay(parts.date)) return false
  return parts.minutes >= PM_OPEN_MINUTES && parts.minutes < REGULAR_OPEN_MINUTES
}

/**
 * Latest trading day whose pre-market has already started.
 * Before 04:00 ET, on a weekend, or on a holiday, that is the previous trading day.
 */
export function clockPmSessionDate(epochMs: number): string {
  const parts = etParts(epochMs)
  if (isTradingDay(parts.date) && parts.minutes >= PM_OPEN_MINUTES) return parts.date
  return previousTradingDay(parts.date)
}

/** True on a trading day at or after 04:00 ET, when the clock session is today's date. */
export function clockSessionIsToday(nowMs: number): boolean {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs <= 0) return false
  return clockPmSessionDate(nowMs) === etParts(nowMs).date
}

/**
 * True when the quote's pre-market session is the session the clock is on.
 * Before 04:00, on a weekend, or on a holiday, that session is the previous
 * trading day, so Friday's print still matches.
 */
export function quoteMatchesClockSession(
  quote: { pmSessionDate?: string | null },
  nowMs: number,
): boolean {
  if (!quote.pmSessionDate || typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs <= 0) return false
  return quote.pmSessionDate === clockPmSessionDate(nowMs)
}

/**
 * During today's session a prior-session print must not be shown or counted.
 * Outside that window the clock session is the previous trading day, so the
 * last completed print is the one to show.
 */
export function hidesPriorSessionPrint(
  quote: { pmSessionDate?: string | null },
  nowMs: number,
): boolean {
  return clockSessionIsToday(nowMs) && !quoteMatchesClockSession(quote, nowMs)
}

/** True once 09:30 ET on `sessionDate` is in the past relative to `nowMs`. */
export function regularOpenHasPassed(sessionDate: string, nowMs: number): boolean {
  const now = etParts(nowMs)
  if (now.date > sessionDate) return true
  if (now.date < sessionDate) return false
  return now.minutes >= REGULAR_OPEN_MINUTES
}

function barEpochMs(t: number): number {
  return t > 1e12 ? t : t * 1000
}

/**
 * Close of the last daily bar whose ET date is strictly before `pmSessionDate`.
 * Do not use Yahoo chartPreviousClose: on a long chart that is the close
 * before the range, not the prior session.
 */
export function priorRegularClose(
  bars: readonly { t: number; c: number }[],
  pmSessionDate: string,
): number | null {
  let best: { date: string; t: number; c: number } | null = null
  for (const bar of bars) {
    if (!Number.isFinite(bar.t) || !Number.isFinite(bar.c) || !(bar.c > 0)) continue
    const ms = barEpochMs(bar.t)
    const date = etParts(ms).date
    if (date >= pmSessionDate) continue
    if (!best || date > best.date || (date === best.date && ms >= best.t)) {
      best = { date, t: ms, c: bar.c }
    }
  }
  return best?.c ?? null
}

/** Latest pre-market close. Window is 04:00 <= ET < 09:30. Volume on these bars is ignored. */
export function latestPmPrint(
  bars: readonly YahooPmBar[],
): { date: string; price: number; asOf: number } | null {
  let best: { date: string; price: number; asOf: number } | null = null
  for (const bar of bars) {
    if (bar.close == null || !Number.isFinite(bar.close)) continue
    const et = etParts(bar.t)
    if (et.minutes < PM_OPEN_MINUTES || et.minutes >= REGULAR_OPEN_MINUTES) continue
    if (!best || et.date > best.date || (et.date === best.date && bar.t >= best.asOf)) {
      best = { date: et.date, price: bar.close, asOf: bar.t }
    }
  }
  return best
}

/** Open of the earliest regular-session bar (09:30 <= ET < 16:00) on `sessionDate`. */
export function regularSessionOpen(bars: readonly YahooPmBar[], sessionDate: string): number | null {
  let best: { t: number; open: number } | null = null
  for (const bar of bars) {
    if (bar.open == null || !Number.isFinite(bar.open) || !(bar.open > 0)) continue
    const et = etParts(bar.t)
    if (et.date !== sessionDate) continue
    if (et.minutes < REGULAR_OPEN_MINUTES || et.minutes >= REGULAR_CLOSE_MINUTES) continue
    if (!best || bar.t < best.t) best = { t: bar.t, open: bar.open }
  }
  return best?.open ?? null
}

/**
 * Build one symbol's pre-market quote from bars already in hand.
 * `nasdaqVolume` is attached only when the Yahoo PM session date equals the
 * clock session date. Nasdaq's payload has no date, so a volume with no
 * clock-session Yahoo print is dropped. `volumeDateAssumed` stays false.
 * A prior-session print is kept on the quote (so the session date is honest)
 * and blanked for display while the clock session is today.
 */
export function assemblePremarket(input: {
  nowMs: number
  chartBars: readonly YahooPmBar[] | null
  nasdaqVolume: number | null
  dailyBars: readonly DailyShareBar[]
}): PremarketQuote {
  const now = etParts(input.nowMs)
  const clockDate = clockPmSessionDate(input.nowMs)
  const pmPrint = input.chartBars ? latestPmPrint(input.chartBars) : null
  if (!pmPrint) return emptyPremarketQuote()

  const pmSessionDate = pmPrint.date
  const pmPrice = round2(pmPrint.price)
  const pmAsOf = pmPrint.asOf
  const pmVolume =
    pmSessionDate === clockDate && input.nasdaqVolume != null ? input.nasdaqVolume : null
  const volumeDateAssumed = false

  const prior = priorRegularClose(input.dailyBars, pmSessionDate)
  const pmGapPct =
    pmPrice != null && prior != null && prior > 0 ? round2((pmPrice / prior - 1) * 100) : null
  let openGapPct: number | null = null
  let openGapDate: string | null = null
  if (input.chartBars && regularOpenHasPassed(pmSessionDate, input.nowMs)) {
    const openPx = regularSessionOpen(input.chartBars, pmSessionDate)
    if (openPx != null && prior != null && prior > 0) {
      openGapPct = round2((openPx / prior - 1) * 100)
      openGapDate = pmSessionDate
    }
  }

  const pmLive = isPremarketWindow(input.nowMs) && pmSessionDate === now.date
  return {
    pmPrice,
    pmGapPct,
    pmVolume,
    pmSessionDate,
    pmAsOf,
    pmLive,
    openGapPct,
    openGapDate,
    volumeDateAssumed,
  }
}

/** Yahoo v8 chart → OHLC bars. Pre-market volume is not read (it is 0). */
export function parseYahooPremarketChart(raw: unknown): YahooPmBar[] {
  if (!raw || typeof raw !== 'object') throw new Error('Yahoo chart: empty payload')
  const chart = (raw as { chart?: { result?: unknown; error?: { description?: string } | null } }).chart
  if (!chart) throw new Error('Yahoo chart: missing chart')
  if (chart.error) throw new Error(`Yahoo chart: ${chart.error.description || 'error'}`)
  const result = Array.isArray(chart.result) ? chart.result[0] : null
  if (!result || typeof result !== 'object') throw new Error('Yahoo chart: no result')
  const timestamps = (result as { timestamp?: unknown }).timestamp
  const quote = (
    result as { indicators?: { quote?: Array<{ open?: unknown; close?: unknown }> } }
  ).indicators?.quote?.[0]
  if (!Array.isArray(timestamps) || !quote || !Array.isArray(quote.close)) {
    throw new Error('Yahoo chart: missing bars')
  }
  const opens = Array.isArray(quote.open) ? quote.open : []
  const closes = quote.close
  const bars: YahooPmBar[] = []
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i]
    if (typeof t !== 'number' || !Number.isFinite(t)) continue
    const ms = t > 1e12 ? t : t * 1000
    bars.push({ t: ms, open: finiteOrNull(opens[i]), close: finiteOrNull(closes[i]) })
  }
  return bars
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export interface NasdaqPremarketParse {
  volume: number | null
  high: number | null
  low: number | null
  /** Unusable payload. An empty session (no rows, rCode 200) is not a failure. */
  failed: boolean
}

/**
 * "952,737" → 952737. "N/A", blank, and null → null.
 * The string "0" is the only zero. A non-integer or non-numeric string is null.
 */
export function parseShareVolume(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return null
    return value
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || /^n\/a$/i.test(trimmed)) return null
  const digits = trimmed.replace(/,/g, '')
  if (!/^\d+$/.test(digits)) return null
  const n = Number(digits)
  return Number.isFinite(n) ? n : null
}

function parseTaggedPrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string') return null
  const match = /\$?\s*(\d+(?:\.\d+)?)/.exec(value.trim())
  if (!match) return null
  const n = Number(match[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

/** rCode other than 200, or a non-object, is a failed lookup. */
export function parseNasdaqExtended(raw: unknown): NasdaqPremarketParse {
  if (!raw || typeof raw !== 'object') {
    return { volume: null, high: null, low: null, failed: true }
  }
  const rCode = (raw as { status?: { rCode?: unknown } }).status?.rCode
  if (rCode !== 200 && rCode !== '200') {
    return { volume: null, high: null, low: null, failed: true }
  }
  const rows = (raw as { data?: { infoTable?: { rows?: unknown } } }).data?.infoTable?.rows
  if (!Array.isArray(rows) || rows.length === 0) {
    return { volume: null, high: null, low: null, failed: false }
  }
  const row = rows[0]
  if (!row || typeof row !== 'object') {
    return { volume: null, high: null, low: null, failed: true }
  }
  const rec = row as { volume?: unknown; highPrice?: unknown; lowPrice?: unknown }
  return {
    volume: parseShareVolume(rec.volume),
    high: parseTaggedPrice(rec.highPrice),
    low: parseTaggedPrice(rec.lowPrice),
    failed: false,
  }
}

/** BRK.B and BF-B do not map on the Nasdaq quote path. Gap still comes from Yahoo. */
export function nasdaqSymbolSupported(symbol: string): boolean {
  return symbol.length > 0 && !/[.-]/.test(symbol)
}

export interface GapCellModel {
  value: number | null
  /** "PM", "open", or "PM Fri". Null when the cell is blank. */
  chip: string | null
  muted: boolean
}

function finiteNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Server time for the Gap / PM vol chips. The table passes this in instead of
 * calling Date.now during render. `meta.asOf` is the time the dashboard built
 * the pre-market meta. `scanAsOf` is the fallback when that field is absent.
 */
export function premarketClockMs(
  meta: { asOf?: string | null } | null | undefined,
  scanAsOf?: string | null,
): number {
  if (meta?.asOf) {
    const ms = Date.parse(meta.asOf)
    if (Number.isFinite(ms)) return ms
  }
  if (scanAsOf) {
    const ms = Date.parse(scanAsOf)
    if (Number.isFinite(ms)) return ms
  }
  return 0
}

/**
 * Soft-reload delay for the dashboard. Null stops the poll.
 * Warming (pending, or the server says the job is still running) uses the
 * short delay. A live pre-market session with a full cache uses the slower one.
 * Failures that are already recorded (pending 0, not warming) do not keep polling.
 */
export function premarketPollDelayMs(
  meta: {
    attempted?: number
    gapOk?: number
    volumeOk?: number
    pending?: number
    failed?: number
    warming?: boolean
    live?: boolean
  } | null | undefined,
): number | null {
  if (!meta) return null
  const attempted = meta.attempted ?? 0
  const pending = meta.pending
  const gapOk = meta.gapOk ?? 0
  const volumeOk = meta.volumeOk ?? 0
  // Old payloads omit pending. Treat thin coverage as still warming.
  const inferredPending =
    pending == null && attempted > 0 && gapOk + volumeOk < attempted
  const warming = meta.warming === true || (pending ?? 0) > 0 || inferredPending === true
  if (warming) return PREMARKET_POLL_MS.warming
  if (meta.live) return PREMARKET_POLL_MS.live
  return null
}

export interface VisiblePremarket {
  pmPrice: number | null
  pmGapPct: number | null
  pmVolume: number | null
  pmSessionDate: string | null
  pmAsOf: number | null
  pmLive: boolean | null
  openGapPct: number | null
  openGapDate: string | null
  /** "Live", "Last session", or null when the pre-market row is blank. */
  sessionLabel: 'Live' | 'Last session' | null
}

/**
 * Fields safe to show for this clock. On a trading day at or after 04:00 ET,
 * a prior-session gap, price, or volume is blank. Before 04:00, on a weekend,
 * or on a holiday, the last completed session stays visible.
 */
export function visiblePremarket(idea: PremarketIdeaFields, nowMs: number): VisiblePremarket {
  if (hidesPriorSessionPrint(idea, nowMs)) {
    const today = etParts(nowMs).date
    const openToday = idea.openGapDate === today ? finiteNumber(idea.openGapPct) : null
    return {
      pmPrice: null,
      pmGapPct: null,
      pmVolume: null,
      pmSessionDate: null,
      pmAsOf: null,
      pmLive: null,
      openGapPct: openToday,
      openGapDate: openToday != null ? today : null,
      sessionLabel: null,
    }
  }
  return {
    pmPrice: finiteNumber(idea.pmPrice),
    pmGapPct: finiteNumber(idea.pmGapPct),
    pmVolume: finiteNumber(idea.pmVolume),
    pmSessionDate: idea.pmSessionDate,
    pmAsOf: typeof idea.pmAsOf === 'number' && Number.isFinite(idea.pmAsOf) ? idea.pmAsOf : null,
    pmLive: idea.pmLive,
    openGapPct: finiteNumber(idea.openGapPct),
    openGapDate: idea.openGapDate,
    sessionLabel: idea.pmLive === true ? 'Live' : idea.pmLive === false ? 'Last session' : null,
  }
}

/** Copy the clock-visible pre-market fields onto an idea. Raw cache quotes stay unchanged. */
export function applyVisiblePremarket<T extends PremarketIdeaFields>(
  idea: T,
  quote: PremarketQuote | null,
  nowMs: number,
): T {
  const visible = quote ? visiblePremarket(quote, nowMs) : null
  const fields: PremarketIdeaFields = visible
    ? {
        pmGapPct: visible.pmGapPct,
        pmPrice: visible.pmPrice,
        pmVolume: visible.pmVolume,
        pmSessionDate: visible.pmSessionDate,
        pmAsOf: visible.pmAsOf,
        pmLive: visible.pmLive,
        openGapPct: visible.openGapPct,
        openGapDate: visible.openGapDate,
      }
    : emptyPremarketFields()
  return { ...idea, ...fields }
}

/**
 * Lower median of finite samples. Empty input is null.
 * The warm log uses this for per-host call times.
 */
export function durationP50(samples: readonly number[]): number | null {
  const finite: number[] = []
  for (const sample of samples) {
    if (typeof sample === 'number' && Number.isFinite(sample)) finite.push(sample)
  }
  if (!finite.length) return null
  finite.sort((a, b) => a - b)
  return finite[Math.floor((finite.length - 1) / 2)] ?? null
}

/**
 * Which gap the Gap column shows.
 * `nowMs` is the server clock from premarketMeta.asOf (or the scan asOf), not Date.now().
 * Live "PM" only while that clock is still inside the session's pre-market window.
 * A prior-session print is blank once today's session has started.
 */
export function gapCell(idea: PremarketIdeaFields, nowMs: number): GapCellModel {
  const visible = visiblePremarket(idea, nowMs)
  const pm = visible.pmGapPct
  const open = visible.openGapPct
  const today = etParts(nowMs).date
  const live =
    visible.pmLive === true &&
    isPremarketWindow(nowMs) &&
    visible.pmSessionDate != null &&
    visible.pmSessionDate === today

  if (live && pm != null) return { value: pm, chip: 'PM', muted: false }
  if (isRegularSession(nowMs) && open != null && visible.openGapDate === today) {
    return { value: open, chip: 'open', muted: false }
  }
  if (pm != null) {
    const weekday = visible.pmSessionDate ? weekdayAbbrev(visible.pmSessionDate) : ''
    return { value: pm, chip: weekday ? `PM ${weekday}` : 'PM', muted: true }
  }
  return { value: null, chip: null, muted: false }
}

export interface PmVolCellModel {
  volume: number | null
  /** Weekday abbreviation when the print is not live. */
  weekday: string | null
  muted: boolean
}

export function pmVolCell(idea: PremarketIdeaFields, nowMs: number): PmVolCellModel {
  const visible = visiblePremarket(idea, nowMs)
  const volume = visible.pmVolume
  if (volume == null) return { volume: null, weekday: null, muted: false }
  const today = etParts(nowMs).date
  const live =
    visible.pmLive === true &&
    isPremarketWindow(nowMs) &&
    visible.pmSessionDate != null &&
    visible.pmSessionDate === today
  return {
    volume,
    weekday: live || !visible.pmSessionDate ? null : weekdayAbbrev(visible.pmSessionDate) || null,
    muted: !live,
  }
}

/** 952737 → "953K", 1_400_000 → "1.4M". Rounded, not truncated. */
export function formatShareCount(volume: number): string {
  const abs = Math.abs(volume)
  const sign = volume < 0 ? '-' : ''
  if (abs >= 1_000_000_000) {
    const digits = abs >= 10_000_000_000 ? 0 : 1
    return `${sign}${trimZero((abs / 1_000_000_000).toFixed(digits))}B`
  }
  if (abs >= 1_000_000) {
    const digits = abs >= 10_000_000 ? 0 : 1
    return `${sign}${trimZero((abs / 1_000_000).toFixed(digits))}M`
  }
  if (abs >= 1_000) {
    const digits = abs >= 100_000 ? 0 : 1
    return `${sign}${trimZero((abs / 1_000).toFixed(digits))}K`
  }
  return `${sign}${Math.round(abs)}`
}

function trimZero(text: string): string {
  return text.replace(/\.0$/, '')
}

export function formatEtClock(epochMs: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs))
  let weekday = ''
  let hour = ''
  let minute = ''
  for (const part of parts) {
    if (part.type === 'weekday') weekday = part.value
    else if (part.type === 'hour') hour = part.value === '24' ? '00' : part.value
    else if (part.type === 'minute') minute = part.value
  }
  return `${weekday} ${hour}:${minute} ET`
}

export type SortDir = 'asc' | 'desc'

/** Nulls and non-finite values sort after every finite number, in both directions. */
export function compareNullsLast(a: number | null, b: number | null, dir: SortDir): number {
  const aNull = a == null || !Number.isFinite(a)
  const bNull = b == null || !Number.isFinite(b)
  if (aNull && bNull) return 0
  if (aNull) return 1
  if (bNull) return -1
  return dir === 'asc' ? a - b : b - a
}

export type PremarketSortKey = 'gap' | 'pmVol'

export function sortByPremarket<T extends PremarketIdeaFields>(
  ideas: readonly T[],
  key: PremarketSortKey,
  dir: SortDir,
  nowMs: number,
): T[] {
  const indexed = ideas.map((idea, index) => ({ idea, index }))
  indexed.sort((a, b) => {
    const av = key === 'gap' ? gapCell(a.idea, nowMs).value : pmVolCell(a.idea, nowMs).volume
    const bv = key === 'gap' ? gapCell(b.idea, nowMs).value : pmVolCell(b.idea, nowMs).volume
    const cmp = compareNullsLast(av, bv, dir)
    if (cmp !== 0) return cmp
    return a.index - b.index
  })
  return indexed.map((row) => row.idea)
}

export const RVOL_DAILY_TOOLTIP =
  "Last session's RVOL (10-day daily average). Live time-of-day RVOL only runs 09:30-16:00 ET for names above both SMAs."

export type RvolDailyReason = 'outside_hours' | 'below_sma' | 'lookup_failed' | 'not_requested'

/**
 * Why a daily-fallback RVOL cell is not the live time-of-day print.
 * Null when rvolSource is tod. The session check uses the scan's asOf, not the browser clock.
 */
export function rvolDailyReason(
  idea: { rvolSource?: 'tod' | 'daily'; aboveSma200?: boolean; aboveSma50?: boolean },
  meta: { asOf?: string | null } | null | undefined,
): RvolDailyReason | null {
  if (idea.rvolSource === 'tod') return null
  if (idea.aboveSma200 !== true || idea.aboveSma50 !== true) return 'below_sma'
  if (!meta?.asOf) return 'not_requested'
  const ms = Date.parse(meta.asOf)
  if (!Number.isFinite(ms) || !isRegularSession(ms)) return 'outside_hours'
  return 'lookup_failed'
}

export function rvolDailyReasonText(reason: RvolDailyReason): string {
  switch (reason) {
    case 'outside_hours':
      return 'This scan ran outside 09:30–16:00 ET.'
    case 'below_sma':
      return 'This name is not above both the 200-day and 50-day SMAs.'
    case 'lookup_failed':
      return 'The intraday lookup did not return a time-of-day value.'
    case 'not_requested':
      return 'This view stays on the daily fallback.'
  }
}

/** Header marker. `live` when the scan's asOf is inside the cash session. */
export function rvolHeaderMode(meta: { asOf?: string | null } | null | undefined): 'live' | 'prev' {
  if (!meta?.asOf) return 'prev'
  const ms = Date.parse(meta.asOf)
  if (!Number.isFinite(ms)) return 'prev'
  return isRegularSession(ms) ? 'live' : 'prev'
}
