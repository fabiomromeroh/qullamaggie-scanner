/**
 * Server-side market data helpers for Vite middleware.
 * Cascade: Finnhub (official free tier) → Yahoo Finance (unofficial) → Stooq (public CSV).
 * API key stays on the server via process.env / .env — never sent to the browser.
 *
 * Note: Finnhub free tier often allows /quote but not /stock/candle. In that case the
 * Finnhub step uses Finnhub quote + Yahoo daily bars (still preferred over full Yahoo-only).
 *
 * In-memory snapshot cache (default 10 min) keeps broad scans Finnhub free-tier friendly.
 * A definite Yahoo no-data answer (404, empty chart, or fewer than 25 bars) stops
 * the cascade and is negative-cached. 429, 5xx, timeouts, and other provider
 * failures are not cached.
 */
import { encodeDashboardWire } from '../src/lib/dashboardWire.ts'
import { attachThemes } from './themeMembers.ts'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolvePrevClose } from '../src/lib/prevClose.ts'
import { getBarsForSymbol } from './marketBars.ts'
import { getQuoteForSymbol } from './marketQuote.ts'
import { getIdeaForSymbol } from './ideaLookup.ts'
import { matchMarketSymbolRoute, parseIdeaLookupSymbol, parseMarketSymbol } from './marketSymbol.ts'
import {
  getScanRuntimeStatus,
  isSlotFresh,
  loadScanCache,
  loadScanSlot,
  payloadScanPeriod,
  type ScanCachePayload,
} from './scanCache.ts'
import { DEFAULT_GROUP_PERIOD, parseGroupPeriod } from '../src/lib/groupPeriod.ts'
import { parseScanSourceParam, type ScanSource } from '../src/lib/scanSource.ts'
import { kickScanOnBoot, triggerScan, triggerSlotScan } from './scanEngine.ts'
import type { GroupPeriod } from '../src/types/index.ts'
import {
  scanServeFlags,
  snapshotRestoreInFlight,
  startSnapshotRestore,
  waitForSnapshotRestore,
} from './scanSnapshotStore.ts'
import { fetchTickerNews } from './tickerNews.ts'
import { mergeCatalystIntoIdeas, scheduleCatalystEnrichment } from './catalystService.ts'
import { applySetupGrades } from '../src/lib/setupGrade.ts'
import { fetchTickerProfile } from './tickerProfile.ts'

export interface DailyBar {
  t: number
  o: number
  h: number
  l: number
  c: number
  v: number
}

export interface SymbolSnapshot {
  symbol: string
  name?: string
  price: number
  prevClose: number
  bars: DailyBar[]
  /** Unix seconds of `price` when the provider reports it. */
  regularMarketTime?: number
  gmtoffset?: number
  exchangeTimezoneName?: string
  provider: 'finnhub' | 'finnhub+yahoo' | 'yahoo' | 'stooq'
}

function loadDotEnv(): void {
  const envPath = resolve(process.cwd(), '.env')
  if (!existsSync(envPath)) return
  const text = readFileSync(envPath, 'utf8')
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) process.env[key] = val
  }
}

loadDotEnv()

export function getFinnhubKey(): string | undefined {
  const key =
    process.env.FINNHUB_API_KEY?.trim() ||
    process.env.VITE_FINNHUB_API_KEY?.trim()
  return key || undefined
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://finance.yahoo.com/',
  Origin: 'https://finance.yahoo.com',
}

/**
 * Definite Yahoo no-data (HTTP 404, empty chart, or fewer than 25 usable bars).
 * Transient failures — 429, 5xx, timeouts, network — stay plain Errors so they
 * are retried and never negative-cached.
 */
export class NoDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NoDataError'
  }
}

const DEFAULT_YAHOO_TIMEOUT_MS = 6_000
const DEFAULT_FINNHUB_TIMEOUT_MS = 6_000
const DEFAULT_STOOQ_TIMEOUT_MS = 4_000
const DEFAULT_NODATA_TTL_MS = 6 * 60 * 60 * 1000

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

