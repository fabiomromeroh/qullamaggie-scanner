import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { getMetricDef } from '../src/lib/metricDefinitions.ts'
import type { KeyValueStore } from '../src/lib/persist.ts'
import { THEMES_COL_WIDTHS_KEY } from '../src/lib/panelLayout.ts'
import {
  dashboardPath,
  loadScanPeriod,
  loadScanSource,
  parseScanSourceParam,
  parseStoredScanSource,
  saveScanSource,
  SCAN_PERIOD_KEY,
  SCAN_SOURCE_KEY,
  scanRefreshPath,
  scanStatusPath,
} from '../src/lib/scanSource.ts'

function memoryStore(init?: Record<string, string>): KeyValueStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(init ?? {}))
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

test('scan source persists under qm-scan-source-v1 and defaults to groups', () => {
  assert.equal(SCAN_SOURCE_KEY, 'qm-scan-source-v1')
  assert.equal(parseStoredScanSource(null), 'groups')
  assert.equal(parseStoredScanSource(''), 'groups')
  assert.equal(parseStoredScanSource('nope'), 'groups')
  assert.equal(parseStoredScanSource(' Themes '), 'themes')
  assert.equal(parseScanSourceParam(null), 'groups')
  assert.equal(parseScanSourceParam(''), 'groups')
  assert.equal(parseScanSourceParam('groups'), 'groups')
  assert.equal(parseScanSourceParam('themes'), 'themes')
  assert.equal(parseScanSourceParam('nope'), null)
  const store = memoryStore()
  assert.equal(loadScanSource(store), 'groups')
  assert.equal(loadScanSource(null), 'groups')
  saveScanSource(store, 'themes')
  assert.equal(store.getItem(SCAN_SOURCE_KEY), 'themes')
  assert.equal(loadScanSource(store), 'themes')
  store.setItem(SCAN_SOURCE_KEY, 'junk')
  assert.equal(loadScanSource(store), 'groups')
})

test('refresh URL includes the scan source when the caller set one', () => {
  assert.equal(scanRefreshPath('1m', 'themes'), '/api/market/scan/refresh?period=1m&source=themes')
  assert.equal(scanRefreshPath('1m', 'groups'), '/api/market/scan/refresh?period=1m&source=groups')
  assert.equal(scanRefreshPath('1m'), '/api/market/scan/refresh?period=1m')
  assert.equal(scanRefreshPath(undefined, 'themes'), '/api/market/scan/refresh?source=themes')
  assert.equal(
    scanRefreshPath('1m', 'themes', { reuse: true }),
    '/api/market/scan/refresh?period=1m&source=themes&reuse=fresh',
  )
  assert.equal(
    scanRefreshPath('1m', 'groups', { reuse: false }),
    '/api/market/scan/refresh?period=1m&source=groups',
  )
  assert.equal(scanRefreshPath(undefined, 'themes', { reuse: true }), '/api/market/scan/refresh?source=themes&reuse=fresh')
  assert.equal(scanRefreshPath(undefined, undefined, { reuse: true }), '/api/market/scan/refresh?reuse=fresh')
  assert.equal(SCAN_PERIOD_KEY, 'qm-groups-period')
  assert.equal(loadScanPeriod(null), '1m')
  const periodStore = memoryStore({ [SCAN_PERIOD_KEY]: '3m' })
  assert.equal(loadScanPeriod(periodStore), '3m')
  periodStore.setItem(SCAN_PERIOD_KEY, 'nope')
  assert.equal(loadScanPeriod(periodStore), '1m')
  assert.equal(dashboardPath('3m', 'groups'), '/api/market/dashboard?period=3m&source=groups')
  assert.equal(dashboardPath('3m', 'themes'), '/api/market/dashboard?period=3m&source=themes')
  assert.equal(scanStatusPath('3m', 'themes'), '/api/market/scan/status?period=3m&source=themes')
  assert.equal(scanStatusPath('1m', 'groups'), '/api/market/scan/status?period=1m&source=groups')
  assert.match(source('src/adapters/providers/liveFetch.ts'), /scanRefreshPath\(period, source\)/)
  assert.match(source('src/adapters/providers/liveFetch.ts'), /dashboardPath\(/)
  assert.match(source('src/adapters/providers/liveFetch.ts'), /scanStatusPath\(/)
  assert.match(source('src/adapters/providers/liveFetch.ts'), /scanRefreshPath\(period, source, \{ reuse: true \}\)/)
  const proxy = source('server/marketProxy.ts')
  assert.match(proxy, /source must be groups or themes/)
  assert.match(proxy, /\/api\/market\/themes/)
  assert.match(proxy, /reuseFresh/)
  assert.match(proxy, /getPrecomputeStatus/)
  const dash = source('src/hooks/useDashboard.ts')
  assert.match(dash, /loadScanSource/)
  assert.match(dash, /saveScanSource/)
  assert.match(dash, /loadDashboardData\(\{/)
  assert.match(dash, /fetchScanStatus\(\{/)
  assert.match(dash, /sourceRestoreTried/)
  assert.match(dash, /requestScanRefresh\(scanPeriod, activeSource\)/)
  assert.match(dash, /refreshScan: true, source: next, reuse: true/)
  assert.match(dash, /refreshScan: true, period: next \}/)
  assert.match(dash, /served-cached/)
  assert.match(dash, /scanSource === 'groups'/)
  const scanner = source('src/modules/ScannerModule.tsx')
  assert.match(scanner, /reload\(\{ refreshScan: true \}\)/)
  assert.match(scanner, /ThemeStrength/)
  assert.match(scanner, /scanSource === 'themes'/)
  assert.match(source('src/components/GroupStrength.tsx'), /ScanSourceControl/)
  assert.equal(THEMES_COL_WIDTHS_KEY, 'qm-themes-col-widths-v1')
  assert.match(source('src/components/ThemeStrength.tsx'), /THEMES_COL_WIDTHS_KEY/)
  assert.match(source('src/lib/panelLayout.ts'), /qm-themes-col-widths-v1/)
  assert.match(source('src/components/IdeasTable.tsx'), /id="universeTheme"/)
  assert.match(source('src/components/DetailDrawer.tsx'), /id="universeTheme"/)
})

test('theme metric copy states the median and the blank-coverage rule', () => {
  assert.equal(
    getMetricDef('themePerf').short,
    "Median return of the theme's members over the period, from Yahoo daily bars.",
  )
  assert.match(getMetricDef('themePerf').notes ?? '', /30%/)
  assert.match(getMetricDef('themeLeaders').notes ?? '', /not limited to names above both averages/)
  assert.equal(getMetricDef('themeCovered').label, 'Theme coverage')
  assert.equal(getMetricDef('universeTheme').label, 'Universe theme')
  assert.equal(getMetricDef('scanSource').label, 'Scan source')
  assert.match(getMetricDef('scanSource').how, /qm-scan-source-v1|saved in this browser/)
})
