/**
 * Pure layout and keyboard helpers for the chart + detail split view.
 * Widths are pixels. Callers persist preferences; these functions only clamp.
 */
import { fmtPct, fmtPrice, fmtRvol } from '../utils/format'

export const SPLIT_MIN_CHART = 560
export const SPLIT_MIN_PANEL = 380
/**
 * Floors used when the viewport cannot hold both preferred minimums.
 * Keeps a drag on a short desktop from collapsing either pane.
 */
export const SPLIT_FLOOR_CHART = 200
export const SPLIT_FLOOR_PANEL = 160
export const SPLIT_DEFAULT_PANEL = 400
export const SPLIT_PANEL_WIDTH_KEY = 'qm-split-panel-width'
/** Narrow results list on the left of the full-width desktop detail view. */
export const SPLIT_LIST_MIN = 220
export const SPLIT_LIST_MAX = 320
export const SPLIT_LIST_DEFAULT = 260
/** Show RVOL on a narrow row once the list is at least this wide. */
export const NARROW_LIST_RVOL_MIN = 280
export const SPLIT_LIST_WIDTH_KEY = 'qm-split-list-width'

const NATIVE_POPUP_INPUT_TYPES = new Set([
  'color',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
])

export interface SplitMins {
  chart: number
  panel: number
}

export interface SplitWidths {
  chart: number
  panel: number
}

function finiteNonNeg(n: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 0
  return n
}

function finiteNonNegInt(n: number): number {
  return Math.round(finiteNonNeg(n))
}

function ratioSplit(total: number, chartShare: number): SplitWidths {
  const chart = Math.min(total, Math.max(0, Math.round(total * chartShare)))
  return { chart, panel: total - chart }
}

/**
 * Fit chart + panel into `totalWidth`.
 *
 * Returned widths are >= 0 and sum to the rounded total.
 * The requested ratio is scaled to that total, then clamped.
 * Preferred minimums apply when they both fit. Otherwise absolute floors
 * apply when those fit. If the total is tighter than the floors, minimums
 * are dropped and the requested ratio is kept (the preferred-min ratio is
 * used when the request is empty).
 */
export function clampSplitWidths(
  totalWidth: number,
  chartWidth: number,
  panelWidth: number,
  mins: SplitMins,
): SplitWidths {
  const total = finiteNonNegInt(totalWidth)
  if (total === 0) return { chart: 0, panel: 0 }

  const minChart = finiteNonNegInt(mins.chart)
  const minPanel = finiteNonNegInt(mins.panel)
  const reqChart = finiteNonNeg(chartWidth)
  const reqPanel = finiteNonNeg(panelWidth)
  const reqSum = reqChart + reqPanel
  const basis = minChart + minPanel
  const requestedShare = reqSum > 0 ? reqChart / reqSum : basis > 0 ? minChart / basis : 0.5

  let floorChart = minChart
  let floorPanel = minPanel
  if (floorChart + floorPanel > total) {
    const absChart = Math.min(minChart, SPLIT_FLOOR_CHART)
    const absPanel = Math.min(minPanel, SPLIT_FLOOR_PANEL)
    if (absChart + absPanel <= total && absChart + absPanel > 0) {
      floorChart = absChart
      floorPanel = absPanel
    } else {
      return ratioSplit(total, requestedShare)
    }
  }

  const panelShare = reqSum > 0 ? reqPanel / reqSum : 0.5
  const maxPanel = total - floorChart
  const panel = Math.min(maxPanel, Math.max(floorPanel, Math.round(total * panelShare)))
  return { chart: total - panel, panel }
}

/** Saved list width, clamped to the preferred 220–320 range. */
export function clampListPref(width: number): number {
  const raw = Number.isFinite(width) ? Math.round(width) : SPLIT_LIST_DEFAULT
  return Math.min(SPLIT_LIST_MAX, Math.max(SPLIT_LIST_MIN, raw))
}

