/**
 * Ticker modal API.
 *   GET /api/ticker/:sym/summary                 quote card + $Vol + ADR%
 *   GET /api/ticker/:sym/intraday?interval=1m|30m|1h
 *   GET /api/ticker/:sym/fundamentals            Yahoo quoteSummary fields
 *   GET /api/ticker/:sym/filings                 SEC EDGAR recent filings
 *   GET /api/ticker/:sym/earnings                SEC 8-K item 2.02 dates + Finnhub EPS
 * News stays on the scanner's /api/market/news/:symbol.
 */
import { adrPct, avgDollarVolume, buildTickerCikMap, parseRecentFilings, type FilingRow } from '../src/lib/tickerStats.ts'
import { resolveSummaryMarketCap } from '../src/lib/marketCapTag.ts'
import { finnhubToFundamentals } from '../src/lib/finnhubFundamentals.ts'
import { etParts } from '../src/lib/etTime.ts'
import {
  addIsoDays,
  buildTickerEarnings,
  earningsCacheTtlMs,
  EARNINGS_CACHE_TTL_MS,
  EARNINGS_RETRY_TTL_MS,
  emptyTickerEarnings,
  parseSecEarningsReleases,
  type EarningsRelease,
  type EarningsSourceHealth,
  type TickerEarnings,
} from '../src/lib/earningsEvents.ts'
import { fetchEarningsForSymbol, getFinnhubKey } from './marketProxy.ts'
import { fetchFinnhubMarketCap } from './tickerProfile.ts'
import { sendJson } from './pulseShared.ts'
import { createSymbolCache } from './ttlCache.ts'
import {
  getBatchQuotes,
  getDailySeries,
  getIntradayBars,
  getQuoteSummary,
  ttlMemo,
  type IntradayInterval,
} from './yahooClient.ts'

type MiniReq = { url?: string; method?: string }
type MiniRes = Parameters<typeof sendJson>[0]

const SYMBOL_RE = /^[A-Z0-9.^=-]{1,12}$/

export async function getTickerSummary(symbol: string) {
  const [quotes, series] = await Promise.all([
    getBatchQuotes([symbol]).catch(() => []),
    getDailySeries(symbol, '1y').catch(() => null),
  ])
  const q = quotes[0]
  if (!q && !series) throw new Error(`No data for ${symbol}`)
  const last = series?.bars[series.bars.length - 1]
  const price = q?.price ?? series!.price
  const prevClose = q?.prevClose ?? series?.prevClose
  let marketCap = resolveSummaryMarketCap(q?.marketCap)
  if (marketCap == null) {
    marketCap = resolveSummaryMarketCap(await fetchFinnhubMarketCap(symbol, getFinnhubKey()))
  }
  return {
    symbol,
    name: q?.name ?? series?.name,
    marketCap,
    quote: {
      price,
      prevClose: prevClose ?? null,
      change: prevClose ? price - prevClose : null,
      changePct: q?.changePct ?? (prevClose ? (price / prevClose - 1) * 100 : null),
      open: q?.open ?? last?.o ?? null,
      high: q?.high ?? last?.h ?? null,
      low: q?.low ?? last?.l ?? null,
      volume: q?.volume ?? last?.v ?? null,
      avgVolume: q?.avgVolume ?? null,
      marketCap,
    },
    adrPct: series ? adrPct(series.bars, 20) : null,
    dollarVolume20: series ? avgDollarVolume(series.bars, 20) : null,
    asOf: new Date().toISOString(),
    source: 'yahoo',
  }
}

function raw(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const r = (v as { raw?: unknown } | null | undefined)?.raw
  return typeof r === 'number' && Number.isFinite(r) ? r : null
}

const fundamentalsMemo = ttlMemo<object>(6 * 60 * 60 * 1000)

async function finnhubJson(path: string, token: string): Promise<unknown> {
  const res = await fetch(`https://finnhub.io/api/v1/${path}&token=${encodeURIComponent(token)}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Finnhub HTTP ${res.status}`)
  return res.json()
}

const FINNHUB_429_RETRY_MS = 500

/** One short retry when Finnhub rate-limits an earnings call. Other errors are not retried. */
async function finnhubEarningsJson(path: string, token: string): Promise<unknown> {
  try {
    return await finnhubJson(path, token)
  } catch (err) {
    const message = err instanceof Error ? err.message : ''
    if (!message.includes('HTTP 429')) throw err
    await new Promise((resolve) => setTimeout(resolve, FINNHUB_429_RETRY_MS))
    return finnhubJson(path, token)
  }
}

