/**
 * America/New_York clock parts. DST-safe because the parts come from Intl,
 * not from a fixed offset. Behaviour matches the helpers that used to live
 * in rvolTod.ts. The completed-session RVOL rule uses this, including the
 * NYSE holiday calendar.
 */

const ET_ZONE = 'America/New_York'
const OPEN_MINUTES = 9 * 60 + 30
const CLOSE_MINUTES = 16 * 60

const ET_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: ET_ZONE,
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export interface EtParts {
  /** YYYY-MM-DD in America/New_York. */
  date: string
  hour: number
  minute: number
  /** Minutes since midnight ET. */
  minutes: number
  weekday: string
}

export function etParts(epochMs: number): EtParts {
  const parts = ET_FORMAT.formatToParts(new Date(epochMs))
  let year = ''
  let month = ''
  let day = ''
  let hour = 0
  let minute = 0
  let weekday = ''
  for (const part of parts) {
    if (part.type === 'year') year = part.value
    else if (part.type === 'month') month = part.value
    else if (part.type === 'day') day = part.value
    else if (part.type === 'hour') hour = Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
    else if (part.type === 'weekday') weekday = part.value
  }
  if (hour === 24) hour = 0
  return {
    date: `${year}-${month}-${day}`,
    hour,
    minute,
    minutes: hour * 60 + minute,
    weekday,
  }
}

export function isWeekdayEt(epochMs: number): boolean {
  const { weekday } = etParts(epochMs)
  return weekday !== 'Sat' && weekday !== 'Sun'
}

/** Weekday and 09:30 <= ET clock < 16:00. Does not know NYSE holidays. */
export function isRegularSession(epochMs: number): boolean {
  if (!isWeekdayEt(epochMs)) return false
  const { minutes } = etParts(epochMs)
  return minutes >= OPEN_MINUTES && minutes < CLOSE_MINUTES
}

/**
 * NYSE full-day closures, 2025–2027. Weekends are handled separately.
 * Early closes are not listed. A holiday missing from this set is treated
 * as a trading day.
 */
export const NYSE_FULL_CLOSURES: ReadonlySet<string> = new Set([
  '2025-01-01',
  '2025-01-09',
  '2025-01-20',
  '2025-02-17',
  '2025-04-18',
  '2025-05-26',
  '2025-06-19',
  '2025-07-04',
  '2025-09-01',
  '2025-11-27',
  '2025-12-25',
  '2026-01-01',
  '2026-01-19',
  '2026-02-16',
  '2026-04-03',
  '2026-05-25',
  '2026-06-19',
  '2026-07-03',
  '2026-09-07',
  '2026-11-26',
  '2026-12-25',
  '2027-01-01',
  '2027-01-18',
  '2027-02-15',
  '2027-03-26',
  '2027-05-31',
  '2027-06-18',
  '2027-07-05',
  '2027-09-06',
  '2027-11-25',
  '2027-12-24',
])

/** Short weekday (Mon, Fri) for a YYYY-MM-DD calendar date. */
export function weekdayAbbrev(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  if (!y || !m || !d) return ''
  // 17:00 UTC is still that calendar date in both EST (UTC−5) and EDT (UTC−4).
  return etParts(Date.UTC(y, m - 1, d, 17, 0, 0)).weekday
}

export function isNyseHoliday(isoDate: string): boolean {
  return NYSE_FULL_CLOSURES.has(isoDate)
}

export function isTradingDay(isoDate: string): boolean {
  const weekday = weekdayAbbrev(isoDate)
  if (weekday === 'Sat' || weekday === 'Sun' || weekday === '') return false
  return !NYSE_FULL_CLOSURES.has(isoDate)
}
