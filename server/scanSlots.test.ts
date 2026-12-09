import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ScanSource } from '../src/lib/scanSource.ts'
import type { GroupPeriod } from '../src/types/index.ts'
import {
  __resetScanCacheForTest,
  beginScanLock,
  endScanLock,
  getScanRuntimeStatus,
  isScanRunning,
  isSlotFresh,
  loadScanCache,
  loadScanSlot,
  payloadScanPeriod,
  payloadScanSource,
  saveScanCache,
  saveScanSlot,
  setScanProgress,
  slotCachePath,
  type ScanCachePayload,
} from './scanCache.ts'
import {
  __resetScanEngineForTest,
  __setRunFullScanForTest,
  runBackgroundScan,
  triggerScan,
} from './scanEngine.ts'

function payload(
  source: ScanSource,
  period: GroupPeriod,
  asOf: string,
  opts?: { emergency?: boolean; stage1Source?: string },
): ScanCachePayload {
  const themes = source === 'themes'
  return {
    source: 'live',
    asOf,
    groups: [],
    ideas: [{ ticker: themes ? 'THM' : 'GRP' }],
    meta: {
      schemaVersion: 16,
      stage1Source: opts?.stage1Source ?? (themes ? 'leading-themes-top12' : 'leading-groups-top12'),
      leadingGroupsMeta: themes ? null : { period, groups: [], symbolCount: 1, snapshotGeneratedAt: null },
      leadingThemesMeta: themes ? { period, themes: [], symbolCount: 1, snapshotGeneratedAt: null } : null,
      stage1Count: 1,
      stage15Count: 1,
      shortlistCount: 1,
      stage1Filters: {},
      scanDurationMs: 1,
      errors: [],
      emergencyFallback: Boolean(opts?.emergency),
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

function useTemp(label: string): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), label))
  const prev = process.env.SCAN_CACHE_PATH
  const prevFresh = process.env.SCAN_SLOT_FRESH_MS
  process.env.SCAN_CACHE_PATH = join(dir, 'scan-cache.json')
  delete process.env.SCAN_SLOT_FRESH_MS
  __resetScanCacheForTest()
  __resetScanEngineForTest()
  return {
    dir,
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

test('isSlotFresh uses age, period, source, the after-close rule, and rejects emergencies', () => {
  const open = Date.UTC(2026, 11, 9, 20, 0) // Wed 15:00 EST
  const freshAsOf = new Date(open - 5 * 60 * 1000).toISOString()
  const agedAsOf = new Date(open - 25 * 60 * 1000).toISOString()
  assert.equal(isSlotFresh(payload('groups', '1m', freshAsOf), '1m', open, 'groups'), true)
  assert.equal(isSlotFresh(payload('groups', '1m', agedAsOf), '1m', open, 'groups'), false)
  assert.equal(isSlotFresh(payload('groups', '1m', freshAsOf), '3m', open, 'groups'), false)
  assert.equal(isSlotFresh(payload('themes', '1m', freshAsOf), '1m', open, 'groups'), false)

  const emergency = payload('groups', '1m', freshAsOf, { emergency: true })
  assert.equal(isSlotFresh(emergency, '1m', open, 'groups'), false)

  const yahoo = payload('groups', '1m', freshAsOf, { stage1Source: 'yahoo-screener' })
  assert.equal(payloadScanSource(yahoo), null)
  assert.equal(payloadScanPeriod(yahoo), '1m')
  assert.equal(isSlotFresh(yahoo, '1m', open, 'groups'), false)

  const fridayClose = new Date(Date.UTC(2026, 11, 11, 21, 10)).toISOString() // Fri 16:10 EST
  const fridayEarly = new Date(Date.UTC(2026, 11, 11, 20, 0)).toISOString() // Fri 15:00 EST
  const saturday = Date.UTC(2026, 11, 12, 17, 0) // Sat 12:00 EST
  const mondayPreOpen = Date.UTC(2026, 11, 14, 13, 0) // Mon 08:00 EST
  assert.equal(isSlotFresh(payload('groups', '1m', fridayClose), '1m', saturday, 'groups'), true)
  assert.equal(isSlotFresh(payload('groups', '1m', fridayEarly), '1m', saturday, 'groups'), false)
  assert.equal(isSlotFresh(payload('themes', '1m', fridayClose), '1m', mondayPreOpen, 'themes'), true)
  assert.equal(isSlotFresh(payload('groups', '1m', fridayEarly), '1m', mondayPreOpen, 'groups'), false)

  // Summer EDT: a 16:10 slot stays fresh the next pre-open. Proves the 16:05 cutoff is not a fixed UTC offset.
  const summerClose = new Date(Date.UTC(2026, 6, 15, 20, 10)).toISOString() // Wed 16:10 EDT
  const summerPreOpen = Date.UTC(2026, 6, 16, 12, 0) // Thu 08:00 EDT
  assert.equal(isSlotFresh(payload('groups', '1m', summerClose), '1m', summerPreOpen, 'groups'), true)

  const christmas = Date.UTC(2026, 11, 25, 15, 0) // Fri holiday 10:00 EST
  const priorClose = new Date(Date.UTC(2026, 11, 24, 21, 10)).toISOString() // Thu 16:10 EST
  assert.equal(isSlotFresh(payload('groups', '1m', priorClose), '1m', christmas, 'groups'), true)
})

test('slot files sit next to SCAN_CACHE_PATH and keep independent asOf values', async () => {
  const tmp = useTemp('qm-slots-disk-')
  try {
    process.env.SCAN_CACHE_PATH = join(tmp.dir, 'cache.json')
    __resetScanCacheForTest()
    const groupsAsOf = '2026-12-09T15:00:00.000Z'
    const themesAsOf = '2026-12-09T18:30:00.000Z'
    __setRunFullScanForTest(async (period, source) =>
      payload(source, period, source === 'themes' ? themesAsOf : groupsAsOf),
    )
    const themes = await runBackgroundScan('themes', '1m', 'precompute')
    const groups = await runBackgroundScan('groups', '1m', 'precompute')
    assert.equal(themes.status, 'completed')
    assert.equal(groups.status, 'completed')
    assert.equal(existsSync(join(tmp.dir, 'cache.themes.json')), true)
    assert.equal(existsSync(join(tmp.dir, 'cache.groups.json')), true)
    assert.equal(slotCachePath('themes'), join(tmp.dir, 'cache.themes.json'))
    assert.equal(loadScanCache()?.asOf, groupsAsOf)
    assert.equal(payloadScanSource(loadScanCache()), 'groups')

    __resetScanCacheForTest()
    process.env.SCAN_CACHE_PATH = join(tmp.dir, 'cache.json')
    assert.equal(loadScanSlot('groups')?.asOf, groupsAsOf)
    assert.equal(loadScanSlot('themes')?.asOf, themesAsOf)
    assert.equal(payloadScanPeriod(loadScanSlot('themes')), '1m')
    assert.notEqual(loadScanSlot('groups')?.asOf, loadScanSlot('themes')?.asOf)
  } finally {
    tmp.cleanup()
  }
})

test('background themes refresh leaves the groups dashboard and foreground status alone', async () => {
  const tmp = useTemp('qm-slots-bg-')
  try {
    const groupsAsOf = '2026-12-09T15:00:00.000Z'
    saveScanCache(payload('groups', '1m', groupsAsOf))
    assert.equal(beginScanLock(), true)
    endScanLock('kept-error')
    const before = getScanRuntimeStatus()
    assert.equal(before.scanning, false)
    assert.equal(before.lastError, 'kept-error')

    __setRunFullScanForTest(async (period, source) => {
      setScanProgress({
        phase: 'scoring',
        themesReady: 1,
        themesTotal: 1,
        membersLoaded: 1,
        membersTotal: 1,
        startedAt: '2026-12-09T18:00:00.000Z',
        source,
        period,
      })
      const live = getScanRuntimeStatus()
      assert.equal(live.scanning, false)
      assert.equal(live.backgroundScanning, true)
      assert.equal(live.startedAt, before.startedAt)
      assert.equal(live.finishedAt, before.finishedAt)
      assert.equal(live.lastError, before.lastError)
      assert.equal(live.progress, null)
      return payload(source, period, '2026-12-09T18:00:00.000Z')
    })

    const result = await runBackgroundScan('themes', '1m', 'precompute')
    assert.equal(result.status, 'completed')
    const after = getScanRuntimeStatus()
    assert.equal(after.scanning, false)
    assert.equal(after.backgroundScanning, false)
    assert.equal(after.startedAt, before.startedAt)
    assert.equal(after.finishedAt, before.finishedAt)
    assert.equal(after.lastError, 'kept-error')
    assert.equal(isScanRunning(), false)
    assert.equal(loadScanCache()?.asOf, groupsAsOf)
    assert.equal(payloadScanSource(loadScanCache()), 'groups')
    assert.equal(loadScanSlot('themes')?.asOf, '2026-12-09T18:00:00.000Z')
  } finally {
    tmp.cleanup()
  }
})

test('background refresh of the desired source updates the main cache', async () => {
  const tmp = useTemp('qm-slots-active-')
  try {
    saveScanCache(payload('groups', '1m', '2020-01-01T00:00:00.000Z'))
    __setRunFullScanForTest(async (period, source) => payload(source, period, '2026-12-09T19:00:00.000Z'))
    const result = await runBackgroundScan('groups', '1m', 'precompute')
    assert.equal(result.status, 'completed')
    assert.equal(loadScanCache()?.asOf, '2026-12-09T19:00:00.000Z')
    assert.equal(payloadScanSource(loadScanCache()), 'groups')
    assert.equal(loadScanSlot('groups')?.asOf, '2026-12-09T19:00:00.000Z')
    assert.equal(getScanRuntimeStatus().scanning, false)
  } finally {
    tmp.cleanup()
  }
})

test('triggerScan reuseFresh serves a fresh slot and scans when the slot is stale or the period differs', async () => {
  const tmp = useTemp('qm-slots-reuse-')
  try {
    const freshAsOf = new Date().toISOString()
    saveScanSlot('themes', payload('themes', '1m', freshAsOf))
    saveScanCache(payload('groups', '1m', '2020-01-01T00:00:00.000Z'))
    let calls = 0
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      return payload(source, period, '2026-12-09T21:00:00.000Z')
    })
    const served = await triggerScan('switch', '1m', 'themes', { reuseFresh: true })
    assert.equal(served.started, false)
    assert.equal(served.status, 'served-cached')
    assert.equal(calls, 0)
    assert.equal(loadScanCache()?.asOf, freshAsOf)
    assert.equal(payloadScanSource(loadScanCache()), 'themes')

    saveScanSlot('themes', payload('themes', '1m', '2020-01-01T00:00:00.000Z'))
    const stale = await triggerScan('switch', '1m', 'themes', { reuseFresh: true })
    assert.equal(stale.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(loadScanCache()?.asOf, '2026-12-09T21:00:00.000Z')

    calls = 0
    saveScanSlot('groups', payload('groups', '1m', new Date().toISOString()))
    const otherPeriod = await triggerScan('period', '3m', 'groups', { reuseFresh: true })
    assert.equal(otherPeriod.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(payloadScanPeriod(loadScanCache()), '3m')
  } finally {
    tmp.cleanup()
  }
})

test('a plain triggerScan never reuses a fresh slot', async () => {
  const tmp = useTemp('qm-slots-manual-')
  try {
    saveScanSlot('groups', payload('groups', '1m', new Date().toISOString()))
    let calls = 0
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      return payload(source, period, '2026-12-09T22:00:00.000Z')
    })
    const result = await triggerScan('client-refresh', '1m', 'groups')
    assert.equal(result.status, 'completed')
    assert.equal(result.started, true)
    assert.equal(calls, 1)
    assert.equal(loadScanCache()?.asOf, '2026-12-09T22:00:00.000Z')
  } finally {
    tmp.cleanup()
  }
})

