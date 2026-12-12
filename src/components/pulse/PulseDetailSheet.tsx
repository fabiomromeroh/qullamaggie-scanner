import { SplitDetailSheet } from '../SplitDetailSheet'
import { ResizeHandle } from '../ResizeHandle'
import { usePulseDockWidth } from '../../hooks/usePulseDockWidth'
import { usePulseIdea } from '../../hooks/usePulseIdea'
import { useUserWatchlist } from '../../hooks/useUserWatchlist'
import { loadStoredScanFilters } from '../../lib/ideaFilters'
import { useLiquidityFilters } from '../../lib/liquidityFilters'
import type { TickerModalTarget } from '../../lib/tickerModalContext'
import type { TradingIdea } from '../../types'

const NO_SCAN_IDEAS: TradingIdea[] = []

/**
 * Scanner detail sheet for a Market Pulse ticker.
 * No narrow scan list — prev/next walks the member list the click came from.
 * The fragment keeps the resize handle and the sheet as siblings of the list,
 * so a desktop row can put the list on the left and this pane on the right.
 */
export function PulseDetailSheet({
  target,
  onClose,
  onSelectTicker,
}: {
  target: TickerModalTarget
  onClose: () => void
  onSelectTicker: (ticker: string) => void
}) {
  const view = usePulseIdea(target.ticker)
  const dock = usePulseDockWidth()
  const watchlist = useUserWatchlist()
  const { filters: liquidity } = useLiquidityFilters()
  const filters = loadStoredScanFilters()
  const idea = view.kind === 'scan' || view.kind === 'lookup' ? view.idea : null

  return (
    <>
      <ResizeHandle
        variant="panel"
        invert
        label="Resize detail panel"
        onDelta={dock.resize}
        onReset={dock.reset}
      />
      <SplitDetailSheet
        placement="dock"
        frameWidth={dock.width}
        idea={idea}
        ideas={NO_SCAN_IDEAS}
        scanList={false}
        navTickers={target.list}
        pendingTicker={target.ticker}
        pendingName={target.name}
        detailStatus={idea ? undefined : view.kind === 'unavailable' ? 'unavailable' : 'loading'}
        onSelectTicker={onSelectTicker}
        onClose={onClose}
        source={view.source}
        isPinned={watchlist.isPinned}
        onTogglePin={watchlist.toggle}
        groupRank={null}
        filters={filters}
        liquidity={liquidity}
      />
    </>
  )
}
