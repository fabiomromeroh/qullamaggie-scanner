/**
 * Theme performance from member daily bars.
 *
 * Each member return is `memberPeriodReturnPct` (the same 1D / 1W / 1M / 3M / 6M
 * maths the group leaders use). A theme's figure for a period is the median of
 * those returns. The median is withheld when fewer than max(3, 30% of members)
 * have a real return for that period — never estimated.
 *
 * Ranking uses `rankGroups`, so a missing period sorts last and ties break the
 * same way as the Leading groups panel.
 */
import type { GroupPeriod, IndustryGroup } from '../types/index.ts'
import { countGroupLeaders, rankGroups } from './groupPeriod.ts'
import {
  memberPeriodReturnPct,
  PERIOD_SESSIONS,
  rankLeaderPool,
  round2,
  type PerfBar,
} from './memberPerf.ts'

/** Same count as the leading-groups universe. */
export const LEADING_THEMES_COUNT = 12

export const THEME_PERF_SOURCE = 'yahoo-member-median' as const

export interface ThemesResponse {
  themes: ThemePerfRow[]
  period: GroupPeriod
  asOf: string | null
  source: typeof THEME_PERF_SOURCE
  computing: boolean
  error?: string
}

export interface ThemePerf {
  d1: number | null
  w1: number | null
  m1: number | null
  m3: number | null
  m6: number | null
}

export const THEME_PERF_KEY: Record<GroupPeriod, keyof ThemePerf> = {
  '1d': 'd1',
  '1w': 'w1',
  '1m': 'm1',
  '3m': 'm3',
  '6m': 'm6',
}

const THEME_PERIODS: readonly GroupPeriod[] = ['1d', '1w', '1m', '3m', '6m']

/** Closes `PERIOD_SESSIONS` before the price session. 1D uses `prevClose`, not this map. */
export type PeriodClose = Partial<Record<'1w' | '1m' | '3m' | '6m', number>>

export interface ThemeMemberInput {
  slug: string
  name: string
  tickers: readonly string[]
}

export interface ThemePerfRow {
  slug: string
  name: string
  /** Tickers in the membership snapshot. */
  members: number
  /** Members with at least one finite period return. */
  covered: number
  perf: ThemePerf
  /**
   * In-scan leaders for the selected period: top-20 members with a return,
   * performance above 0, and present in the scan. Null when the scan cache
   * is not ready or a member quote is still loading.
   */
  leaders: number | null
  /** Denominator for the leaders cell (pool members that have the period). */
  leadersParsed: number
  /**
   * False while any member quote is still loading. An unsettled theme can
   * still move into the top 12, so the scan universe waits.
   */
  settled: boolean
  /** 1-based rank on `period` via `rankGroups`. Missing medians sort last. */
  rank: number
}

/** max(3, 30% of snapshot members). A period median needs at least this many returns. */
export function themeCoverageFloor(memberCount: number): number {
  const members = Number.isFinite(memberCount) && memberCount > 0 ? memberCount : 0
  return Math.max(3, members * 0.3)
}

/** Statistical median. Even counts average the two middle values, then round to cents. */
export function median(values: readonly number[]): number | null {
  const nums = values.filter((n) => typeof n === 'number' && Number.isFinite(n))
  if (!nums.length) return null
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const raw = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  return round2(raw)
}

/**
 * Median of the finite returns, or null when fewer than {@link themeCoverageFloor}
 * members have that period. `memberCount` is the snapshot size, not the sample.
 */
export function periodMedian(
  values: readonly (number | null | undefined)[],
  memberCount: number,
): number | null {
  const finite = values.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
  if (finite.length < themeCoverageFloor(memberCount)) return null
  return median(finite)
}

export function emptyThemePerf(): ThemePerf {
  return { d1: null, w1: null, m1: null, m3: null, m6: null }
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function uniqueTickers(tickers: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of tickers) {
    const symbol = raw.trim().toUpperCase()
    if (!symbol || seen.has(symbol)) continue
    seen.add(symbol)
    out.push(symbol)
  }
  return out
}

/**
 * Rebuild the member returns from a price, a previous close, and the base
 * closes stored on a breadth quote. Each period calls `memberPeriodReturnPct`.
 */
export function returnsFromQuoteCloses(
  price: number,
  prevClose: number | null,
  periodClose: PeriodClose | undefined,
): Record<GroupPeriod, number | null> {
  const out: Record<GroupPeriod, number | null> = {
    '1d': memberPeriodReturnPct({ bars: [], price, prevClose }, '1d'),
    '1w': null,
    '1m': null,
    '3m': null,
    '6m': null,
  }
  if (!periodClose) return out
  for (const period of ['1w', '1m', '3m', '6m'] as const) {
    const base = periodClose[period]
    if (base == null || !(base > 0) || !Number.isFinite(base)) continue
    const sessions = PERIOD_SESSIONS[period]
    const bars: PerfBar[] = []
    for (let i = 0; i <= sessions; i++) {
      bars.push({ t: i + 1, c: i === 0 ? base : price })
    }
    out[period] = memberPeriodReturnPct({ bars, price, prevClose }, period)
  }
  return out
}

