import { etParts, isRegularSession, isTradingDay } from './etTime'

/** How often Breadth re-fetches while the US regular session is open. */
export const BREADTH_OPEN_REFRESH_MS = 15 * 60 * 1000

/**
 * True during the regular NYSE session on a trading day.
 * Weekends and full-day holidays are closed. Early closes are not listed.
 */
export function breadthRefreshWhileVisible(now: number): boolean {
  if (!Number.isFinite(now)) return false
  return isTradingDay(etParts(now).date) && isRegularSession(now)
}
