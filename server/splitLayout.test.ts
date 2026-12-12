import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  NARROW_LIST_RVOL_MIN,
  SPLIT_FLOOR_CHART,
  SPLIT_FLOOR_PANEL,
  SPLIT_LIST_DEFAULT,
  SPLIT_LIST_MAX,
  SPLIT_LIST_MIN,
  SPLIT_MIN_CHART,
  SPLIT_MIN_PANEL,
  clampListPref,
  clampListWidth,
  clampSplitWidths,
  escClosesSheet,
  formatNarrowRow,
  isTypingTarget,
  narrowListShowsRvol,
  nextTickerIndex,
  splitFrameWidth,
} from '../src/lib/splitLayout.ts'

const MINS = { chart: SPLIT_MIN_CHART, panel: SPLIT_MIN_PANEL }

test('clampSplitWidths honors a request that already fits both minimums', () => {
  assert.deepEqual(clampSplitWidths(1200, 800, 400, MINS), { chart: 800, panel: 400 })
})

test('clampSplitWidths raises a panel that would fall under its minimum', () => {
  assert.deepEqual(clampSplitWidths(1200, 1100, 100, MINS), { chart: 820, panel: 380 })
})

test('clampSplitWidths keeps the chart minimum when the panel request is too wide', () => {
  assert.deepEqual(clampSplitWidths(1200, 100, 1100, MINS), { chart: 560, panel: 640 })
})

test('clampSplitWidths scales a request that does not already sum to the total', () => {
  assert.deepEqual(clampSplitWidths(800, 200, 200, { chart: 100, panel: 100 }), {
    chart: 400,
    panel: 400,
  })
})

test('clampSplitWidths uses absolute floors when the preferred minimums cannot fit', () => {
  assert.deepEqual(clampSplitWidths(400, 300, 100, MINS), { chart: 240, panel: 160 })
  assert.equal(SPLIT_FLOOR_CHART, 200)
  assert.equal(SPLIT_FLOOR_PANEL, 160)
})

test('clampSplitWidths keeps a chart floor when a stored panel would crush it', () => {
  assert.deepEqual(clampSplitWidths(444, 44, 400, MINS), { chart: 200, panel: 244 })
})

test('clampSplitWidths keeps the requested ratio only when even the floors cannot fit', () => {
  assert.deepEqual(clampSplitWidths(100, 80, 20, MINS), { chart: 80, panel: 20 })
  assert.deepEqual(clampSplitWidths(100, 0, 0, MINS), { chart: 60, panel: 40 })
})

test('clampSplitWidths returns zeros for an empty or invalid total', () => {
  assert.deepEqual(clampSplitWidths(0, 200, 200, MINS), { chart: 0, panel: 0 })
  assert.deepEqual(clampSplitWidths(-40, 200, 200, MINS), { chart: 0, panel: 0 })
  assert.deepEqual(clampSplitWidths(Number.NaN, 200, 200, MINS), { chart: 0, panel: 0 })
})

test('clampSplitWidths sums to the rounded total and stays non-negative', () => {
  const samples: Array<[number, number, number]> = [
    [940, 560, 380],
    [1000, 10, 10],
    [1500, 900, 200],
    [700, 560, 380],
    [333, 100, 50],
    [2000, 0, 400],
  ]
  for (const [total, chart, panel] of samples) {
    const got = clampSplitWidths(total, chart, panel, MINS)
    assert.equal(got.chart + got.panel, total)
    assert.ok(got.chart >= 0)
    assert.ok(got.panel >= 0)
    if (total >= SPLIT_MIN_CHART + SPLIT_MIN_PANEL) {
      assert.ok(got.chart >= SPLIT_MIN_CHART)
      assert.ok(got.panel >= SPLIT_MIN_PANEL)
    }
  }
})

test('clampListPref keeps the narrow list inside 220–320', () => {
  assert.equal(SPLIT_LIST_MIN, 220)
  assert.equal(SPLIT_LIST_MAX, 320)
  assert.equal(SPLIT_LIST_DEFAULT, 260)
  assert.equal(clampListPref(260), 260)
  assert.equal(clampListPref(100), 220)
  assert.equal(clampListPref(999), 320)
  assert.equal(clampListPref(220.6), 221)
  assert.equal(clampListPref(Number.NaN), 260)
  assert.equal(clampListPref(Number.POSITIVE_INFINITY), 260)
})

test('clampListWidth collapses when closed or when the floors do not fit', () => {
  assert.equal(clampListWidth(260, 1400, true), 260)
  assert.equal(clampListWidth(260, 1400, false), 0)
  assert.equal(clampListWidth(100, 1400), 220)
  assert.equal(clampListWidth(400, 1400), 320)
  assert.equal(clampListWidth(260, 0), 0)
  assert.equal(clampListWidth(260, Number.NaN), 0)
  assert.equal(clampListWidth(260, 300), 0)
  assert.equal(clampListWidth(260, 400), 40)
  assert.equal(clampListWidth(260, SPLIT_FLOOR_CHART + SPLIT_FLOOR_PANEL + 220), 220)
})

