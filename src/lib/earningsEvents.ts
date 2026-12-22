/**
 * Earnings markers for the daily chart.
 * Report dates come only from SEC 8-K item 2.02 filings.
 * EPS and the next report come from Finnhub. Nothing here invents a
 * number or a date: a quarter-end with no filing date is not a marker.
 */
import { etParts } from './etTime.ts'

const ISO_PREFIX = /^(\d{4}-\d{2}-\d{2})/
const OPEN_MINUTES = 9 * 60 + 30
const CLOSE_MINUTES = 16 * 60
/** Fiscal period end must fall in this many days before the report date. */
const QUARTER_MATCH_DAYS = 100
/** An 8-K/A this soon after an 8-K is the same release, not a new quarter. */
const AMENDMENT_WINDOW_DAYS = 21

export type EarningsBeat = 'beat' | 'miss' | 'meet' | 'unknown'
export type EarningsTiming = 'bmo' | 'amc' | 'dmh' | null

export interface EarningsRelease {
  /** SEC filingDate of the 8-K item 2.02. */
  date: string
  /** From acceptanceDateTime in America/New_York. Null during the session. */
  timing: 'bmo' | 'amc' | null
}

export interface PastEarningsEvent {
  date: string
  timing: 'bmo' | 'amc' | null
  period: string | null
  fiscalLabel: string | null
  epsActual: number | null
  epsEstimate: number | null
  surprisePct: number | null
  beat: EarningsBeat
  revenueActual: number | null
  revenueEstimate: number | null
}

export interface UpcomingEarnings {
  date: string
  timing: EarningsTiming
  epsEstimate: number | null
  revenueEstimate: number | null
  beat: 'upcoming'
}

export interface TickerEarningsSources {
  dates: 'sec' | 'none'
  eps: 'finnhub' | 'none'
  upcoming: 'finnhub' | 'yahoo' | 'nasdaq' | 'none'
}

export interface TickerEarnings {
  symbol: string
  past: PastEarningsEvent[]
  upcoming: UpcomingEarnings | null
  sources: TickerEarningsSources
}

export interface UpcomingFallback {
  date: string
  source: 'finnhub' | 'yahoo' | 'nasdaq'
}

export function emptyTickerEarnings(symbol: string): TickerEarnings {
  return {
    symbol,
    past: [],
    upcoming: null,
    sources: { dates: 'none', eps: 'none', upcoming: 'none' },
  }
}

export function asIsoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = ISO_PREFIX.exec(value.trim())
  if (!match) return null
  const iso = match[1]!
  const [year, month, day] = iso.split('-').map(Number)
  if (!year || !month || !day || month > 12 || day > 31) return null
  return iso
}

/** Days since Unix epoch for a YYYY-MM-DD calendar date. Null when it is not a date. */
export function isoDayNumber(iso: string): number | null {
  const date = asIsoDate(iso)
  if (!date) return null
  const [year, month, day] = date.split('-').map(Number)
  return Math.floor(Date.UTC(year!, month! - 1, day!) / 86_400_000)
}

export function addIsoDays(iso: string, days: number): string | null {
  const start = isoDayNumber(iso)
  if (start == null || !Number.isInteger(days)) return null
  return new Date((start + days) * 86_400_000).toISOString().slice(0, 10)
}

