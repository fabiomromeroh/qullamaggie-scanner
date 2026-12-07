import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { infoTipAriaLabel, readFreeInfoTip } from '../src/lib/infoTip.ts'
import { METRIC_DEFS, isMetricId } from '../src/lib/metricDefinitions.ts'

const MOVED_IDS = [
  'scanWorkflow',
  'scanStatsGuide',
  'scanColdStart',
  'headerTagline',
  'statusLiveFeed',
  'statusDemoMode',
  'statusScanWait',
  'filterBarGuide',
  'catalystCoverage',
  'liquidityGuide',
  'themeFilterGuide',
  'groupMetaLine',
  'ideasGroupBanner',
  'ideasHiddenRows',
  'ideasFinvizNote',
  'watchlistEmpty',
  'highlightLegend',
  'chartCredit',
] as const

test('info tip helpers build an accessible label and reject an empty free tip', () => {
  assert.equal(infoTipAriaLabel('Scan workflow'), 'About Scan workflow')
  assert.equal(infoTipAriaLabel('  '), 'About this')
  assert.equal(infoTipAriaLabel(''), 'About this')
  assert.deepEqual(readFreeInfoTip({ title: ' A ', text: ' B ' }), { title: 'A', text: 'B' })
  assert.deepEqual(readFreeInfoTip({ title: 'Only' }), { title: 'Only', text: '' })
  assert.equal(readFreeInfoTip({ title: '  ', text: '' }), null)
  assert.equal(readFreeInfoTip({ title: null, text: null }), null)
})

test('moved scanner prose lives in metric defs and is not rendered as a paragraph', () => {
  const root = process.cwd()
  const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
  const scanner = read('src/modules/ScannerModule.tsx')
  const banner = read('src/components/StatusBanner.tsx')
  const header = read('src/components/Header.tsx')
  const watchlist = read('src/components/WatchlistPanel.tsx')
  const drawer = read('src/components/DetailDrawer.tsx')
  const tip = read('src/components/InfoTip.tsx')

  assert.doesNotMatch(scanner, /Workflow: Stage 1 liquid/)
  assert.doesNotMatch(scanner, /Free-tier cold start can take/)
  assert.match(scanner, /id="scanWorkflow"/)
  assert.match(scanner, /id="scanColdStart"/)
  assert.doesNotMatch(banner, /Real market data via Finnhub/)
  assert.match(banner, /id="statusLiveFeed"/)
  assert.doesNotMatch(header, /Group RS → liquid leaders/)
  assert.doesNotMatch(header, /Kyle-style proxies \(bars\)/)
  assert.match(header, /id="headerTagline"/)
  assert.doesNotMatch(watchlist, /Newest first\. Cap 200/)
  assert.match(watchlist, /id="watchlistEmpty"/)
  assert.doesNotMatch(drawer, /Active pass/)
  assert.match(drawer, /id="highlightLegend"/)

  assert.match(tip, /type="button"/)
  assert.match(tip, /infoTipAriaLabel/)
  assert.match(tip, /metricTipAttrs/)
  assert.match(tip, /data-info-tip/)

  for (const id of MOVED_IDS) {
    assert.equal(isMetricId(id), true, id)
    const def = METRIC_DEFS[id]
    assert.ok(def.label.trim().length > 0, id)
    assert.ok(def.short.trim().length > 0, id)
    assert.ok(def.how.trim().length > 0, id)
  }
  assert.match(METRIC_DEFS.scanWorkflow.how, /Stage 1/)
  assert.match(METRIC_DEFS.highlightLegend.how, /Active pass/)
  assert.match(METRIC_DEFS.statusLiveFeed.how, /Finnhub/)
})
