/**
 * GET /api/market/themes.
 *
 * Median member return for each Finviz theme. A member return is taken from
 * the breadth quote, then the group member-quote cache, then this module's
 * own cache. A value past its TTL stays settled and is refreshed in the
 * background. A ticker that last resolved to null stays resolved and is
 * retried only after MEMBER_NULL_RETRY_MS. Only a ticker that has never
 * resolved counts as pending, so a theme that has settled once does not
 * flap back to unsettled.
 *
 * Missing returns are filled with fetchBreadthDailySeries (not the shared
 * Yahoo queue), eight at a time, with the breadth 429 gate. Tickers in the
 * best-ranked partial themes are fetched first.
 */
import type { GroupPeriod } from '../src/types/index.ts'
import type { ChartQuote } from '../src/lib/breadth.ts'
import { chartQuote } from '../src/lib/breadth.ts'
import {
  buildThemePerfRows,
  returnsFromBreadthQuote,
  THEME_PERF_SOURCE,
  type ThemePerfRow,
  type ThemesResponse,
} from '../src/lib/themePerformance.ts'
import type { ThemeRankCounts } from '../src/lib/scanProgress.ts'
import { createBreadthGate } from './breadthJob.ts'
import { getBreadthQuotes, getBreadthQuotesVersion } from './breadthJob.ts'
import { peekMemberQuote, MEMBER_QUOTE_TTL_MS } from './groupPerformance.ts'
import { getScanRuntimeStatus, loadScanCache } from './scanCache.ts'
import { loadThemeSnapshot, type ThemeSnapshot } from './themeMembers.ts'
import { fetchBreadthDailySeries, YahooStatusError } from './yahooClient.ts'

export type { ThemesResponse }

/** A null resolution is retried in the background on this interval, not every minute. */
export const MEMBER_NULL_RETRY_MS = 30 * 60 * 1000

const THEME_FETCH_CONCURRENCY = 8
const THEME_FETCH_ATTEMPTS = 4
const THEME_PERIODS: readonly GroupPeriod[] = ['1d', '1w', '1m', '3m', '6m']

type MemberPerf = Record<GroupPeriod, number | null>

interface YahooHit {
  at: number
  perf: MemberPerf | null
  /** Breadth or the group cache already had this return. Do not fetch it again. */
  reused?: boolean
}

type MemberFetcher = (ticker: string) => Promise<MemberPerf | null>

const yahooPerf = new Map<string, YahooHit>()
const queue: string[] = []
const queued = new Set<string>()
const inflight = new Set<string>()
let running = false
let pumpPromise: Promise<void> | null = null
let yahooEpoch = 0
let memberFetcher: MemberFetcher | null = null
let fillStats: ThemeRankCounts = {
  themesReady: 0,
  themesTotal: 0,
  membersLoaded: 0,
  membersTotal: 0,
}
/**
 * One assembled response per period. The stored key is period, breadth quote
 * epoch, scan epoch, snapshot mtime, and the member-fill epoch. Partial fills
 * are cached, but a new member resolution bumps the fill epoch so a computing
 * payload is not served after the fill stats have moved on.
 */
const memoByPeriod = new Map<GroupPeriod, { key: string; value: ThemesResponse; stats: ThemeRankCounts }>()
let themesAssembled = 0

function dropThemeMemo(): void {
  memoByPeriod.clear()
}

