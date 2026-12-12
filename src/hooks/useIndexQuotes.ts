/**
 * QQQ and SPY quotes for the header chips.
 * Refreshes on the server quote-cache interval and pauses while the tab is hidden.
 * A failed lookup stores null. Callers show a blank, never a stand-in price.
 */
import { useEffect, useState } from 'react'
import {
  INDEX_CHIP_SYMBOLS,
  indexQuotePollDelay,
  type IndexChipSymbol,
} from '../lib/indexChips'
import type { QuotePayload } from '../lib/marketQuote'
import { fetchMarketQuote } from '../lib/watchlistQuotes'

export type IndexQuoteMap = Partial<Record<IndexChipSymbol, QuotePayload | null>>

export function useIndexQuotes(): IndexQuoteMap {
  const [quotes, setQuotes] = useState<IndexQuoteMap>({})

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const seq: Record<IndexChipSymbol, number> = { QQQ: 0, SPY: 0 }

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }

    const visibleDelay = () =>
      indexQuotePollDelay(typeof document === 'undefined' ? undefined : document.visibilityState)

    const load = () => {
      if (visibleDelay() == null) return
      for (const symbol of INDEX_CHIP_SYMBOLS) {
        const id = ++seq[symbol]
        void fetchMarketQuote(symbol)
          .then((quote) => {
            if (cancelled || seq[symbol] !== id) return
            setQuotes((prev) => ({ ...prev, [symbol]: quote }))
          })
          .catch(() => {
            if (cancelled || seq[symbol] !== id) return
            setQuotes((prev) => ({ ...prev, [symbol]: null }))
          })
      }
    }

    const schedule = () => {
      clearTimer()
      const delay = visibleDelay()
      if (delay == null) return
      timer = setTimeout(() => {
        load()
        schedule()
      }, delay)
    }

    const onVisibility = () => {
      clearTimer()
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      load()
      schedule()
    }

    load()
    schedule()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      clearTimer()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return quotes
}
