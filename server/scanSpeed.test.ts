import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  fetchSymbolSnapshot,
  getNegativeCacheSize,
  isSnapshotServedLocally,
  resetSnapshotCaches,
  type SymbolSnapshot,
} from './marketProxy.ts'
import {
  SCAN_STAGE2_DEFAULTS,
  mapPool,
  scoreTickers,
  stage2Concurrency,
  stage2GapMs,
} from './scanEngine.ts'

const STAGE_KEYS = ['SCAN_STAGE2_CONCURRENCY', 'SCAN_STAGE2_GAP_MS'] as const

function saveStageEnv(): () => void {
  const saved = STAGE_KEYS.map((key) => [key, process.env[key]] as const)
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function snapshot(symbol: string): SymbolSnapshot {
  const bars: SymbolSnapshot['bars'] = []
  for (let i = 0; i < 220; i++) {
    bars.push({
      t: 1_700_000_000 + i * 86_400,
      o: 100,
      h: 102,
      l: 98,
      c: 100,
      v: 2_000_000,
    })
  }
  return {
    symbol,
    name: symbol,
    price: 150,
    prevClose: 100,
    bars,
    provider: 'yahoo',
  }
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

describe('stage-2 gap and concurrency', { concurrency: false }, () => {
  test('mapPool sleeps only when needsGap says so', async () => {
    const cachedStarted = performance.now()
    const cached = await mapPool(
      [1, 2, 3, 4, 5, 6],
      1,
      async (n) => n,
      200,
      () => false,
    )
    const cachedElapsed = performance.now() - cachedStarted
    assert.deepEqual(
      cached.map((row) => (row.status === 'fulfilled' ? row.value : null)),
      [1, 2, 3, 4, 5, 6],
    )
    assert.ok(cachedElapsed < 150, `cached elapsed ${cachedElapsed}ms`)

    const liveStarted = performance.now()
    await mapPool([1, 2, 3, 4], 1, async (n) => n, 70, () => true)
    const liveElapsed = performance.now() - liveStarted
    assert.ok(liveElapsed >= 180, `uncached elapsed ${liveElapsed}ms`)

    const mixedStarted = performance.now()
    await mapPool(['cached', 'live', 'cached-2'], 1, async (item) => item, 120, (item) => item === 'live')
    const mixedElapsed = performance.now() - mixedStarted
    assert.ok(mixedElapsed >= 90, `mixed elapsed ${mixedElapsed}ms`)
    assert.ok(mixedElapsed < 220, `mixed elapsed ${mixedElapsed}ms`)
  })

  test('mapPool without needsGap keeps the gap between later items', async () => {
    const started = performance.now()
    await mapPool(['a', 'b', 'c'], 1, async (item) => item, 60)
    const elapsed = performance.now() - started
    assert.ok(elapsed >= 100, `elapsed ${elapsed}ms`)
  })

  test('stage-2 defaults are 6 and 25ms and env or an override wins', () => {
    const restore = saveStageEnv()
    try {
      delete process.env.SCAN_STAGE2_CONCURRENCY
      delete process.env.SCAN_STAGE2_GAP_MS
      assert.deepEqual(SCAN_STAGE2_DEFAULTS, { concurrency: 6, gapMs: 25 })
      assert.equal(stage2Concurrency(), 6)
      assert.equal(stage2GapMs(), 25)

      process.env.SCAN_STAGE2_CONCURRENCY = '4'
      process.env.SCAN_STAGE2_GAP_MS = '80'
      assert.equal(stage2Concurrency(), 4)
      assert.equal(stage2GapMs(), 80)
      assert.equal(stage2Concurrency(9), 9)
      assert.equal(stage2GapMs(0), 0)
    } finally {
      restore()
    }
  })

  test('scoreTickers with isCached skips a large gap', async () => {
    const restore = saveStageEnv()
    process.env.SCAN_STAGE2_GAP_MS = '500'
    process.env.SCAN_STAGE2_CONCURRENCY = '1'
    try {
      const symbols = ['A', 'B', 'C', 'D']
      const started = performance.now()
      const result = await scoreTickers(symbols, {
        concurrency: 1,
        gapMs: 400,
        isCached: () => true,
        loadSnapshot: async (symbol) => snapshot(symbol),
        loadEarnings: async () => [],
      })
      const elapsed = performance.now() - started
      assert.equal(result.ideas.length, symbols.length)
      assert.equal(result.failed.length, 0)
      assert.ok(elapsed < 250, `cached score elapsed ${elapsed}ms`)
    } finally {
      restore()
    }
  })

  test('a custom loadSnapshot without isCached still waits out the gap', async () => {
    const restore = saveStageEnv()
    process.env.SCAN_STAGE2_GAP_MS = '1'
    process.env.SCAN_STAGE2_CONCURRENCY = '8'
    try {
      const started = performance.now()
      const result = await scoreTickers(['A', 'B', 'C'], {
        concurrency: 1,
        gapMs: 100,
        loadSnapshot: async (symbol) => snapshot(symbol),
        loadEarnings: async () => [],
      })
      const elapsed = performance.now() - started
      assert.equal(result.ideas.length, 3)
      assert.ok(elapsed >= 170, `gap elapsed ${elapsed}ms`)
    } finally {
      restore()
    }
  })

  test('scoreTickers skips the gap when the snapshot is already served locally', async () => {
    const restore = saveStageEnv()
    const prevFetch = globalThis.fetch
    const prevYahoo = process.env.MARKET_YAHOO_TIMEOUT_MS
    const prevFinnhub = process.env.FINNHUB_API_KEY
    const prevVite = process.env.VITE_FINNHUB_API_KEY
    delete process.env.FINNHUB_API_KEY
    delete process.env.VITE_FINNHUB_API_KEY
    process.env.MARKET_YAHOO_TIMEOUT_MS = '200'
    resetSnapshotCaches()
    let scoreFetches = 0
    try {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        if (url.includes('finance.yahoo.com')) return new Response('missing', { status: 404 })
        scoreFetches += 1
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      for (const symbol of ['AAA', 'BBB', 'CCC']) {
        await assert.rejects(() => fetchSymbolSnapshot(symbol, { preferYahoo: true }))
      }
      assert.equal(getNegativeCacheSize(), 3)
      assert.equal(isSnapshotServedLocally('AAA'), true)
      scoreFetches = 0
      globalThis.fetch = (async () => {
        scoreFetches += 1
        throw new Error('score should not fetch a negative-cached symbol')
      }) as typeof fetch

      const started = performance.now()
      const result = await scoreTickers(['AAA', 'BBB', 'CCC'], {
        concurrency: 1,
        gapMs: 250,
        loadEarnings: async () => [],
      })
      const elapsed = performance.now() - started
      assert.equal(scoreFetches, 0)
      assert.equal(result.ideas.length, 0)
      assert.deepEqual(
        result.failed.map((row) => row.ticker),
        ['AAA', 'BBB', 'CCC'],
      )
      assert.ok(result.failed.every((row) => row.reason.startsWith('No data for ')))
      assert.ok(elapsed < 200, `local score elapsed ${elapsed}ms`)
    } finally {
      globalThis.fetch = prevFetch
      if (prevYahoo === undefined) delete process.env.MARKET_YAHOO_TIMEOUT_MS
      else process.env.MARKET_YAHOO_TIMEOUT_MS = prevYahoo
      if (prevFinnhub === undefined) delete process.env.FINNHUB_API_KEY
      else process.env.FINNHUB_API_KEY = prevFinnhub
      if (prevVite === undefined) delete process.env.VITE_FINNHUB_API_KEY
      else process.env.VITE_FINNHUB_API_KEY = prevVite
      restore()
      resetSnapshotCaches()
    }
  })
})