test('an unknown payload source counts as a match and does not loop', async () => {
  const tmp = useTemp('qm-slots-unknown-')
  try {
    let calls = 0
    __setRunFullScanForTest(async () => {
      calls += 1
      return payload('groups', '1m', '2026-12-09T22:00:00.000Z', {
        emergency: true,
        stage1Source: 'emergency-fallback-universe',
      })
    })
    const result = await triggerScan('boot-missing', '1m', 'groups')
    assert.equal(result.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(loadScanCache()?.meta.stage1Source, 'emergency-fallback-universe')
    assert.equal(isSlotFresh(loadScanSlot('groups'), '1m', Date.now(), 'groups'), false)
  } finally {
    tmp.cleanup()
  }
})

test('triggerScan during a background run waits, then scans', async () => {
  const tmp = useTemp('qm-slots-wait-')
  try {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const order: string[] = []
    __setRunFullScanForTest(async (period, source) => {
      order.push(`start:${source}`)
      if (source === 'themes') await gate
      order.push(`end:${source}`)
      return payload(source, period, source === 'themes' ? '2026-12-09T18:00:00.000Z' : '2026-12-09T19:00:00.000Z')
    })

    const background = runBackgroundScan('themes', '1m', 'precompute')
    const deadline = Date.now() + 2000
    while (!isScanRunning() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(isScanRunning(), true)
    assert.equal(getScanRuntimeStatus().scanning, false)
    assert.equal(getScanRuntimeStatus().backgroundScanning, true)

    let finished = false
    const foreground = triggerScan('client-refresh', '1m', 'groups').then((result) => {
      finished = true
      return result
    })
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(finished, false)
    assert.equal(getScanRuntimeStatus().scanning, false)
    release()
    const fg = await foreground
    const bg = await background
    assert.equal(bg.status, 'completed')
    assert.equal(fg.status, 'completed')
    assert.equal(fg.started, true)
    assert.deepEqual(order, ['start:themes', 'end:themes', 'start:groups', 'end:groups'])
    assert.equal(loadScanCache()?.asOf, '2026-12-09T19:00:00.000Z')
    assert.equal(payloadScanSource(loadScanCache()), 'groups')
    assert.equal(loadScanSlot('themes')?.asOf, '2026-12-09T18:00:00.000Z')
    assert.equal(isScanRunning(), false)
    assert.equal(getScanRuntimeStatus().scanning, false)
  } finally {
    tmp.cleanup()
  }
})

test('a foreground lock returns already-scanning without waiting', async () => {
  const tmp = useTemp('qm-slots-held-')
  try {
    assert.equal(beginScanLock(), true)
    const started = Date.now()
    const result = await triggerScan('client-refresh', '1m', 'groups')
    assert.equal(result.status, 'already-scanning')
    assert.equal(result.started, false)
    assert.ok(Date.now() - started < 1000)
    const background = await runBackgroundScan('themes', '1m', 'precompute')
    assert.equal(background.status, 'skipped-running')
    assert.equal(getScanRuntimeStatus().scanning, true)
    endScanLock(null)
    assert.equal(isScanRunning(), false)

    __setRunFullScanForTest(async () => {
      throw new Error('nope')
    })
    const failed = await runBackgroundScan('groups', '1m', 'precompute')
    assert.equal(failed.status, 'error')
    assert.equal(failed.error, 'nope')
    assert.equal(isScanRunning(), false)
    assert.equal(getScanRuntimeStatus().scanning, false)
    assert.equal(getScanRuntimeStatus().lastBackgroundError, 'nope')
    assert.equal(getScanRuntimeStatus().lastError, null)
  } finally {
    tmp.cleanup()
  }
})

test('a source switch during a scan activates a fresh slot instead of scanning again', async () => {
  const tmp = useTemp('qm-slots-switch-')
  try {
    const freshAsOf = new Date().toISOString()
    saveScanSlot('themes', payload('themes', '1m', freshAsOf))
    saveScanCache(payload('groups', '1m', '2020-01-01T00:00:00.000Z'))
    let calls = 0
    __setRunFullScanForTest(async (period, source) => {
      calls += 1
      if (calls === 1) {
        const switched = await triggerScan('switch', '1m', 'themes', { reuseFresh: true })
        assert.equal(switched.status, 'served-cached')
      }
      return payload(source, period, '2026-12-09T19:30:00.000Z')
    })
    const result = await triggerScan('client-refresh', '1m', 'groups')
    assert.equal(result.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(loadScanCache()?.asOf, freshAsOf)
    assert.equal(payloadScanSource(loadScanCache()), 'themes')
  } finally {
    tmp.cleanup()
  }
})
