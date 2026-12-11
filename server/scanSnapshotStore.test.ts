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
  activateScanSlot,
  isCacheStale,
  isScanRunning,
  isSlotFresh,
  loadScanCache,
  loadScanSlot,
  saveScanSlot,
  type ScanCachePayload,
} from './scanCache.ts'
import {
  __resetScanEngineForTest,
  __setRunFullScanForTest,
  kickScanOnBoot,
  triggerScan,
} from './scanEngine.ts'
import {
  __resetSnapshotStoreForTest,
  __setSnapshotFetchForTest,
  __setSnapshotRestoreWaitMsForTest,
  __setSnapshotSaveTimeoutMsForTest,
  SNAPSHOT_SAVE_THROTTLE_MS,
  noteScanPersisted,
  readSnapshotConfig,
  snapshotUrlFromWatchlistUrl,
  startSnapshotRestore,
  type SnapshotFetch,
} from './scanSnapshotStore.ts'

const GROUPS_AS_OF = '2026-12-10T21:12:00.000Z'
const THEMES_AS_OF = '2026-12-10T20:05:00.000Z'

function payload(
  source: ScanSource,
  period: GroupPeriod,
  asOf: string,
  opts?: { emergency?: boolean },
): ScanCachePayload {
  const themes = source === 'themes'
  return {
    source: 'live',
    asOf,
    groups: [],
    ideas: [{ ticker: themes ? 'THM' : 'GRP' }],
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

interface FetchCall {
  method: string
  url: string
  body?: string
  auth?: string
}

function useSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'qm-snap-'))
  const prevCache = process.env.SCAN_CACHE_PATH
  const prevUrl = process.env.WATCHLIST_SYNC_URL
  const prevToken = process.env.WATCHLIST_SYNC_TOKEN
  process.env.SCAN_CACHE_PATH = join(dir, 'scan-cache.json')
  process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
  process.env.WATCHLIST_SYNC_TOKEN = 'secret'
  __resetScanCacheForTest()
  __resetScanEngineForTest()
  __resetSnapshotStoreForTest()
  const kv = new Map<string, string>()
  const calls: FetchCall[] = []
  const impl: SnapshotFetch = async (url, init) => {
    const method = init?.method ?? 'GET'
    calls.push({ method, url, body: init?.body, auth: init?.headers?.Authorization })
    const source = new URL(url).searchParams.get('source') ?? ''
    if (method === 'PUT') {
      kv.set(source, init?.body ?? '')
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    const hit = kv.get(source)
    if (hit == null) return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) }
    return { ok: true, status: 200, json: async () => JSON.parse(hit) as unknown }
  }
  __setSnapshotFetchForTest(impl)
  return {
    dir,
    kv,
    calls,
    restoreEnv() {
      __setRunFullScanForTest(null)
      __resetScanEngineForTest()
      __resetScanCacheForTest()
      __resetSnapshotStoreForTest()
      if (prevCache == null) delete process.env.SCAN_CACHE_PATH
      else process.env.SCAN_CACHE_PATH = prevCache
      if (prevUrl == null) delete process.env.WATCHLIST_SYNC_URL
      else process.env.WATCHLIST_SYNC_URL = prevUrl
      if (prevToken == null) delete process.env.WATCHLIST_SYNC_TOKEN
      else process.env.WATCHLIST_SYNC_TOKEN = prevToken
    },
  }
}

async function callMarket(path: string) {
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
  await mw({ url: path, method: 'GET' }, res, () => {
    throw new Error(`unexpected next for ${path}`)
  })
  return { status: out.status, json: out.body ? (JSON.parse(out.body) as Record<string, unknown>) : null }
}

function puts(calls: FetchCall[]): FetchCall[] {
  return calls.filter((call) => call.method === 'PUT')
}

