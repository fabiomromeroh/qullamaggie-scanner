import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { CHART_RIGHT_OFFSET_BARS } from '../src/lib/chartData.ts'
import {
  MIN_VISIBLE_BARS,
  defaultRange,
  rangeForTickerSwitch,
  visibleSpan,
  type LogicalRange,
} from '../src/lib/chartZoom.ts'

function lastBarInView(range: LogicalRange, barCount: number): boolean {
  const last = barCount - 1
  return range.from <= last && last <= range.to
}

test('visible span is to minus from, and invalid ranges have no span', () => {
  assert.equal(visibleSpan({ from: 1.5, to: 11.5 }), 10)
  assert.equal(visibleSpan({ from: 0, to: 109 }), 109)
  assert.equal(visibleSpan(null), null)
  assert.equal(visibleSpan({ from: 1, to: Number.NaN }), null)
  assert.equal(visibleSpan({ from: 3, to: 3 }), null)
  assert.equal(visibleSpan({ from: 8, to: 4 }), null)
  assert.equal(visibleSpan({ from: Number.POSITIVE_INFINITY, to: 4 }), null)
})

test('defaultRange is every bar plus the standard right offset', () => {
  assert.equal(CHART_RIGHT_OFFSET_BARS, 10)
  assert.deepEqual(defaultRange(100), { from: 0, to: 109 })
  assert.deepEqual(defaultRange(1), { from: 0, to: 10 })
  assert.deepEqual(defaultRange(100, 0), { from: 0, to: 99 })
  assert.deepEqual(defaultRange(30, 10), { from: 0, to: 39 })
  assert.equal(visibleSpan(defaultRange(250)), 250 - 1 + CHART_RIGHT_OFFSET_BARS)
  assert.deepEqual(defaultRange(40), defaultRange(40, CHART_RIGHT_OFFSET_BARS))
  assert.deepEqual(defaultRange(0), { from: 0, to: 0 })
  assert.deepEqual(defaultRange(-4), { from: 0, to: 0 })
  assert.deepEqual(defaultRange(10, Number.NaN), defaultRange(10))
})

test('span is preserved across tickers with different bar counts', () => {
  const prev = { from: 120, to: 180 }
  const wide = rangeForTickerSwitch(prev, 400)
  const mid = rangeForTickerSwitch(prev, 90)
  assert.equal(visibleSpan(prev), 60)
  assert.equal(visibleSpan(wide), 60)
  assert.equal(visibleSpan(mid), 60)
  assert.equal(wide.to, 400 - 1 + CHART_RIGHT_OFFSET_BARS)
  assert.equal(mid.to, 90 - 1 + CHART_RIGHT_OFFSET_BARS)
  assert.equal(wide.from, wide.to - 60)
  assert.equal(mid.from, mid.to - 60)
  assert.equal(lastBarInView(wide, 400), true)
  assert.equal(lastBarInView(mid, 90), true)
})

test('fewer bars clamp to the full view and do not start left of the default', () => {
  const prev = { from: 0, to: 220 }
  const barCount = 30
  const next = rangeForTickerSwitch(prev, barCount)
  const fallback = defaultRange(barCount)
  const span = visibleSpan(next)
  assert.ok(span != null)
  assert.ok(Math.abs(span - (barCount + CHART_RIGHT_OFFSET_BARS)) <= 1)
  assert.equal(next.to, barCount - 1 + CHART_RIGHT_OFFSET_BARS)
  assert.ok(next.from >= fallback.from)
  assert.deepEqual(next, fallback)
  assert.equal(lastBarInView(next, barCount), true)
})

test('right edge stays on the latest candle plus the right margin', () => {
  for (const barCount of [1, 12, 80, 500]) {
    const next = rangeForTickerSwitch({ from: 5, to: 25 }, barCount)
    assert.equal(next.to, barCount - 1 + CHART_RIGHT_OFFSET_BARS)
    assert.equal(lastBarInView(next, barCount), true)
  }
  const custom = rangeForTickerSwitch({ from: 0, to: 40 }, 100, 4)
  assert.equal(custom.to, 100 - 1 + 4)
  assert.equal(visibleSpan(custom), 40)
  assert.equal(lastBarInView(custom, 100), true)
})

