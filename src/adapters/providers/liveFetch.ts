import { decodeDashboardWire } from '../../lib/dashboardWire'
import type { SymbolBars } from '../../lib/metrics'
import type { KeyValueStore } from '../../lib/persist'
import type { ScanProgress } from '../../lib/scanProgress'
import {
  dashboardPath,
  loadScanPeriod,
  loadScanSource,
  scanRefreshPath,
  scanStatusPath,
  type ScanSource,
} from '../../lib/scanSource'
import type { ScanFreshness, TradingIdea } from '../../types'

interface SnapshotResponse {
  symbol: string
  name?: string
  price: number
  prevClose: number
  bars: Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>
  provider: string
  error?: string
}

/**
 * Fetch one symbol via the Vite/server proxy (Finnhub → Yahoo → Stooq cascade runs server-side).
 */
export async function fetchLiveSnapshot(symbol: string): Promise<SymbolBars> {
  const res = await fetch(`/api/market/snapshot?symbol=${encodeURIComponent(symbol)}`)
  const body = (await res.json()) as SnapshotResponse
  if (!res.ok) {
    throw new Error(body.error || `Snapshot failed for ${symbol} (${res.status})`)
  }
  if (!body.bars?.length) {
    throw new Error(`Empty bars for ${symbol}`)
  }
  return {
    symbol: body.symbol,
    name: body.name,
    bars: body.bars,
    price: body.price,
    prevClose: body.prevClose,
    provider: body.provider,
  }
}