function readEnvMs(name: string, fallback: number, allowZero: boolean): number {
  const raw = process.env[name]
  if (raw == null || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  if (allowZero ? n < 0 : n <= 0) return fallback
  return n
}

/** Read at call time so tests can override timeouts and the negative-cache TTL. */
function timeoutMsForUrl(url: string): number | null {
  if (url.includes('finance.yahoo.com')) {
    return readEnvMs('MARKET_YAHOO_TIMEOUT_MS', DEFAULT_YAHOO_TIMEOUT_MS, false)
  }
  if (url.includes('finnhub.io')) {
    return readEnvMs('MARKET_FINNHUB_TIMEOUT_MS', DEFAULT_FINNHUB_TIMEOUT_MS, false)
  }
  if (url.includes('stooq.com') || url.includes('stooq.pl')) {
    return readEnvMs('MARKET_STOOQ_TIMEOUT_MS', DEFAULT_STOOQ_TIMEOUT_MS, false)
  }
  return null
}

function noDataTtlMs(): number {
  return readEnvMs('MARKET_NODATA_TTL_MS', DEFAULT_NODATA_TTL_MS, true)
}

function formatNoDataTtl(ms: number): string {
  const hours = ms / 3_600_000
  if (Number.isInteger(hours)) return `${hours}h`
  if (hours >= 1) return `${Math.round(hours * 10) / 10}h`
  return `${Math.round(hours)}h`
}

function yahooRateLimitLabel(url: string): string {
  const match = /\/chart\/([^/?#]+)/.exec(url)
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1])
    } catch {
      return match[1]
    }
  }
  return url.split('?')[0] || url
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const isYahoo = url.includes('finance.yahoo.com')
  const attempts = isYahoo ? 3 : 1
  let lastErr: Error | null = null

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(500 * attempt)
    try {
      const timeoutMs = timeoutMsForUrl(url)
      const res = await fetch(url, {
        ...init,
        headers: {
          ...BROWSER_HEADERS,
          ...(init?.headers ?? {}),
        },
        signal: timeoutMs != null ? AbortSignal.timeout(timeoutMs) : init?.signal,
      })
      // A Yahoo 404 is a definite miss. Do not burn the other attempts or host.
      if (isYahoo && res.status === 404) {
        throw new NoDataError(`HTTP 404 (${url.split('?')[0]})`)
      }
      if (res.status === 429 && isYahoo) {
        console.warn(
          `[market] Yahoo 429 rate-limited ${yahooRateLimitLabel(url)} (attempt ${attempt + 1}/${attempts})`,
        )
        lastErr = new Error(`HTTP 429 (${url.split('?')[0]})`)
        continue
      }
      if (!res.ok) {
        let detail = ''
        try {
          const body = (await res.json()) as { error?: string }
          if (body.error) detail = `: ${body.error}`
        } catch {
          /* ignore */
        }
        throw new Error(`HTTP ${res.status}${detail} (${url.split('?')[0]})`)
      }
      return await res.json()
    } catch (err) {
      if (err instanceof NoDataError) throw err
      lastErr = err instanceof Error ? err : new Error(String(err))
      if (!isYahoo) throw lastErr
    }
  }
  throw lastErr ?? new Error('fetchJson failed')
}

