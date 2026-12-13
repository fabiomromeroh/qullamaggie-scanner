import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ScanSource } from '../src/lib/scanSource.ts'
import type { GroupPeriod } from '../src/types/index.ts'
import { createMarketMiddleware } from './marketProxy.ts'
import {
  __resetScanCacheForTest,
  isScanRunning,
  loadScanCache,
  loadScanSlot,
  saveScanCache,
  saveScanSlot,
  setScanProgress,
  type ScanCachePayload,
} from './scanCache.ts'
import {
  __resetScanEngineForTest,
  __setRunFullScanForTest,
  getDesiredScan,
} from './scanEngine.ts'

function payload(
  source: ScanSource,
  period: GroupPeriod,
  asOf: string,
  ticker: string,
): ScanCachePayload {
  const themes = source === 'themes'
  return {
    source: 'live',
    asOf,
    groups: [],
    ideas: [{ ticker }],
    meta: {
      schemaVersion: 16,
      stage1Source: themes ? 'leading-themes-top12' : 'leading-groups-top12',
      leadingGroupsMeta: themes ? null : { period, groups: [], symbolCount: 1, snapshotGeneratedAt: null },
      leadingThemesMeta: themes ? { period, themes: [], symbolCount: 1, snapshotGeneratedAt: null } : null,
      stage1Count: 1,
      stage15Count: 1,
      shortlistCount: 1,
      stage1Filters: {},
      scanDurationMs: 1,
      errors: [],
      emergencyFallback: false,
      scanFreshness: {
        asOf,
        barsAsOf: null,
        universeSize: 1,
        scannedCount: 1,
        passedCount: 1,
        groupsPeriod: period,
        groupsFetchedAt: null,
        membershipSnapshotDate: null,
      },
    },
  } as unknown as ScanCachePayload
}

function useTemp() {
  const dir = mkdtempSync(join(tmpdir(), 'qm-slot-req-'))
  const prev = process.env.SCAN_CACHE_PATH
  const prevFresh = process.env.SCAN_SLOT_FRESH_MS
  process.env.SCAN_CACHE_PATH = join(dir, 'scan-cache.json')
  delete process.env.SCAN_SLOT_FRESH_MS
  __resetScanCacheForTest()
  __resetScanEngineForTest()
  return {
    cleanup() {
      __setRunFullScanForTest(null)
      __resetScanEngineForTest()
      __resetScanCacheForTest()
      if (prev == null) delete process.env.SCAN_CACHE_PATH
      else process.env.SCAN_CACHE_PATH = prev
      if (prevFresh == null) delete process.env.SCAN_SLOT_FRESH_MS
      else process.env.SCAN_SLOT_FRESH_MS = prevFresh
    },
  }
}

async function callMarket(path: string, method = 'GET') {
  const mw = createMarketMiddleware()
  const out = { status: 0, body: '' }
  const res = {
    statusCode: 200,
    setHeader() {},
    end(body?: string) {
      out.status = this.statusCode
      out.body = body ?? ''
    },
  }
  await mw({ url: path, method }, res, () => {
    throw new Error(`unexpected next for ${path}`)
  })
  return {
    status: out.status,
    json: out.body ? (JSON.parse(out.body) as Record<string, unknown>) : null,
  }
}

function tickerOf(body: Record<string, unknown> | null): string | null {
  const ideas = body?.ideas
  if (!Array.isArray(ideas) || !ideas.length) return null
  const row = ideas[0]
  if (!row || typeof row !== 'object') return null
  const ticker = (row as { ticker?: unknown }).ticker
  return typeof ticker === 'string' ? ticker : null
}

function periodOf(body: Record<string, unknown> | null): string | null {
  const groups = body?.leadingGroupsMeta as { period?: unknown } | null | undefined
  const themes = body?.leadingThemesMeta as { period?: unknown } | null | undefined
  const period = groups?.period ?? themes?.period
  return typeof period === 'string' ? period : null
}

