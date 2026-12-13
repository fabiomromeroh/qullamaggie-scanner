/**
 * Header "As of" line and the amber refreshing badge.
 * The clock is the asOf of the rows on screen, in Europe/Dublin, same as the header.
 * Nothing here substitutes the current time.
 */
import { DISPLAY_TIME_ZONE, formatDateTime, formatZoneLabel } from './dateFormat'

export const SCAN_ASOF_TIME_ZONE = DISPLAY_TIME_ZONE

/** `10 Dec 2026, 21:12` in the header zone. Null when `asOf` is not a time. */
export function formatHeaderAsOf(
  asOf: string | null | undefined,
  timeZone: string = SCAN_ASOF_TIME_ZONE,
): string | null {
  if (!asOf) return null
  if (timeZone === SCAN_ASOF_TIME_ZONE) return formatDateTime(asOf)
  const parsed = Date.parse(asOf)
  if (!Number.isFinite(parsed)) return null
  try {
    return new Date(parsed).toLocaleString('en-IE', {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
      hourCycle: 'h23',
    })
  } catch {
    return null
  }
}

export interface ShownScanCopyInput {
  asOf?: string | null
  scanning: boolean
  hasData: boolean
  restoredSnapshot?: boolean
  servedStale?: boolean
  /** Rows came from this browser's last save, not from the server just now. */
  savedOnDevice?: boolean
}

export interface ShownScanCopy {
  /** Full header line. `As of —` when there is nothing to date. */
  asOfText: string
  /**
   * Amber badge. Null when the blue scanning banner or the live banner should stay.
   * Examples: `Refreshing…`, `Refreshing — showing results from 10 Dec 2026, 21:12`.
   */
  refreshingBadge: string | null
}

function clockOf(asOf: string | null | undefined): { clock: string; zone: string | null } | null {
  if (!asOf) return null
  const clock = formatHeaderAsOf(asOf)
  if (!clock) return { clock: asOf, zone: null }
  return { clock, zone: formatZoneLabel(asOf) }
}

/**
 * Label the rows actually shown. Stale, restored, and on-device copies say so.
 * A live refresh of a fresh server payload keeps the plain clock.
 */
export function shownScanCopy(input: ShownScanCopyInput): ShownScanCopy {
  const timed = input.hasData ? clockOf(input.asOf) : null
  const clock = timed?.clock ?? null
  const zone = timed?.zone ?? null
  const stale = Boolean(input.restoredSnapshot || input.servedStale)
  let qualifier: string | null = null
  if (input.hasData && input.savedOnDevice) {
    qualifier = input.scanning
      ? 'previous results (saved on this device) · refreshing…'
      : 'previous results (saved on this device)'
  } else if (input.hasData && stale) {
    qualifier = input.scanning ? 'previous scan, refreshing…' : 'previous scan'
  }

  const asOfText = clock
    ? `As of ${clock}${zone ? ` ${zone}` : ''}${qualifier ? ` · ${qualifier}` : ''}`
    : 'As of —'

  let refreshingBadge: string | null = null
  if (input.hasData && input.savedOnDevice) {
    refreshingBadge =
      input.scanning && clock
        ? `Refreshing — showing results from ${clock}`
        : input.scanning
          ? 'Refreshing…'
          : 'Previous results'
  } else if (input.hasData && input.scanning && stale && clock) {
    refreshingBadge = `Refreshing — showing results from ${clock}`
  } else if (input.hasData && input.scanning && stale) {
    refreshingBadge = 'Refreshing…'
  }

  return { asOfText, refreshingBadge }
}
