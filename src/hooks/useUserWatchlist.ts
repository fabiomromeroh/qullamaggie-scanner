import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyValueStore } from '../lib/persist'
import {
  pushWatchlist,
  syncWatchlist,
  WATCHLIST_SYNC_THROTTLE_MS,
  type SyncFetch,
} from '../lib/watchlistSync'
import {
  addTickers,
  clearWatchlist,
  formatAddFeedback,
  loadUserWatchlist,
  normalizeTickers,
  removeTicker,
  restoreWatchlist,
  saveUserWatchlist,
  toggleTicker,
  USER_WATCHLIST_UNDO_MS,
  type UserWatchlistState,
} from '../lib/userWatchlistStore'

function browserStore(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function syncFetch(): SyncFetch | null {
  return typeof fetch === 'function' ? (fetch.bind(globalThis) as unknown as SyncFetch) : null
}

/**
 * Manual watchlist: localStorage is the instant cache; /api/watchlist
 * (Cloudflare KV) keeps phone and desktop in sync. See lib/watchlistSync.ts.
 */
export function useUserWatchlist() {
  const [state, setState] = useState<UserWatchlistState>(() => loadUserWatchlist())
  const [feedback, setFeedback] = useState<string | null>(null)
  const [undo, setUndo] = useState<{ tickers: string[]; count: number } | null>(null)
  const persistReady = useRef(false)
  const tickersRef = useRef(state.tickers)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const lastSyncRef = useRef(0)

  useEffect(() => {
    tickersRef.current = state.tickers
  }, [state.tickers])

  useEffect(() => {
    if (!persistReady.current) {
      persistReady.current = true
      return
    }
    saveUserWatchlist(state)
  }, [state])

  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), USER_WATCHLIST_UNDO_MS)
    return () => clearTimeout(timer)
  }, [undo])

  /** Serialise sync + push so they never interleave. */
  const enqueue = useCallback((job: () => Promise<void>) => {
    queueRef.current = queueRef.current.then(job).catch(() => undefined)
  }, [])

  const schedulePush = useCallback(() => {
    const f = syncFetch()
    if (!f) return
    enqueue(async () => {
      await pushWatchlist(tickersRef.current, f, browserStore())
    })
  }, [enqueue])

  /** Local edit: show it now, keep the ref current for chained edits, then push. */
  const commit = useCallback(
    (next: UserWatchlistState) => {
      tickersRef.current = next.tickers
      setState(next)
      schedulePush()
    },
    [schedulePush],
  )

  const runSync = useCallback(
    (force: boolean) => {
      const f = syncFetch()
      if (!f) return
      const now = Date.now()
      if (!force && now - lastSyncRef.current < WATCHLIST_SYNC_THROTTLE_MS) return
      lastSyncRef.current = now
      enqueue(async () => {
        const snapshot = tickersRef.current
        const result = await syncWatchlist(snapshot, f, browserStore())
        if (result.status === 'unconfigured') return
        const current = tickersRef.current
        if (current === snapshot) {
          if (
            result.tickers.length !== snapshot.length ||
            result.tickers.some((t, i) => t !== snapshot[i])
          ) {
            tickersRef.current = result.tickers
            setUndo(null)
            setState({ version: 2, tickers: result.tickers })
          }
          return
        }
        // Edited while syncing: keep the edit, add names only the server had.
        const known = new Set(snapshot)
        const extra = result.tickers.filter((t) => !known.has(t))
        if (!extra.length) return
        const merged = normalizeTickers([...current, ...extra])
        tickersRef.current = merged
        setState({ version: 2, tickers: merged })
        await pushWatchlist(merged, f, browserStore())
      })
    },
    [enqueue],
  )

  useEffect(() => {
    runSync(true)
    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') runSync(false)
    }
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [runSync])

  const apply = useCallback(
    (next: UserWatchlistState) => {
      setUndo(null)
      commit(next)
    },
    [commit],
  )

  const addFromInput = useCallback((raw: string) => {
    const result = addTickers({ version: 2, tickers: tickersRef.current }, raw)
    apply(result.state)
    setFeedback(formatAddFeedback(result))
    return result
  }, [apply])

  const pin = useCallback(
    (ticker: string) => {
      const result = addTickers({ version: 2, tickers: tickersRef.current }, ticker)
      apply(result.state)
      if (result.refusedCap.length) setFeedback(formatAddFeedback(result))
      else setFeedback(null)
    },
    [apply],
  )

  const remove = useCallback(
    (ticker: string) => {
      apply(removeTicker({ version: 2, tickers: tickersRef.current }, ticker))
      setFeedback(null)
    },
    [apply],
  )

  const toggle = useCallback(
    (ticker: string) => {
      const result = toggleTicker({ version: 2, tickers: tickersRef.current }, ticker)
      apply(result.state)
      if (result.refusedCap.length || result.rejectedInvalid.length) {
        setFeedback(formatAddFeedback(result))
      } else {
        setFeedback(null)
      }
    },
    [apply],
  )

  const clearAll = useCallback(() => {
    const { state: next, previous } = clearWatchlist({
      version: 2,
      tickers: tickersRef.current,
    })
    if (!previous.length) return
    commit(next)
    setUndo({ tickers: previous, count: previous.length })
    setFeedback(null)
  }, [commit])

  const undoClear = useCallback(() => {
    if (!undo) return
    commit(restoreWatchlist(undo.tickers))
    setUndo(null)
    setFeedback(null)
  }, [undo, commit])

  const isOnList = useCallback(
    (ticker: string) => state.tickers.includes(ticker.trim().toUpperCase()),
    [state.tickers],
  )

  return {
    tickers: state.tickers,
    feedback,
    undoCount: undo?.count ?? null,
    pin,
    unpin: remove,
    toggle,
    remove,
    addFromInput,
    clearAll,
    undoClear,
    isOnWatchlist: isOnList,
    isPinned: isOnList,
  }
}