/** Bounded concurrency map. */
export async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
  gapMs = 0,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0

  async function worker() {
    while (next < items.length) {
      const i = next++
      try {
        if (gapMs > 0 && i > 0) {
          await new Promise((r) => setTimeout(r, gapMs))
        }
        const value = await fn(items[i]!)
        results[i] = { status: 'fulfilled', value }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

export interface EarningsResponse {
  symbol: string
  earningsDate: string | null
  provider: string
}

/** Fetch earnings for one symbol via server proxy (Finnhub → Nasdaq). */
export async function fetchLiveEarnings(symbol: string): Promise<EarningsResponse> {
  const res = await fetch(`/api/market/earnings?symbol=${encodeURIComponent(symbol)}`)
  const body = (await res.json()) as EarningsResponse & { error?: string }
  if (!res.ok) {
    throw new Error(body.error || `Earnings failed for ${symbol} (${res.status})`)
  }
  return body
}

/** Batch earnings lookup (comma-separated symbols). */
export async function fetchLiveEarningsBatch(
  symbols: string[],
): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>()
  if (!symbols.length) return map
  // Chunk to keep URLs reasonable
  const chunkSize = 80
  for (let i = 0; i < symbols.length; i += chunkSize) {
    const chunk = symbols.slice(i, i + chunkSize)
    const res = await fetch(
      `/api/market/earnings/batch?symbols=${encodeURIComponent(chunk.join(','))}`,
    )
    const body = (await res.json()) as {
      results?: EarningsResponse[]
      error?: string
    }
    if (!res.ok) {
      throw new Error(body.error || `Earnings batch failed (${res.status})`)
    }
    for (const row of body.results ?? []) {
      map.set(row.symbol.toUpperCase(), row.earningsDate)
    }
  }
  return map
}


export class ScanWarmingError extends Error {
  readonly scanning = true as const
  constructor(message: string) {
    super(message)
    this.name = 'ScanWarmingError'
  }
}

export interface ScanStatusPayload {
  scanning: boolean
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
  cacheAgeMs: number | null
  cacheAsOf: string | null
  hasCache?: boolean
  stage1Source: string | null
  stage1Count: number | null
  stage15Count: number | null
  shortlistCount: number | null
  emergencyFallback: boolean
  scanFreshness?: ScanFreshness | null
  progress?: ScanProgress | null
}

export type DashboardCacheResult =
  | { kind: 'ready'; body: unknown }
  | { kind: 'scanning'; message: string; status?: ScanStatusPayload }

function isRecord(body: unknown): body is {
  scanning?: boolean
  message?: string
  error?: string
  ideas?: unknown
  status?: ScanStatusPayload
} {
  return Boolean(body) && typeof body === 'object'
}

export type DashboardResponseClass =
  | { kind: 'ready' }
  | { kind: 'scanning'; message: string }
  | { kind: 'error'; message: string }

/**
 * A 2xx body that already has ideas is ready, even if a scan is still running.
 * 202 and a scanning flag with no ideas stay on the cold-start path.
 */
export function classifyDashboardResponse(status: number, body: unknown): DashboardResponseClass {
  const record = isRecord(body) ? body : null
  const ideas = record && Array.isArray(record.ideas) ? record.ideas : null
  const hasIdeas = Boolean(ideas && ideas.length > 0)
  if (hasIdeas && status >= 200 && status < 300 && status !== 202) return { kind: 'ready' }
  const warming =
    status === 503 &&
    typeof record?.error === 'string' &&
    /scan cache empty|warming/i.test(record.error)
  if (status === 202 || record?.scanning === true || warming) {
    const message =
      (typeof record?.message === 'string' && record.message) ||
      (typeof record?.error === 'string' && record.error) ||
      'Scanning US market…'
    return { kind: 'scanning', message }
  }
  if (status < 200 || status >= 300) {
    const message =
      (typeof record?.error === 'string' && record.error) || `Dashboard cache failed (${status})`
    return { kind: 'error', message }
  }
  return { kind: 'ready' }
}

function browserScanStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

/** Saved source and period, with an explicit override winning over localStorage. */
export function resolveScanSelection(opts?: { source?: ScanSource; period?: string }): {
  source: ScanSource
  period: string
} {
  const store = browserScanStore()
  return {
    source: opts?.source ?? loadScanSource(store),
    period: opts?.period ?? loadScanPeriod(store),
  }
}

/**
 * Read the server scan cache for the saved source and period.
 * Callers can pass the in-memory selection so a toggle is not waiting on storage.
 */
export async function fetchDashboardCache(opts?: {
  source?: ScanSource
  period?: string
}): Promise<DashboardCacheResult> {
  const selected = resolveScanSelection(opts)
  const res = await fetch(dashboardPath(selected.period, selected.source))
  const body = await res.json()
  const classified = classifyDashboardResponse(res.status, body)
  if (classified.kind === 'scanning') {
    return {
      kind: 'scanning',
      message: classified.message,
      status: isRecord(body) ? body.status : undefined,
    }
  }
  if (classified.kind === 'error') throw new Error(classified.message)
  return { kind: 'ready', body: decodeDashboardWire(body) }
}

/**
 * Ask the server to refresh the scan for a period and a groups/themes source.
 * `opts.reuse` asks it to activate a fresh per-source slot instead of scanning.
 */
export async function requestScanRefresh(
  period?: string,
  source?: ScanSource,
  opts?: { reuse?: boolean },
): Promise<{ started?: boolean; status?: string; error?: string }> {
  const path = opts?.reuse
    ? scanRefreshPath(period, source, { reuse: true })
    : scanRefreshPath(period, source)
  const res = await fetch(path, { method: 'POST' })
  return (await res.json()) as { started?: boolean; status?: string; error?: string }
}

/** Poll scan status for the same source and period the dashboard is reading. */
export async function fetchScanStatus(opts?: {
  source?: ScanSource
  period?: string
}): Promise<ScanStatusPayload> {
  const selected = resolveScanSelection(opts)
  const res = await fetch(scanStatusPath(selected.period, selected.source))
  return (await res.json()) as ScanStatusPayload
}

export class IdeaLookupNotFoundError extends Error {
  readonly symbol: string
  constructor(symbol: string, message?: string) {
    super(message || `${symbol} not found`)
    this.name = 'IdeaLookupNotFoundError'
    this.symbol = symbol
  }
}

export interface IdeaLookupResponse {
  idea: TradingIdea
  outsideScan: true
  asOf: string
}

/** Score one symbol that is not in the scanned pool. Demo mode should skip this. */
export async function fetchIdeaBySymbol(
  symbol: string,
  init?: { signal?: AbortSignal },
): Promise<IdeaLookupResponse> {
  const res = await fetch(`/api/market/idea/${encodeURIComponent(symbol)}`, {
    signal: init?.signal,
  })
  const body = (await res.json()) as IdeaLookupResponse & { error?: string }
  if (res.status === 404 || res.status === 400) {
    throw new IdeaLookupNotFoundError(symbol, body.error)
  }
  if (!res.ok || !body.idea) {
    throw new Error(body.error || `Idea lookup failed for ${symbol} (${res.status})`)
  }
  return {
    idea: body.idea,
    outsideScan: true,
    asOf: typeof body.asOf === 'string' && body.asOf.trim() ? body.asOf : new Date().toISOString(),
  }
}
