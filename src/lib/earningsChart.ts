/**
 * Place earnings dates on daily bars.
 * Bar `t` is unix seconds at 09:30 America/New_York. A date with no bar
 * (weekend or holiday) snaps to the nearest session, and a tie takes the
 * next session. Upcoming dates after the last loaded bar stay off the
 * candle series: the chart pins them with a logical index instead.
 */
import type { EarningsBeat, EarningsTiming, TickerEarnings } from './earningsEvents.ts'
import { addIsoDays, asIsoDate, isoDayNumber } from './earningsEvents.ts'
import { etParts, isTradingDay } from './etTime.ts'

export interface ChartEarningsEvent {
  date: string
  role: 'past' | 'upcoming'
  timing: EarningsTiming
  fiscalLabel: string | null
  epsActual: number | null
  epsEstimate: number | null
  surprisePct: number | null
  beat: EarningsBeat | 'upcoming'
  revenueActual: number | null
  revenueEstimate: number | null
}

export interface DatedEarnings {
  date: string
  role: 'past' | 'upcoming'
}

export interface EarningsBarPlacement<T> {
  event: T
  key: string
  mode: 'bar'
  barIndex: number
  time: number
}

export interface EarningsFuturePlacement<T> {
  event: T
  key: string
  mode: 'future'
  /** Last bar index plus the trading sessions from that bar to the report. */
  logicalIndex: number
}

export type EarningsPlacement<T> = EarningsBarPlacement<T> | EarningsFuturePlacement<T>

/** How far inside the plot a future badge sits when the scale cannot map it. */
export const FUTURE_BADGE_PIN_PX = 10

export function barSessionDate(unixSeconds: number): string | null {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return null
  const date = etParts(unixSeconds * 1000).date
  return asIsoDate(date)
}

