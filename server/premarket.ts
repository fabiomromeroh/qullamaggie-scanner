/**
 * Pre-market price (Yahoo chart, includePrePost=true) and cumulative
 * pre-market share volume (Nasdaq extended-trading). Fail-soft: a bad
 * response, a 429, or a timeout becomes nulls. This never throws.
 *
 * The scan attaches whatever is already in the quote cache and does not
 * wait on the network. schedulePremarketWarm fills eligible names
 * (above both SMAs) in the background. Dashboard reads merge the cache.
 *
 * The existing regular-hours chart calls stay includePrePost=false.
 * This module does not change them.
 *
 * PM RVOL is not computed here. Yahoo pre-market bars have no volume, and
 * no free source has per-time-of-day pre-market volume history.
 */
import type { PremarketMeta, TradingIdea } from '../src/types/index.ts'
import {
  PREMARKET_CONFIG,
  applyVisiblePremarket,
  assemblePremarket,
  clockPmSessionDate,
  durationP50,
  emptyPremarketQuote,
  isPremarketWindow,
  latestPmPrint,
  nasdaqSymbolSupported,
  parseNasdaqExtended,
  parseYahooPremarketChart,
  quoteMatchesClockSession,
  type DailyShareBar,
  type PremarketQuote,
  type YahooPmBar,
} from '../src/lib/premarket.ts'
import { aboveBothSma } from '../src/lib/metrics.ts'
import { isRegularSession } from '../src/lib/etTime.ts'
import { createJobQueue } from './requestBudget.ts'
import { isBreadthJobRunning } from './jobActivity.ts'
import {
  isScanRunning,
  loadScanCache,
  setScanCacheAfterLoad,
  type ScanCachePayload,
} from './scanCache.ts'

/**
 * Background warm. The scan never waits on this.
 *
 * Measured 2026-12-07 ~10:23 Dublin, 8 symbols, production URLs, no 429s:
 *   Yahoo chart (5m, 2d, includePrePost): 76–166ms, median 91ms, mean 99ms
 *   Nasdaq extended-trading: 1125–3333ms, median 1827ms, mean 1910ms
 * Nasdaq is about 95% of a sequential per-symbol call (1.2–3.4s, median ~2.0s).
 * It is requested only after Yahoo has a print for the clock session. A name
 * with no today print is Yahoo-only, so an early pass of ~150 names stays on
 * the order of tens of seconds at concurrency 4 (151 * 0.1s / 4, plus gaps).
 * Do not raise Yahoo concurrency past 6. Nasdaq stays at 2 so a burst of
 * today-prints does not 429 that host.
 *
 * enrichWithPremarket still uses PREMARKET_CONFIG.concurrency for tests and
 * is not on the scan path.
 */
export const PREMARKET_WARM = {
  /** Yahoo workers. 4 is the default. 6 is the ceiling. */
  concurrency: 4,
  /** Nasdaq workers. Lower than Yahoo. */
  nasdaqConcurrency: 2,
  gapMs: 200,
  /** Tick that queues names that are actually due. It does not shorten TTLs. */
  tickMs: 45_000,
  /** One hung socket must not stall the queue. This is not a batch cap. */
  requestTimeoutMs: 12_000,
  /** Hard failure (network, 429 exhausted, garbage). Not the no-print case. */
  failureTtlMs: 60_000,
  /**
   * Confirmed "no clock-session print" (Yahoo succeeded with no today bar, or
   * only a prior-session bar). The 45s tick must not re-queue these until this
   * elapses. 3 minutes, so the first pass is not starved by 60s empty churn.
   */
  noPrintTtlMs: 180_000,
  backoffCapMs: 60_000,
  backoffBaseMs: 1_000,
} as const

interface FetchStats {
  http429: number
  nasdaqCalls: number
  skippedNasdaq: number
  yahooMs: number[]
  nasdaqMs: number[]
}

function emptyFetchStats(): FetchStats {
  return { http429: 0, nasdaqCalls: 0, skippedNasdaq: 0, yahooMs: [], nasdaqMs: [] }
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'

/** Same browser headers as the Yahoo chart client. */
const YAHOO_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://finance.yahoo.com/',
  Origin: 'https://finance.yahoo.com',
}

const NASDAQ_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json',
  Origin: 'https://www.nasdaq.com',
  Referer: 'https://www.nasdaq.com/',
}

const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'] as const

export interface PremarketSymbolInput {
  symbol: string
  dailyBars: readonly DailyShareBar[]
}