test('snapshot URL replaces a trailing /watchlist path and disables anything else', () => {
  assert.equal(snapshotUrlFromWatchlistUrl('https://x.dev/watchlist'), 'https://x.dev/scan-snapshot')
  assert.equal(snapshotUrlFromWatchlistUrl('https://x.dev/watchlist/'), 'https://x.dev/scan-snapshot')
  assert.equal(snapshotUrlFromWatchlistUrl('https://x.dev/api/watchlist'), 'https://x.dev/api/scan-snapshot')
  assert.equal(
    snapshotUrlFromWatchlistUrl('http://localhost:8787/watchlist/'),
    'http://localhost:8787/scan-snapshot',
  )
  assert.equal(snapshotUrlFromWatchlistUrl('https://x.dev/watchlists'), null)
  assert.equal(snapshotUrlFromWatchlistUrl('https://x.dev/other'), null)
  assert.deepEqual(
    readSnapshotConfig({ WATCHLIST_SYNC_URL: ' https://x.dev/watchlist/ ', WATCHLIST_SYNC_TOKEN: ' t ' }),
    { url: 'https://x.dev/scan-snapshot', token: 't' },
  )
  assert.equal(readSnapshotConfig({}), null)
  assert.equal(readSnapshotConfig({ WATCHLIST_SYNC_URL: 'https://x.dev/watchlist' }), null)
  assert.equal(readSnapshotConfig({ WATCHLIST_SYNC_URL: 'https://x.dev/other', WATCHLIST_SYNC_TOKEN: 't' }), null)
  assert.equal(
    readSnapshotConfig({ WATCHLIST_SYNC_URL: 'http://x.dev/watchlist', WATCHLIST_SYNC_TOKEN: 't' }),
    null,
  )
})

test('saves upload once per source per two minutes and skip emergencies', async () => {
  const box = useSandbox()
  try {
    const groups = payload('groups', '1m', GROUPS_AS_OF)
    const themes = payload('themes', '1m', THEMES_AS_OF)
    saveScanSlot('groups', groups)
    saveScanSlot('groups', payload('groups', '1m', '2026-12-10T21:13:00.000Z'))
    saveScanSlot('themes', themes)
    saveScanSlot('groups', payload('groups', '1m', GROUPS_AS_OF, { emergency: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(puts(box.calls).length, 2)
    assert.equal(puts(box.calls).every((call) => call.auth === 'Bearer secret'), true)
    assert.match(puts(box.calls)[0]?.url ?? '', /\/scan-snapshot\?source=groups$/)
    assert.match(puts(box.calls)[1]?.url ?? '', /\/scan-snapshot\?source=themes$/)

    noteScanPersisted('groups', groups, Date.now() + SNAPSHOT_SAVE_THROTTLE_MS)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(puts(box.calls).length, 3)

    const lines: string[] = []
    const orig = console.log
    console.log = (line?: unknown) => {
      lines.push(String(line))
    }
    try {
      noteScanPersisted('themes', themes, Date.now() + SNAPSHOT_SAVE_THROTTLE_MS)
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      console.log = orig
    }
    const saved = lines
      .map((line) => {
        try {
          return JSON.parse(line) as { scanSnapshot?: string; source?: string; bytes?: number }
        } catch {
          return null
        }
      })
      .find((row) => row?.scanSnapshot === 'saved')
    assert.equal(saved?.source, 'themes')
    assert.equal(saved?.bytes, Buffer.byteLength(JSON.stringify(themes)))
  } finally {
    box.restoreEnv()
  }
})

test('a save does not wait on the upload, and a failure is one JSON line', async () => {
  const box = useSandbox()
  const errors: string[] = []
  const orig = console.error
  console.error = (line?: unknown) => {
    errors.push(String(line))
  }
  try {
    __setSnapshotSaveTimeoutMsForTest(40)
    __setSnapshotFetchForTest((_url, init) => {
      return new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('hung')), 5_000)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })
    })
    const started = Date.now()
    noteScanPersisted('groups', payload('groups', '1m', GROUPS_AS_OF))
    assert.ok(Date.now() - started < 100)
    await new Promise((resolve) => setTimeout(resolve, 80))
    const row = errors
      .map((line) => {
        try {
          return JSON.parse(line) as { scanSnapshot?: string; source?: string; error?: string }
        } catch {
          return null
        }
      })
      .find((item) => item?.scanSnapshot === 'error')
    assert.equal(row?.source, 'groups')
    assert.equal(typeof row?.error, 'string')

    __resetSnapshotStoreForTest()
    process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
    process.env.WATCHLIST_SYNC_TOKEN = 'secret'
    __setSnapshotFetchForTest(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    noteScanPersisted('groups', payload('groups', '1m', GROUPS_AS_OF), 10)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const http = errors
      .map((line) => {
        try {
          return JSON.parse(line) as { error?: string }
        } catch {
          return null
        }
      })
      .filter((item) => item?.error === 'HTTP 500')
    assert.equal(http.length, 1)
  } finally {
    console.error = orig
    box.restoreEnv()
  }
})

