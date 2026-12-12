/**
 * Header index chips (QQQ, SPY) and the SPY 10>20 label.
 * Missing quotes and an unknown regime render as a blank mark. Never a made-up number.
 */
import { QUOTE_CACHE_TTL_MS } from './marketQuote'
import { pctClass, fmtPct, fmtPrice } from '../utils/format'

export const INDEX_CHIP_SYMBOLS = ['QQQ', 'SPY'] as const

export type IndexChipSymbol = (typeof INDEX_CHIP_SYMBOLS)[number]

/** Shown when a quote or the SPY 10>20 flag is missing. */
export const INDEX_BLANK = '—' as const

export interface IndexChipText {
  symbol: string
  dayPctText: string
  priceText: string
  /** Empty when the percent is blank. */
  dayPctClass: string
  /** False when price or day% cannot be shown. Both texts are {@link INDEX_BLANK}. */
  ready: boolean
  ariaLabel: string
}

export function format10gt20(value: boolean | null | undefined): 'ON' | 'OFF' | typeof INDEX_BLANK {
  if (value === true) return 'ON'
  if (value === false) return 'OFF'
  return INDEX_BLANK
}

export function tone10gt20(value: boolean | null | undefined): string {
  if (value === true) return 'text-terminal-green'
  if (value === false) return 'text-terminal-amber'
  return 'text-terminal-muted'
}

/** Ticker a chip click should select. Null for anything other than QQQ or SPY. */
export function indexChipSelection(symbol: string): IndexChipSymbol | null {
  const key = symbol.trim().toUpperCase()
  if (key === 'QQQ' || key === 'SPY') return key
  return null
}

/**
 * Milliseconds until the next quote refresh.
 * Null while the tab is hidden so the poll pauses.
 */
export function indexQuotePollDelay(
  visibilityState: string | undefined,
  ttlMs = QUOTE_CACHE_TTL_MS,
): number | null {
  if (visibilityState === 'hidden') return null
  return ttlMs
}

function blankChip(symbol: string): IndexChipText {
  return {
    symbol,
    dayPctText: INDEX_BLANK,
    priceText: INDEX_BLANK,
    dayPctClass: '',
    ready: false,
    ariaLabel: `${symbol} ${INDEX_BLANK} ${INDEX_BLANK}. Open chart`,
  }
}

/**
 * Chip copy from a quote payload. Both the percent and the price blank together
 * when either value is missing or not a finite number. Price must be positive.
 */
export function formatIndexChip(
  symbol: string,
  quote: { price?: number | null; dayPct?: number | null } | null | undefined,
): IndexChipText {
  const label = symbol.trim().toUpperCase()
  const price = quote?.price
  const dayPct = quote?.dayPct
  const priceOk = typeof price === 'number' && Number.isFinite(price) && price > 0
  const pctOk = typeof dayPct === 'number' && Number.isFinite(dayPct)
  if (!priceOk || !pctOk) return blankChip(label)
  const dayPctText = fmtPct(dayPct, 2)
  const priceText = fmtPrice(price)
  return {
    symbol: label,
    dayPctText,
    priceText,
    dayPctClass: pctClass(dayPct),
    ready: true,
    ariaLabel: `${label} ${dayPctText} ${priceText}. Open chart`,
  }
}
