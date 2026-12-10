/**
 * Client side of the cross-device watchlist sync (`/api/watchlist`, Cloudflare KV).
 *
 * localStorage stays the instant cache and offline fallback. The server copy
 * is the source of truth once this device has synced with it:
 *
 *  - First sync on a device: UNION of remote + local (remote order first), pushed
 *    back when it differs. A phone that pinned names while nothing was stored
 *    remotely uploads them; a second device with its own legacy list can never
 *    wipe the first one's pins.
 *  - Afterwards the remote list wins (so an unpin or clear on another device
 *    arrives here), except while this device holds unsent edits (`dirty`),
 *    which are pushed instead.
 *  - A remote that has never been written (`updatedAt === null`) while local has
 *    tickers is pushed up, e.g. after the KV namespace was recreated.
 */
import { readJsonFrom, writeJsonTo, type KeyValueStore } from './persist'
import { normalizeTickers } from './userWatchlistStore'

export const WATCHLIST_SYNC_META_KEY = 'qm.userWatchlist.sync.v1'
export const WATCHLIST_API_PATH = '/api/watchlist'
/** Minimum gap between focus / visibility triggered syncs. */
export const WATCHLIST_SYNC_THROTTLE_MS = 15_000

export interface WatchlistSyncMeta {
  /** This device has completed one successful sync with the server. */
  synced: boolean
  /** Local edits not yet confirmed by the server. */
  dirty: boolean
}

export interface RemoteWatchlist {
  configured: boolean
  tickers: string[]
  updatedAt: string | null
}

export type SyncDecision =
  | { action: 'keep' }
  | { action: 'adopt'; tickers: string[] }
  | { action: 'push'; tickers: string[] }

export type SyncFetch = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i])
}

export function loadSyncMeta(store: KeyValueStore | null): WatchlistSyncMeta {
  const raw = store ? readJsonFrom(store, WATCHLIST_SYNC_META_KEY) : null
  const body = (raw && typeof raw === 'object' ? raw : {}) as { synced?: unknown; dirty?: unknown }
  return { synced: body.synced === true, dirty: body.dirty === true }
}

export function saveSyncMeta(store: KeyValueStore | null, meta: WatchlistSyncMeta): void {
  if (store) writeJsonTo(store, WATCHLIST_SYNC_META_KEY, meta)
}

/** Pure merge rule. `remote.configured` must be true. */
export function decideSync(
  local: readonly string[],
  remote: RemoteWatchlist,
  meta: WatchlistSyncMeta,
): SyncDecision {
  const localList = normalizeTickers([...local])
  const remoteList = normalizeTickers(remote.tickers)

  if (!meta.synced) {
    const union = normalizeTickers([...remoteList, ...localList])
    if (!sameList(union, remoteList)) return { action: 'push', tickers: union }
    return sameList(union, localList) ? { action: 'keep' } : { action: 'adopt', tickers: remoteList }
  }
  if (meta.dirty) {
    return sameList(localList, remoteList) ? { action: 'keep' } : { action: 'push', tickers: localList }
  }
  if (remote.updatedAt === null && remoteList.length === 0 && localList.length > 0) {
    return { action: 'push', tickers: localList }
  }
  return sameList(localList, remoteList) ? { action: 'keep' } : { action: 'adopt', tickers: remoteList }
}

function parseRemote(raw: unknown): RemoteWatchlist | null {
  if (!raw || typeof raw !== 'object') return null
  const body = raw as { configured?: unknown; tickers?: unknown; updatedAt?: unknown }
  if (body.configured !== true) return { configured: false, tickers: [], updatedAt: null }
  if (!Array.isArray(body.tickers)) return null
  return {
    configured: true,
    tickers: normalizeTickers(body.tickers),
    updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt : null,
  }
}

async function request(
  fetchImpl: SyncFetch,
  method: 'GET' | 'PUT',
  tickers?: string[],
): Promise<RemoteWatchlist | null> {
  try {
    const res = await fetchImpl(WATCHLIST_API_PATH, {
      method,
      headers: tickers ? { 'Content-Type': 'application/json' } : undefined,
      body: tickers ? JSON.stringify({ tickers }) : undefined,
    })
    if (!res.ok) return null
    return parseRemote(await res.json())
  } catch {
    return null
  }
}

export type SyncStatus = 'unconfigured' | 'error' | 'ok'

export interface SyncResult {
  status: SyncStatus
  /** The list this device should now show (equals `local` unless remote won). */
  tickers: string[]
}

/** Pull, merge, and push when needed. Never throws; on any failure local is kept. */
export async function syncWatchlist(
  local: readonly string[],
  fetchImpl: SyncFetch,
  store: KeyValueStore | null,
): Promise<SyncResult> {
  const localList = normalizeTickers([...local])
  const remote = await request(fetchImpl, 'GET')
  if (!remote) return { status: 'error', tickers: localList }
  if (!remote.configured) return { status: 'unconfigured', tickers: localList }

  const meta = loadSyncMeta(store)
  const decision = decideSync(localList, remote, meta)
  if (decision.action === 'push') {
    const pushed = await request(fetchImpl, 'PUT', decision.tickers)
    if (!pushed || !pushed.configured) {
      // Keep the merged list locally and retry on the next sync.
      saveSyncMeta(store, { synced: meta.synced, dirty: true })
      return { status: 'error', tickers: decision.tickers }
    }
    saveSyncMeta(store, { synced: true, dirty: false })
    return { status: 'ok', tickers: decision.tickers }
  }
  saveSyncMeta(store, { synced: true, dirty: false })
  return { status: 'ok', tickers: decision.action === 'adopt' ? decision.tickers : localList }
}

/**
 * Push after a local edit. Before the first successful sync nothing is sent
 * (that would overwrite remote data this device has not seen); the edit is
 * only marked dirty and the first sync merges it.
 */
export async function pushWatchlist(
  tickers: readonly string[],
  fetchImpl: SyncFetch,
  store: KeyValueStore | null,
): Promise<'ok' | 'deferred' | 'unconfigured' | 'error'> {
  const meta = loadSyncMeta(store)
  saveSyncMeta(store, { synced: meta.synced, dirty: true })
  if (!meta.synced) return 'deferred'
  const res = await request(fetchImpl, 'PUT', normalizeTickers([...tickers]))
  if (!res) return 'error'
  if (!res.configured) return 'unconfigured'
  saveSyncMeta(store, { synced: true, dirty: false })
  return 'ok'
}
