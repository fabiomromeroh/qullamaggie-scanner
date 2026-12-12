/**
 * Columns kept in the Market Pulse list while the desktop detail dock is open.
 * Same "second metric when the list is wide enough" rule as the scanner's
 * narrow results list (`narrowListShowsRvol`).
 */
import { narrowListShowsRvol } from './splitLayout'

export interface PulseCompactSpec {
  key: string
  /** Group, theme, or ticker label. */
  name?: boolean
  /** Period or percent column that can be the active one. */
  period?: boolean
  /** Small extra column, shown only when the list is wide enough. */
  extra?: boolean
}

/** True when the narrow list can fit one more small column. */
export function pulseListShowsExtra(listWidth: number): boolean {
  return narrowListShowsRvol(listWidth)
}

/**
 * Name plus the active period. `showExtra` adds the extra column when it
 * is not already one of those two. Specs with no compact flags are returned
 * unchanged so a closed table is not filtered.
 */
export function selectPulseCompactKeys(
  specs: readonly PulseCompactSpec[],
  activeKey: string,
  showExtra: boolean,
  fallbackPeriod?: string,
): string[] {
  if (!specs.some((spec) => spec.name || spec.period || spec.extra)) {
    return specs.map((spec) => spec.key)
  }
  const name = specs.find((spec) => spec.name)
  const periods = specs.filter((spec) => spec.period)
  const active =
    periods.find((spec) => spec.key === activeKey) ??
    periods.find((spec) => spec.key === fallbackPeriod) ??
    periods[0]
  const extra = showExtra ? specs.find((spec) => spec.extra) : undefined
  const keys: string[] = []
  if (name) keys.push(name.key)
  if (active && !keys.includes(active.key)) keys.push(active.key)
  if (extra && !keys.includes(extra.key)) keys.push(extra.key)
  return keys
}

export interface MemberCompactCells {
  ticker: true
  pct: true
  /** Price, or another short metric, when the list is wide enough. */
  price: boolean
  /** Company or holding name. Hidden while the list is compact. */
  company: boolean
}

/** Full member row, or ticker + % (and price when the list is wide enough). */
export function memberCompactCells(compact: boolean, listWidth: number): MemberCompactCells {
  if (!compact) return { ticker: true, pct: true, price: true, company: true }
  return {
    ticker: true,
    pct: true,
    price: pulseListShowsExtra(listWidth),
    company: false,
  }
}
