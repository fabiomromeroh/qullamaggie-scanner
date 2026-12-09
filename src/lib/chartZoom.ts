/**
 * Pure time-scale math for the daily chart.
 * No DOM and no lightweight-charts import: the panel applies the ranges.
 */
import { CHART_RIGHT_OFFSET_BARS } from './chartData'

/**
 * Logical range on the time scale. `from` and `to` are bar indexes.
 * Indexes past the last bar are the empty margin on the right.
 */
export type LogicalRange = { from: number; to: number }

/**
 * Smallest span kept when the ticker changes. A tighter zoom is widened to
 * this many bars, unless the new series is shorter than that.
 */
export const MIN_VISIBLE_BARS = 10

/**
 * Width of a logical range (`to - from`).
 * Null when the range is missing, non-finite, or not strictly positive.
 */
export function visibleSpan(range: LogicalRange | null): number | null {
  if (!range) return null
  if (!Number.isFinite(range.from) || !Number.isFinite(range.to)) return null
  const span = range.to - range.from
  if (!Number.isFinite(span) || span <= 0) return null
  return span
}

function barCountOf(barCount: number): number {
  if (!Number.isFinite(barCount) || barCount <= 0) return 0
  return barCount
}

function offsetOf(rightOffset: number): number {
  return Number.isFinite(rightOffset) ? rightOffset : CHART_RIGHT_OFFSET_BARS
}

/**
 * Default view. This is the logical range `fitContent()` produces in
 * lightweight-charts v5 when `timeScale.rightOffset` is set,
 * `rightOffsetPixels` is unset, and bar spacing is not clamped by the width.
 *
 * `fitContent` builds a bar range from index 0 through `last + rightOffset`
 * (`last` is `barCount - 1`), sizes the bars from that count, then puts the
 * scroll offset back on `rightOffset`. The visible range is
 * `{ from: 0, to: barCount - 1 + rightOffset }`: every candle, plus the
 * standard empty margin. Checked against v5.2 in a headless chart
 * (`?chartDebug=1` publishes the same range on a normal-width panel).
 */
export function defaultRange(
  barCount: number,
  rightOffset: number = CHART_RIGHT_OFFSET_BARS,
): LogicalRange {
  const bars = barCountOf(barCount)
  const offset = offsetOf(rightOffset)
  if (bars <= 0) return { from: 0, to: 0 }
  const to = bars - 1 + offset
  if (!(to > 0)) return { from: 0, to: 0 }
  return { from: 0, to }
}

/**
 * Visible range after a new ticker replaces the previous series.
 *
 * Keeps the previous span (`to - from`) and pins the right edge at
 * `barCount - 1 + rightOffset`, so the latest candle stays in view with the
 * usual empty margin. The span is clamped to
 * `[min(MIN_VISIBLE_BARS, fullSpan), fullSpan]`. `fullSpan` is the default
 * span, `barCount + rightOffset - 1`: one less than the inclusive width
 * `barCount + rightOffset` that `fitContent` uses for bar spacing, because a
 * logical span is `to - from`. A shorter series therefore shows the whole
 * default view, and `from` does not sit left of that view. A null or invalid
 * previous range falls back to `defaultRange`.
 */
export function rangeForTickerSwitch(
  prevRange: LogicalRange | null,
  barCount: number,
  rightOffset: number = CHART_RIGHT_OFFSET_BARS,
): LogicalRange {
  const fallback = defaultRange(barCount, rightOffset)
  const span = visibleSpan(prevRange)
  if (span == null) return fallback

  const bars = barCountOf(barCount)
  const offset = offsetOf(rightOffset)
  const fullSpan = fallback.to - fallback.from
  const minSpan = Math.min(MIN_VISIBLE_BARS, fullSpan)
  // Inclusive width is `barCount + rightOffset`. Cap at `fullSpan` so the
  // left edge stays on the default view instead of opening a blank bar.
  const maxSpan = Math.min(Math.max(minSpan, bars + offset), fullSpan)
  let next = span
  if (next < minSpan) next = minSpan
  if (next > maxSpan) next = maxSpan
  return { from: fallback.to - next, to: fallback.to }
}
