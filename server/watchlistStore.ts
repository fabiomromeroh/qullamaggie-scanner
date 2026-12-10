/**
 * Cross-device watchlist API, backed by a Cloudflare Worker + KV.
 *
 *   GET /api/watchlist -> { configured, tickers, updatedAt }
 *   PUT /api/watchlist  body { tickers: string[] } -> same shape
 *
 * Env (Render): WATCHLIST_SYNC_URL (Worker endpoint, ends in /watchlist) and
 * WATCHLIST_SYNC_TOKEN (Bearer secret shared with the Worker). When either is
 * missing the API answers `{ configured: false, tickers: [], updatedAt: null }`
 * and the client keeps using localStorage only.
 *
 * The Worker source lives in cloudflare/watchlist-worker/.
 */
import { normalizeTickers, USER_WATCHLIST_CAP } from '../src/lib/userWatchlistStore.ts'
import { sendJson, type MiniRes } from './pulseShared.ts'

export interface WatchlistSnapshot {
  tickers: string[]
  updatedAt: string | null
}

export interface WatchlistBackend {
  read(): Promise<WatchlistSnapshot>
  write(tickers: string[]): Promise<WatchlistSnapshot>
}

export interface WatchlistSyncEnv {
  WATCHLIST_SYNC_URL?: string
  WATCHLIST_SYNC_TOKEN?: string
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

const REQUEST_TIMEOUT_MS = 8000
export const WATCHLIST_BODY_LIMIT = 16_384

export function readWatchlistConfig(
  env: WatchlistSyncEnv = process.env,
): { url: string; token: string } | null {
  const url = env.WATCHLIST_SYNC_URL?.trim()
  const token = env.WATCHLIST_SYNC_TOKEN?.trim()
  if (!url || !token) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') return null
  } catch {
    return null
  }
  return { url, token }
}

/** Coerce a Worker response into a clean snapshot. Throws on a wrong shape. */
export function parseSnapshot(raw: unknown): WatchlistSnapshot {
  if (!raw || typeof raw !== 'object') throw new Error('Watchlist backend returned a non-object')
  const body = raw as { tickers?: unknown; updatedAt?: unknown }
  if (!Array.isArray(body.tickers)) throw new Error('Watchlist backend returned no tickers array')
  return {
    tickers: normalizeTickers(body.tickers),
    updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : null,
  }
}

export function createWorkerBackend(
  config: { url: string; token: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): WatchlistBackend {
  async function call(method: 'GET' | 'PUT', body?: string): Promise<WatchlistSnapshot> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const res = await fetchImpl(config.url, {
        method,
        headers: {
          Authorization: `Bearer ${config.token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body,
        signal: controller.signal,
      })
      if (!res.ok) throw new Error(`Watchlist backend HTTP ${res.status}`)
      return parseSnapshot(await res.json())
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    read: () => call('GET'),
    write: (tickers) => call('PUT', JSON.stringify({ tickers: normalizeTickers(tickers) })),
  }
}

type MiniReq = AsyncIterable<unknown> & { url?: string; method?: string }

async function readBody(req: MiniReq, limit: number): Promise<string | null> {
  let size = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : (chunk as Uint8Array)
    size += buf.byteLength
    if (size > limit) return null
    chunks.push(buf)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

const UNCONFIGURED = { configured: false, tickers: [] as string[], updatedAt: null }

export interface WatchlistMiddlewareOptions {
  /** Test seam. Defaults to a Worker backend built from process.env on each request. */
  backend?: WatchlistBackend | null
  env?: WatchlistSyncEnv
  fetchImpl?: FetchLike
}

export function createWatchlistMiddleware(options: WatchlistMiddlewareOptions = {}) {
  function resolveBackend(): WatchlistBackend | null {
    if (options.backend !== undefined) return options.backend
    const config = readWatchlistConfig(options.env ?? process.env)
    return config ? createWorkerBackend(config, options.fetchImpl) : null
  }

  return async function watchlistMiddleware(req: MiniReq, res: MiniRes, next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname.replace(/\/+$/, '')
    if (pathname !== '/api/watchlist') {
      next()
      return
    }
    const method = (req.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'PUT' && method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' })
      return
    }
    const backend = resolveBackend()
    try {
      if (method === 'GET') {
        if (!backend) {
          sendJson(res, 200, UNCONFIGURED)
          return
        }
        sendJson(res, 200, { configured: true, ...(await backend.read()) })
        return
      }
      const text = await readBody(req, WATCHLIST_BODY_LIMIT)
      if (text == null) {
        sendJson(res, 413, { error: 'Body too large' })
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON' })
        return
      }
      const rawTickers = (parsed as { tickers?: unknown } | null)?.tickers
      if (!Array.isArray(rawTickers)) {
        sendJson(res, 400, { error: 'tickers must be an array' })
        return
      }
      if (!backend) {
        sendJson(res, 200, UNCONFIGURED)
        return
      }
      const tickers = normalizeTickers(rawTickers, USER_WATCHLIST_CAP)
      sendJson(res, 200, { configured: true, ...(await backend.write(tickers)) })
    } catch (err) {
      // Never leak backend details (URL, token) to the browser.
      console.error('watchlist sync failed:', err instanceof Error ? err.message : String(err))
      sendJson(res, 502, { error: 'Watchlist sync backend unavailable' })
    }
  }
}
