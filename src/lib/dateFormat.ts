/**
 * User-visible scan, pulse, and breadth clocks.
 * 24-hour Europe/Dublin. The zone name comes from Intl:
 * GMT in winter, IST (Irish Standard Time) in summer.
 * A value that is not a time returns null. Nothing here invents "now".
 */

export const DISPLAY_TIME_ZONE = 'Europe/Dublin'

const DATE_TIME = new Intl.DateTimeFormat('en-IE', {
  timeZone: DISPLAY_TIME_ZONE,
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
})

const TIME = new Intl.DateTimeFormat('en-IE', {
  timeZone: DISPLAY_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

const ZONE = new Intl.DateTimeFormat('en-IE', {
  timeZone: DISPLAY_TIME_ZONE,
  hour: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
})

function coerce(value: string | number | Date | null | undefined): Date | null {
  if (value == null || value === '') return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** `13 Dec 2026, 15:27`. Null when the value is not a time. */
export function formatDateTime(value: string | number | Date | null | undefined): string | null {
  const date = coerce(value)
  if (!date) return null
  return DATE_TIME.format(date)
}

/** `15:27:41`. Null when the value is not a time. */
export function formatTime(value: string | number | Date | null | undefined): string | null {
  const date = coerce(value)
  if (!date) return null
  return TIME.format(date)
}

/** Short zone name for that instant: `GMT` or `IST`. Null when the value is not a time. */
export function formatZoneLabel(value: string | number | Date | null | undefined): string | null {
  const date = coerce(value)
  if (!date) return null
  const label = ZONE.formatToParts(date)
    .find((part) => part.type === 'timeZoneName')
    ?.value?.trim()
  return label ? label : null
}

/** Date and time plus the zone. `13 Dec 2026, 15:27 GMT`. */
export function formatDateTimeZoned(value: string | number | Date | null | undefined): string | null {
  const clock = formatDateTime(value)
  if (!clock) return null
  const zone = formatZoneLabel(value)
  return zone ? `${clock} ${zone}` : clock
}

/** Time of day plus the zone. `15:27:41 GMT`. */
export function formatTimeZoned(value: string | number | Date | null | undefined): string | null {
  const clock = formatTime(value)
  if (!clock) return null
  const zone = formatZoneLabel(value)
  return zone ? `${clock} ${zone}` : clock
}
