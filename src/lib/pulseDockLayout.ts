/**
 * Desktop Market Pulse split: list on the left, detail sheet on the right.
 * Widths are pixels. The hook persists a preference; these functions only clamp.
 * Below the 1024px sheet breakpoint the dock width is unused (full-screen sheet).
 */

export const PULSE_DOCK_MIN = 520
export const PULSE_DOCK_MAX = 1800
export const PULSE_DOCK_DEFAULT = 720
/** Left column floor so the tables stay usable beside the detail pane. */
export const PULSE_LIST_MIN = 280
/** Matches the 6px panel resize handle. */
export const PULSE_DOCK_HANDLE_PX = 6
export const PULSE_DOCK_WIDTH_KEY = 'qm-pulse-dock-width'

function finiteInt(n: number): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  return Math.round(n)
}

/** Saved detail width, clamped to the absolute min/max. Ignores the viewport. */
export function clampPulseDockPref(width: number): number {
  const raw = finiteInt(width)
  if (raw == null) return PULSE_DOCK_DEFAULT
  return Math.min(PULSE_DOCK_MAX, Math.max(PULSE_DOCK_MIN, raw))
}

/**
 * Detail width that still leaves the list its minimum and the resize handle.
 * When the viewport cannot hold both minimums, the saved preference is kept
 * (the phone sheet does not use this width).
 */
export function clampPulseDockWidth(pref: number, viewportWidth: number): number {
  const requested = clampPulseDockPref(pref)
  const viewport = finiteInt(viewportWidth)
  if (viewport == null || viewport <= 0) return requested
  const max = viewport - PULSE_LIST_MIN - PULSE_DOCK_HANDLE_PX
  if (max < PULSE_DOCK_MIN) return requested
  return Math.min(requested, max)
}

/**
 * Next saved width after a drag. `deltaPx` is already signed for the right pane
 * (positive widens the detail). Starts from the width on screen so a viewport
 * cap does not eat the first pixels of the drag.
 */
export function nextPulseDockPref(pref: number, deltaPx: number, viewportWidth: number): number {
  const shown = clampPulseDockWidth(pref, viewportWidth)
  const delta = finiteInt(deltaPx) ?? 0
  return clampPulseDockPref(shown + delta)
}
