import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BreadthRow } from '../src/lib/breadth.ts'
import { breadthConcurrency, computeBreadth, type BreadthResult } from './breadthJob.ts'

function chartBody(): unknown {
  const timestamp: number[] = []
  const open: number[] = []
  const high: number[] = []
  const low: number[] = []
  const close: number[] = []
  const volume: number[] = []
  for (let i = 0; i < 40; i++) {
    timestamp.push(1_700_000_000 + i * 86_400)
    const px = i === 39 ? 52 : 50
    open.push(px)
    high.push(px + 1)
    low.push(px - 1)
    close.push(px)
    volume.push(i === 39 ? 2_000_000 : 1_000_000)
  }
  return {
    chart: {
      result: [
        {
          meta: { regularMarketPrice: 52, previousClose: 50, shortName: 'Fixture' },
          timestamp,
          indicators: { quote: [{ open, high, low, close, volume }] },
        },
      ],
    },
  }
}

const BODY = JSON.stringify(chartBody())

function ok(): Response {
  return new Response(BODY, { status: 200, headers: { 'content-type': 'application/json' } })
}

function stableRows(rows: readonly BreadthRow[]): unknown[] {
  return rows.map((row) => {
    const { partial: _partial, asOf: _asOf, ...rest } = row
    return rest
  })
}

function comparable(result: BreadthResult): { rows: unknown[]; quotes: BreadthResult['quotes']; failed: number } {
  return { rows: stableRows(result.rows), quotes: result.quotes, failed: result.failed }
}

test('breadth concurrency defaults to 8 and the env override wins over the default', () => {
  const prev = process.env.BREADTH_CONCURRENCY
  try {
    delete process.env.BREADTH_CONCURRENCY
    assert.equal(breadthConcurrency(), 8)
    assert.equal(breadthConcurrency(3), 3)
    process.env.BREADTH_CONCURRENCY = '6'
    assert.equal(breadthConcurrency(), 6)
    assert.equal(breadthConcurrency(12), 12)
  } finally {
    if (prev == null) delete process.env.BREADTH_CONCURRENCY
    else process.env.BREADTH_CONCURRENCY = prev
  }
})

test('breadth uses its own queue and can exceed 4 requests in flight', async () => {
  const symbols = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF']
  let active = 0
  let maxActive = 0
  let started = 0
  let release = (): void => {}
  const firstWave = new Promise<void>((resolve) => {
    release = resolve
  })
  const timer = setTimeout(() => release(), 1500)
  let seenUrl = ''
  let seenUa = ''
  let seenReferer = ''
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    if (!seenUrl) {
      seenUrl = url
      const headers = new Headers(init?.headers)
      seenUa = headers.get('user-agent') ?? ''
      seenReferer = headers.get('referer') ?? ''
    }
    active += 1
    maxActive = Math.max(maxActive, active)
    started += 1
    if (started === symbols.length) {
      clearTimeout(timer)
      release()
    }
    await firstWave
    active -= 1
    return ok()
  }
  const result = await computeBreadth(symbols, { concurrency: 8, fetchImpl })
  clearTimeout(timer)
  assert.equal(started, symbols.length)
  assert.ok(maxActive > 4, `max in flight ${maxActive}`)
  assert.ok(maxActive <= 8, `max in flight ${maxActive}`)
  assert.match(seenUrl, /query1\.finance\.yahoo\.com/)
  assert.match(seenUrl, /interval=1d/)
  assert.match(seenUrl, /range=2y/)
  assert.match(seenUrl, /includePrePost=false/)
  assert.match(seenUa, /Chrome/)
  assert.equal(seenReferer, 'https://finance.yahoo.com/')
  assert.equal(result.failed, 0)
  assert.ok(result.rows.length > 0)
})

test('HTTP 429 lowers breadth concurrency, backs off, and still returns the same rows', async () => {
  const symbols = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH']
  const clean = await computeBreadth(symbols, {
    concurrency: 8,
    fetchImpl: async () => ok(),
  })

  let nowMs = 1_000_000
  const sleeps: number[] = []
  let phase: 'first' | 'retry' = 'first'
  let started = 0
  let active = 0
  let maxActive = 0
  let retryActive = 0
  let maxRetryActive = 0
  let calls = 0
  const perUrl = new Map<string, number>()
  let release = (): void => {}
  const firstWave = new Promise<void>((resolve) => {
    release = resolve
  })
  const timer = setTimeout(() => release(), 1500)
  let last429 = 0

  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    calls += 1
    const n = (perUrl.get(url) ?? 0) + 1
    perUrl.set(url, n)
    active += 1
    if (phase === 'first') {
      maxActive = Math.max(maxActive, active)
      started += 1
      if (started === symbols.length) {
        clearTimeout(timer)
        release()
      }
      await firstWave
    } else {
      retryActive += 1
      maxRetryActive = Math.max(maxRetryActive, retryActive)
      await Promise.resolve()
      retryActive -= 1
    }
    active -= 1
    if (n === 1) {
      return new Response('rate', { status: 429, headers: { 'retry-after': '1' } })
    }
    return ok()
  }

  const result = await computeBreadth(symbols, {
    concurrency: 8,
    fetchImpl,
    now: () => nowMs,
    sleep: async (ms) => {
      sleeps.push(ms)
      await Promise.resolve()
      nowMs += ms
      phase = 'retry'
    },
    onProgress: (_done, _failed, http429) => {
      last429 = http429
    },
  })
  clearTimeout(timer)

  assert.equal(maxActive, symbols.length)
  assert.ok(maxRetryActive <= 2, `retry in flight ${maxRetryActive}`)
  assert.ok(sleeps.length >= 1)
  for (const ms of sleeps) {
    assert.ok(ms >= 500 && ms <= 30_000, `sleep ${ms}`)
  }
  assert.ok(calls <= symbols.length * 4, `fetches ${calls}`)
  assert.equal(last429, symbols.length)
  assert.equal(result.failed, 0)
  assert.deepEqual(comparable(result), comparable(clean))
})

test('breadth falls back from query1 to query2 and keeps the same rows', async () => {
  const symbols = ['AAA']
  const clean = await computeBreadth(symbols, {
    concurrency: 8,
    fetchImpl: async () => ok(),
  })
  const seen: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    seen.push(url)
    if (url.includes('query1')) throw new TypeError('network down')
    return ok()
  }
  const result = await computeBreadth(symbols, { concurrency: 8, fetchImpl })
  assert.equal(result.failed, 0)
  assert.ok(seen.some((url) => url.includes('query2.finance.yahoo.com')))
  assert.deepEqual(comparable(result), comparable(clean))
})
