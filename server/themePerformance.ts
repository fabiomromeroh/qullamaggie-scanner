/**
 * GET /api/market/themes.
 *
 * Median member return for each Finviz theme. Member returns prefer closes
 * already stored on the breadth job's per-ticker quote (no extra request).
 * Everyone else is filled from the shared Yahoo member-quote cache (15 min)
 * in the background. The handler never waits on that fill: it returns the
 * rows it can compute, with `covered` and `computing`.
 */
import type { GroupPeriod } from '../src/types/index.ts'
import type { ChartQuote } from '../src/lib/breadth.ts'
import {
  buildThemePerfRows,
  returnsFromBreadthQuote,
  THEME_PERF_SOURCE,
  type ThemesResponse,
} from '../src/lib/themePerformance.ts'
import { getBreadthQuotes } from './breadthJob.ts'
import { loadScanCache } from './scanCache.ts'
import { loadThemeSnapshot, type ThemeSnapshot } from './themeMembers.ts'
import {
  MEMBER_FETCH_CONCURRENCY,
  MEMBER_FETCH_GAP_MS,
  MEMBER_QUOTE_FAIL_TTL_MS,
  MEMBER_QUOTE_TTL_MS,
} from './groupPerformance.ts'

export type { ThemesResponse }

interface YahooHit {
  at: number
  perf: Record<GroupPeriod, number | null> | null
}

const yahooPerf = new Map<string, YahooHit>()
const pending = new Set<string>()
let running = false

export function clearThemePerformanceCache(): void {
  yahooPerf.clear()
  pending.clear()
  running = false
}

function readYahoo(ticker: string, now: number): Record<GroupPeriod, number | null> | null | undefined {
  const hit = yahooPerf.get(ticker)
  if (!hit) return undefined
  const ttl = hit.perf ? MEMBER_QUOTE_TTL_MS : MEMBER_QUOTE_FAIL_TTL_MS
  if (now - hit.at > ttl) {
    yahooPerf.delete(ticker)
    return undefined
  }
  return hit.perf
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pump(): Promise<void> {
  if (running) return
  running = true
  try {
    const { loadMemberQuote } = await import('./groupPerformance.ts')
    while (pending.size) {
      const batch = [...pending].slice(0, MEMBER_FETCH_CONCURRENCY)
      for (const ticker of batch) pending.delete(ticker)
      await Promise.all(
        batch.map(async (ticker) => {
          try {
            const quote = await loadMemberQuote(ticker)
            yahooPerf.set(ticker, { at: Date.now(), perf: quote?.perf ?? null })
          } catch {
            yahooPerf.set(ticker, { at: Date.now(), perf: null })
          }
        }),
      )
      if (pending.size && MEMBER_FETCH_GAP_MS > 0) await sleep(MEMBER_FETCH_GAP_MS)
    }
  } finally {
    running = false
    if (pending.size) void pump()
  }
}

function kick(tickers: readonly string[]): void {
  for (const ticker of tickers) pending.add(ticker)
  if (pending.size && !running) void pump()
}

function scanTickerSet(): Set<string> | null {
  const ideas = loadScanCache()?.ideas
  if (!ideas || ideas.length === 0) return null
  return new Set(ideas.map((idea) => idea.ticker.toUpperCase()))
}

export interface AssembleInput {
  period: GroupPeriod
  snapshot: ThemeSnapshot
  now?: number
  breadth?: { generatedAt: string; quotes: Map<string, ChartQuote> } | null
  /** Test seam. Production reads the Yahoo fill cache. Undefined uses that cache. */
  yahoo?: ReadonlyMap<string, Record<GroupPeriod, number | null> | null>
  scanTickers?: Set<string> | null
  /** When false, do not queue missing tickers. */
  schedule?: boolean
}

/** Pure assembly over whatever quotes the caller already has. */
export function assembleThemes(input: AssembleInput): ThemesResponse {
  const now = input.now ?? Date.now()
  const breadth = input.breadth ?? null
  const returns = new Map<string, Record<GroupPeriod, number | null> | null>()
  const waiting = new Set<string>()
  const seen = new Set<string>()
  let usedBreadth = false
  let usedYahoo = false

  for (const theme of Object.values(input.snapshot.themes)) {
    for (const raw of theme.tickers) {
      const ticker = raw.trim().toUpperCase()
      if (!ticker || seen.has(ticker)) continue
      seen.add(ticker)
      const quote = breadth?.quotes.get(ticker)
      const fromBreadth = quote ? returnsFromBreadthQuote(quote) : null
      if (fromBreadth) {
        returns.set(ticker, fromBreadth)
        usedBreadth = true
        continue
      }
      const cached = input.yahoo ? input.yahoo.get(ticker) : readYahoo(ticker, now)
      if (cached !== undefined) {
        returns.set(ticker, cached)
        if (cached) usedYahoo = true
        continue
      }
      waiting.add(ticker)
    }
  }

  if (input.schedule !== false && waiting.size) kick([...waiting])

  const themes = buildThemePerfRows(
    Object.entries(input.snapshot.themes).map(([slug, theme]) => ({
      slug,
      name: theme.name,
      tickers: theme.tickers,
    })),
    returns,
    { period: input.period, scanTickers: input.scanTickers ?? null, pending: waiting },
  )

  let asOf: string | null = null
  if (usedBreadth && breadth?.generatedAt) asOf = breadth.generatedAt
  else if (usedYahoo) asOf = new Date(now).toISOString()

  return {
    themes,
    period: input.period,
    asOf,
    source: THEME_PERF_SOURCE,
    computing: waiting.size > 0 || running,
  }
}

export function getThemesPerformance(period: GroupPeriod): ThemesResponse {
  const loaded = loadThemeSnapshot()
  if (!loaded.ok) {
    return {
      themes: [],
      period,
      asOf: null,
      source: THEME_PERF_SOURCE,
      computing: false,
      error: loaded.error,
    }
  }
  return assembleThemes({
    period,
    snapshot: loaded.snapshot,
    breadth: getBreadthQuotes(),
    scanTickers: scanTickerSet(),
    schedule: true,
  })
}