/** How many times assembly ran the slow path. Cache hits do not increment. */
export function themesAssembleCount(): number {
  return themesAssembled
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

let gate = createBreadthGate(THEME_FETCH_CONCURRENCY, sleep, () => Date.now())

export function clearThemePerformanceCache(): void {
  yahooPerf.clear()
  queue.length = 0
  queued.clear()
  inflight.clear()
  yahooEpoch += 1
  dropThemeMemo()
  fillStats = { themesReady: 0, themesTotal: 0, membersLoaded: 0, membersTotal: 0 }
  gate = createBreadthGate(THEME_FETCH_CONCURRENCY, sleep, () => Date.now())
}

/** Test seam. Production uses fetchBreadthDailySeries. */
export function setThemeMemberFetcher(fn: MemberFetcher | null): void {
  memberFetcher = fn
}

/** Test seam. Seeds a resolved member without a network call. */
export function seedThemeMember(ticker: string, perf: MemberPerf | null, at: number): void {
  yahooPerf.set(ticker.trim().toUpperCase(), { at, perf })
  yahooEpoch += 1
  dropThemeMemo()
}

export function getThemeFillStats(): ThemeRankCounts {
  return fillStats
}

export async function flushThemeFetches(): Promise<void> {
  while (pumpPromise || queue.length) {
    await (pumpPromise ?? Promise.resolve())
  }
}

function perfHasReturn(perf: Partial<MemberPerf> | null | undefined): boolean {
  if (!perf) return false
  return THEME_PERIODS.some((period) => {
    const value = perf[period]
    return typeof value === 'number' && Number.isFinite(value)
  })
}

function classify(ticker: string, now: number): { perf: MemberPerf | null; refresh: boolean } | undefined {
  const hit = yahooPerf.get(ticker)
  if (!hit) return undefined
  if (hit.reused) return { perf: hit.perf, refresh: false }
  if (hit.perf) return { perf: hit.perf, refresh: now - hit.at > MEMBER_QUOTE_TTL_MS }
  return { perf: null, refresh: now - hit.at > MEMBER_NULL_RETRY_MS }
}

function remember(ticker: string, perf: MemberPerf | null, reused: boolean): void {
  yahooPerf.set(ticker, { at: Date.now(), perf, reused })
  yahooEpoch += 1
  dropThemeMemo()
}

function kickPump(): void {
  if (running) return
  running = true
  pumpPromise = runWorkers().finally(() => {
    running = false
    pumpPromise = null
    if (queue.length) kickPump()
  })
}

function enqueueBack(tickers: readonly string[]): void {
  let added = false
  for (const ticker of tickers) {
    if (!ticker || queued.has(ticker) || inflight.has(ticker)) continue
    queued.add(ticker)
    queue.push(ticker)
    added = true
  }
  if (added) kickPump()
}

function prioritize(ordered: readonly string[]): void {
  const front: string[] = []
  const seen = new Set<string>()
  for (const ticker of ordered) {
    if (!ticker || seen.has(ticker) || inflight.has(ticker)) continue
    seen.add(ticker)
    front.push(ticker)
    queued.add(ticker)
  }
  if (!front.length) return
  const rest: string[] = []
  for (const ticker of queue) {
    if (!seen.has(ticker)) rest.push(ticker)
  }
  queue.length = 0
  queue.push(...front, ...rest)
  kickPump()
}

/**
 * Pending tickers ordered by the best (lowest) rank of an unsettled theme
 * that contains them. Members of the current leader are fetched first.
 */
export function orderPendingThemeTickers(
  ranked: readonly Pick<ThemePerfRow, 'slug' | 'rank' | 'settled'>[],
  snapshot: ThemeSnapshot,
  pending: ReadonlySet<string>,
): string[] {
  const rankOf = new Map(ranked.map((row) => [row.slug, row.rank]))
  const unsettled = new Set(ranked.filter((row) => row.settled === false).map((row) => row.slug))
  const best = new Map<string, number>()
  for (const [slug, theme] of Object.entries(snapshot.themes)) {
    if (!unsettled.has(slug)) continue
    const rank = rankOf.get(slug) ?? 10_000
    for (const raw of theme.tickers) {
      const ticker = raw.trim().toUpperCase()
      if (!pending.has(ticker)) continue
      const prev = best.get(ticker)
      if (prev == null || rank < prev) best.set(ticker, rank)
    }
  }
  return [...pending].sort(
    (a, b) => (best.get(a) ?? 10_000) - (best.get(b) ?? 10_000) || a.localeCompare(b),
  )
}

function scheduleStaleRefreshes(now: number): void {
  const stale: string[] = []
  for (const [ticker, hit] of yahooPerf) {
    if (hit.reused || inflight.has(ticker) || queued.has(ticker)) continue
    if (hit.perf) {
      if (now - hit.at > MEMBER_QUOTE_TTL_MS) stale.push(ticker)
    } else if (now - hit.at > MEMBER_NULL_RETRY_MS) {
      stale.push(ticker)
    }
  }
  if (stale.length) enqueueBack(stale)
}

async function fetchMemberPerf(ticker: string): Promise<MemberPerf | null> {
  let attempt = 0
  while (attempt < THEME_FETCH_ATTEMPTS) {
    attempt += 1
    await gate.acquire()
    try {
      const series = await fetchBreadthDailySeries(ticker, '1y')
      gate.noteSuccess()
      const quote = chartQuote(ticker, {
        price: series.price,
        prevClose: series.prevClose,
        bars: series.bars,
        regularMarketTime: series.regularMarketTime,
      })
      if (!quote) return null
      return returnsFromBreadthQuote(quote)
    } catch (err) {
      if (err instanceof YahooStatusError && err.status === 429) {
        gate.note429(err.retryAfterMs)
        if (attempt >= THEME_FETCH_ATTEMPTS) return null
        continue
      }
      if (err instanceof YahooStatusError && err.status >= 500) {
        gate.note5xx()
        if (attempt >= THEME_FETCH_ATTEMPTS) return null
        continue
      }
      return null
    } finally {
      gate.release()
    }
  }
  return null
}

function reuseKnown(ticker: string): MemberPerf | undefined {
  const breadth = getBreadthQuotes()
  const quote = breadth?.quotes.get(ticker)
  const fromBreadth = quote ? returnsFromBreadthQuote(quote) : null
  if (fromBreadth) return fromBreadth
  const peeked = peekMemberQuote(ticker)
  if (peeked?.perf && perfHasReturn(peeked.perf)) return peeked.perf
  return undefined
}

async function loadOne(ticker: string): Promise<{ perf: MemberPerf | null; reused: boolean }> {
  const known = reuseKnown(ticker)
  if (known) return { perf: known, reused: true }
  try {
    const perf = memberFetcher ? await memberFetcher(ticker) : await fetchMemberPerf(ticker)
    return { perf, reused: false }
  } catch {
    return { perf: null, reused: false }
  }
}

async function worker(): Promise<void> {
  for (;;) {
    const ticker = queue.shift()
    if (!ticker) return
    queued.delete(ticker)
    inflight.add(ticker)
    try {
      const loaded = await loadOne(ticker)
      remember(ticker, loaded.perf, loaded.reused)
    } finally {
      inflight.delete(ticker)
    }
  }
}

async function runWorkers(): Promise<void> {
  await Promise.all(Array.from({ length: THEME_FETCH_CONCURRENCY }, () => worker()))
}

let scanSetMemo: { asOf: string | null; hasCache: boolean; set: Set<string> | null; epoch: number } | null = null
let scanSetEpoch = 0

function scanTickerSet(): { set: Set<string> | null; epoch: number } {
  const status = getScanRuntimeStatus()
  if (scanSetMemo && scanSetMemo.asOf === status.cacheAsOf && scanSetMemo.hasCache === status.hasCache) {
    return { set: scanSetMemo.set, epoch: scanSetMemo.epoch }
  }
  const ideas = loadScanCache()?.ideas
  const set = ideas && ideas.length > 0 ? new Set(ideas.map((idea) => idea.ticker.toUpperCase())) : null
  scanSetEpoch += 1
  scanSetMemo = { asOf: status.cacheAsOf, hasCache: status.hasCache, set, epoch: scanSetEpoch }
  return { set, epoch: scanSetEpoch }
}

export interface AssembleInput {
  period: GroupPeriod
  snapshot: ThemeSnapshot
  now?: number
  breadth?: { generatedAt: string; quotes: Map<string, ChartQuote> } | null
  /** Test seam. Production reads the Yahoo fill cache. Undefined uses that cache. */
  yahoo?: ReadonlyMap<string, MemberPerf | null>
  scanTickers?: Set<string> | null
  /** Changes when the scan-cache ticker set is rebuilt. Part of the memo key. */
  scanEpoch?: number
  /** Monotonic version of getBreadthQuotes() data. Part of the memo key. */
  breadthEpoch?: number
  /** Theme snapshot file mtime. Part of the memo key. */
  snapshotMtime?: number
  /** When false, do not queue missing tickers. */
  schedule?: boolean
}

const breadthMapIds = new WeakMap<Map<string, ChartQuote>, number>()
const snapshotIds = new WeakMap<ThemeSnapshot, number>()
const scanSetIds = new WeakMap<Set<string>, number>()
let breadthMapSeq = 0
let snapshotSeq = 0
let scanSetSeq = 0

function breadthKey(input: AssembleInput): string {
  if (input.breadthEpoch != null) return `e:${input.breadthEpoch}`
  const quotes = input.breadth?.quotes
  if (!quotes) return 'none'
  let id = breadthMapIds.get(quotes)
  if (id == null) {
    breadthMapSeq += 1
    id = breadthMapSeq
    breadthMapIds.set(quotes, id)
  }
  return `q:${id}`
}

function snapshotKey(input: AssembleInput): string {
  let id = snapshotIds.get(input.snapshot)
  if (id == null) {
    snapshotSeq += 1
    id = snapshotSeq
    snapshotIds.set(input.snapshot, id)
  }
  // mtime changes when the snapshot file is rewritten. Object identity covers in-memory fixtures.
  return `${input.snapshotMtime ?? 'x'}:${id}`
}

function scanKey(input: AssembleInput): string {
  const epoch = input.scanEpoch ?? 0
  const set = input.scanTickers
  if (!set) return `${epoch}:none`
  let id = scanSetIds.get(set)
  if (id == null) {
    scanSetSeq += 1
    id = scanSetSeq
    scanSetIds.set(set, id)
  }
  return `${epoch}:${id}`
}

function memoKey(input: AssembleInput): string | null {
  // Caller-supplied returns are a test seam and are not part of the live epochs.
  if (input.yahoo) return null
  return [input.period, breadthKey(input), scanKey(input), snapshotKey(input), yahooEpoch].join('|')
}

/** Pure assembly over whatever quotes the caller already has. */
export function assembleThemes(input: AssembleInput): ThemesResponse {
  const now = input.now ?? Date.now()
  const key = memoKey(input)
  const cached = key ? memoByPeriod.get(input.period) : undefined
  if (cached && cached.key === key) {
    fillStats = cached.stats
    // schedule:true still refreshes stale members, and only as often as this call.
    if (input.schedule !== false) scheduleStaleRefreshes(now)
    return cached.value
  }
  themesAssembled += 1

  const breadth = input.breadth ?? null
  const returns = new Map<string, MemberPerf | null>()
  const waiting = new Set<string>()
  const refresh: string[] = []
  const seen = new Set<string>()
  let usedBreadth = false
  let usedYahoo = false
  const external = input.yahoo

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
      if (!external) {
        const peeked = peekMemberQuote(ticker)
        if (peeked?.perf && perfHasReturn(peeked.perf)) {
          returns.set(ticker, peeked.perf)
          if (!yahooPerf.has(ticker) && input.schedule !== false) {
            yahooPerf.set(ticker, { at: now, perf: peeked.perf, reused: true })
          }
          usedYahoo = true
          continue
        }
        const cached = classify(ticker, now)
        if (cached) {
          returns.set(ticker, cached.perf)
          if (cached.perf) usedYahoo = true
          if (cached.refresh) refresh.push(ticker)
          continue
        }
        waiting.add(ticker)
        continue
      }
      const provided = external.get(ticker)
      if (provided !== undefined) {
        returns.set(ticker, provided)
        if (provided) usedYahoo = true
        continue
      }
      waiting.add(ticker)
    }
  }

  const themes = buildThemePerfRows(
    Object.entries(input.snapshot.themes).map(([slug, theme]) => ({
      slug,
      name: theme.name,
      tickers: theme.tickers,
    })),
    returns,
    { period: input.period, scanTickers: input.scanTickers ?? null, pending: waiting },
  )

  if (input.schedule !== false && !external) {
    prioritize(orderPendingThemeTickers(themes, input.snapshot, waiting))
    if (refresh.length) enqueueBack(refresh)
  }

  const themesReady = themes.reduce((count, row) => count + (row.settled !== false ? 1 : 0), 0)
  fillStats = {
    themesReady: Math.min(themesReady, themes.length),
    themesTotal: themes.length,
    membersLoaded: Math.max(0, seen.size - waiting.size),
    membersTotal: seen.size,
  }

  let asOf: string | null = null
  if (usedBreadth && breadth?.generatedAt) asOf = breadth.generatedAt
  else if (usedYahoo) asOf = new Date(now).toISOString()

  const value: ThemesResponse = {
    themes,
    period: input.period,
    asOf,
    source: THEME_PERF_SOURCE,
    computing: waiting.size > 0,
  }
  // Cache settled and in-progress payloads. yahooEpoch in the key drops a partial
  // result once a member resolves and the fill stats move.
  if (key) memoByPeriod.set(input.period, { key, value, stats: fillStats })
  return value
}

