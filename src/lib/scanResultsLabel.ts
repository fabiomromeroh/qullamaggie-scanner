/**
 * Labels for the scan-results table.
 * The clock uses Europe/Dublin, the same zone as the header `asOf` line.
 */
import type { ScanSource } from './scanSource'

/** Header clock zone (`Header.tsx` formats `asOf` in Europe/Dublin). */
export const SCAN_HEADER_TIME_ZONE = 'Europe/Dublin'

export type DisplayedScanSource = 'Groups' | 'Themes'

export interface ScanResultMeta {
  stage1Source?: string | null
  leadingThemesMeta?: unknown
  leadingGroupsMeta?: unknown
}

/** Name the rows on screen from stage-1 meta. Yahoo and the emergency list are unnamed. */
export function scanResultSourceName(meta: ScanResultMeta | null | undefined): DisplayedScanSource | null {
  if (!meta) return null
  if (meta.leadingThemesMeta) return 'Themes'
  if (meta.leadingGroupsMeta) return 'Groups'
  const source = meta.stage1Source ?? ''
  if (source.includes('theme')) return 'Themes'
  if (source.includes('group')) return 'Groups'
  return null
}

/** `13:18` in the header time zone. Null when `asOf` is not a time. */
export function formatScanClock(
  asOf: string | null | undefined,
  timeZone: string = SCAN_HEADER_TIME_ZONE,
): string | null {
  if (!asOf) return null
  const parsed = Date.parse(asOf)
  if (!Number.isFinite(parsed)) return null
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(parsed))
  let hour = ''
  let minute = ''
  for (const part of parts) {
    if (part.type === 'hour') hour = part.value
    else if (part.type === 'minute') minute = part.value
  }
  if (hour === '24') hour = '00'
  if (!hour || !minute) return null
  return `${hour}:${minute}`
}

/** Inline chip, for example `Groups · 13:18`. Null when the source is unknown. */
export function scanResultsChip(
  source: DisplayedScanSource | null,
  clock: string | null,
): string | null {
  if (!source) return null
  return clock ? `${source} · ${clock}` : source
}

export function runningSourceName(source: ScanSource | null | undefined): DisplayedScanSource {
  return source === 'themes' ? 'Themes' : 'Groups'
}

export interface ScanResultsLabelInput {
  scanning: boolean
  failed: boolean
  displayedSource: DisplayedScanSource | null
  displayedClock: string | null
  /** Source the in-flight scan was started as. */
  activeSource: ScanSource | null
  /** Short live progress, for example `Ranking themes 31/40`. */
  progressText: string | null
}

export interface ScanResultsLabel {
  /** Inline chip. Present while idle so the header row does not grow later. */
  chip: string | null
  /** Extra line. Null while idle. */
  notice: string | null
  dim: boolean
}

/**
 * Idle: chip only. Running: previous-results line plus progress, rows dimmed.
 * Failed: the previous rows stay, with a failure line and no dimming.
 */
export function scanResultsLabel(input: ScanResultsLabelInput): ScanResultsLabel {
  const chip = scanResultsChip(input.displayedSource, input.displayedClock)
  const shown = input.displayedSource
  const when = input.displayedClock ? `, ${input.displayedClock}` : ''
  if (input.scanning) {
    const next = runningSourceName(input.activeSource)
    const base = shown
      ? `Previous results (${shown}${when}) — new ${next} scan running…`
      : `Previous results — new ${next} scan running…`
    const notice = input.progressText ? `${base} ${input.progressText}` : base
    return { chip, notice, dim: true }
  }
  if (input.failed) {
    return {
      chip,
      notice: shown
        ? `Scan failed, showing previous ${shown} results`
        : 'Scan failed, showing previous results',
      dim: false,
    }
  }
  return { chip, notice: null, dim: false }
}
