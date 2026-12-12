/**
 * Which idea the scanner chart sheet shows.
 * A row already resolved from the current scan (or group view) wins.
 * A watchlist ticker that is not in those rows still opens the sheet:
 * metrics come only from the shared single-symbol lookup. A miss stays blank.
 */
import type { PulseIdeaResolution } from './pulseIdea'
import type { TradingIdea } from '../types'

export type ScannerDetailState =
  | { open: false }
  | {
      open: true
      idea: TradingIdea
      status: 'ready'
      pendingTicker: string
    }
  | {
      open: true
      idea: null
      status: 'loading' | 'unavailable'
      pendingTicker: string
    }

function tickerKey(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase()
}

function withOutsideScan(idea: TradingIdea): TradingIdea {
  if (idea.outsideScan === true) return idea
  return { ...idea, outsideScan: true }
}

export function resolveScannerDetail(input: {
  selectedTicker: string | null
  selectedIdea: TradingIdea | null
  lookup: PulseIdeaResolution
}): ScannerDetailState {
  const key = tickerKey(input.selectedTicker)
  if (!key) return { open: false }

  if (input.selectedIdea) {
    return {
      open: true,
      idea: input.selectedIdea,
      status: 'ready',
      pendingTicker: tickerKey(input.selectedIdea.ticker) || key,
    }
  }

  const lookup = input.lookup
  if (tickerKey(lookup.ticker) !== key) {
    return { open: true, idea: null, status: 'loading', pendingTicker: key }
  }

  if (
    (lookup.kind === 'scan' || lookup.kind === 'lookup') &&
    lookup.idea &&
    tickerKey(lookup.idea.ticker) === key
  ) {
    const idea = lookup.kind === 'lookup' ? withOutsideScan(lookup.idea) : lookup.idea
    return { open: true, idea, status: 'ready', pendingTicker: key }
  }

  if (lookup.kind === 'unavailable') {
    return { open: true, idea: null, status: 'unavailable', pendingTicker: key }
  }

  return { open: true, idea: null, status: 'loading', pendingTicker: key }
}
