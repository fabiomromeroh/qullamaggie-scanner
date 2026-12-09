import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { etParts, isTradingDay } from '../src/lib/etTime.ts'
import type { ScanSource } from '../src/lib/scanSource.ts'
import { __resetScanCacheForTest, saveScanSlot } from './scanCache.ts'
import {
  getPrecomputeStatus,
  isPrecomputeEnabled,
  isPrecomputeWindow,
  precomputeIntervalMs,
  precomputePauseMs,
  runPrecomputeTick,
  startScanPrecompute,
  type PrecomputeDeps,
  type PrecomputeSourceResult,
} from './scanPrecompute.ts'

const OPEN = Date.UTC(2026, 11, 9, 20, 0) // Wed 2026-12-09 15:00 EST

function eventsHarness(over: Partial<PrecomputeDeps> = {}): { deps: PrecomputeDeps; events: string[] } {
  const events: string[] = []
  let inScan = false
  const deps: PrecomputeDeps = {
    now: () => OPEN,
    isRunning: () => false,
    runScan: async (source) => {
      if (inScan) throw new Error(`overlap ${source}`)
      inScan = true
      events.push(`start:${source}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
      events.push(`end:${source}`)
      inScan = false
      return { status: 'completed', ms: 5 }
    },
    warmThemeRanking: async (period) => {
      events.push(`warm:${period}`)
    },
    sleep: async (ms) => {
      events.push(`sleep:${ms}`)
    },
    desired: () => ({ source: 'groups', period: '1m' }),
    isFresh: () => false,
    ...over,
  }
  return { deps, events }
}

test('isPrecomputeWindow is 09:30–16:15 ET on trading days, in EST and EDT', () => {
  const winterBefore = Date.UTC(2026, 0, 14, 14, 29)
  const winterOpen = Date.UTC(2026, 0, 14, 14, 30)
  const winterClose = Date.UTC(2026, 0, 14, 21, 15)
  const winterAfter = Date.UTC(2026, 0, 14, 21, 16)
  assert.equal(etParts(winterOpen).date, '2026-01-14')
  assert.equal(etParts(winterOpen).hour, 9)
  assert.equal(etParts(winterOpen).minute, 30)
  assert.equal(isTradingDay(etParts(winterOpen).date), true)
  assert.equal(isPrecomputeWindow(winterBefore), false)
  assert.equal(isPrecomputeWindow(winterOpen), true)
  assert.equal(isPrecomputeWindow(winterClose), true)
  assert.equal(isPrecomputeWindow(winterAfter), false)

  const summerBefore = Date.UTC(2026, 6, 15, 13, 29)
  const summerOpen = Date.UTC(2026, 6, 15, 13, 30)
  const summerClose = Date.UTC(2026, 6, 15, 20, 15)
  const summerAfter = Date.UTC(2026, 6, 15, 20, 16)
  assert.equal(etParts(summerOpen).date, '2026-07-15')
  assert.equal(etParts(summerOpen).hour, 9)
  assert.equal(etParts(summerOpen).minute, 30)
  assert.equal(etParts(summerClose).hour, 16)
  assert.equal(etParts(summerClose).minute, 15)
  assert.equal(isPrecomputeWindow(summerBefore), false)
  assert.equal(isPrecomputeWindow(summerOpen), true)
  assert.equal(isPrecomputeWindow(summerClose), true)
  assert.equal(isPrecomputeWindow(summerAfter), false)

  const saturday = Date.UTC(2026, 11, 12, 18, 0)
  const sunday = Date.UTC(2026, 11, 13, 18, 0)
  assert.equal(etParts(saturday).weekday, 'Sat')
  assert.equal(etParts(sunday).weekday, 'Sun')
  assert.equal(isPrecomputeWindow(saturday), false)
  assert.equal(isPrecomputeWindow(sunday), false)

  const christmas = Date.UTC(2026, 11, 25, 15, 0)
  const thanksgiving = Date.UTC(2026, 10, 26, 15, 0)
  assert.equal(etParts(christmas).date, '2026-12-25')
  assert.equal(isTradingDay('2026-12-25'), false)
  assert.equal(etParts(thanksgiving).date, '2026-11-26')
  assert.equal(isTradingDay('2026-11-26'), false)
  assert.equal(isPrecomputeWindow(christmas), false)
  assert.equal(isPrecomputeWindow(thanksgiving), false)
})

test('tick outside the window does not scan', async () => {
  let calls = 0
  const { deps } = eventsHarness({
    now: () => Date.UTC(2026, 11, 12, 18, 0),
    runScan: async () => {
      calls += 1
      return { status: 'completed' }
    },
  })
  const result = await runPrecomputeTick(deps)
  assert.equal(result.status, 'skipped-closed')
  assert.deepEqual(result.results, [])
  assert.equal(calls, 0)
  assert.equal(getPrecomputeStatus().lastTickStatus, 'skipped-closed')
})

test('tick while a scan is running does not start another', async () => {
  let calls = 0
  const { deps } = eventsHarness({
    isRunning: () => true,
    runScan: async () => {
      calls += 1
      return { status: 'completed' }
    },
  })
  const result = await runPrecomputeTick(deps)
  assert.equal(result.status, 'skipped-running')
  assert.deepEqual(result.results, [])
  assert.equal(calls, 0)
})

test('open tick runs Groups then Themes with a pause and warms themes first', async () => {
  const prev = process.env.SCAN_PRECOMPUTE_PAUSE_MS
  process.env.SCAN_PRECOMPUTE_PAUSE_MS = '5000'
  try {
    const { deps, events } = eventsHarness()
    const result = await runPrecomputeTick(deps)
    assert.equal(result.status, 'done')
    assert.deepEqual(
      result.results.map((row) => row.source),
      ['groups', 'themes'],
    )
    assert.deepEqual(events, [
      'start:groups',
      'end:groups',
      'sleep:5000',
      'warm:1m',
      'start:themes',
      'end:themes',
    ])
    const groupsEnd = events.indexOf('end:groups')
    const themesStart = events.indexOf('start:themes')
    assert.ok(groupsEnd >= 0 && themesStart > groupsEnd)
    assert.ok(events.indexOf('warm:1m') > groupsEnd)
    assert.ok(events.indexOf('warm:1m') < themesStart)
  } finally {
    if (prev == null) delete process.env.SCAN_PRECOMPUTE_PAUSE_MS
    else process.env.SCAN_PRECOMPUTE_PAUSE_MS = prev
  }
})

test('active themes source runs first, then groups', async () => {
  const { deps, events } = eventsHarness({
    desired: () => ({ source: 'themes', period: '3m' }),
  })
  const result = await runPrecomputeTick(deps)
  assert.equal(result.status, 'done')
  assert.deepEqual(
    events.filter((event) => event.startsWith('start:')),
    ['start:themes', 'start:groups'],
  )
  assert.ok(events.indexOf('warm:3m') < events.indexOf('start:themes'))
  assert.equal(result.results[0]?.source, 'themes')
  assert.equal(result.results[1]?.source, 'groups')
})

test('onlyMissing skips a fresh slot and still scans the other', async () => {
  const scanned: ScanSource[] = []
  const { deps, events } = eventsHarness({
    isFresh: (source) => source === 'groups',
    runScan: async (source) => {
      scanned.push(source)
      events.push(`start:${source}`)
      events.push(`end:${source}`)
      return { status: 'completed', ms: 1 }
    },
  })
  const result = await runPrecomputeTick(deps, { onlyMissing: true })
  assert.equal(result.status, 'done')
  assert.deepEqual(scanned, ['themes'])
  assert.equal(result.results[0]?.status, 'skipped-fresh')
  assert.equal(result.results[0]?.source, 'groups')
  assert.equal(result.results[1]?.status, 'completed')
  assert.ok(events.includes('warm:1m'))
  assert.equal(events.includes('start:groups'), false)
})

test('a scan error does not throw and the other source still runs', async () => {
  const { deps } = eventsHarness({
    warmThemeRanking: async () => {
      throw new Error('warm down')
    },
    runScan: async (source) => {
      if (source === 'groups') throw new Error('groups down')
      return { status: 'completed', ms: 4 }
    },
  })
  const result = await runPrecomputeTick(deps)
  assert.equal(result.status, 'partial')
  assert.equal(result.results.length, 2)
  assert.equal(result.results[0]?.source, 'groups')
  assert.equal(result.results[0]?.status, 'error')
  assert.match(result.results[0]?.error ?? '', /groups down/)
  assert.equal(result.results[1]?.source, 'themes')
  assert.equal(result.results[1]?.status, 'completed')
})

test('returned scan errors are partial and do not throw', async () => {
  const { deps } = eventsHarness({
    runScan: async (source) => {
      if (source === 'groups') return { status: 'error', error: 'soft', ms: 2 }
      return { status: 'completed', ms: 3 }
    },
  })
  const result = await runPrecomputeTick(deps)
  assert.equal(result.status, 'partial')
  assert.deepEqual(
    result.results.map((row: PrecomputeSourceResult) => row.status),
    ['error', 'completed'],
  )
})

test('skipped-running from a source stops the tick', async () => {
  const scanned: ScanSource[] = []
  const { deps } = eventsHarness({
    runScan: async (source) => {
      scanned.push(source)
      if (source === 'groups') return { status: 'skipped-running' }
      return { status: 'completed' }
    },
  })
  const result = await runPrecomputeTick(deps)
  assert.equal(result.status, 'partial')
  assert.deepEqual(scanned, ['groups'])
  assert.equal(result.results.length, 1)
  assert.equal(result.results[0]?.status, 'skipped-running')
})

test('precompute config is read at call time and the loop stays off under NODE_ENV=test', () => {
  const prevNode = process.env.NODE_ENV
  const prevEnabled = process.env.SCAN_PRECOMPUTE_ENABLED
  const prevInterval = process.env.SCAN_PRECOMPUTE_INTERVAL_MS
  const dir = mkdtempSync(join(tmpdir(), 'qm-precompute-status-'))
  const prevCache = process.env.SCAN_CACHE_PATH
  process.env.SCAN_CACHE_PATH = join(dir, 'scan-cache.json')
  __resetScanCacheForTest()
  try {
    delete process.env.SCAN_PRECOMPUTE_ENABLED
    delete process.env.NODE_ENV
    delete process.env.SCAN_PRECOMPUTE_INTERVAL_MS
    assert.equal(isPrecomputeEnabled(), true)
    assert.equal(precomputeIntervalMs(), 15 * 60 * 1000)
    assert.equal(precomputePauseMs(), 5000)

    process.env.SCAN_PRECOMPUTE_ENABLED = 'off'
    assert.equal(isPrecomputeEnabled(), false)
    process.env.SCAN_PRECOMPUTE_ENABLED = 'false'
    assert.equal(isPrecomputeEnabled(), false)
    process.env.SCAN_PRECOMPUTE_ENABLED = '0'
    assert.equal(getPrecomputeStatus().enabled, false)

    process.env.SCAN_PRECOMPUTE_INTERVAL_MS = '1000'
    assert.equal(precomputeIntervalMs(), 60_000)
    process.env.SCAN_PRECOMPUTE_INTERVAL_MS = '120000'
    assert.equal(getPrecomputeStatus().intervalMs, 120_000)

    process.env.NODE_ENV = 'test'
    delete process.env.SCAN_PRECOMPUTE_ENABLED
    assert.equal(isPrecomputeEnabled(), false)
    const handle = startScanPrecompute()
    handle.stop()
    assert.equal(getPrecomputeStatus().enabled, false)
    assert.equal(getPrecomputeStatus().nextTickAt, null)
    assert.equal(getPrecomputeStatus().windowOpen, isPrecomputeWindow(Date.now()))
    assert.equal(getPrecomputeStatus().slots.groups, null)
    assert.equal(getPrecomputeStatus().slots.themes, null)
  } finally {
    if (prevNode == null) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prevNode
    if (prevEnabled == null) delete process.env.SCAN_PRECOMPUTE_ENABLED
    else process.env.SCAN_PRECOMPUTE_ENABLED = prevEnabled
    if (prevInterval == null) delete process.env.SCAN_PRECOMPUTE_INTERVAL_MS
    else process.env.SCAN_PRECOMPUTE_INTERVAL_MS = prevInterval
    if (prevCache == null) delete process.env.SCAN_CACHE_PATH
    else process.env.SCAN_CACHE_PATH = prevCache
    __resetScanCacheForTest()
  }
})

test('status slots reflect saved slot files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-precompute-slots-'))
  const prevCache = process.env.SCAN_CACHE_PATH
  process.env.SCAN_CACHE_PATH = join(dir, 'scan-cache.json')
  __resetScanCacheForTest()
  try {
    saveScanSlot('groups', {
      source: 'live',
      asOf: '2026-12-09T20:00:00.000Z',
      groups: [],
      ideas: [{ ticker: 'AAA' } as never],
      meta: {
        schemaVersion: 16,
        stage1Source: 'leading-groups-top12',
        leadingGroupsMeta: { period: '1m', groups: [], symbolCount: 1, snapshotGeneratedAt: null },
        leadingThemesMeta: null,
        stage1Count: 1,
        stage15Count: 1,
        shortlistCount: 1,
        stage1Filters: {},
        scanDurationMs: 1,
        errors: [],
        emergencyFallback: false,
        scanFreshness: {
          asOf: '2026-12-09T20:00:00.000Z',
          barsAsOf: null,
          universeSize: 1,
          scannedCount: 1,
          passedCount: 1,
          groupsPeriod: '1m',
          groupsFetchedAt: null,
          membershipSnapshotDate: null,
        },
      },
    })
    const slots = getPrecomputeStatus().slots
    assert.equal(slots.groups?.asOf, '2026-12-09T20:00:00.000Z')
    assert.equal(slots.groups?.period, '1m')
    assert.equal(slots.groups?.ideas, 1)
    assert.equal(slots.themes, null)
  } finally {
    if (prevCache == null) delete process.env.SCAN_CACHE_PATH
    else process.env.SCAN_CACHE_PATH = prevCache
    __resetScanCacheForTest()
  }
})