export function getThemesPerformance(period: GroupPeriod): ThemesResponse {
  const loaded = loadThemeSnapshot()
  if (!loaded.ok) {
    fillStats = { themesReady: 0, themesTotal: 0, membersLoaded: 0, membersTotal: 0 }
    return {
      themes: [],
      period,
      asOf: null,
      source: THEME_PERF_SOURCE,
      computing: false,
      error: loaded.error,
    }
  }
  const scan = scanTickerSet()
  return assembleThemes({
    period,
    snapshot: loaded.snapshot,
    snapshotMtime: loaded.mtimeMs,
    breadth: getBreadthQuotes(),
    breadthEpoch: getBreadthQuotesVersion(),
    scanTickers: scan.set,
    scanEpoch: scan.epoch,
    schedule: true,
  })
}

export interface ThemeRankRead extends ThemeRankCounts {
  settled: boolean
  error: string | null
}

/** One themes pass. The scan wait polls this until `settled` or the cap. */
export function readThemeRank(period: GroupPeriod): ThemeRankRead {
  const body = getThemesPerformance(period)
  const themesTotal = body.themes.length
  const themesReady = body.themes.reduce((count, row) => count + (row.settled !== false ? 1 : 0), 0)
  const stats = getThemeFillStats()
  return {
    themesReady,
    themesTotal,
    membersLoaded: stats.membersLoaded,
    membersTotal: stats.membersTotal,
    settled: themesTotal > 0 && themesReady >= themesTotal && !body.error,
    error: themesTotal === 0 ? (body.error ?? 'Theme ranking unavailable') : null,
  }
}