/** Finnhub free tier: profile2 + metric + earnings + earnings calendar (4 requests, cached 6h). */
export async function getFinnhubFundamentals(symbol: string) {
  const token = getFinnhubKey()
  if (!token) throw new Error('FINNHUB_API_KEY is not set')
  const sym = encodeURIComponent(symbol)
  const now = new Date()
  const from = now.toISOString().slice(0, 10)
  const to = new Date(now.getTime() + 200 * 86_400_000).toISOString().slice(0, 10)
  const [profile, metric, earnings, calendar] = await Promise.all([
    finnhubJson(`stock/profile2?symbol=${sym}`, token),
    finnhubJson(`stock/metric?symbol=${sym}&metric=all`, token).catch(() => null),
    finnhubJson(`stock/earnings?symbol=${sym}`, token).catch(() => null),
    finnhubJson(`calendar/earnings?symbol=${sym}&from=${from}&to=${to}`, token).catch(() => null),
  ])
  if (!profile || typeof profile !== 'object' || !(profile as { name?: unknown }).name) {
    throw new Error(`Finnhub has no profile for ${symbol}`)
  }
  return finnhubToFundamentals(symbol, profile, metric, earnings, calendar, now.toISOString())
}

/** Yahoo quoteSummary first; Finnhub when Yahoo's crumb is unavailable (e.g. HTTP 429 on Render). */
export function getFundamentals(symbol: string) {
  return fundamentalsMemo(symbol, async () => {
    try {
      return await getYahooFundamentals(symbol)
    } catch (yahooErr) {
      try {
        return await getFinnhubFundamentals(symbol)
      } catch (finnhubErr) {
        const y = yahooErr instanceof Error ? yahooErr.message : 'Yahoo failed'
        const f = finnhubErr instanceof Error ? finnhubErr.message : 'Finnhub failed'
        throw new Error(`Yahoo: ${y.slice(0, 120)} · Finnhub: ${f}`)
      }
    }
  })
}

async function getYahooFundamentals(symbol: string): Promise<object> {
  {
    const s = await getQuoteSummary(symbol, [
      'assetProfile',
      'price',
      'defaultKeyStatistics',
      'financialData',
      'calendarEvents',
      'earnings',
      'summaryDetail',
    ])
    const profile = (s.assetProfile ?? {}) as Record<string, unknown>
    const price = (s.price ?? {}) as Record<string, unknown>
    const stats = (s.defaultKeyStatistics ?? {}) as Record<string, unknown>
    const fin = (s.financialData ?? {}) as Record<string, unknown>
    const detail = (s.summaryDetail ?? {}) as Record<string, unknown>
    const cal = (s.calendarEvents ?? {}) as { earnings?: { earningsDate?: unknown[] } }
    const earnings = (s.earnings ?? {}) as {
      earningsChart?: { quarterly?: Array<{ date?: string; actual?: unknown; estimate?: unknown }> }
      financialsChart?: { quarterly?: Array<{ date?: string; revenue?: unknown; earnings?: unknown }> }
    }
    const pct = (v: unknown) => {
      const n = raw(v)
      return n == null ? null : n * 100
    }
    const nextEarnings = (cal.earnings?.earningsDate ?? [])
      .map((d) => raw(d))
      .filter((d): d is number => d != null)
      .sort((a, b) => a - b)[0]
    return {
      symbol,
      name: (price.longName as string) || (price.shortName as string) || null,
      sector: (profile.sector as string) || null,
      industry: (profile.industry as string) || null,
      country: (profile.country as string) || null,
      website: (profile.website as string) || null,
      employees: raw(profile.fullTimeEmployees),
      summary: (profile.longBusinessSummary as string) || null,
      marketCap: raw(price.marketCap) ?? raw(detail.marketCap),
      sharesOutstanding: raw(stats.sharesOutstanding),
      floatShares: raw(stats.floatShares),
      shortPctFloat: pct(stats.shortPercentOfFloat),
      shortRatio: raw(stats.shortRatio),
      heldByInstitutionsPct: pct(stats.heldPercentInstitutions),
      heldByInsidersPct: pct(stats.heldPercentInsiders),
      trailingPe: raw(detail.trailingPE),
      forwardPe: raw(detail.forwardPE) ?? raw(stats.forwardPE),
      revenueGrowthYoyPct: pct(fin.revenueGrowth),
      earningsGrowthYoyPct: pct(fin.earningsGrowth),
      grossMarginPct: pct(fin.grossMargins),
      operatingMarginPct: pct(fin.operatingMargins),
      totalRevenue: raw(fin.totalRevenue),
      nextEarningsDate: nextEarnings ? new Date(nextEarnings * 1000).toISOString().slice(0, 10) : null,
      quarterlyEps: (earnings.earningsChart?.quarterly ?? []).map((q) => ({
        period: q.date ?? '',
        actual: raw(q.actual),
        estimate: raw(q.estimate),
      })),
      quarterlyRevenue: (earnings.financialsChart?.quarterly ?? []).map((q) => ({
        period: q.date ?? '',
        revenue: raw(q.revenue),
        earnings: raw(q.earnings),
      })),
      source: 'yahoo',
    }
  }
}