export interface PremarketFetchOptions {
  fetchImpl?: typeof fetch
  /** Replaces retry backoff. Tests pass a resolved promise. */
  sleep?: (ms: number) => Promise<void>
  phaseTimeoutMs?: number
  /** Replaces console.log for the one summary line. */
  log?: (line: string) => void
}

export interface PremarketPhaseResult {
  quotes: Map<string, PremarketQuote>
  meta: PremarketMeta
}

interface CacheEntry {
  clockSessionDate: string
  fetchedAt: number
  /** False until the regular-session open gap is known. Bars are not stored. */
  openGapKnown: boolean
  /** True when the chart or the Nasdaq lookup failed. A useful partial can still be stored. */
  failed: boolean
  quote: PremarketQuote
}

interface SymbolOutcome {
  quote: PremarketQuote
  failed: boolean
}

const cache = new Map<string, CacheEntry>()
let nasdaqQueue = createJobQueue(PREMARKET_WARM.nasdaqConcurrency)

/** Daily bars for prior close. Not part of the HTTP idea. */
let dailyBars = new Map<string, DailyShareBar[]>()

export function clearPremarketCache(): void {
  cache.clear()
  resetPremarketWarmState()
}

function yahooChartUrl(host: string, symbol: string): string {
  return (
    `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}` +
    '?interval=5m&range=2d&includePrePost=true'
  )
}

function nasdaqUrl(symbol: string): string {
  return (
    `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/extended-trading` +
    '?markettype=pre&assetclass=stocks&time=0'
  )
}

function abortError(): Error {
  const err = new Error('aborted')
  err.name = 'AbortError'
  return err
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

function httpError(status: number, url: string): Error & { status: number } {
  const err = new Error(`HTTP ${status} (${url.split('?')[0]})`) as Error & { status: number }
  err.name = 'HttpError'
  err.status = status
  return err
}

function statusOf(err: unknown): number | null {
  if (!err || typeof err !== 'object' || !('status' in err)) return null
  const status = (err as { status?: unknown }).status
  return typeof status === 'number' ? status : null
}

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

async function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw abortError()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

let rateLimitStep = 0

function parseRetryAfter(res: Response): number | null {
  const raw = res.headers?.get?.('retry-after')
  if (!raw) return null
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const when = Date.parse(raw)
  if (Number.isFinite(when)) return when - Date.now()
  return null
}

/** Exponential delay, raised to Retry-After when that header is larger. Capped. */
function nextRateLimitDelay(retryAfterMs: number | null): number {
  const exp = Math.min(PREMARKET_WARM.backoffCapMs, PREMARKET_WARM.backoffBaseMs * 2 ** rateLimitStep)
  rateLimitStep = Math.min(rateLimitStep + 1, 6)
  const hinted = retryAfterMs == null ? 0 : Math.max(0, retryAfterMs)
  return Math.min(PREMARKET_WARM.backoffCapMs, Math.max(exp, hinted))
}

function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), PREMARKET_WARM.requestTimeoutMs)
  const onAbort = () => ctrl.abort()
  if (signal.aborted) ctrl.abort()
  else signal.addEventListener('abort', onAbort, { once: true })
  return fetchImpl(url, { headers, signal: ctrl.signal }).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  })
}

async function fetchJsonRetry(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  stats: FetchStats,
  sleep: (ms: number) => Promise<void>,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const attempts = PREMARKET_CONFIG.retries + 1
  let last: Error | null = null
  let lastStatus: number | null = null
  let lastRetryAfter: number | null = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal.aborted) throw abortError()
    if (attempt > 0) {
      const delay =
        lastStatus === 429
          ? nextRateLimitDelay(lastRetryAfter)
          : (PREMARKET_CONFIG.backoffMs[attempt - 1] ??
            PREMARKET_CONFIG.backoffMs[PREMARKET_CONFIG.backoffMs.length - 1])
      await sleep(delay)
      if (signal.aborted) throw abortError()
    }
    try {
      const res = await fetchWithTimeout(fetchImpl, url, headers, signal)
      if (res.status === 429) {
        stats.http429 += 1
        lastStatus = 429
        lastRetryAfter = parseRetryAfter(res)
        last = httpError(res.status, url)
        continue
      }
      lastStatus = res.status
      if (retryableStatus(res.status)) {
        last = httpError(res.status, url)
        continue
      }
      if (!res.ok) throw httpError(res.status, url)
      if (res.ok) rateLimitStep = 0
      try {
        return await res.json()
      } catch {
        throw new Error('malformed JSON')
      }
    } catch (err) {
      if (isAbort(err) || signal.aborted) throw isAbort(err) ? err : abortError()
      const status = statusOf(err)
      if (status != null && status >= 400 && status < 500 && status !== 429) throw err
      last = err instanceof Error ? err : new Error(String(err))
    }
  }
  throw last ?? new Error('fetch failed')
}