export interface BreadthReturnQuote {
  price: number
  prevClose: number
  /** Absent on breadth snapshots built before period closes were stored. */
  periodClose?: PeriodClose
}

/**
 * Returns from a breadth quote that stored period closes.
 * Null when the quote predates that field, so the caller fetches Yahoo instead.
 * A present `periodClose` is authoritative even when a longer window is missing.
 */
export function returnsFromBreadthQuote(
  quote: BreadthReturnQuote,
): Record<GroupPeriod, number | null> | null {
  if (!quote.periodClose) return null
  if (!(quote.price > 0) || !Number.isFinite(quote.price)) return null
  const prev = quote.prevClose > 0 && Number.isFinite(quote.prevClose) ? quote.prevClose : null
  return returnsFromQuoteCloses(quote.price, prev, quote.periodClose)
}

function hasAnyReturn(perf: Partial<Record<GroupPeriod, number | null>> | null | undefined): boolean {
  if (!perf) return false
  return THEME_PERIODS.some((period) => finiteOrNull(perf[period]) != null)
}

export function themeAsGroup(row: {
  slug: string
  name: string
  perf: ThemePerf
  rank?: number
}): IndustryGroup {
  const num = (value: number | null): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  return {
    id: row.slug,
    slug: row.slug,
    name: row.name,
    rsRank: row.rank ?? 0,
    description: row.name,
    dayPct: num(row.perf.d1),
    weekPct: num(row.perf.w1),
    perf1m: num(row.perf.m1),
    perf3m: num(row.perf.m3),
    perf6m: num(row.perf.m6),
  }
}

/** Copy rows, ordered like `rankGroups` on `period`, with `rank` rewritten 1..n. */
export function rankThemeRows<T extends { slug: string; name: string; perf: ThemePerf }>(
  rows: readonly T[],
  period: GroupPeriod,
): (T & { rank: number })[] {
  const ranked = rankGroups(rows.map((row) => themeAsGroup(row)), period)
  const order = new Map(ranked.map((group) => [group.id, group.rsRank]))
  return rows
    .map((row) => ({ ...row, rank: order.get(row.slug) ?? rows.length }))
    .sort((a, b) => a.rank - b.rank || a.slug.localeCompare(b.slug))
}

export function themePeriodValue(perf: ThemePerf, period: GroupPeriod): number | null {
  return finiteOrNull(perf[THEME_PERF_KEY[period]])
}

/**
 * One row per theme. Medians use whatever returns are already known.
 * Leaders stay null while any member is still pending, and when `scanTickers`
 * is null (scan cache not ready).
 */
export function buildThemePerfRows(
  themes: readonly ThemeMemberInput[],
  returns: ReadonlyMap<string, Partial<Record<GroupPeriod, number | null>> | null>,
  opts: {
    period: GroupPeriod
    scanTickers: ReadonlySet<string> | null
    pending?: ReadonlySet<string>
  },
): ThemePerfRow[] {
  const pending = opts.pending ?? new Set<string>()
  const drafts: Omit<ThemePerfRow, 'rank'>[] = themes.map((theme) => {
    const tickers = uniqueTickers(theme.tickers)
    const members = tickers.length
    const perf = emptyThemePerf()
    let covered = 0
    for (const period of THEME_PERIODS) {
      const values: number[] = []
      for (const ticker of tickers) {
        const value = finiteOrNull(returns.get(ticker)?.[period])
        if (value != null) values.push(value)
      }
      perf[THEME_PERF_KEY[period]] = periodMedian(values, members)
    }
    for (const ticker of tickers) {
      if (hasAnyReturn(returns.get(ticker))) covered += 1
    }
    const waiting = tickers.some((ticker) => pending.has(ticker))
    let leaders: number | null = null
    let leadersParsed = 0
    if (!waiting) {
      const pool = rankLeaderPool(
        tickers.map((ticker) => ({
          ticker,
          perf: finiteOrNull(returns.get(ticker)?.[opts.period]),
        })),
      )
      const withData = pool.filter((row) => row.perf != null)
      const counted = countGroupLeaders(withData, opts.scanTickers)
      leaders = counted.inScanCount
      leadersParsed = counted.parsedCount
    }
    return {
      slug: theme.slug,
      name: theme.name,
      members,
      covered,
      perf,
      leaders,
      leadersParsed,
      settled: !waiting,
    }
  })
  return rankThemeRows(drafts, opts.period)
}
