/**
 * Which TradingIdea Market Pulse shows for a clicked ticker.
 * A name already in the current dashboard scan wins. Otherwise the
 * single-symbol lookup result is used. A failed lookup yields no idea —
 * callers must not fill the blanks with invented numbers.
 */
import type { TradingIdea } from '../types'

export type PulseScanStatus = 'loading' | 'ready' | 'error'

export interface PulseLookupState {
  symbol: string | null
  status: 'idle' | 'loading' | 'ok' | 'not-found' | 'error'
  idea: TradingIdea | null
}

export type PulseIdeaResolution =
  | { kind: 'scan'; ticker: string; idea: TradingIdea }
  | { kind: 'lookup'; ticker: string; idea: TradingIdea }
  | { kind: 'loading'; ticker: string; idea: null }
  | { kind: 'unavailable'; ticker: string; idea: null }

export function findScanIdea(
  ideas: readonly TradingIdea[] | null | undefined,
  ticker: string,
): TradingIdea | null {
  const key = ticker.trim().toUpperCase()
  if (!key || !ideas) return null
  return ideas.find((idea) => idea.ticker.trim().toUpperCase() === key) ?? null
}

export function resolvePulseIdea(input: {
  ticker: string
  scanIdeas: readonly TradingIdea[] | null
  scanStatus: PulseScanStatus
  lookup: PulseLookupState
}): PulseIdeaResolution {
  const key = input.ticker.trim().toUpperCase()
  if (!key || input.scanStatus === 'loading') {
    return { kind: 'loading', ticker: key, idea: null }
  }

  if (input.scanStatus === 'ready') {
    const scan = findScanIdea(input.scanIdeas, key)
    if (scan) return { kind: 'scan', ticker: key, idea: scan }
  }

  const lookup =
    input.lookup.symbol?.trim().toUpperCase() === key
      ? input.lookup
      : { symbol: null, status: 'idle' as const, idea: null }

  if (lookup.status === 'ok' && lookup.idea && lookup.idea.ticker.trim().toUpperCase() === key) {
    return { kind: 'lookup', ticker: key, idea: lookup.idea }
  }
  if (lookup.status === 'not-found' || lookup.status === 'error') {
    return { kind: 'unavailable', ticker: key, idea: null }
  }
  return { kind: 'loading', ticker: key, idea: null }
}
