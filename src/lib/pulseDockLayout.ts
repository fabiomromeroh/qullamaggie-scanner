/**
 * Desktop Market Pulse split while a stock is open.
 * The list uses the scanner's narrow-list range. The detail dock gets
 * whatever width is left. Below 1024px the sheet is full screen and these
 * widths are unused.
 *
 * `qm-pulse-dock-width` used to store the dock width (default 720). That
 * value must not size the dock. The list preference lives under a new key.
 */
import {
  SPLIT_LIST_DEFAULT,
  SPLIT_LIST_MAX,
  SPLIT_LIST_MIN,
  clampListPref,
  clampListWidth,
} from './splitLayout'

export const PULSE_LIST_MIN = SPLIT_LIST_MIN
export const PULSE_LIST_MAX = SPLIT_LIST_MAX
export const PULSE_LIST_DEFAULT = SPLIT_LIST_DEFAULT
/** Matches the 6px panel resize handle between the list and the dock. */
export const PULSE_DOCK_HANDLE_PX = 6
/** Saved narrow-list width. */
export const PULSE_LIST_WIDTH_KEY = 'qm-pulse-list-width'
/** Legacy key. Stored the detail pane width. Never apply it as a dock width. */
export const PULSE_DOCK_WIDTH_KEY = 'qm-pulse-dock-width'

function finiteInt(n: number): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  return Math.round(n)
}

/**
 * True when a saved number is an old dock width (outside the list band).
 * The previous dock range started at 520, so 720 and its neighbors land here.
 */
export function isLegacyPulseDockWidth(raw: unknown): boolean {
  const rounded = typeof raw === 'number' ? finiteInt(raw) : null
  if (rounded == null) return false
  return rounded < PULSE_LIST_MIN || rounded > PULSE_LIST_MAX
}

/**
 * List width to restore. A number inside 220–320 is a list preference.
 * Anything else, including a legacy dock width passed as `legacyDockRaw`,
 * falls back to the scanner list default so the dock stays wide.
 */
export function resolvePulseListPref(listRaw: unknown, legacyDockRaw?: unknown): number {
  if (isLegacyPulseDockWidth(legacyDockRaw) && (listRaw == null || isLegacyPulseDockWidth(listRaw))) {
    return PULSE_LIST_DEFAULT
  }
  if (typeof listRaw !== 'number' || !Number.isFinite(listRaw)) return PULSE_LIST_DEFAULT
  const rounded = Math.round(listRaw)
  if (rounded < PULSE_LIST_MIN || rounded > PULSE_LIST_MAX) return PULSE_LIST_DEFAULT
  return rounded
}

export interface PulseSplitWidths {
  list: number
  dock: number
}

/**
 * List column plus the dock that fills the rest of the viewport.
 * The list goes through `clampListWidth` (scanner floors). The dock is
 * viewport − list − handle, and is never a saved dock width.
 */
export function pulseSplitWidths(listPref: number, viewportWidth: number): PulseSplitWidths {
  const viewport = finiteInt(viewportWidth)
  if (viewport == null || viewport <= 0) return { list: 0, dock: 0 }
  const list = clampListWidth(listPref, viewport, true)
  const dock = Math.max(0, viewport - list - PULSE_DOCK_HANDLE_PX)
  return { list, dock }
}

/** Next saved list width after a drag. Positive delta widens the list. */
export function nextPulseListPref(pref: number, deltaPx: number): number {
  const base = resolvePulseListPref(pref)
  const delta = finiteInt(deltaPx) ?? 0
  return clampListPref(base + delta)
}
