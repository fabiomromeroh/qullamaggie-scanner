/**
 * Durable last-scan snapshots in the existing watchlist Worker KV.
 *
 * WATCHLIST_SYNC_URL ends in /watchlist. The snapshot endpoint is that same
 * origin with the trailing /watchlist path replaced by /scan-snapshot.
 * No new environment variables. When the URL or token is missing, snapshots
 * are disabled and the scan behaves as before.
 *
 * Uploads are fire-and-forget, throttled per source, and never fail a scan.
 * A restored payload keeps its original asOf and is marked stale so the boot
 * scan still refreshes it.
 */
import type { ScanSource } from '../src/lib/scanSource.ts'
import {
  installRestoredScanPayload,
  isCacheStale,
  loadScanCache,
  loadScanSlot,
  parseScanPayload,
  publishRestoredMainCache,
  setScanPersistedHook,
  type ScanCachePayload,
} from './scanCache.ts'
import { readWatchlistConfig, type WatchlistSyncEnv } from './watchlistStore.ts'

export const SNAPSHOT_SAVE_THROTTLE_MS = 2 * 60 * 1000
export const SNAPSHOT_SAVE_TIMEOUT_MS = 15_000
export const SNAPSHOT_RESTORE_WAIT_MS = 3_000
const RESTORE_FETCH_TIMEOUT_MS = 8_000

const SOURCES: readonly ScanSource[] = ['groups', 'themes']

export type SnapshotFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

let fetchImpl: SnapshotFetch = fetch as unknown as SnapshotFetch
let saveTimeoutMs = SNAPSHOT_SAVE_TIMEOUT_MS
let restoreWaitMs = SNAPSHOT_RESTORE_WAIT_MS
const lastAttemptAt = new Map<ScanSource, number>()

let generation = 0
let restorePromise: Promise<void> | null = null
let restoreDone = true

/**
 * `https://host/watchlist` -> `https://host/scan-snapshot`.
 * Trailing slashes are ignored. Any other path returns null.
 */
export function snapshotUrlFromWatchlistUrl(watchlistUrl: string): string | null {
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
  return parsed.toString()
}

export function readSnapshotConfig(
  env: WatchlistSyncEnv = process.env,
): { url: string; token: string } | null {
  const config = readWatchlistConfig(env)
  if (!config) return null
  const url = snapshotUrlFromWatchlistUrl(config.url)
  if (!url) return null
  return { url, token: config.token }
}

export function scanServeFlags(cache: ScanCachePayload): {
  restoredSnapshot: boolean
  servedStale: boolean
} {
  const restoredSnapshot = Boolean(cache.meta?.restoredFromSnapshot)
  return {
    restoredSnapshot,
    servedStale: restoredSnapshot || isCacheStale(cache),
  }
}

function endpoint(config: { url: string; token: string }, source: ScanSource): string {
  const url = new URL(config.url)
  url.searchParams.set('source', source)
  return url.toString()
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

async function putSnapshot(
  config: { url: string; token: string },
  source: ScanSource,
  body: string,
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), saveTimeoutMs)
  try {
    const res = await Promise.race([
      fetchImpl(endpoint(config, source), {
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
    console.log(
      JSON.stringify({
        scanSnapshot: 'saved',
        source,
        bytes: Buffer.byteLength(body),
      }),
    )
  } catch (err) {
    console.error(JSON.stringify({ scanSnapshot: 'error', source, error: errorText(err) }))
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Queue one upload for a source. Returns immediately. At most one attempt
 * per source per throttle window, including failed attempts. Emergency
 * fallbacks and restored snapshots are not uploaded.
 */
export function noteScanPersisted(
  source: ScanSource,
  payload: ScanCachePayload,
  now = Date.now(),
): void {
  if (!payload?.asOf || !Array.isArray(payload.ideas)) return
  if (payload.meta?.emergencyFallback || payload.meta?.restoredFromSnapshot) return
  const config = readSnapshotConfig()
  if (!config) return
  const previous = lastAttemptAt.get(source)
  if (previous != null && now - previous < SNAPSHOT_SAVE_THROTTLE_MS) return
  lastAttemptAt.set(source, now)
  const body = JSON.stringify(payload)
  void putSnapshot(config, source, body)
}

async function fetchSnapshot(
  config: { url: string; token: string },
  source: ScanSource,
): Promise<unknown | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RESTORE_FETCH_TIMEOUT_MS)
  try {
    const res = await Promise.race([
      fetchImpl(endpoint(config, source), {
        method: 'GET',
        headers: { Authorization: `Bearer ${config.token}` },
        signal: controller.signal,
      }),
      whenAborted(controller.signal),
    ])
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } catch (err) {
    console.error(JSON.stringify({ scanSnapshot: 'error', source, error: errorText(err) }))
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function runRestore(gen: number): Promise<void> {
  const config = readSnapshotConfig()
  if (!config || gen !== generation) return
  await Promise.all(
    SOURCES.map(async (source) => {
      if (gen !== generation || loadScanSlot(source)) return
      const raw = await fetchSnapshot(config, source)
      if (gen !== generation || loadScanSlot(source)) return
      const payload = parseScanPayload(raw)
      if (!payload) return
      const asOf = payload.asOf
      installRestoredScanPayload(source, payload)
      console.log(JSON.stringify({ scanSnapshot: 'restored', source, asOf }))
    }),
  )
  if (gen !== generation || loadScanCache()) return
  const chosen =
    (loadScanSlot('groups')?.meta?.restoredFromSnapshot ? loadScanSlot('groups') : null) ??
    (loadScanSlot('themes')?.meta?.restoredFromSnapshot ? loadScanSlot('themes') : null)
  if (chosen) publishRestoredMainCache(chosen)
}

/** Start the boot restore. Repeated calls share one in-flight attempt. */
export function startSnapshotRestore(): Promise<void> {
  if (restorePromise) return restorePromise
  const gen = generation
  restoreDone = false
  restorePromise = runRestore(gen).finally(() => {
    if (gen === generation) restoreDone = true
  })
  return restorePromise
}

export function snapshotRestoreInFlight(): boolean {
  return restorePromise != null && !restoreDone
}

export function snapshotRestoreWaitMs(): number {
  return restoreWaitMs
}

/** Resolve when the boot restore finishes, or after `maxMs`, whichever is first. */
export function waitForSnapshotRestore(maxMs = restoreWaitMs): Promise<void> {
  if (!snapshotRestoreInFlight() || !restorePromise) return Promise.resolve()
  const pending = restorePromise
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, maxMs)
    pending.finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

let persistenceReady = false

/** Idempotent. Wires successful scan writes to the background upload. */
export function ensureSnapshotPersistence(): void {
  if (persistenceReady) return
  persistenceReady = true
  setScanPersistedHook((source, payload) => {
    noteScanPersisted(source, payload)
  })
}

ensureSnapshotPersistence()

export function __setSnapshotFetchForTest(fn: SnapshotFetch | null): void {
  fetchImpl = fn ?? (fetch as unknown as SnapshotFetch)
}

export function __setSnapshotSaveTimeoutMsForTest(ms: number): void {
  saveTimeoutMs = ms
}

export function __setSnapshotRestoreWaitMsForTest(ms: number): void {
  restoreWaitMs = ms
}

export function __resetSnapshotStoreForTest(): void {
  generation += 1
  restorePromise = null
  restoreDone = true
  lastAttemptAt.clear()
  saveTimeoutMs = SNAPSHOT_SAVE_TIMEOUT_MS
  restoreWaitMs = SNAPSHOT_RESTORE_WAIT_MS
  fetchImpl = fetch as unknown as SnapshotFetch
}
