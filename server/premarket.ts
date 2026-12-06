/**
 * Pre-market price (Yahoo chart, includePrePost=true) and cumulative
 * pre-market share volume (Nasdaq extended-trading). Fail-soft: a bad
 * response, a 429, or a timeout becomes nulls. This never throws.
 *
 * The existing regular-hours chart calls stay includePrePost=false.
 * This module does not change them.
 *
 * PM RVOL is not computed here. Yahoo pre-market bars have no volume, and
 * no free source has per-time-of-day pre-market volume history.
 */
import type { PremarketMeta } from '../src/types/index.ts'
import {
  PREMARKET_CONFIG,
  assemblePremarket,
  clockPmSessionDate,
  emptyPremarketQuote,
  isPremarketWindow,
  nasdaqSymbolSupported,
  parseNasdaqExtended,
  parseYahooPremarketChart,
  type DailyShareBar,
  type PremarketQuote,
  type YahooPmBar,
} from '../src/lib/premarket.ts'
import { isRegularSession } from '../src/lib/rvolTod.ts'

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'

/** Same browser headers as server/intradayVolume.ts. */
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
  quote: PremarketQuote
}

interface SymbolOutcome {
  quote: PremarketQuote
  failed: boolean
}

const cache = new Map<string, CacheEntry>()

export function clearPremarketCache(): void {
  cache.clear()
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

async function fetchJsonRetry(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  stats: { http429: number },
  sleep: (ms: number) => Promise<void>,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const attempts = PREMARKET_CONFIG.retries + 1
  let last: Error | null = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal.aborted) throw abortError()
    if (attempt > 0) {
      const delay =
        PREMARKET_CONFIG.backoffMs[attempt - 1] ??
        PREMARKET_CONFIG.backoffMs[PREMARKET_CONFIG.backoffMs.length - 1]
      await sleep(delay)
      if (signal.aborted) throw abortError()
    }
    try {
      const res = await fetchImpl(url, { headers, signal })
      if (res.status === 429) stats.http429 += 1
      if (retryableStatus(res.status)) {
        last = httpError(res.status, url)
        continue
      }
      if (!res.ok) throw httpError(res.status, url)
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
  stats: { http429: number },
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

function readCache(symbol: string, nowMs: number, clockDate: string): PremarketQuote | null {
  const entry = cache.get(symbol)
  if (!entry || entry.clockSessionDate !== clockDate) return null
  const age = nowMs - entry.fetchedAt
  if (isPremarketWindow(nowMs)) {
    return age < PREMARKET_CONFIG.liveTtlMs ? entry.quote : null
  }
  if (age >= PREMARKET_CONFIG.finalTtlMs) return null
  // During the cash session the open gap still needs a chart call until it is known.
  if (isRegularSession(nowMs) && !entry.openGapKnown) return null
  return entry.quote
}

function remember(symbol: string, nowMs: number, clockDate: string, quote: PremarketQuote): void {
  cache.set(symbol, {
    clockSessionDate: clockDate,
    fetchedAt: nowMs,
    openGapKnown: quote.openGapPct != null,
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
  stats: { http429: number },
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
  try {
    chartBars = await fetchChart(symbol, signal, stats, sleep, fetchImpl)
  } catch (err) {
    if (isAbort(err) || signal.aborted) throw isAbort(err) ? err : abortError()
    chartFailed = true
    chartBars = null
  }

  let nasdaqVolume: number | null = null
  let nasdaqFailed = false
  if (nasdaqSymbolSupported(symbol)) {
    if (PREMARKET_CONFIG.gapMs > 0) await sleep(PREMARKET_CONFIG.gapMs)
    if (signal.aborted) throw abortError()
    try {
      const raw = await fetchJsonRetry(nasdaqUrl(symbol), NASDAQ_HEADERS, signal, stats, sleep, fetchImpl)
      const parsed = parseNasdaqExtended(raw)
      nasdaqVolume = parsed.failed ? null : parsed.volume
      nasdaqFailed = parsed.failed
    } catch (err) {
      if (isAbort(err) || signal.aborted) throw isAbort(err) ? err : abortError()
      nasdaqFailed = true
    }
  }

  const quote = assemblePremarket({
    nowMs,
    chartBars,
    nasdaqVolume,
    dailyBars: input.dailyBars,
  })
  remember(symbol, nowMs, clockDate, quote)
  return { quote, failed: chartFailed || nasdaqFailed }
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
  const stats = { http429: 0 }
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
  let failed = 0
  let volumeDateAssumed = 0
  for (const row of requested) {
    const outcome = out.get(row.symbol) ?? { quote: emptyPremarketQuote(), failed: true }
    quotes.set(row.symbol, outcome.quote)
    if (outcome.quote.pmGapPct != null) gapOk += 1
    if (outcome.quote.pmVolume != null) volumeOk += 1
    if (outcome.quote.volumeDateAssumed) volumeDateAssumed += 1
    if (outcome.failed || !out.has(row.symbol)) failed += 1
  }

  const meta: PremarketMeta = {
    attempted: requested.length,
    gapOk,
    volumeOk,
    failed,
    http429: stats.http429,
    source: PREMARKET_CONFIG.source,
    sessionDate: clockDate,
    live,
    durationMs: Date.now() - started,
    volumeDateAssumed,
  }
  const line = JSON.stringify({
    premarket: 'done',
    attempted: meta.attempted,
    gapOk: meta.gapOk,
    volumeOk: meta.volumeOk,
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
