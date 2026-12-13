import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { SCAN_SNAPSHOT_MAX_BYTES } from '../cloudflare/watchlist-worker/worker.js'
import { BREADTH_RULES, emptyCounts, type BreadthRow, type ChartQuote } from '../src/lib/breadth.ts'
import {
  __resetBreadthKvStoreForTest,
  __setBreadthKvFetchForTest,
  __setBreadthKvMaxBytesForTest,
  __setBreadthKvRestoreTimeoutMsForTest,
  __setBreadthKvSaveTimeoutMsForTest,
  breadthCacheBody,
  breadthKvConfigured,
  breadthSnapshotUrlFromWatchlistUrl,
  BREADTH_KV_MAX_BYTES,
  BREADTH_KV_SAVE_THROTTLE_MS,
  fetchStoredBreadth,
  noteBreadthPersisted,
  parseBreadthKvPayload,
  readBreadthKvConfig,
  type BreadthKvFetch,
} from './breadthSnapshotStore.ts'
import {
  __resetBreadthKvForTest,
  createBreadthMiddleware,
  getBreadth,
  isBreadthRunning,
  maybeRefreshBreadth,
  resetBreadthMemory,
  restoreBreadthFromWorker,
  setBreadthJobTestHooks,
  startBreadthJob,
  type BreadthResult,
} from './breadthJob.ts'

const SESSION = Date.parse('2026-10-21T18:00:00.000Z') // Wed 14:00 ET

function row(date: string, up4Price: number): BreadthRow {
  return {
    ...emptyCounts(date),
    universe: 100,
    listed: 200,
    up4Price,
    down4Price: 1,
    advancing: 60,
    declining: 40,
    ratio5: 1.2,
    ratio10: 1.1,
    pctAbove50: 55,
    pctAbove200: 48,
  }
}

function snapshot(generatedAt: string, rows: BreadthRow[], quotes?: ChartQuote[]): BreadthResult {
  return {
    version: 1,
    generatedAt,
    runtimeMs: 5,
    requests: 1,
    tickers: 1,
    failed: 0,
    rules: BREADTH_RULES,
    rows,
    ...(quotes ? { quotes } : {}),
    source: 'yahoo',
  }
}

interface FetchCall {
  method: string
  url: string
  body?: string
  auth?: string
}