test('invalid or null previous range falls back to the default', () => {
  const expected = defaultRange(80)
  assert.deepEqual(rangeForTickerSwitch(null, 80), expected)
  assert.deepEqual(rangeForTickerSwitch({ from: Number.NaN, to: 10 }, 80), expected)
  assert.deepEqual(rangeForTickerSwitch({ from: 4, to: 4 }, 80), expected)
  assert.deepEqual(rangeForTickerSwitch({ from: 12, to: 3 }, 80), expected)
  assert.deepEqual(rangeForTickerSwitch({ from: Number.POSITIVE_INFINITY, to: 8 }, 80), expected)
  assert.deepEqual(rangeForTickerSwitch(null, 0), { from: 0, to: 0 })
})

test('reset after a zoom restores the default range', () => {
  const barCount = 180
  const zoomed = rangeForTickerSwitch({ from: 100, to: 130 }, barCount)
  assert.equal(visibleSpan(zoomed), 30)
  assert.notDeepEqual(zoomed, defaultRange(barCount))
  const reset = defaultRange(barCount)
  assert.deepEqual(reset, { from: 0, to: barCount - 1 + CHART_RIGHT_OFFSET_BARS })
  assert.deepEqual(rangeForTickerSwitch(null, barCount), reset)
  assert.equal(visibleSpan(reset), barCount - 1 + CHART_RIGHT_OFFSET_BARS)
})

test('min span clamp widens a tight zoom without passing the full width', () => {
  assert.equal(MIN_VISIBLE_BARS, 10)
  const widened = rangeForTickerSwitch({ from: 0, to: 3 }, 200)
  assert.equal(visibleSpan(widened), MIN_VISIBLE_BARS)
  assert.equal(widened.to, 200 - 1 + CHART_RIGHT_OFFSET_BARS)
  assert.equal(widened.from, widened.to - MIN_VISIBLE_BARS)
  assert.equal(lastBarInView(widened, 200), true)

  const short = rangeForTickerSwitch({ from: 0, to: 1 }, 4, 2)
  assert.equal(visibleSpan(short), 5)
  assert.deepEqual(short, defaultRange(4, 2))
  assert.ok((short.from ?? 0) >= defaultRange(4, 2).from)
})

test('daily chart keeps zoom on ticker change and exposes Reset view', () => {
  const chart = readFileSync(resolve(process.cwd(), 'src/components/DailyChartPanel.tsx'), 'utf8')
  const readAt = chart.indexOf('getVisibleLogicalRange()')
  const keptAt = chart.lastIndexOf('getVisibleLogicalRange()')
  const setAt = chart.indexOf('candle.setData(')
  assert.ok(readAt > 0)
  assert.ok(keptAt > readAt)
  assert.ok(setAt > keptAt)
  assert.match(chart, /rangeForTickerSwitch\(/)
  assert.match(chart, /defaultRange\(/)
  assert.match(chart, /setVisibleLogicalRange\(/)
  assert.match(chart, /autoScale: true/)
  assert.match(chart, /priceScale\('volume'\)/)
  assert.match(chart, /data-testid="chart-reset-view"/)
  assert.match(chart, /aria-label="Reset chart view"/)
  assert.match(chart, /Reset view/)
  assert.match(chart, />\s*Reset\s*</)
  assert.match(chart, /fitContent\(\)/)
  assert.match(chart, /rightOffset: CHART_RIGHT_OFFSET_BARS/)
  assert.match(chart, /useChartTouch/)
  assert.match(chart, /readChartDebugFlag/)
  assert.match(chart, /coarseChartHandleOptions\(\)/)
})
