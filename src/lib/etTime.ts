/**
 * America/New_York clock parts. DST-safe because the parts come from Intl,
 * not from a fixed offset. Behaviour matches the helpers that used to live
 * in rvolTod.ts. Pre-market and the completed-session RVOL rule both use this.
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