async function fetchChart(
  symbol: string,
  signal: AbortSignal,
  stats: FetchStats,
  sleep: (ms: number) => Promise<void>,
  fetchImpl: typeof fetch,
): Promise<YahooPmBar[]> {
  const errors: string[] = []
  for (const host of YAHOO_HOSTS) {
    const url = yahooChartUrl(host, symbol)
    try {
      const raw = await fetchJsonRetry(url, YAHOO_HEADERS, signal, stats, sleep, fetchImpl)
      return parseYahooPremarketChart(raw)
    } catch (err) {
      if (isAbort(err) || signal.aborted) throw isAbort(err) ? err : abortError()
      errors.push(`${host}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new Error(errors.join('; ') || `Yahoo chart failed for ${symbol}`)
}

function hasClockSessionPrint(quote: PremarketQuote, clockDate: string): boolean {
  if (quote.pmSessionDate !== clockDate) return false
  return quote.pmPrice != null || quote.pmGapPct != null || quote.pmVolume != null
}

function cacheIsFresh(entry: CacheEntry, nowMs: number, clockDate: string): boolean {
  if (entry.clockSessionDate !== clockDate) return false
  const age = nowMs - entry.fetchedAt
  if (!hasClockSessionPrint(entry.quote, clockDate)) {
    const ttl = entry.failed ? PREMARKET_WARM.failureTtlMs : PREMARKET_WARM.noPrintTtlMs
    return age < ttl
  }
  if (isPremarketWindow(nowMs)) return age < PREMARKET_CONFIG.liveTtlMs
  if (age >= PREMARKET_CONFIG.finalTtlMs) return false
  // During the cash session the open gap still needs a chart call until it is known.
  if (isRegularSession(nowMs) && !entry.openGapKnown) return false
  return true
}

function readCache(symbol: string, nowMs: number, clockDate: string): PremarketQuote | null {
  const entry = cache.get(symbol)
  if (!entry || !cacheIsFresh(entry, nowMs, clockDate)) return null
  return entry.quote
}

function peekEntry(symbol: string, nowMs: number): CacheEntry | null {
  const entry = cache.get(symbol.trim().toUpperCase())
  if (!entry || !cacheIsFresh(entry, nowMs, clockPmSessionDate(nowMs))) return null
  return entry
}

function remember(
  symbol: string,
  nowMs: number,
  clockDate: string,
  quote: PremarketQuote,
  failed = false,
): void {
  cache.set(symbol, {
    clockSessionDate: clockDate,
    fetchedAt: nowMs,
    openGapKnown: quote.openGapPct != null,
    failed,
    quote,
  })
}

function prune(clockDate: string, nowMs: number): void {
  for (const [symbol, entry] of cache) {
    if (entry.clockSessionDate !== clockDate || nowMs - entry.fetchedAt > PREMARKET_CONFIG.finalTtlMs) {
      cache.delete(symbol)
    }
  }
}

async function loadSymbol(
  input: PremarketSymbolInput,
  nowMs: number,
  signal: AbortSignal,
  stats: FetchStats,
  sleep: (ms: number) => Promise<void>,
  fetchImpl: typeof fetch,
): Promise<SymbolOutcome> {
  const symbol = input.symbol
  const clockDate = clockPmSessionDate(nowMs)
  const cached = readCache(symbol, nowMs, clockDate)
  if (cached) return { quote: cached, failed: false }
  if (signal.aborted) return { quote: emptyPremarketQuote(), failed: true }

  let chartBars: YahooPmBar[] | null = null
  let chartFailed = false
  const yahooStarted = Date.now()
  try {
    chartBars = await fetchChart(symbol, signal, stats, sleep, fetchImpl)
  } catch (err) {
    if (isAbort(err) || signal.aborted) throw isAbort(err) ? err : abortError()
    chartFailed = true
    chartBars = null
  } finally {
    stats.yahooMs.push(Date.now() - yahooStarted)
  }

  // Nasdaq is ~1.1–3.3s and has no date. Call it only when Yahoo already has
  // a print for this clock session. Otherwise the volume would be dropped or
  // mis-dated, and the slow call would starve names that have not been tried.
  const pmPrint = chartBars ? latestPmPrint(chartBars) : null
  const hasClockPrint = pmPrint?.date === clockDate
  let nasdaqVolume: number | null = null
  let nasdaqFailed = false
  if (hasClockPrint && nasdaqSymbolSupported(symbol)) {
    if (PREMARKET_CONFIG.gapMs > 0) await sleep(PREMARKET_CONFIG.gapMs)
    if (signal.aborted) throw abortError()
    stats.nasdaqCalls += 1
    await nasdaqQueue.acquire()
    const nasdaqStarted = Date.now()
    try {
      const raw = await fetchJsonRetry(nasdaqUrl(symbol), NASDAQ_HEADERS, signal, stats, sleep, fetchImpl)
      const parsed = parseNasdaqExtended(raw)
      nasdaqVolume = parsed.failed ? null : parsed.volume
      nasdaqFailed = parsed.failed
    } catch (err) {
      if (isAbort(err) || signal.aborted) throw isAbort(err) ? err : abortError()
      nasdaqFailed = true
    } finally {
      stats.nasdaqMs.push(Date.now() - nasdaqStarted)
      nasdaqQueue.release()
    }
  } else if (!hasClockPrint) {
    stats.skippedNasdaq += 1
  }

  const quote = assemblePremarket({
    nowMs,
    chartBars,
    nasdaqVolume,
    dailyBars: input.dailyBars,
  })
  const failed = chartFailed || nasdaqFailed
  remember(symbol, nowMs, clockDate, quote, failed)
  return { quote, failed }
}

function normalize(inputs: readonly PremarketSymbolInput[]): PremarketSymbolInput[] {
  const out: PremarketSymbolInput[] = []
  const seen = new Set<string>()
  for (const row of inputs) {
    const symbol = row.symbol.trim().toUpperCase()
    if (!symbol || seen.has(symbol)) continue
    seen.add(symbol)
    out.push({ symbol, dailyBars: row.dailyBars })
  }
  return out
}

/**
 * Pre-market quotes for each symbol. Keys are uppercase tickers.
 * Failures and timeouts are null quotes. This does not throw.
 */
export async function enrichWithPremarket(
  inputs: readonly PremarketSymbolInput[],
  now: Date = new Date(),
  options?: PremarketFetchOptions,
): Promise<PremarketPhaseResult> {
  const started = Date.now()
  const requested = normalize(inputs)
  const out = new Map<string, SymbolOutcome>()
  const stats = emptyFetchStats()
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch
  const nowMs = now.getTime()
  const clockDate = clockPmSessionDate(nowMs)
  const live = isPremarketWindow(nowMs)
  prune(clockDate, nowMs)

  const timeoutMs = options?.phaseTimeoutMs ?? PREMARKET_CONFIG.phaseTimeoutMs
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const pause = options?.sleep ?? ((ms: number) => defaultSleep(ms, ctrl.signal))

  try {
    let cursor = 0
    const worker = async () => {
      for (;;) {
        if (ctrl.signal.aborted) return
        const index = cursor++
        if (index >= requested.length) return
        const row = requested[index]!
        try {
          if (index > 0 && PREMARKET_CONFIG.gapMs > 0) await pause(PREMARKET_CONFIG.gapMs)
          if (ctrl.signal.aborted) {
            out.set(row.symbol, { quote: emptyPremarketQuote(), failed: true })
            return
          }
          const value = await loadSymbol(row, nowMs, ctrl.signal, stats, pause, fetchImpl)
          out.set(row.symbol, value)
        } catch (err) {
          const timeout = ctrl.signal.aborted || isAbort(err)
          out.set(row.symbol, { quote: emptyPremarketQuote(), failed: true })
          if (timeout) return
        }
      }
    }
    const workers = Math.min(PREMARKET_CONFIG.concurrency, Math.max(1, requested.length))
    if (requested.length) {
      await Promise.all(Array.from({ length: workers }, () => worker()))
    }
  } catch {
    /* a worker fault still returns nulls below */
  } finally {
    clearTimeout(timer)
  }

  const quotes = new Map<string, PremarketQuote>()
  let gapOk = 0
  let volumeOk = 0
  let pending = 0
  let failed = 0
  let volumeDateAssumed = 0
  for (const row of requested) {
    const outcome = out.get(row.symbol) ?? { quote: emptyPremarketQuote(), failed: true }
    quotes.set(row.symbol, outcome.quote)
    const matches = quoteMatchesClockSession(outcome.quote, nowMs)
    if (matches && outcome.quote.pmGapPct != null) gapOk += 1
    if (matches && outcome.quote.pmVolume != null) volumeOk += 1
    if (matches && outcome.quote.volumeDateAssumed) volumeDateAssumed += 1
    if (outcome.failed || !out.has(row.symbol)) failed += 1
    else if (!matches) pending += 1
  }

  const meta: PremarketMeta = {
    attempted: requested.length,
    gapOk,
    volumeOk,
    pending,
    failed,
    http429: stats.http429,
    source: PREMARKET_CONFIG.source,
    sessionDate: clockDate,
    live,
    durationMs: Date.now() - started,
    volumeDateAssumed,
    warming: false,
    lastWarmAt: null,
    asOf: now.toISOString(),
  }
  const line = JSON.stringify({
    premarket: 'done',
    attempted: meta.attempted,
    gapOk: meta.gapOk,
    volumeOk: meta.volumeOk,
    pending: meta.pending,
    failed: meta.failed,
    http429: meta.http429,
    volumeDateAssumed: meta.volumeDateAssumed,
    sessionDate: meta.sessionDate,
    live: meta.live,
    ms: meta.durationMs,
  })
  ;(options?.log ?? ((message: string) => console.log(message)))(line)
  return { quotes, meta }
}

interface WarmTarget {
  symbol: string
}

interface WarmControl {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  log?: (line: string) => void
  isScanRunning?: () => boolean
  isBreadthRunning?: () => boolean
  gapMs?: number
  tickMs?: number
}

let control: WarmControl = {}
let networkEnabled = false
let desired: WarmTarget[] | null = null
let lastEligible: WarmTarget[] = []
let lastScheduledSymbols: string[] = []
let loopPromise: Promise<void> | null = null
let stopDrain: AbortController | null = null
let retired = false
let tickTimer: ReturnType<typeof setTimeout> | null = null
let tickStarted = false
let warmQueue = createJobQueue(PREMARKET_WARM.concurrency)
const warmStats = {
  http429: 0,
  lastWarmAt: null as string | null,
}

function clockNow(): number {
  return control.now?.() ?? Date.now()
}

function resetPremarketWarmState(): void {
  retired = true
  desired = null
  lastEligible = []
  lastScheduledSymbols = []
  dailyBars = new Map()
  rateLimitStep = 0
  warmStats.http429 = 0
  warmStats.lastWarmAt = null
  control = {}
  networkEnabled = false
  stopDrain?.abort()
  stopDrain = null
  warmQueue = createJobQueue(PREMARKET_WARM.concurrency)
  nasdaqQueue = createJobQueue(PREMARKET_WARM.nasdaqConcurrency)
  stopPremarketRefreshTick()
}

export function notePremarketDailyBars(symbol: string, bars: readonly DailyShareBar[]): void {
  const compact: DailyShareBar[] = []
  for (const bar of bars) {
    if (typeof bar.t !== 'number' || typeof bar.c !== 'number' || typeof bar.v !== 'number') continue
    if (!Number.isFinite(bar.t) || !Number.isFinite(bar.c) || !Number.isFinite(bar.v)) continue
    compact.push({ t: bar.t, c: bar.c, v: bar.v })
  }
  dailyBars.set(symbol.trim().toUpperCase(), compact)
}

/** Drop bars for tickers that are not in this scan. The map is replaced each full scan. */
export function retainPremarketDailyBars(symbols: readonly string[]): void {
  const keep = new Set(symbols.map((symbol) => symbol.trim().toUpperCase()))
  for (const key of dailyBars.keys()) {
    if (!keep.has(key)) dailyBars.delete(key)
  }
}

export function seedPremarketCache(symbol: string, quote: PremarketQuote, nowMs: number, failed = false): void {
  remember(symbol.trim().toUpperCase(), nowMs, clockPmSessionDate(nowMs), quote, failed)
}

export function setPremarketWarmControl(next: WarmControl): void {
  control = next
}

export function premarketScheduledSymbols(): string[] {
  return lastScheduledSymbols.slice()
}

export function isPremarketWarming(): boolean {
  return loopPromise != null
}

function buildPremarketMeta(ideas: readonly TradingIdea[], nowMs: number, durationMs: number): PremarketMeta {
  let attempted = 0
  let gapOk = 0
  let volumeOk = 0
  let pending = 0
  let failed = 0
  let volumeDateAssumed = 0
  for (const idea of ideas) {
    if (!aboveBothSma(idea)) continue
    attempted += 1
    const entry = peekEntry(idea.ticker, nowMs)
    // Count the cache quote, not the blanked idea fields. A prior-session
    // leftover is pending (no today print yet), not gapOk.
    if (!entry || !quoteMatchesClockSession(entry.quote, nowMs)) {
      if (entry?.failed) failed += 1
      else pending += 1
      continue
    }
    if (entry.quote.pmGapPct != null) gapOk += 1
    if (entry.quote.pmVolume != null) volumeOk += 1
    if (entry.quote.volumeDateAssumed) volumeDateAssumed += 1
    if (entry.failed) failed += 1
  }
  return {
    attempted,
    gapOk,
    volumeOk,
    pending,
    failed,
    http429: warmStats.http429,
    source: PREMARKET_CONFIG.source,
    sessionDate: clockPmSessionDate(nowMs),
    live: isPremarketWindow(nowMs),
    durationMs,
    volumeDateAssumed,
    warming: isPremarketWarming(),
    lastWarmAt: warmStats.lastWarmAt,
    asOf: new Date(nowMs).toISOString(),
  }
}

/** Synchronous cache read. Names with no fresh entry stay null. No network. */
export function attachPremarketFromCache(ideas: TradingIdea[], nowMs: number = clockNow()): {
  ideas: TradingIdea[]
  meta: PremarketMeta
} {
  const started = Date.now()
  const next = ideas.map((idea) => {
    if (!aboveBothSma(idea)) return idea
    const entry = peekEntry(idea.ticker, nowMs)
    return applyVisiblePremarket(idea, entry?.quote ?? null, nowMs)
  })
  return { ideas: next, meta: buildPremarketMeta(next, nowMs, Date.now() - started) }
}

/** Dashboard and group reads. Same numbers as the cache; does not fetch. */
export function mergePremarketIntoIdeas(ideas: TradingIdea[], nowMs: number = clockNow()): {
  ideas: TradingIdea[]
  meta: PremarketMeta
} {
  return attachPremarketFromCache(ideas, nowMs)
}

function selectWarmTargets(ideas: readonly { ticker?: string; symbol?: string; aboveSma200?: boolean; aboveSma50?: boolean }[]): WarmTarget[] {
  const out: WarmTarget[] = []
  const seen = new Set<string>()
  for (const idea of ideas) {
    const symbol = (idea.ticker ?? idea.symbol ?? '').trim().toUpperCase()
    if (!symbol || seen.has(symbol)) continue
    if (!aboveBothSma(idea)) continue
    seen.add(symbol)
    out.push({ symbol })
  }
  return out
}

function unionTargets(current: WarmTarget[] | null, extra: readonly WarmTarget[]): WarmTarget[] {
  const out = current ? current.slice() : []
  const seen = new Set(out.map((row) => row.symbol))
  for (const row of extra) {
    if (seen.has(row.symbol)) continue
    seen.add(row.symbol)
    out.push(row)
  }
  return out
}

function resolveFetch(): typeof fetch | null {
  if (control.fetchImpl) return control.fetchImpl
  if (!networkEnabled) return null
  return globalThis.fetch
}

function scanIsRunning(): boolean {
  if (control.isScanRunning) return control.isScanRunning()
  // Cheap lock read. getScanRuntimeStatus() used to parse the whole cache file
  // here, 4 workers x every 300ms while breadth ran, which pinned the 0.1 CPU.
  return isScanRunning()
}

function breadthIsRunning(): boolean {
  if (control.isBreadthRunning) return control.isBreadthRunning()
  return isBreadthJobRunning()
}

async function warmSleep(signal: AbortSignal, ms: number): Promise<void> {
  if (ms <= 0) return
  if (control.sleep) {
    await control.sleep(ms)
    return
  }
  await defaultSleep(ms, signal)
}

async function waitUntilScanIdle(signal: AbortSignal): Promise<void> {
  while (!retired && !signal.aborted && scanIsRunning()) {
    await warmSleep(signal, 200)
  }
}

async function waitUntilClear(signal: AbortSignal): Promise<'go' | 'stop' | 'scan'> {
  for (;;) {
    if (retired || signal.aborted) return 'stop'
    if (scanIsRunning()) return 'scan'
    if (!breadthIsRunning()) return 'go'
    await warmSleep(signal, 300)
  }
}

type WarmOne = { skipped: boolean; quote: PremarketQuote; failed: boolean }

/** 0 = no clock-session print yet (never fetched, empty, or a prior-session leftover). 1 = stale today print. */
function warmRank(symbol: string, nowMs: number): number {
  const entry = cache.get(symbol)
  if (!entry) return 0
  if (!quoteMatchesClockSession(entry.quote, nowMs)) return 0
  if (entry.quote.pmPrice == null && entry.quote.pmGapPct == null && entry.quote.pmVolume == null) return 0
  return 1
}

function orderWarmTargets(targets: readonly WarmTarget[], nowMs: number): WarmTarget[] {
  return targets
    .map((row, index) => ({ row, index, rank: warmRank(row.symbol, nowMs) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.row)
}

function dueTargets(targets: readonly WarmTarget[], nowMs: number): WarmTarget[] {
  const clockDate = clockPmSessionDate(nowMs)
  return orderWarmTargets(
    targets.filter((row) => !readCache(row.symbol, nowMs, clockDate)),
    nowMs,
  )
}

async function warmOne(
  row: WarmTarget,
  signal: AbortSignal,
  stats: FetchStats,
  fetchImpl: typeof fetch,
  sleep: (ms: number) => Promise<void>,
): Promise<WarmOne | 'scan'> {
  if (signal.aborted || retired) return 'scan'
  const nowMs = clockNow()
  const bars = dailyBars.get(row.symbol) ?? []
  if (bars.length < 2) return { skipped: true, quote: emptyPremarketQuote(), failed: false }
  if (readCache(row.symbol, nowMs, clockPmSessionDate(nowMs))) {
    return { skipped: true, quote: emptyPremarketQuote(), failed: false }
  }
  try {
    const outcome = await loadSymbol({ symbol: row.symbol, dailyBars: bars }, nowMs, signal, stats, sleep, fetchImpl)
    if (signal.aborted || retired) return 'scan'
    return { skipped: false, quote: outcome.quote, failed: outcome.failed }
  } catch {
    if (signal.aborted || retired) return 'scan'
    return { skipped: false, quote: emptyPremarketQuote(), failed: true }
  }
}

async function drainBatch(batch: WarmTarget[], signal: AbortSignal): Promise<'done' | 'scan'> {
  const fetchImpl = resolveFetch()
  if (!fetchImpl || !batch.length || retired) return 'done'
  const stats = emptyFetchStats()
  const started = Date.now()
  let todayGapOk = 0
  let todayVolumeOk = 0
  let pending = 0
  let failed = 0
  let attempted = 0
  let cursor = 0
  let yielded: 'done' | 'scan' = 'done'
  const checked = new Set<string>()
  const gapMs = control.gapMs ?? PREMARKET_WARM.gapMs
  const sleep = (ms: number) => warmSleep(signal, ms)

  const worker = async () => {
    for (;;) {
      if (retired || signal.aborted || yielded === 'scan') return
      const gate = await waitUntilClear(signal)
      if (gate === 'stop') return
      if (gate === 'scan') {
        yielded = 'scan'
        return
      }
      const index = cursor++
      if (index >= batch.length) return
      const row = batch[index]
      if (!row || checked.has(row.symbol)) continue
      checked.add(row.symbol)
      if (gapMs > 0 && index > 0) await sleep(gapMs)
      if (retired || signal.aborted || scanIsRunning()) {
        yielded = 'scan'
        return
      }
      await warmQueue.acquire()
      try {
        if (retired || signal.aborted || scanIsRunning()) {
          yielded = 'scan'
          return
        }
        const result = await warmOne(row, signal, stats, fetchImpl, sleep)
        if (result === 'scan') {
          yielded = 'scan'
          return
        }
        if (result.skipped) continue
        attempted += 1
        const matches = quoteMatchesClockSession(result.quote, clockNow())
        if (matches && result.quote.pmGapPct != null) todayGapOk += 1
        if (matches && result.quote.pmVolume != null) todayVolumeOk += 1
        if (!matches && !result.failed) pending += 1
        if (result.failed) failed += 1
      } catch {
        failed += 1
      } finally {
        warmQueue.release()
      }
    }
  }

  try {
    const workers = Math.min(PREMARKET_WARM.concurrency, Math.max(1, batch.length))
    await Promise.all(Array.from({ length: workers }, () => worker()))
  } catch {
    /* a worker fault must not escape the warm job */
  }

  warmStats.http429 = stats.http429
  if (attempted > 0 || stats.http429 > 0 || failed > 0) {
    const ms = Date.now() - started
    warmStats.lastWarmAt = new Date(clockNow()).toISOString()
    const line = JSON.stringify({
      premarket: 'warm',
      attempted,
      gapOk: todayGapOk,
      volumeOk: todayVolumeOk,
      todayGapOk,
      todayVolumeOk,
      pending,
      failed,
      http429: stats.http429,
      nasdaqCalls: stats.nasdaqCalls,
      skippedNasdaq: stats.skippedNasdaq,
      yahooMsP50: durationP50(stats.yahooMs),
      nasdaqMsP50: durationP50(stats.nasdaqMs),
      ms,
      live: isPremarketWindow(clockNow()),
    })
    try {
      ;(control.log ?? ((message: string) => console.log(message)))(line)
    } catch {
      /* logging must not fail the warm */
    }
  }
  return yielded
}

async function runWarmLoop(): Promise<void> {
  while (!retired) {
    const batch = desired
    if (!batch || !batch.length) return
    desired = null
    const ctrl = new AbortController()
    stopDrain = ctrl
    let outcome: 'done' | 'scan' = 'done'
    try {
      outcome = await drainBatch(batch, ctrl.signal)
    } catch {
      outcome = 'done'
    } finally {
      if (stopDrain === ctrl) stopDrain = null
    }
    if (retired) return
    if (outcome === 'scan') {
      if (!desired) desired = dueTargets(lastEligible, clockNow())
      await waitUntilScanIdle(ctrl.signal)
    }
  }
}

function ensureLoop(): void {
  if (loopPromise || retired) return
  loopPromise = runWarmLoop()
    .catch(() => undefined)
    .finally(() => {
      loopPromise = null
      if (!retired && desired && desired.length) ensureLoop()
    })
}

/**
 * Fire-and-forget. Above-both-SMA names only. Fresh cache entries are skipped.
 * A scan-running flag pauses fetches; the latest eligible set runs after the scan.
 */
export function schedulePremarketWarm(
  ideas: readonly { ticker?: string; symbol?: string; aboveSma200?: boolean; aboveSma50?: boolean }[],
  options?: { updateEligible?: boolean },
): void {
  try {
    const targets = selectWarmTargets(ideas)
    lastScheduledSymbols = targets.map((row) => row.symbol)
    if (options?.updateEligible !== false) lastEligible = targets
    const now = clockNow()
    const needs = dueTargets(targets, now)
    if (!needs.length) return
    retired = false
    desired = orderWarmTargets(unionTargets(desired, needs), now)
    ensureLoop()
  } catch {
    /* never throw into a scan or a dashboard request */
  }
}

/** Resolves when the current warm loop is idle. Never rejects. */
export function flushPremarketWarm(): Promise<void> {
  return loopPromise ?? Promise.resolve()
}

export function runPremarketWarmTick(): void {
  try {
    if (!lastEligible.length) return
    const now = clockNow()
    const clockDate = clockPmSessionDate(now)
    const stale = lastEligible.filter((row) => !readCache(row.symbol, now, clockDate))
    if (!stale.length) return
    schedulePremarketWarm(
      stale.map((row) => ({ ticker: row.symbol, aboveSma200: true, aboveSma50: true })),
      { updateEligible: false },
    )
  } catch {
    /* the tick must not throw */
  }
}

export function startPremarketRefreshTick(): void {
  networkEnabled = true
  if (tickStarted) return
  tickStarted = true
  try {
    const cached = loadScanCache()
    if (cached?.ideas?.length) schedulePremarketWarm(cached.ideas)
  } catch {
    /* a cache miss must not stop the server */
  }
  const arm = () => {
    if (!tickStarted) return
    const delay = control.tickMs ?? PREMARKET_WARM.tickMs
    tickTimer = setTimeout(() => {
      runPremarketWarmTick()
      arm()
    }, delay)
    if (tickTimer && typeof tickTimer.unref === 'function') tickTimer.unref()
  }
  arm()
}

export function stopPremarketRefreshTick(): void {
  tickStarted = false
  if (tickTimer) clearTimeout(tickTimer)
  tickTimer = null
}

function overlayScanCache(payload: ScanCachePayload): void {
  if (!payload.ideas?.length) return
  const merged = mergePremarketIntoIdeas(payload.ideas, clockNow())
  payload.ideas = merged.ideas
  if (payload.meta) payload.meta.premarket = merged.meta
}

setScanCacheAfterLoad(overlayScanCache)
