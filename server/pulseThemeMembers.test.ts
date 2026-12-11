import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resetBreadthMemory } from './breadthJob.ts'
import { createPulseMiddleware } from './marketPulse.ts'
import { loadThemeSnapshot } from './themeMembers.ts'

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function chartBody(symbol: string) {
  const timestamp: number[] = []
  const open: number[] = []
  const high: number[] = []
  const low: number[] = []
  const close: number[] = []
  const volume: number[] = []
  const start = 1_700_000_000
  for (let i = 0; i < 30; i++) {
    timestamp.push(start + i * 86400)
    const c = 100 + i
    open.push(c - 1)
    high.push(c + 1)
    low.push(c - 2)
    close.push(c)
    volume.push(1_000_000)
  }
  return {
    chart: {
      result: [
        {
          meta: {
            symbol,
            shortName: `${symbol} Co`,
            regularMarketPrice: 130,
            previousClose: close[close.length - 2],
          },
          timestamp,
          indicators: { quote: [{ open, high, low, close, volume }] },
        },
      ],
    },
  }
}

function capture() {
  return {
    statusCode: 0,
    body: '',
    setHeader() {},
    end(body?: string) {
      this.body = body ?? ''
    },
  }
}

test('ETF list validation names themeetfs', async () => {
  const mw = createPulseMiddleware()
  const res = capture()
  await mw({ url: '/api/pulse/etfs?list=nope', method: 'GET' }, res, () => {})
  assert.equal(res.statusCode, 400)
  const body = JSON.parse(res.body) as { error?: string }
  assert.match(body.error ?? '', /themeetfs/)
  assert.match(body.error ?? '', /group/)
  assert.match(body.error ?? '', /sectors/)
})

test('theme-members route: known slug, unknown 404, chart quote fallback', async () => {
  const loaded = loadThemeSnapshot()
  assert.equal(loaded.ok, true)
  if (!loaded.ok) return
  const quantum = loaded.snapshot.themes.quantumcomputing
  const education = loaded.snapshot.themes.educationtechnology
  assert.ok(quantum && quantum.tickers.includes('IONQ'))
  assert.ok(education && education.tickers.length > 0)

  const prevFetch = globalThis.fetch
  const prevSnap = process.env.BREADTH_SNAPSHOT_PATH
  const prevCache = process.env.BREADTH_CACHE_PATH
  const prevAuto = process.env.BREADTH_AUTO
  process.env.BREADTH_SNAPSHOT_PATH = '/tmp/qs-pulse-no-breadth-snapshot.json'
  process.env.BREADTH_CACHE_PATH = '/tmp/qs-pulse-no-breadth-cache.json'
  process.env.BREADTH_AUTO = '0'
  resetBreadthMemory()

  let mode: 'quotes' | 'charts' = 'quotes'
  let quoteHits = 0
  let chartHits = 0
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = requestUrl(input)
    if (url.includes('/v7/finance/quote')) {
      quoteHits += 1
      if (mode === 'charts') return new Response('no quotes', { status: 400 })
      const symbols = new URL(url).searchParams.get('symbols')?.split(',').filter(Boolean) ?? []
      return Response.json({
        quoteResponse: {
          result: symbols.map((symbol) => ({
            symbol,
            shortName: `${symbol} Co`,
            regularMarketPrice: 42,
            regularMarketChangePercent: 1.25,
            regularMarketVolume: 1000,
            averageDailyVolume3Month: 2_000_000,
            marketCap: 1_000_000_000,
          })),
        },
      })
    }
    if (url.includes('/v8/finance/chart/')) {
      chartHits += 1
      const symbol = decodeURIComponent(url.split('/chart/')[1]!.split('?')[0]!)
      return Response.json(chartBody(symbol))
    }
    if (url.includes('/v1/test/getcrumb')) return new Response('crumb-ok', { status: 200 })
    if (url.startsWith('https://finance.yahoo.com') || url.startsWith('https://fc.yahoo.com')) {
      return new Response('ok', { status: 200, headers: { 'set-cookie': 'A=1' } })
    }
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch

  const mw = createPulseMiddleware()
  const call = async (url: string) => {
    const res = capture()
    await mw({ url, method: 'GET' }, res, () => {
      throw new Error(`unexpected next() for ${url}`)
    })
    return { status: res.statusCode, json: JSON.parse(res.body) as Record<string, unknown> }
  }

  try {
    const missing = await call('/api/pulse/theme-members/notatheme')
    assert.equal(missing.status, 404)
    assert.equal((missing.json as { error?: string }).error, 'Unknown theme')
    assert.equal(quoteHits, 0)
    assert.equal(chartHits, 0)

    mode = 'quotes'
    const known = await call('/api/pulse/theme-members/QuantumComputing')
    assert.equal(known.status, 200)
    const body = known.json as {
      slug: string
      name: string
      members: { ticker: string; company?: string; price?: number; changePct?: number; themes?: string[] }[]
      totalMembers: number
      quotesSource?: string
    }
    assert.equal(body.slug, 'quantumcomputing')
    assert.equal(body.name, 'Quantum Computing')
    assert.equal(body.totalMembers, quantum!.tickers.length)
    assert.equal(body.members.length, quantum!.tickers.length)
    assert.equal(body.quotesSource, 'Yahoo quotes')
    const ionq = body.members.find((m) => m.ticker === 'IONQ')
    assert.ok(ionq)
    assert.equal(ionq!.price, 42)
    assert.equal(ionq!.changePct, 1.25)
    assert.equal(ionq!.company, 'IONQ Co')
    assert.ok(ionq!.themes?.includes('quantumcomputing'))
    assert.ok(quoteHits >= 1)
    assert.equal(chartHits, 0)

    mode = 'charts'
    const beforeCharts = chartHits
    const beforeQuotes = quoteHits
    const fallback = await call('/api/pulse/theme-members/educationtechnology')
    assert.equal(fallback.status, 200)
    const fb = fallback.json as {
      slug: string
      quotesSource?: string
      members: { ticker: string; company?: string; price?: number; changePct?: number }[]
      totalMembers: number
    }
    assert.equal(fb.slug, 'educationtechnology')
    assert.equal(fb.quotesSource, 'Yahoo chart data')
    assert.equal(fb.totalMembers, education!.tickers.length)
    assert.ok(quoteHits > beforeQuotes)
    assert.equal(chartHits - beforeCharts, education!.tickers.length)
    assert.ok(fb.members.every((m) => m.price === 130 && m.company === `${m.ticker} Co` && typeof m.changePct === 'number'))
  } finally {
    globalThis.fetch = prevFetch
    if (prevSnap == null) delete process.env.BREADTH_SNAPSHOT_PATH
    else process.env.BREADTH_SNAPSHOT_PATH = prevSnap
    if (prevCache == null) delete process.env.BREADTH_CACHE_PATH
    else process.env.BREADTH_CACHE_PATH = prevCache
    if (prevAuto == null) delete process.env.BREADTH_AUTO
    else process.env.BREADTH_AUTO = prevAuto
    resetBreadthMemory()
  }
})