test('narrow rows show price and day%, and RVOL only when the list is wide enough', () => {
  assert.equal(NARROW_LIST_RVOL_MIN, 280)
  assert.equal(narrowListShowsRvol(279), false)
  assert.equal(narrowListShowsRvol(280), true)
  assert.deepEqual(formatNarrowRow({ ticker: ' nvda ', price: 123.4, dayPct: 1.5, rvol: 2 }), {
    ticker: 'NVDA',
    price: '123.40',
    dayPct: '+1.5%',
    rvol: null,
  })
  assert.equal(
    formatNarrowRow({ ticker: 'AAA', price: 1500.1, dayPct: -2.25, rvol: 1.2 }, true).rvol,
    '1.20x',
  )
  assert.deepEqual(formatNarrowRow({ ticker: 'BBB', price: null, dayPct: null, rvol: null }, true), {
    ticker: 'BBB',
    price: '—',
    dayPct: '—',
    rvol: null,
  })
  assert.equal(formatNarrowRow({ ticker: 'CCC', price: 10, dayPct: 0 }).dayPct, '0.0%')
})

test('nextTickerIndex wraps at the ends and handles an empty list', () => {
  const rows = ['AAA', 'BBB', 'CCC']
  assert.equal(nextTickerIndex([], 'AAA', 1), -1)
  assert.equal(nextTickerIndex([], null, -1), -1)
  assert.equal(nextTickerIndex(rows, 'AAA', 1), 1)
  assert.equal(nextTickerIndex(rows, 'BBB', -1), 0)
  assert.equal(nextTickerIndex(rows, 'CCC', 1), 0)
  assert.equal(nextTickerIndex(rows, 'AAA', -1), 2)
  assert.equal(nextTickerIndex(['ONLY'], 'ONLY', 1), 0)
  assert.equal(nextTickerIndex(['ONLY'], 'ONLY', -1), 0)
})

test('nextTickerIndex starts at an edge when the current ticker is not in the list', () => {
  const rows = ['AAA', 'BBB', 'CCC']
  assert.equal(nextTickerIndex(rows, null, 1), 0)
  assert.equal(nextTickerIndex(rows, null, -1), 2)
  assert.equal(nextTickerIndex(rows, 'ZZZ', 1), 0)
  assert.equal(nextTickerIndex(rows, 'ZZZ', -1), 2)
  assert.equal(nextTickerIndex(['AAA', 'BBB', 'AAA'], 'AAA', 1), 1)
})

test('isTypingTarget matches inputs, textareas, selects, and contentEditable', () => {
  assert.equal(isTypingTarget(null), false)
  assert.equal(isTypingTarget(undefined), false)
  assert.equal(isTypingTarget('input'), false)
  assert.equal(isTypingTarget({ tagName: 'input' }), true)
  assert.equal(isTypingTarget({ tagName: 'TEXTAREA' }), true)
  assert.equal(isTypingTarget({ tagName: 'select' }), true)
  assert.equal(isTypingTarget({ tagName: 'button' }), false)
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: false }), false)
  assert.equal(isTypingTarget({ isContentEditable: true }), true)
})

test('escClosesSheet skips native popups and still closes from plain text fields', () => {
  assert.equal(escClosesSheet(null), true)
  assert.equal(escClosesSheet({ tagName: 'INPUT' }), true)
  assert.equal(escClosesSheet({ tagName: 'INPUT', type: 'text' }), true)
  assert.equal(escClosesSheet({ tagName: 'INPUT', type: 'search' }), true)
  assert.equal(escClosesSheet({ tagName: 'INPUT', type: 'number' }), true)
  assert.equal(escClosesSheet({ tagName: 'INPUT', type: 'text', list: null }), true)
  assert.equal(escClosesSheet({ tagName: 'TEXTAREA' }), true)
  assert.equal(escClosesSheet({ tagName: 'BUTTON' }), true)
  assert.equal(escClosesSheet({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(escClosesSheet({ tagName: 'SELECT' }), false)
  assert.equal(escClosesSheet({ tagName: 'INPUT', type: 'text', list: {} }), false)
  for (const type of ['date', 'datetime-local', 'month', 'time', 'week', 'color']) {
    assert.equal(escClosesSheet({ tagName: 'INPUT', type }), false, type)
  }
})

test('splitFrameWidth uses a dock pane and otherwise the viewport', () => {
  assert.equal(splitFrameWidth(undefined, 1440), 1440)
  assert.equal(splitFrameWidth(null, 1440), 1440)
  assert.equal(splitFrameWidth(720, 1440), 720)
  assert.equal(splitFrameWidth(720.4, 1440), 720)
  assert.equal(splitFrameWidth(0, 1440), 1440)
  assert.equal(splitFrameWidth(Number.NaN, 800), 800)
  assert.equal(splitFrameWidth(undefined, 0), 0)
  assert.equal(splitFrameWidth(-10, Number.NaN), 0)
})
