import { useCallback, useEffect, useState } from 'react'
import { useSyncExternalStore } from 'react'
import { formatAddFeedback, USER_WATCHLIST_UNDO_MS } from '../lib/userWatchlistStore'
import {
  addUserWatchlistInput,
  clearUserWatchlist,
  expireUserWatchlistUndo,
  getUserWatchlistState,
  getUserWatchlistUndo,
  pinUserWatchlist,
  removeUserWatchlist,
  retainUserWatchlistSync,
  runUserWatchlistSync,
  subscribeUserWatchlist,
  toggleUserWatchlist,
  undoUserWatchlistClear,
} from '../lib/userWatchlistLive'

/**
 * Manual watchlist: localStorage is the instant cache; /api/watchlist
 * (Cloudflare KV) keeps phone and desktop in sync. See lib/watchlistSync.ts.
 *
 * Every instance in this tab shares one list (see lib/userWatchlistLive.ts),
 * so a pin in Market Pulse shows up on the Scanner watchlist immediately.
 */
export function useUserWatchlist() {
  const state = useSyncExternalStore(
    subscribeUserWatchlist,
    getUserWatchlistState,
    getUserWatchlistState,
  )
  const undo = useSyncExternalStore(
    subscribeUserWatchlist,
    getUserWatchlistUndo,
    getUserWatchlistUndo,
  )
  const [feedback, setFeedback] = useState<string | null>(null)

  useEffect(
    () =>
      retainUserWatchlistSync(() => {
        const onVisible = () => {
          if (typeof document === 'undefined' || document.visibilityState === 'visible') {
            runUserWatchlistSync(false)
          }
        }
        window.addEventListener('focus', onVisible)
        window.addEventListener('online', onVisible)
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          window.removeEventListener('focus', onVisible)
          window.removeEventListener('online', onVisible)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }),
    [],
  )

  useEffect(() => {
    if (!undo) return
    const token = undo
    const timer = setTimeout(() => expireUserWatchlistUndo(token), USER_WATCHLIST_UNDO_MS)
    return () => clearTimeout(timer)
  }, [undo])

  const addFromInput = useCallback((raw: string) => {
    const result = addUserWatchlistInput(raw)
    setFeedback(formatAddFeedback(result))
    return result
  }, [])

  const pin = useCallback((ticker: string) => {
    const result = pinUserWatchlist(ticker)
    if (result.refusedCap.length) setFeedback(formatAddFeedback(result))
    else setFeedback(null)
  }, [])

  const remove = useCallback((ticker: string) => {
    removeUserWatchlist(ticker)
    setFeedback(null)
  }, [])

  const toggle = useCallback((ticker: string) => {
    const result = toggleUserWatchlist(ticker)
    if (result.refusedCap.length || result.rejectedInvalid.length) {
      setFeedback(formatAddFeedback(result))
    } else {
      setFeedback(null)
    }
  }, [])

  const clearAll = useCallback(() => {
    if (!clearUserWatchlist()) return
    setFeedback(null)
  }, [])

  const undoClear = useCallback(() => {
    if (!getUserWatchlistUndo()) return
    undoUserWatchlistClear()
    setFeedback(null)
  }, [])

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
