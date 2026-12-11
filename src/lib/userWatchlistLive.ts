/**
 * One watchlist for every useUserWatchlist() in this tab.
 *
 * Scanner stays mounted after the first visit, and Market Pulse pins from its
 * own hook instance. Module state plus useSyncExternalStore keeps those
 * instances on the same list. The localStorage shape and /api/watchlist
 * sync rules are unchanged.
 */
import type { KeyValueStore } from './persist'
import {
  addTickers,
  clearWatchlist,
  loadUserWatchlist,
  normalizeTickers,
  removeTicker,
  saveUserWatchlist,
  toggleTicker,
  type MutateResult,
  type UserWatchlistState,
} from './userWatchlistStore'
import {
  pushWatchlist,
  syncWatchlist,
  WATCHLIST_SYNC_THROTTLE_MS,
  type SyncFetch,
} from './watchlistSync'

export interface UserWatchlistUndo {
  tickers: string[]
  count: number
}

type Listener = () => void

let state: UserWatchlistState = loadUserWatchlist()
let undo: UserWatchlistUndo | null = null
let tickersRef: string[] = state.tickers
let storeOverride: KeyValueStore | null | undefined
let fetchOverride: SyncFetch | null | undefined
const listeners = new Set<Listener>()
let queue: Promise<void> = Promise.resolve()
let lastSync = 0
let syncUsers = 0
let syncCleanup: (() => void) | null = null

function activeStore(): KeyValueStore | null {
  if (storeOverride !== undefined) return storeOverride
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function currentFetch(): SyncFetch | null {
  if (fetchOverride !== undefined) return fetchOverride
  return typeof fetch === 'function' ? (fetch.bind(globalThis) as unknown as SyncFetch) : null
}

function emit(): void {
  for (const listener of listeners) listener()
}

export function subscribeUserWatchlist(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getUserWatchlistState(): UserWatchlistState {
  return state
}

export function getUserWatchlistUndo(): UserWatchlistUndo | null {
  return undo
}

function enqueue(job: () => Promise<void>): void {
  queue = queue.then(job).catch(() => undefined)
}

function schedulePush(): void {
  const f = currentFetch()
  if (!f) return
  enqueue(async () => {
    await pushWatchlist(tickersRef, f, activeStore())
  })
}

/** Local edit: show it now, keep the ref current for chained edits, then push. */
function commitLocal(next: UserWatchlistState): void {
  const tickers = normalizeTickers(next.tickers)
  tickersRef = tickers
  state = { version: 2, tickers }
  undo = null
  saveUserWatchlist(state, activeStore())
  emit()
  schedulePush()
}

export function runUserWatchlistSync(force: boolean): void {
  const f = currentFetch()
  if (!f) return
  const now = Date.now()
  if (!force && now - lastSync < WATCHLIST_SYNC_THROTTLE_MS) return
  lastSync = now
  enqueue(async () => {
    const snapshot = tickersRef
    const result = await syncWatchlist(snapshot, f, activeStore())
    if (result.status === 'unconfigured') return
    const current = tickersRef
    if (current === snapshot) {
      if (
        result.tickers.length !== snapshot.length ||
        result.tickers.some((t, i) => t !== snapshot[i])
      ) {
        const tickers = normalizeTickers(result.tickers)
        tickersRef = tickers
        undo = null
        state = { version: 2, tickers }
        saveUserWatchlist(state, activeStore())
        emit()
      }
      return
    }
    // Edited while syncing: keep the edit, add names only the server had.
    const known = new Set(snapshot)
    const extra = result.tickers.filter((t) => !known.has(t))
    if (!extra.length) return
    const merged = normalizeTickers([...current, ...extra])
    tickersRef = merged
    state = { version: 2, tickers: merged }
    saveUserWatchlist(state, activeStore())
    emit()
    await pushWatchlist(merged, f, activeStore())
  })
}

/**
 * First mounted hook starts sync and installs focus/online listeners.
 * Later instances share that one subscription. The last unmount stops it.
 * Listeners are installed by the caller so this module stays free of DOM types.
 */
export function retainUserWatchlistSync(installListeners: () => () => void): () => void {
  syncUsers += 1
  if (syncUsers === 1) {
    runUserWatchlistSync(true)
    syncCleanup = installListeners()
  }
  return () => {
    syncUsers = Math.max(0, syncUsers - 1)
    if (syncUsers === 0) {
      syncCleanup?.()
      syncCleanup = null
    }
  }
}

export function pinUserWatchlist(ticker: string): MutateResult {
  const result = addTickers(state, ticker)
  commitLocal(result.state)
  return result
}

export function removeUserWatchlist(ticker: string): void {
  commitLocal(removeTicker(state, ticker))
}

export function toggleUserWatchlist(ticker: string): MutateResult {
  const result = toggleTicker(state, ticker)
  commitLocal(result.state)
  return result
}

export function addUserWatchlistInput(raw: string): MutateResult {
  const result = addTickers(state, raw)
  commitLocal(result.state)
  return result
}

export function clearUserWatchlist(): number {
  const { state: next, previous } = clearWatchlist(state)
  if (!previous.length) return 0
  const tickers = normalizeTickers(next.tickers)
  tickersRef = tickers
  state = { version: 2, tickers }
  undo = { tickers: [...previous], count: previous.length }
  saveUserWatchlist(state, activeStore())
  emit()
  schedulePush()
  return previous.length
}

export function undoUserWatchlistClear(): void {
  if (!undo) return
  const tickers = normalizeTickers(undo.tickers)
  undo = null
  tickersRef = tickers
  state = { version: 2, tickers }
  saveUserWatchlist(state, activeStore())
  emit()
  schedulePush()
}

export function expireUserWatchlistUndo(token: UserWatchlistUndo): void {
  if (undo !== token) return
  undo = null
  emit()
}

/** Test isolation. Production leaves the overrides unset and uses localStorage + fetch. */
export function resetUserWatchlistForTests(
  store: KeyValueStore | null,
  fetchImpl?: SyncFetch | null,
): void {
  storeOverride = store
  fetchOverride = fetchImpl === undefined ? null : fetchImpl
  const loaded = loadUserWatchlist(store)
  state = loaded
  tickersRef = loaded.tickers
  undo = null
  queue = Promise.resolve()
  lastSync = 0
  emit()
}