/**
 * SEC asks automated clients to send a User-Agent naming the app and a contact
 * email. No contact is hard-coded: set SEC_EDGAR_USER_AGENT (e.g.
 * "qullamaggie-scanner you@example.com"). Without it the Filings tab only links to
 * the EDGAR company page (ticker lookup) instead of fetching.
 */
export function secUserAgent(): string | null {
  const ua = process.env.SEC_EDGAR_USER_AGENT?.trim()
  return ua ? ua : null
}

async function secJson(url: string, ua: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { 'User-Agent': ua, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`SEC HTTP ${res.status}`)
  return res.json()
}

const cikMapMemo = ttlMemo<Map<string, number>>(24 * 60 * 60 * 1000)
const filingsMemo = ttlMemo<FilingRow[]>(30 * 60 * 1000)

export function edgarBrowseUrl(symbol: string): string {
  return `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(symbol)}&owner=include&count=40`
}

export async function getFilings(symbol: string) {
  const ua = secUserAgent()
  const browseUrl = edgarBrowseUrl(symbol)
  if (!ua) {
    return {
      symbol,
      configured: false,
      browseUrl,
      filings: [] as FilingRow[],
      note: 'SEC_EDGAR_USER_AGENT is not set on the server (SEC requires an app name + contact email).',
    }
  }
  const map = await cikMapMemo('map', async () =>
    buildTickerCikMap(await secJson('https://www.sec.gov/files/company_tickers.json', ua)),
  )
  const cik = map.get(symbol) ?? map.get(symbol.replace(/\./g, '-'))
  if (!cik) return { symbol, configured: true, browseUrl, filings: [], note: 'No SEC CIK for this ticker (ETF, fund or foreign issuer?).' }
  const filings = await filingsMemo(symbol, async () =>
    parseRecentFilings(
      await secJson(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`, ua),
      cik,
    ),
  )
  return {
    symbol,
    configured: true,
    cik,
    browseUrl: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=&dateb=&owner=include&count=40`,
    filings,
  }
}

/**
 * SEC rejects a User-Agent with no email-shaped contact (the github fallback
 * 403s). The plain descriptive agent is only for this earnings route.
 * The Filings tab still requires SEC_EDGAR_USER_AGENT.
 */
const SEC_FALLBACK_UA = 'qullamaggie-scanner (github.com/fabiomromeroh/qullamaggie-scanner)'
const SEC_DESCRIPTIVE_UA = 'qullamaggie-scanner research@example.com'
const WWW_SEC = 'https://www.sec.gov'
const DATA_SEC = 'https://data.sec.gov'
const blockedSecUa = new Set<string>()
const submissionsMemo = ttlMemo<EarningsRelease[]>(12 * 60 * 60 * 1000)

interface CachedTickerEarnings {
  earnings: TickerEarnings
  health: EarningsSourceHealth
}

/** Complete results stay for 6h. A transient SEC or Finnhub miss is retried after a few minutes. */
const earningsCache = createSymbolCache<CachedTickerEarnings>({
  ttlMs: EARNINGS_CACHE_TTL_MS,
  negativeTtlMs: EARNINGS_RETRY_TTL_MS,
  isNegative: (row) => earningsCacheTtlMs(row.health) !== EARNINGS_CACHE_TTL_MS,
})

function earningsUserAgents(): string[] {
  const list = [secUserAgent(), SEC_FALLBACK_UA, SEC_DESCRIPTIVE_UA].filter((ua): ua is string => Boolean(ua))
  return [...new Set(list)]
}

function secBlockKey(origin: string, ua: string): string {
  return `${origin}|${ua}`
}

function rememberSecBlock(origin: string, ua: string, err: unknown): void {
  const message = err instanceof Error ? err.message : ''
  if (message.includes('SEC HTTP 403') || message.includes('SEC HTTP 401')) {
    blockedSecUa.add(secBlockKey(origin, ua))
  }
}

function cikMapKey(ua: string): string {
  return ua === secUserAgent() ? 'map' : `earnings:${ua}`
}

async function loadEarningsCikMap(): Promise<Map<string, number> | null> {
  for (const ua of earningsUserAgents()) {
    if (blockedSecUa.has(secBlockKey(WWW_SEC, ua))) continue
    try {
      return await cikMapMemo(cikMapKey(ua), async () =>
        buildTickerCikMap(await secJson('https://www.sec.gov/files/company_tickers.json', ua)),
      )
    } catch (err) {
      rememberSecBlock(WWW_SEC, ua, err)
    }
  }
  return null
}

async function cikFromFinnhubFilings(symbol: string, token: string): Promise<number | null> {
  try {
    const raw = await finnhubEarningsJson(`stock/filings?symbol=${encodeURIComponent(symbol)}&form=8-K`, token)
    if (!Array.isArray(raw)) return null
    for (const row of raw) {
      if (!row || typeof row !== 'object') continue
      const cik = (row as { cik?: unknown }).cik
      const parsed = typeof cik === 'number' ? cik : typeof cik === 'string' ? Number(cik) : Number.NaN
      if (Number.isInteger(parsed) && parsed > 0) return parsed
    }
  } catch {
    return null
  }
  return null
}

async function loadSecReleases(symbol: string, token: string | undefined): Promise<{ ok: boolean; releases: EarningsRelease[] }> {
  const map = await loadEarningsCikMap()
  let cik = map?.get(symbol) ?? map?.get(symbol.replace(/\./g, '-')) ?? null
  if (!cik && token) cik = await cikFromFinnhubFilings(symbol, token)
  if (!cik) return { ok: map != null, releases: [] }
  const padded = String(cik).padStart(10, '0')
  const url = `https://data.sec.gov/submissions/CIK${padded}.json`
  try {
    const releases = await submissionsMemo(padded, async () => {
      let lastError: unknown = null
      for (const ua of earningsUserAgents()) {
        if (blockedSecUa.has(secBlockKey(DATA_SEC, ua))) continue
        try {
          return parseSecEarningsReleases(await secJson(url, ua))
        } catch (err) {
          lastError = err
          rememberSecBlock(DATA_SEC, ua, err)
        }
      }
      throw lastError instanceof Error ? lastError : new Error('SEC submissions unavailable')
    })
    return { ok: true, releases }
  } catch {
    return { ok: false, releases: [] }
  }
}

interface FinnhubRows {
  /** True only when the call failed. An empty list is a real answer. */
  failed: boolean
  rows: object[] | null
}

const FINNHUB_SKIPPED: FinnhubRows = { failed: false, rows: null }

async function fetchFinnhubQuarters(symbol: string, token: string): Promise<FinnhubRows> {
  try {
    const raw = await finnhubEarningsJson(`stock/earnings?symbol=${encodeURIComponent(symbol)}`, token)
    if (!Array.isArray(raw)) return { failed: true, rows: null }
    return {
      failed: false,
      rows: raw.filter((row): row is object => Boolean(row) && typeof row === 'object'),
    }
  } catch {
    return { failed: true, rows: null }
  }
}

async function fetchFinnhubCalendar(symbol: string, token: string, today: string): Promise<FinnhubRows> {
  const to = addIsoDays(today, 200) ?? today
  try {
    const raw = await finnhubEarningsJson(
      `calendar/earnings?symbol=${encodeURIComponent(symbol)}&from=${today}&to=${to}`,
      token,
    )
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { failed: true, rows: null }
    const record = raw as { error?: unknown; earningsCalendar?: unknown }
    if (record.error || !Array.isArray(record.earningsCalendar)) return { failed: true, rows: null }
    return {
      failed: false,
      rows: record.earningsCalendar.filter((row): row is object => Boolean(row) && typeof row === 'object'),
    }
  } catch {
    return { failed: true, rows: null }
  }
}

async function yahooUpcomingDate(symbol: string, today: string): Promise<string | null> {
  const summary = await getQuoteSummary(symbol, ['calendarEvents'])
  const cal = (summary.calendarEvents ?? {}) as { earnings?: { earningsDate?: unknown[] } }
  const dates = (cal.earnings?.earningsDate ?? [])
    .map((value) => raw(value))
    .filter((value): value is number => value != null)
    .map((seconds) => new Date(seconds * 1000).toISOString().slice(0, 10))
    .filter((date) => date >= today)
    .sort()
  return dates[0] ?? null
}

async function fallbackUpcoming(
  symbol: string,
  today: string,
): Promise<{ date: string; source: 'finnhub' | 'yahoo' | 'nasdaq' } | null> {
  try {
    const info = await fetchEarningsForSymbol(symbol)
    if (
      info.earningsDate &&
      info.earningsDate >= today &&
      (info.provider === 'finnhub' || info.provider === 'nasdaq')
    ) {
      return { date: info.earningsDate, source: info.provider }
    }
  } catch {
    /* Yahoo calendar is the last date source. */
  }
  try {
    const date = await yahooUpcomingDate(symbol, today)
    if (date) return { date, source: 'yahoo' }
  } catch {
    return null
  }
  return null
}

async function loadTickerEarnings(symbol: string): Promise<CachedTickerEarnings> {
  const today = etParts(Date.now()).date
  const token = getFinnhubKey()
  const [eps, calendar, sec] = await Promise.all([
    token ? fetchFinnhubQuarters(symbol, token) : Promise.resolve(FINNHUB_SKIPPED),
    token ? fetchFinnhubCalendar(symbol, token, today) : Promise.resolve(FINNHUB_SKIPPED),
    loadSecReleases(symbol, token),
  ])
  const fallback = calendar.rows == null ? await fallbackUpcoming(symbol, today) : null
  const health: EarningsSourceHealth = {
    secFailed: !sec.ok,
    epsFailed: eps.failed,
    calendarFailed: calendar.failed,
  }
  return {
    health,
    earnings: buildTickerEarnings({
      symbol,
      today,
      releases: sec.ok ? sec.releases : null,
      quarters: eps.rows,
      calendar: calendar.rows,
      upcomingFallback: fallback,
    }),
  }
}

export function getTickerEarnings(symbol: string): Promise<TickerEarnings> {
  return earningsCache.get(symbol, () => loadTickerEarnings(symbol)).then((row) => row.earnings)
}

export function createTickerMiddleware() {
  return async function tickerMiddleware(req: MiniReq, res: MiniRes, next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const m = url.pathname.replace(/\/+$/, '').match(/^\/api\/ticker\/([^/]+)\/(summary|intraday|fundamentals|filings|earnings)$/)
    if (!m) {
      next()
      return
    }
    const symbol = decodeURIComponent(m[1]!).toUpperCase()
    if (!SYMBOL_RE.test(symbol)) {
      sendJson(res, 400, { error: 'Invalid symbol' })
      return
    }
    try {
      switch (m[2]) {
        case 'summary':
          sendJson(res, 200, await getTickerSummary(symbol))
          return
        case 'intraday': {
          const interval = url.searchParams.get('interval') ?? '30m'
          if (interval !== '1m' && interval !== '30m' && interval !== '1h') {
            sendJson(res, 400, { error: 'interval must be 1m, 30m or 1h' })
            return
          }
          const bars = await getIntradayBars(symbol, interval as IntradayInterval)
          sendJson(res, 200, { symbol, interval, bars, source: 'yahoo' })
          return
        }
        case 'fundamentals':
          sendJson(res, 200, await getFundamentals(symbol))
          return
        case 'filings':
          sendJson(res, 200, await getFilings(symbol))
          return
        case 'earnings':
          try {
            sendJson(res, 200, await getTickerEarnings(symbol))
          } catch {
            sendJson(res, 200, emptyTickerEarnings(symbol))
          }
          return
      }
    } catch (err) {
      sendJson(res, 502, { error: err instanceof Error ? err.message : 'request failed' })
    }
  }
}