async function settleScans(): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < 2_000) {
    if (!isScanRunning()) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      if (!isScanRunning()) return
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('two clients keep their own slots; a themes refresh does not change groups', async () => {
  const tmp = useTemp()
  const fresh = new Date().toISOString()
  const mainAsOf = '2020-01-01T00:00:00.000Z'
  let calls = 0
  try {
    saveScanCache(payload('groups', '1m', mainAsOf, 'MAIN'))
    saveScanSlot('groups', payload('groups', '3m', fresh, 'GRP3'))
    saveScanSlot('themes', payload('themes', '3m', fresh, 'THM3'))
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      return payload(source, period, new Date().toISOString(), source === 'themes' ? 'THMNEW' : 'GRPNEW')
    })

    const groups = await callMarket('/api/market/dashboard?source=groups&period=3m')
    const themes = await callMarket('/api/market/dashboard?source=themes&period=3m')
    const groupsAgain = await callMarket('/api/market/dashboard?source=groups&period=3m')
    assert.equal(groups.status, 200)
    assert.equal(themes.status, 200)
    assert.equal(tickerOf(groups.json), 'GRP3')
    assert.equal(tickerOf(themes.json), 'THM3')
    assert.equal(tickerOf(groupsAgain.json), 'GRP3')
    assert.equal(periodOf(groups.json), '3m')
    assert.equal(periodOf(themes.json), '3m')
    assert.equal(groups.json?.servedPeriodMismatch, undefined)
    assert.equal(calls, 0)

    const legacy = await callMarket('/api/market/dashboard')
    assert.equal(legacy.status, 200)
    assert.equal(tickerOf(legacy.json), 'MAIN')
    assert.equal(legacy.json?.asOf, mainAsOf)
    assert.equal(calls, 0)

    const reused = await callMarket(
      '/api/market/scan/refresh?source=themes&period=3m&reuse=fresh',
      'POST',
    )
    assert.equal(reused.status, 200)
    assert.equal(reused.json?.status, 'served-cached')
    assert.equal(reused.json?.started, false)
    assert.equal(loadScanCache()?.asOf, mainAsOf)
    assert.equal(tickerOf(await callMarket('/api/market/dashboard?source=groups&period=3m').then((r) => r.json)), 'GRP3')
    assert.equal(calls, 0)
    assert.deepEqual(getDesiredScan(), { source: 'groups', period: '1m' })

    const refreshed = await callMarket('/api/market/scan/refresh?source=themes&period=3m', 'POST')
    assert.equal(refreshed.status, 202)
    assert.equal(refreshed.json?.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(loadScanCache()?.asOf, mainAsOf)
    assert.equal(tickerOf((await callMarket('/api/market/dashboard?source=groups&period=3m')).json), 'GRP3')
    assert.equal(tickerOf((await callMarket('/api/market/dashboard?source=themes&period=3m')).json), 'THMNEW')
    assert.equal(loadScanSlot('groups')?.ideas[0]?.ticker, 'GRP3')
    assert.equal(loadScanSlot('themes')?.ideas[0]?.ticker, 'THMNEW')
    assert.deepEqual(getDesiredScan(), { source: 'groups', period: '1m' })
    assert.equal(calls, 1)

    const groupsStatus = await callMarket('/api/market/scan/status?source=groups&period=3m')
    const themesStatus = await callMarket('/api/market/scan/status?source=themes&period=3m')
    assert.equal(groupsStatus.json?.scanning, false)
    assert.equal(groupsStatus.json?.cacheAsOf, fresh)
    assert.equal(themesStatus.json?.scanning, false)
    assert.notEqual(themesStatus.json?.cacheAsOf, fresh)
    assert.equal(themesStatus.json?.hasCache, true)
  } finally {
    await settleScans()
    tmp.cleanup()
  }
})

test('param-less dashboard and refresh keep the legacy active cache', async () => {
  const tmp = useTemp()
  let calls = 0
  try {
    saveScanCache(payload('groups', '1m', '2020-06-01T00:00:00.000Z', 'LEGACY'))
    saveScanSlot('groups', payload('groups', '3m', new Date().toISOString(), 'GRP3'))
    saveScanSlot('themes', payload('themes', '3m', new Date().toISOString(), 'THM3'))
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      return payload(source, period, '2026-12-11T14:27:49.000Z', 'REFRESHED')
    })

    const dash = await callMarket('/api/market/dashboard')
    assert.equal(dash.status, 200)
    assert.equal(tickerOf(dash.json), 'LEGACY')
    assert.equal(calls, 0)

    const status = await callMarket('/api/market/scan/status')
    assert.equal(status.status, 200)
    assert.equal(status.json?.cacheAsOf, '2020-06-01T00:00:00.000Z')
    assert.equal(status.json?.hasCache, true)

    const refresh = await callMarket('/api/market/scan/refresh', 'POST')
    assert.equal(refresh.json?.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(loadScanCache()?.ideas[0]?.ticker, 'REFRESHED')
    assert.equal(tickerOf((await callMarket('/api/market/dashboard')).json), 'REFRESHED')
    assert.equal(loadScanSlot('themes')?.ideas[0]?.ticker, 'THM3')
  } finally {
    await settleScans()
    tmp.cleanup()
  }
})