export function chartEarningsEvents(payload: TickerEarnings | null): ChartEarningsEvent[] {
  if (!payload || !Array.isArray(payload.past)) return []
  const events: ChartEarningsEvent[] = []
  for (const row of payload.past) {
    if (!row || asIsoDate(row.date) !== row.date) continue
    events.push({
      date: row.date,
      role: 'past',
      timing: row.timing ?? null,
      fiscalLabel: row.fiscalLabel ?? null,
      epsActual: numberOrNull(row.epsActual),
      epsEstimate: numberOrNull(row.epsEstimate),
      surprisePct: numberOrNull(row.surprisePct),
      beat: row.beat === 'beat' || row.beat === 'miss' || row.beat === 'meet' || row.beat === 'unknown' ? row.beat : 'unknown',
      revenueActual: numberOrNull(row.revenueActual),
      revenueEstimate: numberOrNull(row.revenueEstimate),
    })
  }
  const upcoming = payload.upcoming
  if (upcoming && asIsoDate(upcoming.date) === upcoming.date) {
    events.push({
      date: upcoming.date,
      role: 'upcoming',
      timing: upcoming.timing ?? null,
      fiscalLabel: null,
      epsActual: null,
      epsEstimate: numberOrNull(upcoming.epsEstimate),
      surprisePct: null,
      beat: 'upcoming',
      revenueActual: null,
      revenueEstimate: numberOrNull(upcoming.revenueEstimate),
    })
  }
  return events
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function earningsStatusLabel(beat: ChartEarningsEvent['beat']): string {
  switch (beat) {
    case 'beat':
      return 'Beat'
    case 'miss':
      return 'Miss'
    case 'meet':
      return 'Inline'
    case 'unknown':
      return 'Reported (no estimate)'
    case 'upcoming':
      return 'Upcoming'
  }
}

export function earningsTimingLabel(timing: EarningsTiming): string | null {
  if (timing === 'bmo') return 'Before open'
  if (timing === 'amc') return 'After close'
  if (timing === 'dmh') return 'During session'
  return null
}

interface SessionBar {
  index: number
  time: number
  date: string
}

function sessionBars(bars: readonly { t: number }[]): SessionBar[] {
  const out: SessionBar[] = []
  for (let i = 0; i < bars.length; i++) {
    const time = bars[i]!.t
    const date = barSessionDate(time)
    if (!date) continue
    out.push({ index: out.length, time, date })
  }
  return out
}

/** Trading sessions strictly after `fromDate` and on or before the report (or the next session when the report is closed). */
function tradingSessionsAfter(fromDate: string, toDate: string): number {
  let end = toDate
  if (!isTradingDay(toDate)) {
    let cursor = addIsoDays(toDate, 1)
    for (let i = 0; i < 14 && cursor; i++) {
      if (isTradingDay(cursor)) {
        end = cursor
        break
      }
      cursor = addIsoDays(cursor, 1)
    }
  }
  let count = 0
  let cursor = addIsoDays(fromDate, 1)
  for (let i = 0; i < 520 && cursor && cursor <= end; i++) {
    if (isTradingDay(cursor)) count += 1
    cursor = addIsoDays(cursor, 1)
  }
  return Math.max(count, 1)
}

function nearestBar(target: string, bars: readonly SessionBar[]): SessionBar {
  const targetDay = isoDayNumber(target) ?? 0
  let best = bars[0]!
  let bestDist = Infinity
  for (const bar of bars) {
    const day = isoDayNumber(bar.date)
    if (day == null) continue
    const dist = Math.abs(day - targetDay)
    if (dist < bestDist || (dist === bestDist && bar.index > best.index)) {
      best = bar
      bestDist = dist
    }
  }
  return best
}

export function placeEarningsOnBars<T extends DatedEarnings>(
  events: readonly T[],
  bars: readonly { t: number }[],
): EarningsPlacement<T>[] {
  const sessions = sessionBars(bars)
  if (!sessions.length) return []
  const first = sessions[0]!.date
  const last = sessions[sessions.length - 1]!.date
  const byDate = new Map<string, SessionBar>()
  for (const bar of sessions) {
    if (!byDate.has(bar.date)) byDate.set(bar.date, bar)
  }
  const placed: EarningsPlacement<T>[] = []
  events.forEach((event, eventIndex) => {
    const date = asIsoDate(event.date)
    if (!date || date < first) return
    const exact = byDate.get(date)
    if (exact) {
      placed.push({
        event,
        key: `${event.role}:${date}:${eventIndex}`,
        mode: 'bar',
        barIndex: exact.index,
        time: exact.time,
      })
      return
    }
    if (date > last) {
      if (event.role !== 'upcoming') return
      placed.push({
        event,
        key: `${event.role}:${date}:${eventIndex}`,
        mode: 'future',
        logicalIndex: sessions.length - 1 + tradingSessionsAfter(last, date),
      })
      return
    }
    const bar = nearestBar(date, sessions)
    placed.push({
      event,
      key: `${event.role}:${date}:${eventIndex}`,
      mode: 'bar',
      barIndex: bar.index,
      time: bar.time,
    })
  })
  return placed
}

/**
 * `plotWidth` is the time-scale width, which stops at the price axis.
 * A bar whose x is left of 0 or past that width is hidden.
 * A future date the scale does not draw inside the plot is pinned to the right edge.
 */
export function resolveBadgeX(
  mode: 'bar' | 'future',
  coordinate: number | null,
  plotWidth: number,
): { x: number; visible: boolean } {
  const width = Number.isFinite(plotWidth) ? plotWidth : 0
  const inside =
    coordinate != null && Number.isFinite(coordinate) && width > 0 && coordinate >= 0 && coordinate <= width
  if (mode === 'bar') {
    if (!inside || coordinate == null) return { x: coordinate ?? 0, visible: false }
    return { x: coordinate, visible: true }
  }
  if (inside && coordinate != null) return { x: coordinate, visible: true }
  if (coordinate != null && Number.isFinite(coordinate) && coordinate < 0) {
    return { x: coordinate, visible: false }
  }
  if (width <= 0) return { x: 0, visible: false }
  return { x: Math.max(0, width - FUTURE_BADGE_PIN_PX), visible: true }
}
