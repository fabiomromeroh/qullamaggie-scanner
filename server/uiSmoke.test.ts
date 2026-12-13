import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { tightBadgeTitle } from '../src/lib/tightConsolidation.ts'

test('tight badge title and detail-panel copy', () => {
  assert.match(
    tightBadgeTitle({
      boxPct: 3.1,
      boxAdrMultiple: 1.2,
      atrRatio: 0.55,
      volumeRatio: 0.62,
      closePosInBox: 0.85,
      closeSpreadPct: 2.4,
      days: 5,
      nearHigh: true,
      aboveSma50: true,
      aboveSma200: true,
      nr7OrInside: true,
      nr7OrInsideKind: 'NR7',
    }),
    /box 3\.1%/,
  )
  assert.doesNotMatch(
    tightBadgeTitle({
      rangeRatio: 0.44,
      closeSpreadPct: 2.1,
      volumeRatio: 0.7,
      days: 7,
      nearHigh: true,
      aboveSma50: true,
      aboveSma200: true,
    }),
    /undefined|NaN/,
  )

  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  const drawer = readFileSync(resolve(process.cwd(), 'src/components/DetailDrawer.tsx'), 'utf8')
  assert.match(table, /tightBadgeTitle/)
  assert.match(table, /Tight/)
  assert.doesNotMatch(table, /surferBadgeTitle/)
  assert.doesNotMatch(drawer, /Strict MA surfer/)
  assert.match(drawer, /Tight consolidation/)
  assert.match(drawer, /5-day box/)
  assert.match(drawer, /Volume ratio/)
  assert.match(drawer, /Close spread/)
  assert.match(drawer, /NR7/)
  assert.match(drawer, /Inside/)
  assert.doesNotMatch(drawer, /SurferDetailSection/)
  assert.match(drawer, /TightDetailSection/)
  assert.doesNotMatch(drawer, /Range Breakout gates/)
  assert.doesNotMatch(drawer, /RangeBreakoutGatesSection/)
  assert.doesNotMatch(drawer, /rangeBreakoutDetail/)
  assert.match(drawer, /Ext\. 50SMA/)
  assert.match(table, /Ext50/)
  assert.match(table, /extensionAdr50/)
})

test('daily chart source exposes vol SMA, measure, and the right offset', () => {
  const chart = readFileSync(resolve(process.cwd(), 'src/components/DailyChartPanel.tsx'), 'utf8')
  const data = readFileSync(resolve(process.cwd(), 'src/lib/chartData.ts'), 'utf8')
  assert.match(chart, /Vol SMA 20/)
  assert.match(chart, /aria-label="Vol SMA 20 colour"/)
  assert.match(chart, /aria-label=\{`\$\{meta\.label\} colour`\}/)
  assert.match(chart, />\s*Measure\s*</)
  assert.match(chart, /aria-pressed=\{measureMode\}/)
  assert.match(chart, /CHART_RIGHT_OFFSET_BARS/)
  assert.match(chart, /rightOffset: CHART_RIGHT_OFFSET_BARS/)
  assert.match(chart, /Save as default/)
  assert.match(chart, />\s*Reset\s*</)
  assert.doesNotMatch(chart, /Reset colours/)
  assert.match(chart, /lastValueVisible: true/)
  assert.match(chart, /lastValueVisible: false/)
  assert.match(chart, /label: 'SMA 10', defaultOn: true/)
  assert.doesNotMatch(chart, /Ext\. 50SMA/)
  assert.match(data, /export const CHART_RIGHT_OFFSET_BARS = 10/)
  assert.match(data, /export const VOLUME_SMA_PERIOD = 20/)
  assert.match(data, /export function volumeSmaSeries/)
  assert.match(data, /export function measurePctChange/)
})

test('desktop detail covers the scanner and keeps a narrow list beside the chart', () => {
  const root = process.cwd()
  const css = readFileSync(resolve(root, 'src/index.css'), 'utf8')
  const sheet = readFileSync(resolve(root, 'src/components/SplitDetailSheet.tsx'), 'utf8')
  assert.match(css, /\.qm-split-sheet \{[\s\S]*position: fixed/)
  assert.match(css, /@media \(min-width: 1024px\) \{[\s\S]*\.qm-split-sheet \{[\s\S]*position: absolute/)
  assert.match(css, /\.qm-split-list \{[\s\S]*display: none/)
  assert.match(css, /--split-list, 260px/)
  assert.match(css, /qm-detail-open/)
  assert.doesNotMatch(css, /70vw/)
  assert.match(sheet, /qm-split-list/)
  assert.match(sheet, /resizeList/)
  assert.match(sheet, /Previous ticker/)
  assert.match(sheet, /lg:hidden/)
})