/** later − earlier, in calendar days. Null when either value is not a date. */
export function isoDaysBetween(earlier: string, later: string): number | null {
  const a = isoDayNumber(earlier)
  const b = isoDayNumber(later)
  if (a == null || b == null) return null
  return b - a
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Before 09:30 ET → before the open. At or after 16:00 ET → after the close.
 * A print during the regular session stays null (the badge does not guess).
 */
export function earningsTiming(acceptanceDateTime: string | null | undefined): 'bmo' | 'amc' | null {
  if (!acceptanceDateTime) return null
  const ms = Date.parse(acceptanceDateTime)
  if (!Number.isFinite(ms)) return null
  const { minutes } = etParts(ms)
  if (minutes < OPEN_MINUTES) return 'bmo'
  if (minutes >= CLOSE_MINUTES) return 'amc'
  return null
}

function itemTokens(items: string): string[] {
  return items.split(/[^0-9.]+/).filter((part) => part.length > 0)
}

function isResultsItem(items: unknown): boolean {
  if (typeof items !== 'string') return false
  return itemTokens(items).includes('2.02')
}

function isEarningsForm(form: string): { ok: boolean; amended: boolean } {
  const normalized = form.trim().toUpperCase()
  if (normalized === '8-K') return { ok: true, amended: false }
  if (normalized === '8-K/A') return { ok: true, amended: true }
  return { ok: false, amended: false }
}

/**
 * 8-K and 8-K/A rows whose item list contains 2.02 (Results of Operations).
 * Other forms and other 8-K items are ignored. A follow-up 8-K/A within
 * 21 days of a kept release is the same report.
 */
export function parseSecEarningsReleases(submissions: unknown): EarningsRelease[] {
  const recent = (submissions as { filings?: { recent?: Record<string, unknown> } } | null)?.filings?.recent
  if (!recent || typeof recent !== 'object') return []
  const forms = Array.isArray(recent.form) ? recent.form : []
  const filingDates = Array.isArray(recent.filingDate) ? recent.filingDate : []
  const acceptances = Array.isArray(recent.acceptanceDateTime) ? recent.acceptanceDateTime : []
  const items = Array.isArray(recent.items) ? recent.items : []
  const raw: { date: string; timing: 'bmo' | 'amc' | null; amended: boolean }[] = []
  for (let i = 0; i < forms.length; i++) {
    const form = typeof forms[i] === 'string' ? forms[i] : ''
    const kind = isEarningsForm(form)
    if (!kind.ok || !isResultsItem(items[i])) continue
    const date = asIsoDate(filingDates[i])
    if (!date) continue
    const acceptance = typeof acceptances[i] === 'string' ? acceptances[i] : null
    raw.push({ date, timing: earningsTiming(acceptance), amended: kind.amended })
  }
  raw.sort((a, b) => a.date.localeCompare(b.date) || Number(a.amended) - Number(b.amended))
  const kept: EarningsRelease[] = []
  for (const row of raw) {
    const prev = kept[kept.length - 1]
    if (prev && prev.date === row.date) continue
    if (row.amended && prev) {
      const gap = isoDaysBetween(prev.date, row.date)
      if (gap != null && gap >= 0 && gap <= AMENDMENT_WINDOW_DAYS) continue
    }
    kept.push({ date: row.date, timing: row.timing })
  }
  return kept
}

function fiscalLabel(year: unknown, quarter: unknown): string | null {
  if (typeof year !== 'number' || typeof quarter !== 'number') return null
  if (!Number.isInteger(year) || !Number.isInteger(quarter)) return null
  if (quarter < 1 || quarter > 4 || year < 1980 || year > 2100) return null
  return `Q${quarter} ${year}`
}

interface NormalizedQuarter {
  period: string
  actual: number | null
  estimate: number | null
  surprise: number | null
  year: unknown
  quarter: unknown
  revenueActual: number | null
  revenueEstimate: number | null
}

function quarterScore(row: NormalizedQuarter): number {
  return (row.actual != null ? 2 : 0) + (row.estimate != null ? 2 : 0) + (row.surprise != null ? 1 : 0)
}

function normalizeQuarters(rows: readonly object[] | null): NormalizedQuarter[] {
  if (!rows) return []
  const byPeriod = new Map<string, NormalizedQuarter>()
  for (const row of rows) {
    const record = row as Record<string, unknown>
    const period = asIsoDate(record.period)
    if (!period) continue
    const next: NormalizedQuarter = {
      period,
      actual: finiteNumber(record.actual),
      estimate: finiteNumber(record.estimate),
      surprise: finiteNumber(record.surprisePercent),
      year: record.year,
      quarter: record.quarter,
      revenueActual: finiteNumber(record.revenueActual),
      revenueEstimate: finiteNumber(record.revenueEstimate),
    }
    const prev = byPeriod.get(period)
    if (!prev || quarterScore(next) > quarterScore(prev)) byPeriod.set(period, next)
  }
  return [...byPeriod.values()]
}

export function classifyBeat(actual: number | null, estimate: number | null): EarningsBeat {
  if (actual == null || estimate == null) return 'unknown'
  const diff = actual - estimate
  const scale = Math.max(Math.abs(actual), Math.abs(estimate), 1)
  if (Math.abs(diff) <= scale * 1e-9) return 'meet'
  return diff > 0 ? 'beat' : 'miss'
}

function surprisePct(actual: number | null, estimate: number | null, reported: number | null): number | null {
  if (reported != null) return reported
  if (actual == null || estimate == null || estimate === 0) return null
  return ((actual - estimate) / Math.abs(estimate)) * 100
}

function pickQuarter(reportDate: string, quarters: readonly NormalizedQuarter[], used: Set<string>): NormalizedQuarter | null {
  let best: NormalizedQuarter | null = null
  for (const quarter of quarters) {
    if (used.has(quarter.period) || !(quarter.period < reportDate)) continue
    const days = isoDaysBetween(quarter.period, reportDate)
    if (days == null || days <= 0 || days > QUARTER_MATCH_DAYS) continue
    if (!best || quarter.period > best.period) best = quarter
  }
  if (best) used.add(best.period)
  return best
}

function asTiming(value: unknown): EarningsTiming {
  if (typeof value !== 'string') return null
  const hour = value.trim().toLowerCase()
  if (hour === 'bmo' || hour === 'amc' || hour === 'dmh') return hour
  return null
}

function pickUpcoming(
  symbol: string,
  today: string,
  pastDates: ReadonlySet<string>,
  calendar: readonly object[] | null,
  fallback: UpcomingFallback | null | undefined,
): { upcoming: UpcomingEarnings | null; source: TickerEarningsSources['upcoming'] } {
  if (calendar) {
    const candidates: { date: string; row: Record<string, unknown> }[] = []
    for (const row of calendar) {
      const record = row as Record<string, unknown>
      const listed = typeof record.symbol === 'string' ? record.symbol.trim().toUpperCase() : ''
      if (listed && listed !== symbol) continue
      const date = asIsoDate(record.date)
      if (!date || date < today || pastDates.has(date)) continue
      candidates.push({ date, row: record })
    }
    candidates.sort((a, b) => a.date.localeCompare(b.date))
    const first = candidates[0]
    if (!first) return { upcoming: null, source: 'none' }
    return {
      source: 'finnhub',
      upcoming: {
        date: first.date,
        timing: asTiming(first.row.hour),
        epsEstimate: finiteNumber(first.row.epsEstimate),
        revenueEstimate: finiteNumber(first.row.revenueEstimate),
        beat: 'upcoming',
      },
    }
  }
  const fallbackDate = fallback ? asIsoDate(fallback.date) : null
  if (!fallback || !fallbackDate || fallbackDate < today || pastDates.has(fallbackDate)) {
    return { upcoming: null, source: 'none' }
  }
  return {
    source: fallback.source,
    upcoming: {
      date: fallbackDate,
      timing: null,
      epsEstimate: null,
      revenueEstimate: null,
      beat: 'upcoming',
    },
  }
}

/**
 * Join SEC report dates to Finnhub quarters. `releases === null` means SEC
 * was not reached (dates source `none`). An empty array means SEC answered
 * and there was no item 2.02. Quarter rows never become markers on their own.
 */
export function buildTickerEarnings(input: {
  symbol: string
  today: string
  releases: readonly EarningsRelease[] | null
  quarters: readonly object[] | null
  calendar: readonly object[] | null
  upcomingFallback?: UpcomingFallback | null
}): TickerEarnings {
  const symbol = input.symbol.trim().toUpperCase()
  const quarters = normalizeQuarters(input.quarters)
  const releases = (input.releases ?? [])
    .filter((row) => asIsoDate(row.date) === row.date)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
  const used = new Set<string>()
  const past: PastEarningsEvent[] = []
  for (const release of releases) {
    const quarter = pickQuarter(release.date, quarters, used)
    const actual = quarter?.actual ?? null
    const estimate = quarter?.estimate ?? null
    past.push({
      date: release.date,
      timing: release.timing === 'bmo' || release.timing === 'amc' ? release.timing : null,
      period: quarter?.period ?? null,
      fiscalLabel: quarter ? fiscalLabel(quarter.year, quarter.quarter) : null,
      epsActual: actual,
      epsEstimate: estimate,
      surprisePct: surprisePct(actual, estimate, quarter?.surprise ?? null),
      beat: classifyBeat(actual, estimate),
      revenueActual: quarter?.revenueActual ?? null,
      revenueEstimate: quarter?.revenueEstimate ?? null,
    })
  }
  past.sort((a, b) => a.date.localeCompare(b.date))
  const pastDates = new Set(past.map((row) => row.date))
  const upcoming = pickUpcoming(symbol, input.today, pastDates, input.calendar, input.upcomingFallback)
  return {
    symbol,
    past,
    upcoming: upcoming.upcoming,
    sources: {
      dates: input.releases == null ? 'none' : 'sec',
      eps: input.quarters == null ? 'none' : 'finnhub',
      upcoming: upcoming.source,
    },
  }
}