function jsonLine(line: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(line) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

describe('breadth worker KV', { concurrency: 1 }, () => {
  function useSandbox() {
    const dir = mkdtempSync(join(tmpdir(), 'breadth-kv-'))
    const prevCache = process.env.BREADTH_CACHE_PATH
    const prevSnap = process.env.BREADTH_SNAPSHOT_PATH
    const prevAuto = process.env.BREADTH_AUTO
    const prevUrl = process.env.WATCHLIST_SYNC_URL
    const prevToken = process.env.WATCHLIST_SYNC_TOKEN
    process.env.BREADTH_CACHE_PATH = join(dir, 'cache.json')
    process.env.BREADTH_SNAPSHOT_PATH = join(dir, 'snap.json')
    process.env.BREADTH_AUTO = '0'
    delete process.env.WATCHLIST_SYNC_URL
    delete process.env.WATCHLIST_SYNC_TOKEN
    resetBreadthMemory()
    __resetBreadthKvForTest()
    setBreadthJobTestHooks(null)
    const calls: FetchCall[] = []
    const kv = new Map<string, string>()
    const impl: BreadthKvFetch = async (url, init) => {
      const method = init?.method ?? 'GET'
      calls.push({ method, url, body: init?.body, auth: init?.headers?.Authorization })
      if (method === 'PUT') {
        kv.set('breadth', init?.body ?? '')
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      const hit = kv.get('breadth')
      if (hit == null) return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) }
      return { ok: true, status: 200, json: async () => JSON.parse(hit) as unknown }
    }
    __setBreadthKvFetchForTest(async () => {
      throw new Error('unexpected breadth kv fetch')
    })
    return {
      dir,
      calls,
      kv,
      configure() {
        process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
        process.env.WATCHLIST_SYNC_TOKEN = 'secret'
        __setBreadthKvFetchForTest(impl)
      },
      write(kind: 'tmp' | 'committed', value: BreadthResult) {
        const path = kind === 'tmp' ? process.env.BREADTH_CACHE_PATH! : process.env.BREADTH_SNAPSHOT_PATH!
        writeFileSync(path, breadthCacheBody(value))
      },
      async restoreEnv() {
        const start = Date.now()
        while (isBreadthRunning() && Date.now() - start < 2_000) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        setBreadthJobTestHooks(null)
        resetBreadthMemory()
        __resetBreadthKvForTest()
        if (prevCache == null) delete process.env.BREADTH_CACHE_PATH
        else process.env.BREADTH_CACHE_PATH = prevCache
        if (prevSnap == null) delete process.env.BREADTH_SNAPSHOT_PATH
        else process.env.BREADTH_SNAPSHOT_PATH = prevSnap
        if (prevAuto == null) delete process.env.BREADTH_AUTO
        else process.env.BREADTH_AUTO = prevAuto
        if (prevUrl == null) delete process.env.WATCHLIST_SYNC_URL
        else process.env.WATCHLIST_SYNC_URL = prevUrl
        if (prevToken == null) delete process.env.WATCHLIST_SYNC_TOKEN
        else process.env.WATCHLIST_SYNC_TOKEN = prevToken
        rmSync(dir, { recursive: true, force: true })
      },
    }
  }

  function puts(calls: FetchCall[]): FetchCall[] {
    return calls.filter((call) => call.method === 'PUT')
  }

  async function callBreadth(path: string) {
    const mw = createBreadthMiddleware()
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
    return {
      status: out.status,
      json: out.body ? (JSON.parse(out.body) as { result: BreadthResult | null; job: { restoredFrom: string | null; status: string } }) : null,
    }
  }

  test('breadth URL reuses the watchlist host and disables when sync is unset', () => {
    assert.equal(
      breadthSnapshotUrlFromWatchlistUrl('https://x.dev/watchlist'),
      'https://x.dev/scan-snapshot?source=breadth',
    )
    assert.equal(
      breadthSnapshotUrlFromWatchlistUrl('https://x.dev/watchlist/'),
      'https://x.dev/scan-snapshot?source=breadth',
    )
    assert.equal(
      breadthSnapshotUrlFromWatchlistUrl('https://x.dev/api/watchlist'),
      'https://x.dev/api/scan-snapshot?source=breadth',
    )
    assert.equal(breadthSnapshotUrlFromWatchlistUrl('https://x.dev/other'), null)
    assert.deepEqual(
      readBreadthKvConfig({ WATCHLIST_SYNC_URL: ' https://x.dev/watchlist/ ', WATCHLIST_SYNC_TOKEN: ' t ' }),
      { url: 'https://x.dev/scan-snapshot?source=breadth', token: 't' },
    )
    assert.equal(readBreadthKvConfig({}), null)
    assert.equal(readBreadthKvConfig({ WATCHLIST_SYNC_URL: 'https://x.dev/watchlist' }), null)
    assert.equal(readBreadthKvConfig({ WATCHLIST_SYNC_URL: 'http://x.dev/watchlist', WATCHLIST_SYNC_TOKEN: 't' }), null)
    assert.equal(BREADTH_KV_MAX_BYTES, SCAN_SNAPSHOT_MAX_BYTES)
    assert.equal(breadthKvConfigured({}), false)
  })

  test('a runtime cache with quotes stays well under the 10 MB cap', () => {
    const fileBytes = statSync('server/data/breadth-snapshot.json').size
    assert.ok(fileBytes < 256 * 1024, `committed snapshot is ${fileBytes} bytes`)
    const quotes: ChartQuote[] = Array.from({ length: 6000 }, (_, i) => ({
      ticker: `T${i}`,
      price: 123.45,
      prevClose: 120.12,
      changePct: 2.77,
      dollarVolume20: 123_456_789.12,
      barDate: '2026-12-09',
      periodClose: { '1w': 100.1, '1m': 90.2, '3m': 80.3, '6m': 70.4 },
    }))
    const rows = [row('2026-12-09', 1), row('2026-12-08', 2), row('2026-12-07', 3)]
    const bytes = Buffer.byteLength(breadthCacheBody(snapshot('2026-12-10T19:48:51.301Z', rows, quotes)))
    assert.ok(bytes < BREADTH_KV_MAX_BYTES / 5, `synthetic cache is ${bytes} bytes`)
    assert.equal(parseBreadthKvPayload(JSON.parse(readFileSync('server/data/breadth-snapshot.json', 'utf8')) )?.version, 1)
  })

  test('unconfigured sync does not fetch and the job still plans from disk immediately', async () => {
    const box = useSandbox()
    try {
      box.write('tmp', snapshot('2026-10-20T20:10:00.000Z', [row('2026-10-20', 4)]))
      const started = startBreadthJob({ tickers: [], clock: () => SESSION, days: 30 })
      assert.equal(started.status, 'running')
      assert.equal(started.restoredFrom, 'tmp')
      assert.equal(started.reusedDays, 1)
      assert.deepEqual([...started.computingDates], ['2026-10-21'])
      assert.equal(box.calls.length, 0)
      noteBreadthPersisted(snapshot('2026-10-20T20:10:00.000Z', [row('2026-10-20', 4)]))
      await restoreBreadthFromWorker()
      assert.equal(box.calls.length, 0)
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(box.calls.length, 0)
    } finally {
      await box.restoreEnv()
    }
  })

  test('saves upload once per two minutes and log the byte size', async () => {
    const box = useSandbox()
    const logs: string[] = []
    const orig = console.log
    console.log = (line?: unknown) => {
      logs.push(String(line))
    }
    try {
      box.configure()
      const quote: ChartQuote = {
        ticker: 'AAA',
        price: 10,
        prevClose: 9,
        changePct: 11.1,
        dollarVolume20: 1_000_000,
        barDate: '2026-10-20',
      }
      const sample = snapshot('2026-10-20T20:10:00.000Z', [row('2026-10-20', 4)], [quote])
      const body = breadthCacheBody(sample)
      noteBreadthPersisted(sample, 1_000)
      noteBreadthPersisted(sample, 1_000 + 1_000)
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(puts(box.calls).length, 1)
      assert.equal(puts(box.calls)[0]?.auth, 'Bearer secret')
      assert.match(puts(box.calls)[0]?.url ?? '', /\/scan-snapshot\?source=breadth$/)
      assert.equal(puts(box.calls)[0]?.body, body)
      assert.equal(box.kv.get('breadth'), body)
      const saved = logs.map(jsonLine).find((row) => row?.breadth === 'saved-kv')
      assert.equal(saved?.bytes, Buffer.byteLength(body))
      assert.equal(logs.some((line) => line.includes('secret')), false)

      noteBreadthPersisted(sample, 1_000 + BREADTH_KV_SAVE_THROTTLE_MS)
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(puts(box.calls).length, 2)
    } finally {
      console.log = orig
      await box.restoreEnv()
    }
  })

  test('a save returns immediately and a failure is one JSON line', async () => {
    const box = useSandbox()
    const errors: string[] = []
    const orig = console.error
    console.error = (line?: unknown) => {
      errors.push(String(line))
    }
    try {
      box.configure()
      __setBreadthKvSaveTimeoutMsForTest(40)
      __setBreadthKvFetchForTest((_url, init) => {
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
      const sample = snapshot('2026-10-20T20:10:00.000Z', [row('2026-10-20', 4)])
      const started = Date.now()
      noteBreadthPersisted(sample, 50)
      assert.ok(Date.now() - started < 50)
      await new Promise((resolve) => setTimeout(resolve, 80))
      const aborted = errors.map(jsonLine).find((row) => row?.breadth === 'error')
      assert.equal(typeof aborted?.error, 'string')
      assert.equal(String(aborted?.error).includes('secret'), false)

      __resetBreadthKvStoreForTest()
      process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
      process.env.WATCHLIST_SYNC_TOKEN = 'secret'
      __setBreadthKvFetchForTest(async () => ({ ok: false, status: 500, json: async () => ({}) }))
      noteBreadthPersisted(sample, 10)
      await new Promise((resolve) => setTimeout(resolve, 20))
      const http = errors.map(jsonLine).filter((row) => row?.error === 'HTTP 500')
      assert.equal(http.length, 1)

      __resetBreadthKvStoreForTest()
      process.env.WATCHLIST_SYNC_URL = 'https://w.dev/watchlist/'
      process.env.WATCHLIST_SYNC_TOKEN = 'secret'
      __setBreadthKvMaxBytesForTest(32)
      __setBreadthKvFetchForTest(async () => {
        throw new Error('should not upload an oversized body')
      })
      noteBreadthPersisted(sample, 80)
      await new Promise((resolve) => setTimeout(resolve, 20))
      const tooBig = errors.map(jsonLine).filter((row) => String(row?.error ?? '').includes('too large'))
      assert.equal(tooBig.length, 1)
    } finally {
      console.error = orig
      await box.restoreEnv()
    }
  })

  test('restore picks the newest snapshot and ignores a tie, a 404, and an invalid body', async () => {
    const box = useSandbox()
    const logs: string[] = []
    const errors: string[] = []
    const origLog = console.log
    const origErr = console.error
    console.log = (line?: unknown) => {
      logs.push(String(line))
    }
    console.error = (line?: unknown) => {
      errors.push(String(line))
    }
    try {
      box.configure()
      const committedAt = '2026-10-18T20:10:00.000Z'
      const tmpAt = '2026-10-19T20:10:00.000Z'
      const kvAt = '2026-10-20T21:00:00.000Z'
      box.write('committed', snapshot(committedAt, [row('2026-10-17', 1)]))
      box.write('tmp', snapshot(tmpAt, [row('2026-10-19', 2)]))
      box.kv.set('breadth', JSON.stringify(snapshot(kvAt, [row('2026-10-20', 42), row('2026-10-19', 7)])))
      await restoreBreadthFromWorker()
      const restored = getBreadth()
      assert.equal(restored.result?.generatedAt, kvAt)
      assert.equal(restored.result?.rows[0]?.up4Price, 42)
      assert.equal(restored.job.restoredFrom, 'kv')
      const line = logs.map(jsonLine).find((row) => row?.breadth === 'restored-kv')
      assert.equal(line?.rows, 2)
      assert.equal(line?.generatedAt, kvAt)
      assert.equal(puts(box.calls).length, 0)

      resetBreadthMemory()
      logs.length = 0
      box.kv.set('breadth', JSON.stringify(snapshot(tmpAt, [row('2026-10-19', 99)])))
      await restoreBreadthFromWorker()
      const tied = getBreadth()
      assert.equal(tied.job.restoredFrom, 'tmp')
      assert.equal(tied.result?.rows[0]?.up4Price, 2)
      assert.equal(logs.map(jsonLine).some((row) => row?.breadth === 'restored-kv'), false)

      resetBreadthMemory()
      box.kv.set('breadth', JSON.stringify(snapshot('2026-10-19T12:00:00.000Z', [row('2026-10-18', 5)])))
      await restoreBreadthFromWorker()
      const tmpWins = getBreadth()
      assert.equal(tmpWins.job.restoredFrom, 'tmp')
      assert.equal(tmpWins.result?.generatedAt, tmpAt)
      assert.equal(tmpWins.result?.rows[0]?.up4Price, 2)

      resetBreadthMemory()
      box.kv.delete('breadth')
      errors.length = 0
      await restoreBreadthFromWorker()
      assert.equal(getBreadth().job.restoredFrom, 'tmp')
      assert.equal(errors.map(jsonLine).some((row) => row?.breadth === 'error'), false)

      resetBreadthMemory()
      __setBreadthKvFetchForTest(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ version: 1, rows: [row('2026-10-20', 8)] }),
      }))
      await restoreBreadthFromWorker()
      const invalid = getBreadth()
      assert.equal(invalid.job.restoredFrom, 'tmp')
      assert.equal(invalid.result?.generatedAt, tmpAt)
      assert.equal(errors.map(jsonLine).some((row) => row?.error === 'invalid snapshot'), true)
    } finally {
      console.log = origLog
      console.error = origErr
      await box.restoreEnv()
    }
  })

  test('GET /api/breadth does not wait on KV, then serves it when the copy is newer', async () => {
    const box = useSandbox()
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      box.configure()
      __setBreadthKvRestoreTimeoutMsForTest(1_000)
      const diskAt = '2026-10-19T20:10:00.000Z'
      const kvAt = '2026-10-20T21:00:00.000Z'
      box.write('tmp', snapshot(diskAt, [row('2026-10-19', 2)]))
      __setBreadthKvFetchForTest(async (_url, init) => {
        box.calls.push({ method: init?.method ?? 'GET', url: _url, auth: init?.headers?.Authorization })
        if ((init?.method ?? 'GET') === 'PUT') {
          return { ok: true, status: 200, json: async () => ({ ok: true }) }
        }
        await gate
        return {
          ok: true,
          status: 200,
          json: async () => snapshot(kvAt, [row('2026-10-20', 42)]),
        }
      })
      const started = Date.now()
      const first = await callBreadth('/api/breadth')
      assert.ok(Date.now() - started < 300)
      assert.equal(first.status, 200)
      assert.equal(first.json?.result?.generatedAt, diskAt)
      assert.equal(first.json?.job.restoredFrom, 'tmp')
      assert.equal(first.json?.job.status, 'idle')
      release()
      await restoreBreadthFromWorker()
      const second = await callBreadth('/api/breadth')
      assert.equal(second.json?.job.restoredFrom, 'kv')
      assert.equal(second.json?.result?.generatedAt, kvAt)
      assert.equal(second.json?.result?.rows[0]?.up4Price, 42)
      assert.equal(second.json?.job.status, 'idle')
    } finally {
      release()
      await box.restoreEnv()
    }
  })

  test('a fresh KV copy is used as the cache and does not start a recompute', async () => {
    const box = useSandbox()
    let yahoo = 0
    try {
      box.configure()
      delete process.env.BREADTH_AUTO
      const freshAt = new Date(SESSION - 5 * 60_000).toISOString()
      box.write('committed', snapshot('2026-10-01T20:10:00.000Z', [row('2026-10-01', 1)]))
      box.kv.set('breadth', JSON.stringify(snapshot(freshAt, [row('2026-10-20', 42), row('2026-10-19', 3)])))
      setBreadthJobTestHooks({
        tickers: ['NOPE'],
        clock: () => SESSION,
        fetchImpl: async () => {
          yahoo += 1
          throw new Error('should not fetch')
        },
      })
      maybeRefreshBreadth(SESSION)
      await restoreBreadthFromWorker()
      await new Promise((resolve) => setTimeout(resolve, 30))
      const body = getBreadth()
      assert.equal(body.job.status, 'idle')
      assert.equal(body.job.done, 0)
      assert.equal(body.job.restoredFrom, 'kv')
      assert.equal(body.result?.generatedAt, freshAt)
      assert.equal(body.result?.rows[0]?.up4Price, 42)
      assert.equal(yahoo, 0)
      assert.equal(puts(box.calls).length, 0)
      assert.equal(isBreadthRunning(), false)
    } finally {
      await box.restoreEnv()
    }
  })

  test('a stale KV copy is restored before the job decides which days to compute', async () => {
    const box = useSandbox()
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const logs: string[] = []
    const orig = console.log
    console.log = (line?: unknown) => {
      logs.push(String(line))
    }
    try {
      box.configure()
      delete process.env.BREADTH_AUTO
      const kvAt = new Date(SESSION - 2 * 60 * 60_000).toISOString()
      box.write('committed', snapshot('2026-10-18T20:10:00.000Z', [row('2026-10-19', 1)]))
      const kvBody = snapshot(kvAt, [row('2026-10-20', 42), row('2026-10-19', 7)])
      __setBreadthKvFetchForTest(async (url, init) => {
        const method = init?.method ?? 'GET'
        box.calls.push({ method, url, body: init?.body, auth: init?.headers?.Authorization })
        if (method === 'PUT') {
          box.kv.set('breadth', init?.body ?? '')
          return { ok: true, status: 200, json: async () => ({ ok: true }) }
        }
        await gate
        return { ok: true, status: 200, json: async () => kvBody }
      })
      setBreadthJobTestHooks({ tickers: [], clock: () => SESSION, days: 30 })
      const started = startBreadthJob()
      assert.equal(started.status, 'running')
      assert.deepEqual([...started.computingDates], [])
      assert.equal(started.reusedDays, 0)
      assert.equal(box.calls.some((call) => call.method === 'PUT'), false)
      release()
      const start = Date.now()
      while (isBreadthRunning() && Date.now() - start < 2_000) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const body = getBreadth()
      assert.equal(body.job.status, 'idle')
      assert.equal(body.job.restoredFrom, 'kv')
      assert.equal(body.job.reusedDays, 2)
      assert.equal(body.result?.rows.find((r) => r.date === '2026-10-20')?.up4Price, 42)
      const restored = logs.map(jsonLine).find((row) => row?.breadth === 'restored-kv')
      assert.equal(restored?.rows, 2)
      assert.equal(restored?.generatedAt, kvAt)
      assert.equal(puts(box.calls).length, 1)
      assert.match(puts(box.calls)[0]?.url ?? '', /source=breadth/)
      const saved = logs.map(jsonLine).find((row) => row?.breadth === 'saved-kv')
      assert.equal(typeof saved?.bytes, 'number')
      assert.ok(Number(saved?.bytes) < BREADTH_KV_MAX_BYTES)
    } finally {
      console.log = orig
      release()
      await box.restoreEnv()
    }
  })

  test('a restore that does not answer falls back to disk within the timeout', async () => {
    const box = useSandbox()
    const errors: string[] = []
    const orig = console.error
    console.error = (line?: unknown) => {
      errors.push(String(line))
    }
    try {
      box.configure()
      __setBreadthKvRestoreTimeoutMsForTest(40)
      box.write('committed', snapshot('2026-10-19T20:10:00.000Z', [row('2026-10-19', 3)]))
      __setBreadthKvFetchForTest((_url, init) => {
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
      await restoreBreadthFromWorker()
      const elapsed = Date.now() - started
      assert.ok(elapsed < 500)
      assert.ok(elapsed >= 30)
      const body = getBreadth()
      assert.equal(body.job.restoredFrom, 'committed')
      assert.equal(body.result?.rows[0]?.up4Price, 3)
      assert.equal(body.job.status, 'idle')
      const err = errors.map(jsonLine).find((row) => row?.breadth === 'error')
      assert.equal(typeof err?.error, 'string')
    } finally {
      console.error = orig
      await box.restoreEnv()
    }
  })

  test('fetchStoredBreadth is a no-op without config', async () => {
    const box = useSandbox()
    try {
      assert.equal(await fetchStoredBreadth(), null)
      assert.equal(box.calls.length, 0)
    } finally {
      await box.restoreEnv()
    }
  })
})
