/**
 * Durable breadth snapshot in the existing watchlist Worker KV.
 *
 * WATCHLIST_SYNC_URL ends in /watchlist. The breadth endpoint is that same
 * origin with the trailing /watchlist path replaced by /scan-snapshot?source=breadth
 * (KV key scan-snapshot:breadth). No new environment variables. When the URL
 * or token is missing, nothing is uploaded or restored and breadth behaves
 * as before.
 *
 * The body is the runtime cache JSON (the object writeResultAtomic stores),
 * not compressed. Uploads are fire-and-forget, throttled, and never fail a job.
 */
import type { BreadthResult } from './breadthJob.ts'
import { readWatchlistConfig, type WatchlistSyncEnv } from './watchlistStore.ts'

/** Same cap as the Worker SCAN_SNAPSHOT_MAX_BYTES. Kept here so the server bundle does not import the Worker. */
export const BREADTH_KV_MAX_BYTES = 10 * 1024 * 1024
export const BREADTH_KV_SAVE_THROTTLE_MS = 2 * 60 * 1000
export const BREADTH_KV_SAVE_TIMEOUT_MS = 15_000
export const BREADTH_KV_RESTORE_TIMEOUT_MS = 8_000

export type BreadthKvFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

let fetchImpl: BreadthKvFetch = fetch as unknown as BreadthKvFetch
let saveTimeoutMs = BREADTH_KV_SAVE_TIMEOUT_MS
let restoreTimeoutMs = BREADTH_KV_RESTORE_TIMEOUT_MS
let maxBytes = BREADTH_KV_MAX_BYTES
let lastAttemptAt: number | null = null

/**
 * `https://host/watchlist` -> `https://host/scan-snapshot?source=breadth`.
 * Trailing slashes are ignored. Any other path returns null.
 */
export function breadthSnapshotUrlFromWatchlistUrl(watchlistUrl: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(watchlistUrl.trim())
  } catch {
    return null
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  if (!path.endsWith('/watchlist')) return null
  const next = `${path.slice(0, -'/watchlist'.length)}/scan-snapshot`
  parsed.pathname = next.startsWith('/') ? next : `/${next}`
  parsed.searchParams.set('source', 'breadth')
  return parsed.toString()
}

export function readBreadthKvConfig(
  env: WatchlistSyncEnv = process.env,
): { url: string; token: string } | null {
  const config = readWatchlistConfig(env)
  if (!config) return null
  const url = breadthSnapshotUrlFromWatchlistUrl(config.url)
  if (!url) return null
  return { url, token: config.token }
}

export function breadthKvConfigured(env: WatchlistSyncEnv = process.env): boolean {
  return readBreadthKvConfig(env) != null
}

/** Runtime-cache JSON, including the trailing newline writeResultAtomic writes. */
export function breadthCacheBody(value: BreadthResult): string {
  return `${JSON.stringify(value)}\n`
}

export function parseBreadthKvPayload(raw: unknown): BreadthResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const parsed = raw as BreadthResult
  if (parsed.version !== 1 || !Array.isArray(parsed.rows)) return null
  if (typeof parsed.generatedAt !== 'string' || !Number.isFinite(Date.parse(parsed.generatedAt))) return null
  return parsed
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err)
}

function abortError(): Error {
  const err = new Error('aborted')
  err.name = 'AbortError'
  return err
}

/** Rejects when `signal` aborts, even if the underlying fetch ignores the signal. */
function whenAborted(signal: AbortSignal): Promise<never> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(abortError()), { once: true })
  })
}

function logError(error: string): void {
  console.error(JSON.stringify({ breadth: 'error', error }))
}

async function putBreadth(config: { url: string; token: string }, body: string): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), saveTimeoutMs)
  try {
    const res = await Promise.race([
      fetchImpl(config.url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: controller.signal,
      }),
      whenAborted(controller.signal),
    ])
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    console.log(JSON.stringify({ breadth: 'saved-kv', bytes: Buffer.byteLength(body) }))
  } catch (err) {
    logError(errorText(err))
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Queue one upload of the runtime cache JSON. Returns immediately.
 * At most one attempt per throttle window, including failures and oversize bodies.
 * Unconfigured is a no-op.
 */
export function noteBreadthPersisted(value: BreadthResult, now = Date.now()): void {
  try {
    if (!value || value.version !== 1 || !Array.isArray(value.rows)) return
    const config = readBreadthKvConfig()
    if (!config) return
    if (lastAttemptAt != null && now - lastAttemptAt < BREADTH_KV_SAVE_THROTTLE_MS) return
    const body = breadthCacheBody(value)
    const bytes = Buffer.byteLength(body)
    lastAttemptAt = now
    if (bytes > maxBytes) {
      logError(`body too large (${bytes} bytes)`)
      return
    }
    void putBreadth(config, body)
  } catch (err) {
    logError(errorText(err))
  }
}

/** GET the stored snapshot. 404 and a missing config are null. Errors are logged and swallowed. */
export async function fetchStoredBreadth(): Promise<BreadthResult | null> {
  const config = readBreadthKvConfig()
  if (!config) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), restoreTimeoutMs)
  try {
    const res = await Promise.race([
      fetchImpl(config.url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${config.token}` },
        signal: controller.signal,
      }),
      whenAborted(controller.signal),
    ])
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const raw = await res.json()
    const parsed = parseBreadthKvPayload(raw)
    if (!parsed) {
      logError('invalid snapshot')
      return null
    }
    return parsed
  } catch (err) {
    logError(errorText(err))
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function __setBreadthKvFetchForTest(fn: BreadthKvFetch | null): void {
  fetchImpl = fn ?? (fetch as unknown as BreadthKvFetch)
}

export function __setBreadthKvSaveTimeoutMsForTest(ms: number): void {
  saveTimeoutMs = ms
}

export function __setBreadthKvRestoreTimeoutMsForTest(ms: number): void {
  restoreTimeoutMs = ms
}

export function __setBreadthKvMaxBytesForTest(bytes: number): void {
  maxBytes = bytes
}

export function __resetBreadthKvStoreForTest(): void {
  lastAttemptAt = null
  saveTimeoutMs = BREADTH_KV_SAVE_TIMEOUT_MS
  restoreTimeoutMs = BREADTH_KV_RESTORE_TIMEOUT_MS
  maxBytes = BREADTH_KV_MAX_BYTES
  fetchImpl = fetch as unknown as BreadthKvFetch
}