async function fetchText(url: string): Promise<string> {
  const timeoutMs =
    timeoutMsForUrl(url) ?? readEnvMs('MARKET_STOOQ_TIMEOUT_MS', DEFAULT_STOOQ_TIMEOUT_MS, false)
  const res = await fetch(url, {
    headers: {
      ...BROWSER_HEADERS,
      Accept: 'text/csv,text/plain,*/*',
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

async function finnhubQuote(
  symbol: string,
  token: string,
): Promise<{ c: number; pc: number }> {
  const quote = (await fetchJson(
    `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(token)}`,
  )) as { c?: number; pc?: number }

  if (typeof quote.c !== 'number' || !(quote.c > 0)) {
    throw new Error(`Finnhub quote empty for ${symbol}`)
  }
  return {
    c: quote.c,
    pc: typeof quote.pc === 'number' && quote.pc > 0 ? quote.pc : quote.c,
  }
}

async function finnhubCandles(symbol: string, token: string): Promise<DailyBar[]> {
  const to = nowSec()
  const from = to - 400 * 86400
  const candle = (await fetchJson(
    `https://finnhub.io/api/v1/stock/candle?symbol=${encodeURIComponent(symbol)}&resolution=D&from=${from}&to=${to}&token=${encodeURIComponent(token)}`,
  )) as {
    s?: string
    t?: number[]
    o?: number[]
    h?: number[]
    l?: number[]
    c?: number[]
    v?: number[]
    error?: string
  }

  if (candle.error) throw new Error(candle.error)
  if (candle.s !== 'ok' || !candle.t?.length || !candle.c?.length) {
    throw new Error(`Finnhub candle unavailable (s=${candle.s ?? 'missing'})`)
  }

  return candle.t.map((t, i) => ({
    t,
    o: candle.o![i]!,
    h: candle.h![i]!,
    l: candle.l![i]!,
    c: candle.c![i]!,
    v: candle.v![i] ?? 0,
  }))
}

export function parseYahooChart(
  raw: unknown,
  symbol: string,
  range = '1y',
): {
  bars: DailyBar[]
  name?: string
  price: number
  prevClose: number
  regularMarketTime?: number
  gmtoffset?: number
  exchangeTimezoneName?: string
} {
  const data = raw as {
    chart?: {
      result?: Array<{
        meta?: {
          shortName?: string
          longName?: string
          regularMarketPrice?: number
          chartPreviousClose?: number
          previousClose?: number
          regularMarketTime?: number
          gmtoffset?: number
          exchangeTimezoneName?: string
          currentTradingPeriod?: {
            regular?: { start?: number; end?: number; gmtoffset?: number }
          }
        }
        timestamp?: number[]
        indicators?: {
          quote?: Array<{
            open?: (number | null)[]
            high?: (number | null)[]
            low?: (number | null)[]
            close?: (number | null)[]
            volume?: (number | null)[]
          }>
        }
      }>
    }
  }

  const result = data.chart?.result?.[0]
  if (!result?.timestamp?.length) {
    throw new NoDataError(`Yahoo chart empty for ${symbol}`)
  }
  const q = result.indicators?.quote?.[0]
  if (!q?.close?.length) throw new NoDataError(`Yahoo quote arrays missing for ${symbol}`)

  const bars: DailyBar[] = []
  for (let i = 0; i < result.timestamp.length; i++) {
    const c = q.close[i]
    if (c == null || !Number.isFinite(c)) continue
    bars.push({
      t: result.timestamp[i]!,
      o: q.open?.[i] ?? c,
      h: q.high?.[i] ?? c,
      l: q.low?.[i] ?? c,
      c,
      v: q.volume?.[i] ?? 0,
    })
  }
  if (bars.length < 25) throw new NoDataError(`Yahoo insufficient bars for ${symbol}`)

  const last = bars[bars.length - 1]!
  const meta = result.meta ?? {}
  const price =
    typeof meta.regularMarketPrice === 'number' && meta.regularMarketPrice > 0
      ? meta.regularMarketPrice
      : last.c
  const prevClose =
    resolvePrevClose({
      bars,
      price,
      metaPreviousClose: meta.previousClose,
      metaChartPreviousClose: meta.chartPreviousClose,
      range,
      regularMarketTime: meta.regularMarketTime,
      gmtoffset: meta.gmtoffset,
      exchangeTimezoneName: meta.exchangeTimezoneName,
      currentTradingPeriod: meta.currentTradingPeriod,
    }) ?? (bars.length > 1 ? bars[bars.length - 2]!.c : last.c)

  return {
    bars,
    name: meta.longName || meta.shortName,
    price,
    prevClose,
    regularMarketTime:
      typeof meta.regularMarketTime === 'number' ? meta.regularMarketTime : undefined,
    gmtoffset: typeof meta.gmtoffset === 'number' ? meta.gmtoffset : undefined,
    exchangeTimezoneName: meta.exchangeTimezoneName,
  }
}

async function yahooChart(symbol: string): Promise<ReturnType<typeof parseYahooChart>> {
  // Unofficial Yahoo Finance chart endpoints — may break without notice.
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']
  const errors: string[] = []
  for (const host of hosts) {
    const url =
      `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}` +
      `?interval=1d&range=1y&includePrePost=false`
    try {
      const raw = await fetchJson(url)
      return parseYahooChart(raw, symbol, '1y')
    } catch (err) {
      // The host answered definitively. Do not join this into a string or try query2.
      if (err instanceof NoDataError) throw err
      errors.push(`${host}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  throw new Error(errors.join('; '))
}

function prevCloseForSnapshot(
  bars: DailyBar[],
  price: number,
  metaPreviousClose: number | null | undefined,
  clock?: {
    regularMarketTime?: number
    gmtoffset?: number
    exchangeTimezoneName?: string
  },
): number {
  const resolved = resolvePrevClose({
    bars,
    price,
    metaPreviousClose,
    // Daily history is not a 1d chart; chartPreviousClose must not be used here.
    range: '1y',
    regularMarketTime: clock?.regularMarketTime,
    gmtoffset: clock?.gmtoffset,
    exchangeTimezoneName: clock?.exchangeTimezoneName,
  })
  if (resolved != null && resolved > 0) return resolved
  const prior = bars.length > 1 ? bars[bars.length - 2]!.c : price
  return prior > 0 ? prior : price
}

async function fromFinnhub(symbol: string, token: string): Promise<SymbolSnapshot> {
  const quote = await finnhubQuote(symbol, token)
  // quote.pc is Finnhub's prior-session close. The helper keeps it when it
  // agrees with the bars and drops it when it does not.
  const clock = {
    regularMarketTime: nowSec(),
    exchangeTimezoneName: 'America/New_York',
  }

  try {
    const bars = await finnhubCandles(symbol, token)
    return {
      symbol,
      price: quote.c,
      prevClose: prevCloseForSnapshot(bars, quote.c, quote.pc, clock),
      bars,
      ...clock,
      provider: 'finnhub',
    }
  } catch {
    // Free tier often blocks candles — keep Finnhub quote, fill bars from Yahoo.
    const y = await yahooChart(symbol)
    const yClock = {
      regularMarketTime: y.regularMarketTime ?? clock.regularMarketTime,
      gmtoffset: y.gmtoffset,
      exchangeTimezoneName: y.exchangeTimezoneName ?? clock.exchangeTimezoneName,
    }
    return {
      symbol,
      name: y.name,
      price: quote.c,
      prevClose: prevCloseForSnapshot(y.bars, quote.c, quote.pc, yClock),
      bars: y.bars,
      ...yClock,
      provider: 'finnhub+yahoo',
    }
  }
}

async function fromYahoo(symbol: string): Promise<SymbolSnapshot> {
  const y = await yahooChart(symbol)
  return {
    symbol,
    name: y.name,
    price: y.price,
    prevClose: y.prevClose,
    bars: y.bars,
    regularMarketTime: y.regularMarketTime,
    gmtoffset: y.gmtoffset,
    exchangeTimezoneName: y.exchangeTimezoneName,
    provider: 'yahoo',
  }
}

async function fromStooq(symbol: string): Promise<SymbolSnapshot> {
  // Public Stooq daily CSV (unofficial / free). US tickers use .us suffix.
  const stooqSym = `${symbol.toLowerCase()}.us`
  const urls = [
    `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSym)}&i=d`,
    `https://stooq.pl/q/d/l/?s=${encodeURIComponent(stooqSym)}&i=d`,
  ]
  let text = ''
  const errors: string[] = []
  for (const url of urls) {
    try {
      text = await fetchText(url)
      break
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }
  if (!text) throw new Error(`Stooq fetch failed: ${errors.join('; ')}`)

  const lines = text.trim().split(/\r?\n/)
  if (lines.length < 30 || !lines[0]!.toLowerCase().includes('date')) {
    throw new Error(`Stooq CSV unusable for ${symbol}`)
  }

  const bars: DailyBar[] = []
  for (const line of lines.slice(1)) {
    const [date, o, h, l, c, v] = line.split(',')
    if (!date || !c || c === 'null') continue
    const close = Number(c)
    if (!Number.isFinite(close)) continue
    const t = Math.floor(new Date(`${date}T20:00:00Z`).getTime() / 1000)
    bars.push({
      t,
      o: Number(o) || close,
      h: Number(h) || close,
      l: Number(l) || close,
      c: close,
      v: Number(v) || 0,
    })
  }
  const sliced = bars.slice(-280)
  if (sliced.length < 25) throw new Error(`Stooq insufficient bars for ${symbol}`)

  const last = sliced[sliced.length - 1]!
  return {
    symbol,
    price: last.c,
    prevClose: prevCloseForSnapshot(sliced, last.c, undefined, {
      exchangeTimezoneName: 'America/New_York',
    }),
    bars: sliced,
    exchangeTimezoneName: 'America/New_York',
    provider: 'stooq',
  }
}


/** TTL cache for snapshots — broad SCAN_UNIVERSE refreshes reuse within window. */
const SNAPSHOT_CACHE_TTL_MS = Number(process.env.MARKET_CACHE_TTL_MS || 10 * 60 * 1000)
const snapshotCache = new Map<string, { at: number; snap: SymbolSnapshot }>()

/**
 * Definite no-data only. Checked on the scan path (`preferYahoo`) and written
 * from every call. Entries expire lazily. 429, 5xx, timeouts, and Finnhub or
 * Stooq failures are never stored here.
 */
const negativeCache = new Map<string, { at: number; reason: string }>()

function getCachedSnapshot(symbol: string): SymbolSnapshot | null {
  const hit = snapshotCache.get(symbol)
  if (!hit) return null
  if (Date.now() - hit.at > SNAPSHOT_CACHE_TTL_MS) {
    snapshotCache.delete(symbol)
    return null
  }
  return hit.snap
}

function setCachedSnapshot(symbol: string, snap: SymbolSnapshot): void {
  snapshotCache.set(symbol, { at: Date.now(), snap })
  negativeCache.delete(symbol)
}

function getNegativeEntry(symbol: string): { at: number; reason: string } | null {
  const hit = negativeCache.get(symbol)
  if (!hit) return null
  if (Date.now() - hit.at >= noDataTtlMs()) {
    negativeCache.delete(symbol)
    return null
  }
  return hit
}

function rememberNoData(symbol: string, reason: string): void {
  negativeCache.set(symbol, { at: Date.now(), reason })
  console.warn(
    `[market] no data for ${symbol} \u2014 negative-cached ${formatNoDataTtl(noDataTtlMs())}: ${reason}`,
  )
}

/** True when a fresh positive snapshot or a fresh negative entry can answer without a fetch. */
export function isSnapshotServedLocally(symbol: string): boolean {
  const sym = symbol.trim().toUpperCase()
  return getCachedSnapshot(sym) != null || getNegativeEntry(sym) != null
}

/** Test hook. Clears the positive snapshot cache and the negative no-data cache. */
export function resetSnapshotCaches(): void {
  snapshotCache.clear()
  negativeCache.clear()
}

export function getNegativeCacheSize(): number {
  const now = Date.now()
  const ttl = noDataTtlMs()
  for (const [sym, hit] of negativeCache) {
    if (now - hit.at >= ttl) negativeCache.delete(sym)
  }
  return negativeCache.size
}

export async function fetchSymbolSnapshot(
  symbol: string,
  opts?: { preferYahoo?: boolean },
): Promise<SymbolSnapshot> {
  const sym = symbol.trim().toUpperCase()
  const cached = getCachedSnapshot(sym)
  if (cached) return cached

  const preferYahoo = Boolean(opts?.preferYahoo)
  // Interactive single-ticker lookups (preferYahoo false) always go live.
  if (preferYahoo) {
    const neg = getNegativeEntry(sym)
    if (neg) throw new Error(`No data for ${sym} (cached ${neg.reason})`)
  }

  const errors: string[] = []
  const key = getFinnhubKey()

  const tryYahoo = async () => {
    const snap = await fromYahoo(sym)
    setCachedSnapshot(sym, snap)
    return snap
  }
  const tryFinnhub = async () => {
    if (!key) throw new Error('no API key (FINNHUB_API_KEY)')
    const snap = await fromFinnhub(sym, key)
    setCachedSnapshot(sym, snap)
    return snap
  }
  const tryStooq = async () => {
    const snap = await fromStooq(sym)
    setCachedSnapshot(sym, snap)
    return snap
  }

  const order = preferYahoo
    ? ([['yahoo', tryYahoo], ['finnhub', tryFinnhub], ['stooq', tryStooq]] as const)
    : ([['finnhub', tryFinnhub], ['yahoo', tryYahoo], ['stooq', tryStooq]] as const)

  for (const [label, fn] of order) {
    try {
      return await fn()
    } catch (err) {
      // Yahoo (including the Finnhub-quote + Yahoo-bars path) said there is no data.
      // Skip every provider not yet tried and remember the symbol.
      if (err instanceof NoDataError) {
        rememberNoData(sym, err.message)
        throw new Error(`No data for ${sym}: ${err.message}`)
      }
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  throw new Error(`All providers failed for ${sym}: ${errors.join('; ')}`)
}


// ---------------------------------------------------------------------------
// Earnings calendar (Finnhub → Nasdaq → clear). Cached aggressively.
// ---------------------------------------------------------------------------

export interface EarningsInfo {
  symbol: string
  earningsDate: string | null
  provider: 'finnhub' | 'nasdaq' | 'none'
}

const EARNINGS_CACHE_TTL_MS = Number(process.env.EARNINGS_CACHE_TTL_MS || 6 * 60 * 60 * 1000)
const earningsBySymbol = new Map<string, { at: number; info: EarningsInfo }>()
let calendarMapCache: { at: number; map: Map<string, string> } | null = null

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10)
}

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function getCachedEarnings(symbol: string): EarningsInfo | null {
  const hit = earningsBySymbol.get(symbol)
  if (!hit) return null
  if (Date.now() - hit.at > EARNINGS_CACHE_TTL_MS) {
    earningsBySymbol.delete(symbol)
    return null
  }
  return hit.info
}

function setCachedEarnings(info: EarningsInfo): void {
  earningsBySymbol.set(info.symbol, { at: Date.now(), info })
}

async function finnhubEarningsForSymbol(
  symbol: string,
  token: string,
): Promise<string | null> {
  const from = todayIsoUtc()
  const to = addDaysIso(from, 90)
  const raw = (await fetchJson(
    `https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${to}&symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(token)}`,
  )) as { earningsCalendar?: Array<{ symbol?: string; date?: string }> }
  const rows = (raw.earningsCalendar ?? [])
    .filter((r) => (r.symbol ?? '').toUpperCase() === symbol && r.date)
    .map((r) => r.date!)
    .sort()
  return rows[0] ?? null
}

/** Fetch Finnhub earnings calendar in ~14-day chunks; build symbol→next date map. */
async function finnhubEarningsCalendarMap(token: string): Promise<Map<string, string>> {
  if (calendarMapCache && Date.now() - calendarMapCache.at < EARNINGS_CACHE_TTL_MS) {
    return calendarMapCache.map
  }
  const map = new Map<string, string>()
  const from0 = todayIsoUtc()
  const chunk = 14
  const horizon = 90
  for (let offset = 0; offset < horizon; offset += chunk) {
    const from = addDaysIso(from0, offset)
    const to = addDaysIso(from0, Math.min(offset + chunk - 1, horizon))
    try {
      const raw = (await fetchJson(
        `https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${to}&token=${encodeURIComponent(token)}`,
      )) as { earningsCalendar?: Array<{ symbol?: string; date?: string }> }
      for (const row of raw.earningsCalendar ?? []) {
        const sym = (row.symbol ?? '').toUpperCase()
        const date = row.date
        if (!sym || !date) continue
        const prev = map.get(sym)
        if (!prev || date < prev) map.set(sym, date)
      }
    } catch {
      // Chunk failure — keep what we have
    }
    await sleep(80)
  }
  calendarMapCache = { at: Date.now(), map }
  return map
}

async function nasdaqEarningsForSymbol(symbol: string): Promise<string | null> {
  // Walk next ~10 calendar days of Nasdaq earnings calendar (public JSON).
  const from0 = todayIsoUtc()
  for (let i = 0; i < 12; i++) {
    const date = addDaysIso(from0, i)
    try {
      const raw = (await fetchJson(
        `https://api.nasdaq.com/api/calendar/earnings?date=${date}`,
        {
          headers: {
            Accept: 'application/json,text/plain,*/*',
            'User-Agent': BROWSER_UA,
            Origin: 'https://www.nasdaq.com',
            Referer: 'https://www.nasdaq.com/',
          },
        },
      )) as {
        data?: { rows?: Array<{ symbol?: string }> | null }
      }
      const rows = raw.data?.rows ?? []
      for (const row of rows) {
        if ((row.symbol ?? '').toUpperCase() === symbol) return date
      }
    } catch {
      /* try next day */
    }
    await sleep(40)
  }
  return null
}

export async function fetchEarningsForSymbol(symbol: string): Promise<EarningsInfo> {
  const sym = symbol.trim().toUpperCase()
  const cached = getCachedEarnings(sym)
  if (cached) return cached

  const key = getFinnhubKey()
  const errors: string[] = []

  if (key) {
    try {
      const map = await finnhubEarningsCalendarMap(key)
      if (map.has(sym)) {
        const info: EarningsInfo = {
          symbol: sym,
          earningsDate: map.get(sym)!,
          provider: 'finnhub',
        }
        setCachedEarnings(info)
        return info
      }
      // Not in map — confirm with symbol-specific call (may still find date)
      try {
        const date = await finnhubEarningsForSymbol(sym, key)
        const info: EarningsInfo = {
          symbol: sym,
          earningsDate: date,
          provider: date ? 'finnhub' : 'none',
        }
        setCachedEarnings(info)
        return info
      } catch (err) {
        errors.push(`finnhub-symbol: ${err instanceof Error ? err.message : String(err)}`)
      }
    } catch (err) {
      errors.push(`finnhub-map: ${err instanceof Error ? err.message : String(err)}`)
    }
  } else {
    errors.push('finnhub: no API key')
  }

  try {
    const date = await nasdaqEarningsForSymbol(sym)
    const info: EarningsInfo = {
      symbol: sym,
      earningsDate: date,
      provider: date ? 'nasdaq' : 'none',
    }
    setCachedEarnings(info)
    return info
  } catch (err) {
    errors.push(`nasdaq: ${err instanceof Error ? err.message : String(err)}`)
  }

  const info: EarningsInfo = { symbol: sym, earningsDate: null, provider: 'none' }
  setCachedEarnings(info)
  return info
}

/** Batch earnings lookup — uses Finnhub calendar map when possible. */
export async function fetchEarningsBatch(symbols: string[]): Promise<EarningsInfo[]> {
  const uniq = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))]
  const key = getFinnhubKey()
  let map: Map<string, string> | null = null
  if (key) {
    try {
      map = await finnhubEarningsCalendarMap(key)
    } catch {
      map = null
    }
  }

  const out: EarningsInfo[] = []
  for (const sym of uniq) {
    const cached = getCachedEarnings(sym)
    if (cached) {
      out.push(cached)
      continue
    }
    if (map && map.has(sym)) {
      const info: EarningsInfo = {
        symbol: sym,
        earningsDate: map.get(sym)!,
        provider: 'finnhub',
      }
      setCachedEarnings(info)
      out.push(info)
      continue
    }
    // Known absent from Finnhub window → clear without Nasdaq (keeps scan fast)
    if (map) {
      const info: EarningsInfo = { symbol: sym, earningsDate: null, provider: 'none' }
      setCachedEarnings(info)
      out.push(info)
      continue
    }
    out.push(await fetchEarningsForSymbol(sym))
  }
  return out
}

type SlotQuery =
  | { ok: true; legacy: true }
  | { ok: true; legacy: false; source: ScanSource; period: GroupPeriod }
  | { ok: false; error: string }

/**
 * No source and no period: legacy active cache (old clients during a deploy).
 * Either param present: that slot, with groups / 1m filling in the one that was omitted.
 */
function readSlotQuery(url: URL): SlotQuery {
  const rawSource = url.searchParams.get('source')
  const rawPeriod = url.searchParams.get('period')
  const hasSource = rawSource != null && rawSource.trim() !== ''
  const hasPeriod = rawPeriod != null && rawPeriod.trim() !== ''
  if (!hasSource && !hasPeriod) return { ok: true, legacy: true }
  let source: ScanSource = 'groups'
  if (hasSource) {
    const parsed = parseScanSourceParam(rawSource)
    if (!parsed) return { ok: false, error: 'source must be groups or themes' }
    source = parsed
  }
  let period = DEFAULT_GROUP_PERIOD
  if (hasPeriod) {
    const parsed = parseGroupPeriod(rawPeriod)
    if (!parsed) return { ok: false, error: 'period must be one of 1d, 1w, 1m, 3m, 6m' }
    period = parsed
  }
  return { ok: true, legacy: false, source, period }
}

function writeDashboard(
  res: { statusCode: number; end: (body?: string) => void },
  cache: ScanCachePayload,
  extra?: { servedPeriodMismatch?: boolean },
): void {
  const { meta, ...dashboard } = cache
  const merged = mergeCatalystIntoIdeas(dashboard.ideas ?? [])
  scheduleCatalystEnrichment(dashboard.ideas ?? [])
  const serveFlags = scanServeFlags(cache)
  const servedPeriodMismatch = Boolean(extra?.servedPeriodMismatch)
  res.statusCode = 200
  res.end(
    JSON.stringify(
      encodeDashboardWire({
        ...dashboard,
        ideas: applySetupGrades(attachThemes(merged.ideas)),
        catalystMeta: merged.meta,
        stage1Source: meta?.stage1Source,
        leadingGroupsMeta: meta?.leadingGroupsMeta ?? null,
        leadingThemesMeta: meta?.leadingThemesMeta ?? null,
        stage1Count: meta?.stage1Count,
        stage15Count: meta?.stage15Count,
        shortlistCount: meta?.shortlistCount,
        scoredCount: meta?.scoredCount,
        aboveBothSmaCount: meta?.aboveBothSmaCount,
        emergencyFallback: meta?.emergencyFallback,
        scanDurationMs: meta?.scanDurationMs,
        stage1Filters: meta?.stage1Filters,
        stage15Filters: meta?.stage15Filters,
        stage15BelowSma200Count: meta?.stage15BelowSma200Count,
        stage15BelowSma50Count: meta?.stage15BelowSma50Count,
        stage15MissingSmaCount: meta?.stage15MissingSmaCount,
        scanFreshness: meta?.scanFreshness ?? null,
        restoredSnapshot: serveFlags.restoredSnapshot,
        servedStale: serveFlags.servedStale || servedPeriodMismatch,
        ...(servedPeriodMismatch ? { servedPeriodMismatch: true } : {}),
      }),
    ),
  )
}

function writeScanning(
  res: { statusCode: number; end: (body?: string) => void },
  status: ReturnType<typeof getScanRuntimeStatus>,
): void {
  res.statusCode = 202
  res.end(
    JSON.stringify({
      scanning: true,
      message: 'Scan cache empty — background scan started',
      scanFreshness: null,
      status,
    }),
  )
}

/**
 * One scan for this slot when it is missing, for a different period, or stale.
 * `ifStale` refuses a second start inside the freshness window. See `triggerSlotScan`.
 */
function kickSlotIfNeeded(reason: string, source: ScanSource, period: GroupPeriod): void {
  void triggerSlotScan(reason, source, period, { ifStale: true })
}

export function createMarketMiddleware() {
  return async function marketMiddleware(
    req: { url?: string; method?: string },
    res: {
      statusCode: number
      setHeader: (k: string, v: string) => void
      end: (body?: string) => void
    },
    next: () => void,
  ) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/market')) {
      next()
      return
    }

    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')

    try {
      if (url.pathname === '/api/market/health') {
        const key = getFinnhubKey()
        res.statusCode = 200
        res.end(
          JSON.stringify({
            ok: true,
            finnhubKeyPresent: Boolean(key),
            finnhubKeyLength: key ? key.length : 0,
            cascade: ['finnhub', 'yahoo', 'stooq'],
            earningsCascade: ['finnhub', 'nasdaq'],
            cacheTtlMs: SNAPSHOT_CACHE_TTL_MS,
            cacheSize: snapshotCache.size,
            earningsCacheSize: earningsBySymbol.size,
            earningsCacheTtlMs: EARNINGS_CACHE_TTL_MS,
          }),
        )
        return
      }

      if (url.pathname === '/api/market/snapshot') {
        const symbol = url.searchParams.get('symbol')
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'symbol query required' }))
          return
        }
        const snap = await fetchSymbolSnapshot(symbol)
        res.statusCode = 200
        res.end(JSON.stringify(snap))
        return
      }

      if (url.pathname === '/api/market/earnings') {
        const symbol = url.searchParams.get('symbol')
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'symbol query required' }))
          return
        }
        const info = await fetchEarningsForSymbol(symbol)
        res.statusCode = 200
        res.end(JSON.stringify(info))
        return
      }

      if (url.pathname === '/api/market/earnings/batch') {
        const raw = url.searchParams.get('symbols') ?? ''
        const symbols = raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        if (!symbols.length) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'symbols query required (comma-separated)' }))
          return
        }
        const capped = symbols.slice(0, 200)
        const rows = await fetchEarningsBatch(capped)
        res.statusCode = 200
        res.end(JSON.stringify({ results: rows }))
        return
      }


      if (url.pathname === '/api/market/dashboard') {
        const slotQuery = readSlotQuery(url)
        if (!slotQuery.ok) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: slotQuery.error }))
          return
        }
        if (slotQuery.legacy) {
          let cache = loadScanCache()
          if (!cache && snapshotRestoreInFlight()) {
            await waitForSnapshotRestore()
            cache = loadScanCache()
          }
          if (!cache) {
            void triggerScan('dashboard-miss')
            // 202 Accepted: scan kicked off — not a fatal error for the UI.
            writeScanning(res, getScanRuntimeStatus())
            return
          }
          writeDashboard(res, cache)
          return
        }

        const { source, period } = slotQuery
        let slot = loadScanSlot(source)
        if (!slot && snapshotRestoreInFlight()) {
          await waitForSnapshotRestore()
          slot = loadScanSlot(source)
        }
        const periodMatches = slot != null && payloadScanPeriod(slot) === period
        if (periodMatches && slot) {
          // Fresh slot: no scan. Stale slot: at most one scan per freshness window.
          if (!isSlotFresh(slot, period, Date.now(), source)) {
            kickSlotIfNeeded('dashboard-stale', source, period)
          }
          writeDashboard(res, slot)
          return
        }
        // Missing slot, or this source's slot is a different period. Keep those rows
        // when we have them, and start one scan for the requested pair.
        kickSlotIfNeeded(slot ? 'dashboard-period-mismatch' : 'dashboard-miss', source, period)
        if (slot) {
          writeDashboard(res, slot, { servedPeriodMismatch: true })
          return
        }
        writeScanning(res, getScanRuntimeStatus({ source, period }))
        return
      }

      if (url.pathname === '/api/market/scan/status') {
        const slotQuery = readSlotQuery(url)
        if (!slotQuery.ok) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: slotQuery.error }))
          return
        }
        const { getPrecomputeStatus } = await import('./scanPrecompute.ts')
        const runtime = slotQuery.legacy
          ? getScanRuntimeStatus()
          : getScanRuntimeStatus({ source: slotQuery.source, period: slotQuery.period })
        res.statusCode = 200
        res.end(JSON.stringify({ ...runtime, precompute: getPrecomputeStatus() }))
        return
      }

      if (
        (url.pathname === '/api/market/scan/refresh' ||
          url.pathname === '/api/market/scan/refresh/') &&
        (req.method === 'POST' || req.method === 'GET')
      ) {
        const slotQuery = readSlotQuery(url)
        if (!slotQuery.ok) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: slotQuery.error }))
          return
        }
        const reuseRaw = url.searchParams.get('reuse')
        const reuseFresh = reuseRaw != null && reuseRaw.trim().toLowerCase() === 'fresh'
        const result = slotQuery.legacy
          ? await triggerScan(
              'client-refresh',
              DEFAULT_GROUP_PERIOD,
              undefined,
              reuseFresh ? { reuseFresh: true } : undefined,
            )
          : await triggerSlotScan(
              'client-refresh',
              slotQuery.source,
              slotQuery.period,
              reuseFresh ? { reuseFresh: true } : undefined,
            )
        const statusDetail = slotQuery.legacy
          ? getScanRuntimeStatus()
          : getScanRuntimeStatus({ source: slotQuery.source, period: slotQuery.period })
        // served-cached and already-scanning are finished answers (200). A started scan is 202.
        res.statusCode =
          result.started && result.status !== 'already-scanning' ? 202 : 200
        res.end(JSON.stringify({ ...result, statusDetail }))
        return
      }

      if (url.pathname === '/api/market/themes' || url.pathname === '/api/market/themes/') {
        const rawThemePeriod = url.searchParams.get('period')
        let themePeriod = DEFAULT_GROUP_PERIOD
        if (rawThemePeriod != null && rawThemePeriod.trim()) {
          const parsed = parseGroupPeriod(rawThemePeriod)
          if (!parsed) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: 'period must be one of 1d, 1w, 1m, 3m, 6m' }))
            return
          }
          themePeriod = parsed
        }
        const { getThemesPerformance } = await import('./themePerformance.ts')
        const themes = getThemesPerformance(themePeriod)
        res.statusCode = 200
        res.end(JSON.stringify(themes))
        return
      }

      const barsRaw = matchMarketSymbolRoute(url.pathname, 'bars')
      if (barsRaw != null) {
        const symbol = parseMarketSymbol(barsRaw)
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Invalid symbol' }))
          return
        }
        const payload = await getBarsForSymbol(symbol, (sym) => fetchSymbolSnapshot(sym))
        res.statusCode = 200
        res.end(JSON.stringify(payload))
        return
      }

      const quoteRaw = matchMarketSymbolRoute(url.pathname, 'quote')
      if (quoteRaw != null) {
        const symbol = parseMarketSymbol(quoteRaw)
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Invalid symbol' }))
          return
        }
        const payload = await getQuoteForSymbol(symbol, (sym) => fetchSymbolSnapshot(sym))
        res.statusCode = 200
        res.end(JSON.stringify(payload))
        return
      }

      const ideaRaw = matchMarketSymbolRoute(url.pathname, 'idea')
      if (ideaRaw != null) {
        const symbol = parseIdeaLookupSymbol(ideaRaw)
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Invalid symbol' }))
          return
        }
        const payload = await getIdeaForSymbol(symbol)
        if (!payload.ok) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: payload.error }))
          return
        }
        res.statusCode = 200
        res.end(
          JSON.stringify({
            idea: payload.idea,
            outsideScan: true,
            asOf: payload.asOf,
          }),
        )
        return
      }

      const newsRaw = matchMarketSymbolRoute(url.pathname, 'news')
      if (newsRaw != null) {
        const symbol = parseMarketSymbol(newsRaw)
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Invalid symbol' }))
          return
        }
        const payload = await fetchTickerNews(symbol, getFinnhubKey())
        res.statusCode = 200
        res.end(JSON.stringify(payload))
        return
      }

      const profileRaw = matchMarketSymbolRoute(url.pathname, 'profile')
      if (profileRaw != null) {
        const symbol = parseMarketSymbol(profileRaw)
        if (!symbol) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Invalid symbol' }))
          return
        }
        const payload = await fetchTickerProfile(symbol, getFinnhubKey())
        res.statusCode = 200
        res.end(JSON.stringify(payload))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Not found' }))
    } catch (err) {
      res.statusCode = 502
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : 'Market proxy error',
        }),
      )
    }
  }
}

/** Call from prod server listen / Vite configureServer — not at import time. */
export function startBackgroundScanIfNeeded(): void {
  // Restore runs alongside the boot scan. A restored payload is stale, so
  // kickScanOnBoot still refreshes it instead of treating the cache as hot.
  void startSnapshotRestore()
  kickScanOnBoot()
}
