import { Pin, PinOff } from 'lucide-react'
import { metricTipAttrs } from '../lib/metricDefinitions'

/** Same pin control as the scanner results table. Click does not toggle a parent row. */
export function WatchlistPinButton({
  ticker,
  isPinned,
  isOnWatchlist,
  onTogglePin,
}: {
  ticker: string
  isPinned?: (ticker: string) => boolean
  isOnWatchlist?: (ticker: string) => boolean
  onTogglePin?: (ticker: string) => void
}) {
  if (!onTogglePin) return <span className="text-terminal-dim">·</span>
  const pinned = Boolean(isPinned?.(ticker))
  const onList = Boolean(isOnWatchlist?.(ticker))
  return (
    <button
      type="button"
      title={pinned ? 'Unpin' : 'Pin to watchlist'}
      aria-label={pinned ? 'Remove from watchlist' : 'Pin to watchlist'}
      {...metricTipAttrs('watchlistPin')}
      onClick={(e) => {
        e.stopPropagation()
        onTogglePin(ticker)
      }}
      className={`inline-flex min-h-9 min-w-9 items-center justify-center rounded p-1.5 ${
        onList ? 'text-terminal-amber' : 'text-terminal-dim hover:text-terminal-amber'
      }`}
    >
      {pinned ? <Pin className="h-4 w-4" /> : <PinOff className="h-4 w-4" />}
    </button>
  )
}