/**
 * Display width of the narrow ticker list.
 * `open` false → 0. Otherwise the saved width, shrunk only when the viewport
 * cannot hold the chart and panel floors beside it.
 */
export function clampListWidth(width: number, totalWidth: number, open = true): number {
  if (!open) return 0
  const pref = clampListPref(width)
  const total = finiteNonNegInt(totalWidth)
  if (total <= 0) return 0
  const cap = Math.max(0, total - SPLIT_FLOOR_CHART - SPLIT_FLOOR_PANEL)
  if (cap <= 0) return 0
  return Math.min(pref, cap)
}

export function narrowListShowsRvol(listWidth: number): boolean {
  return listWidth >= NARROW_LIST_RVOL_MIN
}

/**
 * Width the chart/metrics split is fitted into.
 * A docked sheet passes its own pane width. The overlay sheet passes nothing
 * and uses the viewport, which is the full-screen scanner layout.
 */
export function splitFrameWidth(frameWidth: number | null | undefined, viewport: number): number {
  if (typeof frameWidth === 'number' && Number.isFinite(frameWidth) && frameWidth > 0) {
    return Math.round(frameWidth)
  }
  if (typeof viewport === 'number' && Number.isFinite(viewport) && viewport > 0) {
    return Math.round(viewport)
  }
  return 0
}

export interface NarrowRowInput {
  ticker: string
  price?: number | null
  dayPct?: number | null
  rvol?: number | null
}

export interface NarrowRowText {
  ticker: string
  price: string
  dayPct: string
  rvol: string | null
}

/** Ticker plus price and day% (and RVOL when it fits) for the narrow detail list. */
export function formatNarrowRow(row: NarrowRowInput, showRvol = false): NarrowRowText {
  const ticker = row.ticker.trim().toUpperCase()
  const price = row.price != null && Number.isFinite(row.price) ? fmtPrice(row.price) : '—'
  const dayPct = row.dayPct != null && Number.isFinite(row.dayPct) ? fmtPct(row.dayPct) : '—'
  const rvol =
    showRvol && row.rvol != null && Number.isFinite(row.rvol) ? fmtRvol(row.rvol) : null
  return { ticker, price, dayPct, rvol }
}

/**
 * Next index for ArrowUp (-1) / ArrowDown (1) inside the displayed rows.
 * Wraps at the ends. Empty list → -1. A single row stays put.
 * Unknown `current`: Down starts at 0, Up starts at the last row.
 * Duplicate tickers resolve to the first match.
 */
export function nextTickerIndex(
  rows: readonly string[],
  current: string | null,
  direction: 1 | -1,
): number {
  const n = rows.length
  if (n === 0) return -1
  const step: 1 | -1 = direction < 0 ? -1 : 1
  const idx = current == null ? -1 : rows.indexOf(current)
  if (idx === -1) return step > 0 ? 0 : n - 1
  return (idx + step + n) % n
}

function tagNameOf(el: unknown): string {
  if (el == null || typeof el !== 'object') return ''
  const tag = (el as { tagName?: unknown }).tagName
  return typeof tag === 'string' ? tag.toUpperCase() : ''
}

/** True when arrow-key row navigation should ignore the event target. */
export function isTypingTarget(el: unknown): boolean {
  if (el == null || typeof el !== 'object') return false
  if ((el as { isContentEditable?: unknown }).isContentEditable === true) return true
  const tag = tagNameOf(el)
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * Esc closes the split sheet unless the target may have a native popup open:
 * a `<select>`, an input bound to a datalist, or a date/time/color input.
 * Plain text inputs and textareas do not swallow Esc.
 */
export function escClosesSheet(el: unknown): boolean {
  const tag = tagNameOf(el)
  if (tag === 'SELECT') return false
  if (tag !== 'INPUT') return true
  const node = el as { type?: unknown; list?: unknown }
  if (node.list != null && node.list !== false) return false
  const type = typeof node.type === 'string' ? node.type.toLowerCase() : 'text'
  return !NATIVE_POPUP_INPUT_TYPES.has(type)
}