test('a missing or wrong-period slot scans once, and a fresh slot does not scan again', async () => {
  const tmp = useTemp()
  let calls = 0
  try {
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      return payload(source, period, new Date().toISOString(), source === 'themes' ? 'THMNEW' : 'GRPNEW')
    })

    const missing = await callMarket('/api/market/dashboard?source=themes&period=3m')
    assert.equal(missing.status, 202)
    assert.equal(missing.json?.scanning, true)
    await settleScans()
    assert.equal(calls, 1)
    const themes = await callMarket('/api/market/dashboard?source=themes&period=3m')
    assert.equal(themes.status, 200)
    assert.equal(tickerOf(themes.json), 'THMNEW')
    assert.equal(calls, 1)

    saveScanSlot('groups', payload('groups', '1m', new Date().toISOString(), 'GRP1'))
    const mismatch = await callMarket('/api/market/dashboard?source=groups&period=3m')
    assert.equal(mismatch.status, 200)
    assert.equal(tickerOf(mismatch.json), 'GRP1')
    assert.equal(mismatch.json?.servedPeriodMismatch, true)
    assert.equal(mismatch.json?.servedStale, true)
    await settleScans()
    assert.equal(calls, 2)
    const matched = await callMarket('/api/market/dashboard?source=groups&period=3m')
    assert.equal(matched.status, 200)
    assert.equal(tickerOf(matched.json), 'GRPNEW')
    assert.equal(periodOf(matched.json), '3m')
    assert.equal(matched.json?.servedPeriodMismatch, undefined)
    assert.equal(calls, 2)

    const burst = await Promise.all(
      [1, 2, 3, 4, 5].map(() => callMarket('/api/market/dashboard?source=groups&period=3m')),
    )
    assert.equal(burst.every((row) => tickerOf(row.json) === 'GRPNEW'), true)
    assert.equal(calls, 2)

    const badSource = await callMarket('/api/market/dashboard?source=nope&period=3m')
    const badPeriod = await callMarket('/api/market/scan/status?source=groups&period=2y')
    assert.equal(badSource.status, 400)
    assert.equal(badPeriod.status, 400)
    assert.equal(calls, 2)
  } finally {
    await settleScans()
    tmp.cleanup()
  }
})

test('status follows the slot that is scanning, and concurrent stale reads share one scan', async () => {
  const tmp = useTemp()
  let calls = 0
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const groupsAsOf = new Date().toISOString()
  try {
    saveScanSlot('groups', payload('groups', '3m', groupsAsOf, 'GRP3'))
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      setScanProgress({
        phase: 'scoring',
        themesReady: 2,
        themesTotal: 4,
        membersLoaded: 3,
        membersTotal: 8,
        startedAt: '2026-12-09T18:00:00.000Z',
        source,
        period,
      })
      if (source === 'themes') await gate
      return payload(source, period, new Date().toISOString(), source === 'themes' ? 'THMNEW' : 'GRPNEW')
    })

    const cold = await callMarket('/api/market/dashboard?source=themes&period=3m')
    assert.equal(cold.status, 202)
    assert.equal(calls, 1)

    const themesStatus = await callMarket('/api/market/scan/status?source=themes&period=3m')
    const groupsStatus = await callMarket('/api/market/scan/status?source=groups&period=3m')
    const legacyStatus = await callMarket('/api/market/scan/status')
    assert.equal(themesStatus.json?.scanning, true)
    assert.equal((themesStatus.json?.progress as { source?: string } | null)?.source, 'themes')
    assert.equal((themesStatus.json?.progress as { period?: string } | null)?.period, '3m')
    assert.equal(groupsStatus.json?.scanning, false)
    assert.equal(groupsStatus.json?.progress, null)
    assert.equal(groupsStatus.json?.cacheAsOf, groupsAsOf)
    assert.equal(groupsStatus.json?.hasCache, true)
    assert.equal(legacyStatus.json?.scanning, true)

    const during = await callMarket('/api/market/dashboard?source=groups&period=3m')
    assert.equal(tickerOf(during.json), 'GRP3')
    assert.equal(calls, 1)

    release()
    await settleScans()
    const themes = await callMarket('/api/market/dashboard?source=themes&period=3m')
    assert.equal(tickerOf(themes.json), 'THMNEW')
    assert.equal(tickerOf((await callMarket('/api/market/dashboard?source=groups&period=3m')).json), 'GRP3')
    assert.equal(calls, 1)

    saveScanSlot('groups', payload('groups', '3m', '2020-01-01T00:00:00.000Z', 'OLD'))
    const burst = await Promise.all(
      [1, 2, 3, 4].map(() => callMarket('/api/market/dashboard?source=groups&period=3m')),
    )
    await settleScans()
    assert.equal(calls, 2)
    assert.equal(burst.every((row) => row.status === 200), true)
    const after = await callMarket('/api/market/dashboard?source=groups&period=3m')
    assert.equal(tickerOf(after.json), 'GRPNEW')
    assert.equal(calls, 2)
  } finally {
    release()
    await settleScans()
    tmp.cleanup()
  }
})
