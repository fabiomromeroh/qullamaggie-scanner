import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  NoDataError,
  fetchSymbolSnapshot,
  getNegativeCacheSize,
  isSnapshotServedLocally,
  parseYahooChart,
  resetSnapshotCaches,
} from './marketProxy.ts'

const ENV_KEYS = [
  'FINNHUB_API_KEY',
  'VITE_FINNHUB_API_KEY',
  'MARKET_YAHOO_TIMEOUT_MS',
  'MARKET_FINNHUB_TIMEOUT_MS',
  'MARKET_STOOQ_TIMEOUT_MS',
  'MARKET_NODATA_TTL_MS',
] as const

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function isOtherProvider(url: string): boolean {
  return url.includes('finnhub.io') || url.includes('stooq.com') || url.includes('stooq.pl')
}

function chartResponse(bars: number): Response {
  const timestamp: number[] = []
  const open: number[] = []
  const high: number[] = []
  const low: number[] = []
  const close: number[] = []
  const volume: number[] = []
  for (let i = 0; i < bars; i++) {
    timestamp.push(1_700_000_000 + i * 86_400)
    const px = 10 + i * 0.05
    open.push(px)
    high.push(px + 0.2)
    low.push(px - 0.2)
    close.push(px)
    volume.push(1_000_000)
  }
  const last = close[close.length - 1] ?? 10
  return new Response(
    JSON.stringify({
      chart: {
        result: [
          {
            meta: { regularMarketPrice: last, previousClose: 10, shortName: 'Fixture' },
            timestamp,
            indicators: { quote: [{ open, high, low, close, volume }] },
          },
        ],
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function emptyChartResponse(): Response {
  return new Response(
    JSON.stringify({
      chart: {
        result: null,
        error: { code: 'Not Found', description: 'No data found, symbol may be delisted' },
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function hangUntilAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) {
      reject(new Error('expected an abort signal'))
      return
    }
    const fail = () => {
      const reason = signal.reason
      reject(reason instanceof Error ? reason : new Error('The operation was aborted due to timeout'))
    }
    if (signal.aborted) {
      fail()
      return
    }
    signal.addEventListener('abort', fail, { once: true })
  })
}

function saveEnv(): () => void {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const)
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

interface FetchCtx {
  calls: string[]
  warnings: string[]
}

async function withFetch(run: (ctx: FetchCtx) => Promise<void>): Promise<void> {
  const restore = saveEnv()
  const prevFetch = globalThis.fetch
  const prevWarn = console.warn
  const calls: string[] = []
  const warnings: string[] = []
  delete process.env.FINNHUB_API_KEY
  delete process.env.VITE_FINNHUB_API_KEY
  process.env.MARKET_YAHOO_TIMEOUT_MS = '300'
  process.env.MARKET_FINNHUB_TIMEOUT_MS = '300'
  process.env.MARKET_STOOQ_TIMEOUT_MS = '300'
  delete process.env.MARKET_NODATA_TTL_MS
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((part) => String(part)).join(' '))
  }
  resetSnapshotCaches()
  try {
    await run({ calls, warnings })
  } finally {
    globalThis.fetch = prevFetch
    console.warn = prevWarn
    restore()
    resetSnapshotCaches()
  }
}

describe('snapshot no-data fast-fail', { concurrency: false }, () => {
  afterEach(() => {
    resetSnapshotCaches()
  })

  test('parseYahooChart throws NoDataError and keeps the existing messages', () => {
    assert.throws(
      () => parseYahooChart({ chart: { result: null } }, 'DV'),
      (err: unknown) => {
        assert.ok(err instanceof NoDataError)
        assert.equal((err as Error).message, 'Yahoo chart empty for DV')
        return true
      },
    )
    assert.throws(
      () => parseYahooChart({ chart: { result: [] } }, 'OMH'),
      (err: unknown) => {
        assert.ok(err instanceof NoDataError)
        assert.equal((err as Error).message, 'Yahoo chart empty for OMH')
        return true
      },
    )
    const timestamps = Array.from({ length: 30 }, (_, i) => 1_700_000_000 + i * 86_400)
    assert.throws(
      () =>
        parseYahooChart(
          { chart: { result: [{ timestamp: timestamps, indicators: { quote: [{}] } }] } },
          'AHT',
        ),
      (err: unknown) => {
        assert.ok(err instanceof NoDataError)
        assert.equal((err as Error).message, 'Yahoo quote arrays missing for AHT')
        return true
      },
    )
    assert.throws(
      () =>
        parseYahooChart(
          {
            chart: {
              result: [
                {
                  timestamp: [1_700_000_000],
                  indicators: {
                    quote: [{ close: [10], open: [10], high: [11], low: [9], volume: [100] }],
                  },
                },
              ],
            },
          },
          'DV',
        ),
      (err: unknown) => {
        assert.ok(err instanceof NoDataError)
        assert.equal((err as Error).message, 'Yahoo insufficient bars for DV')
        return true
      },
    )
  })

  test('Yahoo 404 is negative-cached, skips the cascade, and a live lookup still fetches', async () => {
    await withFetch(async ({ calls, warnings }) => {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) return new Response('missing', { status: 404 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('DV', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.equal(err instanceof NoDataError, false)
          assert.match(err.message, /^No data for DV:/)
          assert.match(err.message, /HTTP 404/)
          return true
        },
      )
      assert.equal(calls.length, 1)
      assert.match(calls[0]!, /query1\.finance\.yahoo\.com/)
      assert.equal(calls.some((url) => url.includes('query2.finance.yahoo.com')), false)
      assert.equal(calls.some(isOtherProvider), false)
      assert.equal(getNegativeCacheSize(), 1)
      assert.equal(isSnapshotServedLocally('dv'), true)
      assert.ok(
        warnings.some((line) =>
          line.startsWith('[market] no data for DV \u2014 negative-cached 6h:'),
        ),
      )

      const logged = warnings.length
      const afterCache = calls.length
      await assert.rejects(
        () => fetchSymbolSnapshot('DV', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /^No data for DV \(cached /)
          return true
        },
      )
      assert.equal(calls.length, afterCache)
      assert.equal(warnings.length, logged)

      await assert.rejects(
        () => fetchSymbolSnapshot('DV'),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /^No data for DV:/)
          assert.doesNotMatch(err.message, /\(cached /)
          return true
        },
      )
      assert.ok(calls.length > afterCache)
      assert.equal(calls.some(isOtherProvider), false)
      assert.ok(calls.slice(afterCache).every((url) => url.includes('query1.finance.yahoo.com')))
    })
  })

  test('Yahoo 200 with one bar is negative-cached and does not call Finnhub or Stooq', async () => {
    await withFetch(async ({ calls, warnings }) => {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) return chartResponse(1)
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('aht', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /^No data for AHT:/)
          assert.match(err.message, /Yahoo insufficient bars for AHT/)
          return true
        },
      )
      assert.equal(calls.length, 1)
      assert.equal(calls.some((url) => url.includes('query2.finance.yahoo.com')), false)
      assert.equal(calls.some(isOtherProvider), false)
      assert.equal(getNegativeCacheSize(), 1)
      assert.ok(
        warnings.some((line) => line.includes('negative-cached 6h: Yahoo insufficient bars for AHT')),
      )

      const after = calls.length
      await assert.rejects(() => fetchSymbolSnapshot('AHT', { preferYahoo: true }))
      assert.equal(calls.length, after)
    })
  })

  test('Yahoo 200 with a null chart result is negative-cached without a second host', async () => {
    await withFetch(async ({ calls }) => {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) return emptyChartResponse()
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('OMH', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /^No data for OMH:/)
          assert.match(err.message, /Yahoo chart empty for OMH/)
          return true
        },
      )
      assert.equal(calls.length, 1)
      assert.equal(calls.some(isOtherProvider), false)
      assert.equal(getNegativeCacheSize(), 1)
      const after = calls.length
      await assert.rejects(() => fetchSymbolSnapshot('OMH', { preferYahoo: true }))
      assert.equal(calls.length, after)
    })
  })

  test('a transient Yahoo failure still tries the second host, which can answer no-data', async () => {
    await withFetch(async ({ calls }) => {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('query1.finance.yahoo.com')) return new Response('err', { status: 500 })
        if (url.includes('query2.finance.yahoo.com')) return new Response('missing', { status: 404 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('DV', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.equal(err instanceof NoDataError, false)
          assert.match(err.message, /^No data for DV:/)
          assert.match(err.message, /HTTP 404/)
          assert.doesNotMatch(err.message, /All providers failed/)
          assert.doesNotMatch(err.message, /query1/)
          return true
        },
      )
      assert.equal(calls.filter((url) => url.includes('query1.finance.yahoo.com')).length, 3)
      assert.equal(calls.filter((url) => url.includes('query2.finance.yahoo.com')).length, 1)
      assert.equal(calls.some(isOtherProvider), false)
      assert.equal(getNegativeCacheSize(), 1)
    })
  })

  test('Yahoo 429 is retried, logged, and not negative-cached', { timeout: 15_000 }, async () => {
    await withFetch(async ({ calls, warnings }) => {
      let failYahoo = true
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) {
          if (failYahoo) return new Response('slow down', { status: 429 })
          return chartResponse(30)
        }
        if (isOtherProvider(url)) return new Response('no', { status: 500 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('DV', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /HTTP 429/)
          assert.match(err.message, /All providers failed for DV/)
          assert.doesNotMatch(err.message, /^No data for DV/)
          return true
        },
      )
      const rate = warnings.filter((line) => line.includes('[market] Yahoo 429'))
      assert.equal(rate.length, 6)
      assert.ok(rate.some((line) => line.includes('rate-limited DV (attempt 1/3)')))
      assert.ok(rate.some((line) => line.includes('rate-limited DV (attempt 2/3)')))
      assert.ok(rate.some((line) => line.includes('rate-limited DV (attempt 3/3)')))
      assert.equal(warnings.some((line) => line.includes('negative-cached')), false)
      assert.equal(getNegativeCacheSize(), 0)
      assert.equal(isSnapshotServedLocally('DV'), false)
      assert.equal(calls.filter((url) => url.includes('query1.finance.yahoo.com')).length, 3)
      assert.equal(calls.filter((url) => url.includes('query2.finance.yahoo.com')).length, 3)
      assert.ok(calls.some((url) => url.includes('stooq')))

      failYahoo = false
      const before = calls.length
      const snap = await fetchSymbolSnapshot('DV', { preferYahoo: true })
      assert.ok(calls.length > before)
      assert.equal(snap.symbol, 'DV')
      assert.equal(getNegativeCacheSize(), 0)
    })
  })

  test('Yahoo 500 is not negative-cached and the next call fetches again', { timeout: 15_000 }, async () => {
    await withFetch(async ({ calls }) => {
      let failYahoo = true
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) {
          if (failYahoo) return new Response('err', { status: 500 })
          return chartResponse(30)
        }
        if (isOtherProvider(url)) return new Response('no', { status: 500 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('DV', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /HTTP 500/)
          assert.match(err.message, /All providers failed/)
          return true
        },
      )
      assert.equal(getNegativeCacheSize(), 0)
      assert.equal(calls.filter((url) => url.includes('finance.yahoo.com')).length, 6)

      failYahoo = false
      const before = calls.length
      await fetchSymbolSnapshot('DV', { preferYahoo: true })
      assert.ok(calls.length > before)
      assert.equal(getNegativeCacheSize(), 0)
    })
  })

  test('a Yahoo fetch that hangs until abort is not negative-cached', { timeout: 15_000 }, async () => {
    await withFetch(async ({ calls }) => {
      process.env.MARKET_YAHOO_TIMEOUT_MS = '40'
      let hangYahoo = true
      let aborts = 0
      globalThis.fetch = (async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com') && hangYahoo) {
          try {
            await hangUntilAbort(init?.signal ?? undefined)
          } catch (err) {
            aborts += 1
            throw err
          }
        }
        if (url.includes('finance.yahoo.com')) return chartResponse(30)
        if (isOtherProvider(url)) return new Response('no', { status: 500 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(() => fetchSymbolSnapshot('DV', { preferYahoo: true }))
      assert.ok(aborts >= 6, `aborts ${aborts}`)
      assert.equal(getNegativeCacheSize(), 0)
      assert.equal(isSnapshotServedLocally('DV'), false)

      hangYahoo = false
      const before = calls.length
      const snap = await fetchSymbolSnapshot('DV', { preferYahoo: true })
      assert.ok(calls.length > before)
      assert.equal(snap.provider, 'yahoo')
      assert.equal(getNegativeCacheSize(), 0)
    })
  })

  test('Stooq hangs are bounded by MARKET_STOOQ_TIMEOUT_MS and are not negative-cached', {
    timeout: 15_000,
  }, async () => {
    await withFetch(async ({ calls }) => {
      // Yahoo's existing retry backoff is 1.5s per host. The Stooq phase itself must
      // abort both URLs from the 50ms timeout instead of hanging.
      process.env.MARKET_STOOQ_TIMEOUT_MS = '50'
      let stooqStarted = 0
      let stooqDone = 0
      let stooqAborts = 0
      let failYahoo = true
      globalThis.fetch = (async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('stooq')) {
          if (stooqStarted === 0) stooqStarted = Date.now()
          try {
            await hangUntilAbort(init?.signal ?? undefined)
          } catch (err) {
            stooqAborts += 1
            stooqDone = Date.now()
            throw err
          }
        }
        if (url.includes('finance.yahoo.com')) {
          if (failYahoo) return new Response('err', { status: 500 })
          return chartResponse(30)
        }
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      const started = Date.now()
      await assert.rejects(() => fetchSymbolSnapshot('DV', { preferYahoo: true }))
      const elapsed = Date.now() - started
      assert.equal(stooqAborts, 2)
      assert.ok(stooqDone > stooqStarted)
      assert.ok(stooqDone - stooqStarted < 1_000, `stooq phase ${stooqDone - stooqStarted}ms`)
      assert.ok(elapsed < 8_000, `elapsed ${elapsed}ms`)
      assert.equal(getNegativeCacheSize(), 0)
      assert.equal(isSnapshotServedLocally('DV'), false)

      failYahoo = false
      const before = calls.length
      await fetchSymbolSnapshot('DV', { preferYahoo: true })
      assert.ok(calls.length > before)
    })
  })

  test('a negative-cache entry expires and the next preferYahoo call fetches again', async () => {
    await withFetch(async ({ calls }) => {
      process.env.MARKET_NODATA_TTL_MS = '80'
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) return new Response('missing', { status: 404 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(() => fetchSymbolSnapshot('DV', { preferYahoo: true }))
      assert.equal(getNegativeCacheSize(), 1)
      const after = calls.length
      await assert.rejects(() => fetchSymbolSnapshot('DV', { preferYahoo: true }))
      assert.equal(calls.length, after)

      await new Promise((resolve) => setTimeout(resolve, 120))
      assert.equal(getNegativeCacheSize(), 0)
      assert.equal(isSnapshotServedLocally('DV'), false)
      await assert.rejects(() => fetchSymbolSnapshot('DV', { preferYahoo: true }))
      assert.ok(calls.length > after)
    })
  })

  test('Finnhub quote plus a Yahoo no-data answer skips Stooq and fills the negative cache', async () => {
    await withFetch(async ({ calls }) => {
      process.env.FINNHUB_API_KEY = 'test-token'
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('/quote?')) {
          return new Response(JSON.stringify({ c: 12, pc: 11 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('/stock/candle')) {
          return new Response(JSON.stringify({ s: 'no_data' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('finance.yahoo.com')) return new Response('missing', { status: 404 })
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      await assert.rejects(
        () => fetchSymbolSnapshot('ZZ', { preferYahoo: false }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /^No data for ZZ:/)
          assert.match(err.message, /HTTP 404/)
          return true
        },
      )
      assert.equal(calls.filter((url) => url.includes('/quote?')).length, 1)
      assert.equal(calls.filter((url) => url.includes('/stock/candle')).length, 1)
      assert.equal(calls.filter((url) => url.includes('query1.finance.yahoo.com')).length, 1)
      assert.equal(calls.some((url) => url.includes('query2.finance.yahoo.com')), false)
      assert.equal(calls.some((url) => url.includes('stooq')), false)
      assert.equal(getNegativeCacheSize(), 1)

      const after = calls.length
      await assert.rejects(
        () => fetchSymbolSnapshot('ZZ', { preferYahoo: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /^No data for ZZ \(cached /)
          return true
        },
      )
      assert.equal(calls.length, after)
    })
  })

  test('a full Yahoo chart is cached positively and is not a negative entry', async () => {
    await withFetch(async ({ calls }) => {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('finance.yahoo.com')) return chartResponse(30)
        throw new Error(`unexpected fetch ${url}`)
      }) as typeof fetch

      const snap = await fetchSymbolSnapshot('LIVE', { preferYahoo: true })
      assert.equal(snap.symbol, 'LIVE')
      assert.equal(snap.provider, 'yahoo')
      assert.ok(snap.bars.length >= 25)
      assert.equal(calls.length, 1)
      assert.equal(getNegativeCacheSize(), 0)
      assert.equal(isSnapshotServedLocally('live'), true)

      const after = calls.length
      const again = await fetchSymbolSnapshot('LIVE', { preferYahoo: true })
      assert.equal(calls.length, after)
      assert.equal(again.price, snap.price)

      resetSnapshotCaches()
      assert.equal(isSnapshotServedLocally('LIVE'), false)
      await fetchSymbolSnapshot('LIVE', { preferYahoo: true })
      assert.ok(calls.length > after)
    })
  })
})