test('missing sync env does not upload or throw', async () => {
  const box = useSandbox()
  try {
    delete process.env.WATCHLIST_SYNC_URL
    delete process.env.WATCHLIST_SYNC_TOKEN
    __setSnapshotFetchForTest(async () => {
      throw new Error('should not fetch')
    })
    saveScanSlot('groups', payload('groups', '1m', GROUPS_AS_OF))
    noteScanPersisted('themes', payload('themes', '1m', THEMES_AS_OF))
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(box.calls.length, 0)
  } finally {
    box.restoreEnv()
  }
})

test('boot restore fills empty slots, keeps asOf, and is not treated as fresh', async () => {
  const box = useSandbox()
  try {
    box.kv.set('groups', JSON.stringify(payload('groups', '1m', GROUPS_AS_OF)))
    box.kv.set('themes', JSON.stringify(payload('themes', '1m', THEMES_AS_OF)))
    box.kv.set('groups-bad', 'unused')
    await startSnapshotRestore()
    const groups = loadScanSlot('groups')
    const themes = loadScanSlot('themes')
    const main = loadScanCache()
    assert.equal(groups?.asOf, GROUPS_AS_OF)
    assert.equal(themes?.asOf, THEMES_AS_OF)
    assert.equal(main?.asOf, GROUPS_AS_OF)
    assert.equal(main?.meta.restoredFromSnapshot, true)
    assert.equal(groups?.meta.restoredFromSnapshot, true)
    assert.equal(isCacheStale(main), true)
    assert.equal(isSlotFresh(groups, '1m', Date.now(), 'groups'), false)
    assert.equal(isSlotFresh(themes, '1m', Date.now(), 'themes'), false)
    assert.equal(box.calls.every((call) => call.method === 'GET'), true)
    assert.equal(puts(box.calls).length, 0)

    const activated = activateScanSlot('themes')
    assert.equal(activated?.asOf, THEMES_AS_OF)
    assert.equal(loadScanCache()?.asOf, THEMES_AS_OF)
    assert.equal(loadScanCache()?.meta.restoredFromSnapshot, true)
    assert.equal(isSlotFresh(loadScanSlot('themes'), '1m', Date.now(), 'themes'), false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(puts(box.calls).length, 0)

    __setRunFullScanForTest(async () => payload('groups', '1m', '2026-12-11T14:27:49.000Z'))
    const reused = await triggerScan('client-refresh', '1m', 'groups', { reuseFresh: true })
    assert.equal(reused.status, 'completed')
    assert.notEqual(reused.status, 'served-cached')
    assert.equal(loadScanCache()?.meta.restoredFromSnapshot, undefined)
    assert.equal(loadScanCache()?.asOf, '2026-12-11T14:27:49.000Z')
  } finally {
    box.restoreEnv()
  }
})

test('an existing local slot is not replaced, and invalid snapshots are ignored', async () => {
  const box = useSandbox()
  try {
    delete process.env.WATCHLIST_SYNC_URL
    saveScanSlot('groups', payload('groups', '1m', '2026-12-01T00:00:00.000Z'))
    process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
    process.env.WATCHLIST_SYNC_TOKEN = 'secret'
    box.calls.length = 0
    box.kv.set('groups', JSON.stringify(payload('groups', '1m', GROUPS_AS_OF)))
    box.kv.set('themes', JSON.stringify({ ideas: [], asOf: THEMES_AS_OF }))
    await startSnapshotRestore()
    assert.equal(loadScanSlot('groups')?.asOf, '2026-12-01T00:00:00.000Z')
    assert.equal(loadScanSlot('themes'), null)
    assert.equal(loadScanCache(), null)
    assert.equal(box.calls.some((call) => call.url.includes('source=groups')), false)
    assert.equal(box.calls.some((call) => call.url.includes('source=themes')), true)
  } finally {
    box.restoreEnv()
  }
})

test('dashboard serves the restored snapshot with stale flags while the boot scan runs', async () => {
  const box = useSandbox()
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const logs: string[] = []
  const orig = console.log
  console.log = (line?: unknown, ...rest: unknown[]) => {
    logs.push([line, ...rest].map((part) => String(part)).join(' '))
    orig(line, ...rest)
  }
  try {
    box.kv.set('groups', JSON.stringify(payload('groups', '1m', GROUPS_AS_OF)))
    box.kv.set('themes', JSON.stringify(payload('themes', '1m', THEMES_AS_OF)))
    await startSnapshotRestore()
    __setRunFullScanForTest(async () => {
      await gate
      return payload('groups', '1m', '2026-12-11T14:27:49.000Z')
    })
    kickScanOnBoot()
    assert.equal(isScanRunning(), true)
    assert.equal(logs.some((line) => line.includes('"scan":"cache-hot"')), false)
    assert.equal(logs.some((line) => line.includes('"reason":"boot-stale"')), true)

    const dash = await callMarket('/api/market/dashboard')
    assert.equal(dash.status, 200)
    assert.equal(dash.json?.restoredSnapshot, true)
    assert.equal(dash.json?.servedStale, true)
    assert.equal(dash.json?.asOf, GROUPS_AS_OF)
    const ideas = dash.json?.ideas
    assert.ok(Array.isArray(ideas))
    assert.equal(ideas.length, 1)
    assert.equal(dash.json?.scanning, undefined)

    const status = await callMarket('/api/market/scan/status')
    assert.equal(status.status, 200)
    assert.equal(status.json?.hasCache, true)
    assert.equal(status.json?.scanning, true)
    assert.equal(status.json?.cacheAsOf, GROUPS_AS_OF)
  } finally {
    console.log = orig
    release()
    const started = Date.now()
    while (isScanRunning() && Date.now() - started < 2_000) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    box.restoreEnv()
  }
})

test('a dashboard request waits briefly for an in-flight restore, then answers 202', async () => {
  const box = useSandbox()
  const waiting: Array<
    (value: { ok: boolean; status: number; json(): Promise<unknown> }) => void
  > = []
  const releaseFetches = () => {
    const pending = waiting.splice(0)
    for (const resolve of pending) {
      resolve({
        ok: true,
        status: 200,
        json: async () => payload('groups', '1m', GROUPS_AS_OF),
      })
    }
  }
  let releaseScan: () => void = () => {}
  const scanGate = new Promise<void>((resolve) => {
    releaseScan = resolve
  })
  try {
    // A cache miss must not open a real Yahoo scan.
    __setRunFullScanForTest(async () => {
      await scanGate
      return payload('groups', '1m', '2026-12-11T14:27:49.000Z')
    })
    __setSnapshotRestoreWaitMsForTest(2_000)
    __setSnapshotFetchForTest(
      () =>
        new Promise((resolve) => {
          waiting.push(resolve)
        }),
    )
    const pending = startSnapshotRestore()
    const dashPromise = callMarket('/api/market/dashboard')
    await new Promise((resolve) => setTimeout(resolve, 25))
    releaseFetches()
    const dash = await dashPromise
    await pending
    assert.equal(dash.status, 200)
    assert.equal(dash.json?.restoredSnapshot, true)
    assert.equal(dash.json?.asOf, GROUPS_AS_OF)

    __resetScanCacheForTest()
    __resetSnapshotStoreForTest()
    process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
    process.env.WATCHLIST_SYNC_TOKEN = 'secret'
    __setSnapshotRestoreWaitMsForTest(40)
    __setRunFullScanForTest(async () => {
      await scanGate
      return payload('groups', '1m', '2026-12-11T14:27:49.000Z')
    })
    __setSnapshotFetchForTest(
      () =>
        new Promise((resolve) => {
          waiting.push(resolve)
        }),
    )
    const slow = startSnapshotRestore()
    const started = Date.now()
    const cold = await callMarket('/api/market/dashboard')
    assert.equal(cold.status, 202)
    assert.equal(cold.json?.scanning, true)
    assert.ok(Date.now() - started < 500)
    assert.equal(loadScanCache(), null)
    releaseFetches()
    await slow
  } finally {
    releaseScan()
    const started = Date.now()
    while (isScanRunning() && Date.now() - started < 2_000) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // The miss scan uploads after the lock drops. Resolve that PUT before
    // restoreEnv puts the real fetch back.
    releaseFetches()
    await new Promise((resolve) => setTimeout(resolve, 20))
    box.restoreEnv()
  }
})
