import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { TradingIdea } from '../src/types/index.ts'
import { etParts } from '../src/lib/rvolTod.ts'
import {
  PREMARKET_CONFIG,
  assemblePremarket,
  clockPmSessionDate,
  durationP50,
  emptyPremarketFields,
  emptyPremarketQuote,
  isPremarketWindow,
  latestPmPrint,
  nasdaqSymbolSupported,
  parseNasdaqExtended,
  parseShareVolume,
  parseYahooPremarketChart,
  priorRegularClose,
  regularOpenHasPassed,
  type DailyShareBar,
  type PremarketQuote,
  type YahooPmBar,
} from '../src/lib/premarket.ts'
import {
  PREMARKET_WARM,
  clearPremarketCache,
  enrichWithPremarket,
  flushPremarketWarm,
  mergePremarketIntoIdeas,
  notePremarketDailyBars,
  premarketScheduledSymbols,
  runPremarketWarmTick,
  schedulePremarketWarm,
  seedPremarketCache,
  setPremarketWarmControl,
} from './premarket.ts'
import { scoreTickers } from './scanEngine.ts'
import type { SymbolSnapshot } from './marketProxy.ts'

/** UTC millis for an America/New_York wall clock. Market hours are not ambiguous. */
function etMs(year: number, month: number, day: number, hour: number, minute: number): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0)
  const parts = etParts(guess)
  const asUtc = Date.UTC(
    Number(parts.date.slice(0, 4)),
    Number(parts.date.slice(5, 7)) - 1,
    Number(parts.date.slice(8, 10)),
    parts.hour,
    parts.minute,
  )
  const desired = Date.UTC(year, month - 1, day, hour, minute, 0)
  return guess + (desired - asUtc)
}

function sec(year: number, month: number, day: number, hour: number, minute: number): number {
  return Math.floor(etMs(year, month, day, hour, minute) / 1000)
}

function bar(year: number, month: number, day: number, hour: number, minute: number, close: number, open?: number): YahooPmBar {
  return { t: etMs(year, month, day, hour, minute), open: open ?? close, close }
}

function daily(year: number, month: number, day: number, close: number, volume: number): DailyShareBar {
  return { t: sec(year, month, day, 16, 0), c: close, v: volume }
}


function yahooChart(bars: readonly YahooPmBar[]) {
  return {
    chart: {
      result: [
        {
          timestamp: bars.map((row) => Math.floor(row.t / 1000)),
          indicators: {
            quote: [
              {
                open: bars.map((row) => row.open),
                close: bars.map((row) => row.close),
                volume: bars.map(() => 0),
              },
            ],
          },
        },
      ],
      error: null,
    },
  }
}

function nasdaqOk(volume: string) {
  return {
    status: { rCode: 200 },
    data: {
      infoTable: {
        headers: { volume: 'Pre-Market Share Volume' },
        rows: [
          {
            consolidated: 'YES',
            volume,
            highPrice: '$349.84 (09:29:20 AM)',
            lowPrice: '$344.61 (04:04:06 AM)',
            delta: '1.2',
          },
        ],
      },
    },
    asOf: null,
  }
}

function jsonResponse(body: unknown, status = 200, extra?: Record<string, string>): Response {
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  return new Response(payload, {
    status,
    headers: { 'Content-Type': 'application/json', ...extra },
  })
}

function snapshot(symbol: string, price: number, bars: number): SymbolSnapshot {
  const dailyBars: SymbolSnapshot['bars'] = []
  for (let i = 0; i < bars; i++) {
    dailyBars.push({
      t: 1_700_000_000 + i * 86_400,
      o: 100,
      h: 102,
      l: 98,
      c: 100,
      v: 2_000_000,
    })
  }
  return { symbol, name: symbol, price, prevClose: 100, bars: dailyBars, provider: 'yahoo' }
}

describe('pre-market maths and fetch phase', { concurrency: false }, () => {
  beforeEach(() => {
    clearPremarketCache()
  })

  test('gap percent uses the prior regular close, not a same-day or later bar', () => {
    const session = '2026-12-07'
    const bars = [
      daily(2026, 12, 3, 90, 1_000_000),
      daily(2026, 12, 4, 100, 1_000_000),
      daily(2026, 12, 4, 101, 1_000_000),
      daily(2026, 12, 7, 110, 1_000_000),
      daily(2026, 12, 8, 120, 1_000_000),
    ]
    // Later timestamp on the same prior date wins. The session date itself is excluded.
    bars[2] = { t: sec(2026, 12, 4, 16, 5), c: 100, v: 1_000_000 }
    bars[1] = { t: sec(2026, 12, 4, 15, 0), c: 80, v: 1_000_000 }
    assert.equal(priorRegularClose(bars, session), 100)
    assert.equal(priorRegularClose([{ t: etMs(2026, 12, 4, 16, 0), c: 100 }], session), 100)
    assert.equal(priorRegularClose([], session), null)

    const now = etMs(2026, 12, 7, 8, 15)
    const quote = assemblePremarket({
      nowMs: now,
      chartBars: [bar(2026, 12, 7, 4, 5, 105)],
      nasdaqVolume: 952_737,
      dailyBars: bars,
    })
    assert.equal(quote.pmPrice, 105)
    assert.equal(quote.pmGapPct, 5)
    assert.equal(quote.pmSessionDate, '2026-12-07')
    assert.equal(quote.pmLive, true)
    assert.equal(quote.volumeDateAssumed, false)
    assert.equal(quote.openGapPct, null)
  })

  test('a thin name uses its single pre-market bar and ignores bar volume', () => {
    const only = bar(2026, 12, 7, 7, 40, 52.5, 51)
    const print = latestPmPrint([
      { t: only.t, open: only.open, close: null },
      bar(2026, 12, 7, 9, 30, 60),
      bar(2026, 12, 7, 3, 59, 40),
      only,
      bar(2026, 12, 4, 9, 0, 10),
    ])
    assert.deepEqual(print, { date: '2026-12-07', price: 52.5, asOf: only.t })
    const quote = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [only],
      nasdaqVolume: null,
      dailyBars: [daily(2026, 12, 4, 50, 1_000_000), daily(2026, 12, 7, 52, 1_000_000)],
    })
    assert.equal(quote.pmPrice, 52.5)
    assert.equal(quote.pmGapPct, 5)
    assert.equal(quote.pmVolume, null)
    assert.equal(quote.pmAsOf, only.t)
  })

  test('no pre-market bars and no Nasdaq volume are all nulls', () => {
    const quote = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [bar(2026, 12, 7, 10, 0, 100, 99)],
      nasdaqVolume: null,
      dailyBars: [daily(2026, 12, 4, 100, 1_000_000), daily(2026, 12, 7, 100, 1_000_000)],
    })
    assert.deepEqual(quote, { ...emptyPremarketFields(), volumeDateAssumed: false })
  })

  test('session date and pmLive follow the ET clock, weekends, and a fixed holiday', () => {
    const mondayPremarket = etMs(2026, 12, 7, 5, 0)
    const mondayBefore = etMs(2026, 12, 7, 3, 59)
    const mondayOpen = etMs(2026, 12, 7, 9, 30)
    const mondayAfter = etMs(2026, 12, 7, 16, 5)
    const saturday = etMs(2026, 12, 5, 11, 0)
    const sunday = etMs(2026, 12, 6, 11, 0)
    const christmas = etMs(2026, 12, 25, 8, 0)
    const newYear = etMs(2026, 1, 1, 6, 0)

    assert.equal(etParts(mondayPremarket).date, '2026-12-07')
    assert.equal(isPremarketWindow(mondayPremarket), true)
    assert.equal(clockPmSessionDate(mondayPremarket), '2026-12-07')
    assert.equal(isPremarketWindow(mondayBefore), false)
    assert.equal(clockPmSessionDate(mondayBefore), '2026-12-04')
    assert.equal(isPremarketWindow(mondayOpen), false)
    assert.equal(clockPmSessionDate(mondayOpen), '2026-12-07')
    assert.equal(clockPmSessionDate(mondayAfter), '2026-12-07')
    assert.equal(isPremarketWindow(mondayAfter), false)
    assert.equal(clockPmSessionDate(saturday), '2026-12-04')
    assert.equal(clockPmSessionDate(sunday), '2026-12-04')
    assert.equal(isPremarketWindow(saturday), false)
    assert.equal(isPremarketWindow(christmas), false)
    assert.equal(clockPmSessionDate(christmas), '2026-12-24')
    assert.equal(clockPmSessionDate(newYear), '2025-12-31')

    const fridayBars = [bar(2026, 12, 4, 8, 0, 110)]
    const live = assemblePremarket({
      nowMs: mondayPremarket,
      chartBars: [bar(2026, 12, 7, 4, 10, 105)],
      nasdaqVolume: 10,
      dailyBars: [daily(2026, 12, 4, 100, 100), daily(2026, 12, 7, 100, 100)],
    })
    assert.equal(live.pmLive, true)
    assert.equal(live.pmVolume, 10)

    const afterOpen = assemblePremarket({
      nowMs: mondayOpen,
      chartBars: [bar(2026, 12, 7, 4, 10, 105)],
      nasdaqVolume: 10,
      dailyBars: [daily(2026, 12, 4, 100, 100), daily(2026, 12, 7, 100, 100)],
    })
    assert.equal(afterOpen.pmLive, false)
    assert.equal(afterOpen.pmSessionDate, '2026-12-07')

    const weekend = assemblePremarket({
      nowMs: saturday,
      chartBars: fridayBars,
      nasdaqVolume: 10,
      dailyBars: [daily(2026, 12, 3, 100, 100), daily(2026, 12, 4, 100, 100)],
    })
    assert.equal(weekend.pmLive, false)
    assert.equal(weekend.pmSessionDate, '2026-12-04')
    assert.equal(weekend.pmVolume, 10)
    assert.equal(weekend.volumeDateAssumed, false)
  })

  test('open gap is null before 09:30 and set from the first regular bar after the open', () => {
    const bars = [
      bar(2026, 12, 7, 8, 0, 104),
      bar(2026, 12, 7, 9, 35, 112, 108),
      bar(2026, 12, 7, 9, 30, 111, 110),
    ]
    const dailyBars = [daily(2026, 12, 4, 100, 1_000_000), daily(2026, 12, 7, 111, 1_000_000)]
    assert.equal(regularOpenHasPassed('2026-12-07', etMs(2026, 12, 7, 9, 29)), false)
    assert.equal(regularOpenHasPassed('2026-12-07', etMs(2026, 12, 7, 9, 30)), true)
    const before = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 9, 29),
      chartBars: bars,
      nasdaqVolume: null,
      dailyBars,
    })
    assert.equal(before.openGapPct, null)
    assert.equal(before.openGapDate, null)
    assert.equal(before.pmGapPct, 4)

    const after = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 10, 0),
      chartBars: bars,
      nasdaqVolume: null,
      dailyBars,
    })
    assert.equal(after.openGapPct, 10)
    assert.equal(after.openGapDate, '2026-12-07')
    assert.equal(after.pmLive, false)

    const saturday = assemblePremarket({
      nowMs: etMs(2026, 12, 5, 12, 0),
      chartBars: [bar(2026, 12, 4, 8, 0, 104), bar(2026, 12, 4, 9, 30, 111, 110)],
      nasdaqVolume: null,
      dailyBars: [daily(2026, 12, 3, 100, 1_000_000), daily(2026, 12, 4, 110, 1_000_000)],
    })
    assert.equal(saturday.openGapPct, 10)
    assert.equal(saturday.openGapDate, '2026-12-04')
  })

  test('Nasdaq volume parsing', () => {
    assert.equal(parseShareVolume('952,737'), 952737)
    assert.equal(parseShareVolume(' 952,737 '), 952737)
    assert.equal(parseShareVolume('N/A'), null)
    assert.equal(parseShareVolume('n/a'), null)
    assert.equal(parseShareVolume(''), null)
    assert.equal(parseShareVolume('   '), null)
    assert.equal(parseShareVolume(null), null)
    assert.equal(parseShareVolume('0'), 0)
    assert.equal(parseShareVolume(0), 0)
    assert.equal(parseShareVolume('1.5'), null)
    assert.equal(parseShareVolume(-1), null)

    const parsed = parseNasdaqExtended(nasdaqOk('952,737'))
    assert.equal(parsed.failed, false)
    assert.equal(parsed.volume, 952737)
    assert.equal(parsed.high, 349.84)
    assert.equal(parsed.low, 344.61)

    const empty = parseNasdaqExtended({
      status: { rCode: 200 },
      message: 'Currently there are no trades available in this session',
      data: { infoTable: { rows: [] } },
    })
    assert.equal(empty.failed, false)
    assert.equal(empty.volume, null)

    const badCode = parseNasdaqExtended({
      status: { rCode: 500 },
      data: { infoTable: { rows: [{ volume: '952,737' }] } },
    })
    assert.equal(badCode.failed, true)
    assert.equal(badCode.volume, null)
    assert.equal(parseNasdaqExtended(null).failed, true)
    assert.equal(parseNasdaqExtended('nope').failed, true)
    assert.equal(parseNasdaqExtended({ status: { rCode: '200' }, data: { infoTable: { rows: [{ volume: '1,000' }] } } }).volume, 1000)

    const quote = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [bar(2026, 12, 7, 8, 0, 105)],
      nasdaqVolume: 952_737,
      dailyBars: [daily(2026, 12, 4, 100, 2_000_000), daily(2026, 12, 7, 105, 9_000_000)],
    })
    assert.equal(quote.pmVolume, 952737)

    const zero = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [bar(2026, 12, 7, 8, 0, 105)],
      nasdaqVolume: 0,
      dailyBars: [daily(2026, 12, 4, 100, 2_000_000), daily(2026, 12, 7, 105, 9_000_000)],
    })
    assert.equal(zero.pmVolume, 0)

    const noAdv = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [bar(2026, 12, 7, 8, 0, 105)],
      nasdaqVolume: 100,
      dailyBars: [],
    })
    assert.equal(noAdv.pmGapPct, null)
    assert.equal(noAdv.pmVolume, 100)
    assert.equal(noAdv.pmPrice, 105)
  })

  test('Nasdaq volume stays off when the Yahoo session date is not the clock date', () => {
    const mismatched = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [bar(2026, 12, 4, 8, 0, 110)],
      nasdaqVolume: 5000,
      dailyBars: [daily(2026, 12, 3, 100, 1_000_000), daily(2026, 12, 4, 100, 1_000_000)],
    })
    assert.equal(mismatched.pmSessionDate, '2026-12-04')
    assert.equal(mismatched.pmVolume, null)
    assert.equal(mismatched.volumeDateAssumed, false)
    assert.equal(mismatched.pmLive, false)

    const assumed = assemblePremarket({
      nowMs: etMs(2026, 12, 7, 8, 0),
      chartBars: [],
      nasdaqVolume: 5000,
      dailyBars: [daily(2026, 12, 4, 100, 1_000_000), daily(2026, 12, 7, 100, 1_000_000)],
    })
    assert.deepEqual(assumed, emptyPremarketQuote())
    assert.equal(assumed.volumeDateAssumed, false)
    assert.equal(assumed.pmVolume, null)
    assert.equal(assumed.pmSessionDate, null)
  })

  test('04:00 ET is the pre-market boundary across the March and November DST changes', () => {
    const marchOpen = etMs(2026, 3, 9, 4, 0)
    const marchBefore = etMs(2026, 3, 9, 3, 59)
    const novemberOpen = etMs(2026, 11, 2, 4, 0)
    const novemberBefore = etMs(2026, 11, 2, 3, 59)

    assert.equal(new Date(marchOpen).getUTCHours(), 8)
    assert.equal(new Date(marchBefore).getUTCHours(), 7)
    assert.equal(new Date(novemberOpen).getUTCHours(), 9)
    assert.equal(new Date(novemberBefore).getUTCHours(), 8)

    assert.equal(isPremarketWindow(marchOpen), true)
    assert.equal(isPremarketWindow(marchBefore), false)
    assert.equal(clockPmSessionDate(marchOpen), '2026-03-09')
    assert.equal(clockPmSessionDate(marchBefore), '2026-03-06')
    assert.equal(isPremarketWindow(novemberOpen), true)
    assert.equal(isPremarketWindow(novemberBefore), false)
    assert.equal(clockPmSessionDate(novemberOpen), '2026-11-02')
    assert.equal(clockPmSessionDate(novemberBefore), '2026-10-30')

    const marchPrint = latestPmPrint([bar(2026, 3, 9, 4, 0, 11)])
    assert.equal(marchPrint?.date, '2026-03-09')
    assert.equal(latestPmPrint([bar(2026, 3, 9, 3, 59, 11)]), null)
    const novemberPrint = latestPmPrint([bar(2026, 11, 2, 4, 0, 12)])
    assert.equal(novemberPrint?.date, '2026-11-02')
    assert.equal(latestPmPrint([bar(2026, 11, 2, 3, 59, 12)]), null)
  })

  test('Yahoo chart parser reads price and timestamps and ignores the zero pre-market volume', () => {
    const stamp = sec(2026, 12, 7, 4, 5)
    const bars = parseYahooPremarketChart({
      chart: {
        result: [
          {
            timestamp: [stamp],
            indicators: { quote: [{ open: [101.5], close: [102.25], volume: [0] }] },
          },
        ],
        error: null,
      },
    })
    assert.equal(bars.length, 1)
    assert.equal(bars[0]!.close, 102.25)
    assert.equal(bars[0]!.t, stamp * 1000)
    assert.equal('v' in bars[0]!, false)
    assert.throws(() => parseYahooPremarketChart({ nope: true }), /Yahoo chart/)
    assert.equal(nasdaqSymbolSupported('NVDA'), true)
    assert.equal(nasdaqSymbolSupported('BRK.B'), false)
    assert.equal(nasdaqSymbolSupported('BF-B'), false)
    assert.equal(PREMARKET_CONFIG.concurrency, 5)
    assert.equal(PREMARKET_CONFIG.phaseTimeoutMs, 20_000)
    assert.equal(PREMARKET_CONFIG.liveTtlMs, 90_000)
    assert.equal(PREMARKET_CONFIG.finalTtlMs, 6 * 60 * 60 * 1000)
    assert.equal(PREMARKET_WARM.concurrency, 4)
    assert.equal(PREMARKET_WARM.nasdaqConcurrency, 2)
    assert.equal(PREMARKET_WARM.noPrintTtlMs, 180_000)
    assert.equal(PREMARKET_WARM.failureTtlMs, 60_000)
    assert.equal(PREMARKET_WARM.backoffCapMs, 60_000)
    assert.equal(durationP50([]), null)
    assert.equal(durationP50([91]), 91)
    assert.equal(durationP50([76, 166, 91]), 91)
    assert.equal(durationP50([10, 20]), 10)
  })

  test('live cache is 90s and a finished session caches for 6h once the open gap is known', async () => {
    const urls: string[] = []
    const headers: Array<Record<string, string>> = []
    const sleep = async () => {}
    const log = () => {}
    const dailyBars = [daily(2026, 12, 4, 100, 2_000_000), daily(2026, 12, 7, 110, 9_000_000)]
    const chartBars = [bar(2026, 12, 7, 8, 0, 105), bar(2026, 12, 7, 9, 30, 111, 110)]
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      urls.push(url)
      headers.push({ ...(init?.headers as Record<string, string>) })
      if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('952,737'))
      return jsonResponse(yahooChart(chartBars))
    }
    const input = [{ symbol: 'nvda', dailyBars }]
    // 07:00 plus 90s is still inside 04:00–09:30, so this checks the TTL and not the session change.
    const liveAt = new Date(etMs(2026, 12, 7, 7, 0))
    const first = await enrichWithPremarket(input, liveAt, { fetchImpl, sleep, log })
    assert.equal(first.meta.live, true)
    assert.equal(first.meta.sessionDate, '2026-12-07')
    assert.equal(first.meta.gapOk, 1)
    assert.equal(first.meta.volumeOk, 1)
    assert.equal(first.meta.failed, 0)
    assert.equal(first.meta.source, 'yahoo-chart+nasdaq')
    assert.equal(first.quotes.get('NVDA')?.pmGapPct, 5)
    assert.equal(first.quotes.get('NVDA')?.openGapPct, null)
    const liveCalls = urls.length
    assert.ok(urls.some((url) => url.includes('query1.finance.yahoo.com') && url.includes('includePrePost=true') && url.includes('interval=5m') && url.includes('range=2d')))
    assert.ok(urls.some((url) => url.includes('api.nasdaq.com') && url.includes('markettype=pre')))
    assert.equal(headers[0]!['Origin'], 'https://finance.yahoo.com')
    assert.equal(headers.find((row) => row.Origin === 'https://www.nasdaq.com')?.Accept, 'application/json')

    const cached = await enrichWithPremarket(input, new Date(liveAt.getTime() + 89_000), { fetchImpl, sleep, log })
    assert.equal(urls.length, liveCalls)
    assert.equal(cached.quotes.get('NVDA')?.pmPrice, 105)

    const refreshed = await enrichWithPremarket(input, new Date(liveAt.getTime() + 90_000), { fetchImpl, sleep, log })
    assert.ok(urls.length > liveCalls)
    assert.equal(refreshed.meta.gapOk, 1)

    clearPremarketCache()
    urls.length = 0
    const regularAt = new Date(etMs(2026, 12, 7, 10, 0))
    const opened = await enrichWithPremarket(input, regularAt, { fetchImpl, sleep, log })
    assert.equal(opened.meta.live, false)
    assert.equal(opened.quotes.get('NVDA')?.openGapPct, 10)
    const regularCalls = urls.length
    const stillCached = await enrichWithPremarket(input, new Date(regularAt.getTime() + 60 * 60 * 1000), {
      fetchImpl,
      sleep,
      log,
    })
    assert.equal(urls.length, regularCalls)
    assert.equal(stillCached.quotes.get('NVDA')?.openGapPct, 10)
    await enrichWithPremarket(input, new Date(regularAt.getTime() + PREMARKET_CONFIG.finalTtlMs), { fetchImpl, sleep, log })
    assert.ok(urls.length > regularCalls)
  })

  test('regular session refetches until the open gap is known; after hours keeps the final print', async () => {
    let includeOpen = false
    const urls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('1000'))
      const bars = [bar(2026, 12, 7, 8, 0, 105)]
      if (includeOpen) bars.push(bar(2026, 12, 7, 9, 30, 111, 110))
      return jsonResponse(yahooChart(bars))
    }
    const input = [{ symbol: 'AAPL', dailyBars: [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 110, 9_000)] }]
    const opts = { fetchImpl, sleep: async () => {}, log: () => {} }
    const regularAt = new Date(etMs(2026, 12, 7, 10, 0))
    const missing = await enrichWithPremarket(input, regularAt, opts)
    assert.equal(missing.quotes.get('AAPL')?.openGapPct, null)
    const calls = urls.length
    await enrichWithPremarket(input, new Date(regularAt.getTime() + 1_000), opts)
    assert.ok(urls.length > calls)

    includeOpen = true
    const filled = await enrichWithPremarket(input, new Date(regularAt.getTime() + 2_000), opts)
    assert.equal(filled.quotes.get('AAPL')?.openGapPct, 10)
    const afterFill = urls.length
    await enrichWithPremarket(input, new Date(regularAt.getTime() + 3_000), opts)
    assert.equal(urls.length, afterFill)

    clearPremarketCache()
    includeOpen = false
    urls.length = 0
    const afterHours = new Date(etMs(2026, 12, 7, 17, 0))
    await enrichWithPremarket(input, afterHours, opts)
    const afterCalls = urls.length
    await enrichWithPremarket(input, new Date(afterHours.getTime() + 60 * 60 * 1000), opts)
    assert.equal(urls.length, afterCalls)
  })

  test('429, HTTP 500, garbage JSON, and timeout are nulls and do not throw', async () => {
    const sleep = async () => {}
    const log = () => {}
    const input = [{ symbol: 'MGNI', dailyBars: [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 100, 1_000)] }]
    const now = new Date(etMs(2026, 12, 7, 8, 0))

    let mode: '429' | '500' | 'garbage' = '429'
    const fetchImpl: typeof fetch = async (inputUrl) => {
      const url = String(inputUrl)
      if (mode === 'garbage') return jsonResponse('not-json', 200)
      const status = mode === '429' ? 429 : 500
      if (url.includes('nasdaq.com') && mode === '429') return jsonResponse(nasdaqOk('1'))
      return jsonResponse({ status: { rCode: status } }, status)
    }

    const limited = await enrichWithPremarket(input, now, { fetchImpl, sleep, log })
    assert.equal(limited.meta.failed, 1)
    assert.ok(limited.meta.http429 > 0)
    assert.equal(limited.quotes.get('MGNI')?.pmPrice, null)
    assert.equal(limited.quotes.get('MGNI')?.pmVolume, null)
    assert.equal(limited.quotes.get('MGNI')?.volumeDateAssumed, false)
    assert.equal(limited.meta.volumeDateAssumed, 0)
    assert.equal(limited.meta.gapOk, 0)

    clearPremarketCache()
    mode = '500'
    const serverError = await enrichWithPremarket(input, now, { fetchImpl, sleep, log })
    assert.equal(serverError.meta.failed, 1)
    assert.equal(serverError.meta.http429, 0)
    assert.equal(serverError.quotes.get('MGNI')?.pmGapPct, null)
    assert.equal(serverError.quotes.get('MGNI')?.pmVolume, null)

    clearPremarketCache()
    mode = 'garbage'
    const garbage = await enrichWithPremarket(input, now, { fetchImpl, sleep, log })
    assert.equal(garbage.meta.failed, 1)
    assert.equal(garbage.quotes.get('MGNI')?.pmPrice, null)
    assert.equal(garbage.quotes.get('MGNI')?.pmVolume, null)

    clearPremarketCache()
    const hanging: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal
        const fail = () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }
        if (!signal) return
        if (signal.aborted) fail()
        else signal.addEventListener('abort', fail, { once: true })
      })
    const timed = await enrichWithPremarket([{ symbol: 'EWTX', dailyBars: [] }], now, {
      fetchImpl: hanging,
      sleep,
      log,
      phaseTimeoutMs: 30,
    })
    assert.equal(timed.meta.failed, 1)
    assert.equal(timed.quotes.get('EWTX')?.pmGapPct, null)
    assert.equal(timed.quotes.get('EWTX')?.pmVolume, null)
  })

  test('dotted tickers skip Nasdaq and a mixed batch counts failures', async () => {
    const urls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('100'))
      if (url.includes('BAD')) return jsonResponse({ chart: { error: { description: 'nope' } } }, 404)
      return jsonResponse(yahooChart([bar(2026, 12, 7, 8, 0, 210)]))
    }
    const dailyBars = [daily(2026, 12, 4, 200, 1_000), daily(2026, 12, 7, 210, 1_000)]
    const result = await enrichWithPremarket(
      [
        { symbol: 'BRK.B', dailyBars },
        { symbol: 'GOOD', dailyBars },
        { symbol: 'BAD', dailyBars },
      ],
      new Date(etMs(2026, 12, 7, 8, 0)),
      { fetchImpl, sleep: async () => {}, log: () => {} },
    )
    assert.equal(result.meta.attempted, 3)
    assert.equal(result.quotes.get('BRK.B')?.pmPrice, 210)
    assert.equal(result.quotes.get('BRK.B')?.pmVolume, null)
    assert.equal(result.quotes.get('GOOD')?.pmVolume, 100)
    assert.equal(result.quotes.get('BAD')?.pmPrice, null)
    assert.equal(result.meta.failed, 1)
    assert.equal(urls.some((url) => url.includes('BRK.B') && url.includes('nasdaq.com')), false)
    assert.equal(urls.some((url) => url.includes('GOOD') && url.includes('nasdaq.com')), true)
  })

  test('scoreTickers attaches cache hits and does not wait on a hanging pre-market fetch', async () => {
    const nowMs = etMs(2026, 12, 7, 8, 0)
    const urls: string[] = []
    let release = () => {}
    let released = false
    const gate = new Promise<void>((resolve) => {
      release = () => {
        released = true
        resolve()
      }
    })
    const fetchImpl: typeof fetch = (input, init) =>
      new Promise((resolve, reject) => {
        const url = String(input)
        urls.push(url)
        const finish = () => {
          if (url.includes('nasdaq.com')) resolve(jsonResponse(nasdaqOk('1000')))
          else resolve(jsonResponse(yahooChart([bar(2026, 12, 7, 8, 0, 105)])))
        }
        const fail = () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        }
        const signal = init?.signal
        if (signal?.aborted) {
          fail()
          return
        }
        signal?.addEventListener('abort', fail, { once: true })
        void gate.then(() => {
          signal?.removeEventListener('abort', fail)
          if (signal?.aborted) fail()
          else finish()
        })
      })
    setPremarketWarmControl({
      now: () => nowMs,
      fetchImpl,
      sleep: async () => {},
      log: () => {},
    })
    const cached: PremarketQuote = {
      pmGapPct: 4.5,
      pmPrice: 104.5,
      pmVolume: 1000,
      pmSessionDate: '2026-12-07',
      pmAsOf: nowMs,
      pmLive: true,
      openGapPct: null,
      openGapDate: null,
      volumeDateAssumed: false,
    }
    seedPremarketCache('CACHED', cached, nowMs)
    seedPremarketCache('BELOW', { ...cached, pmGapPct: 9 }, nowMs)

    try {
      const started = Date.now()
      const scored = await scoreTickers(['BELOW', 'CACHED', 'FRESH'], {
        now: new Date(nowMs),
        loadSnapshot: async (symbol) => snapshot(symbol, symbol === 'BELOW' ? 50 : 150, 220),
        loadEarnings: async (symbols) => symbols.map((symbol) => ({ symbol, earningsDate: '2099-06-15' })),
      })
      const elapsed = Date.now() - started
      assert.ok(elapsed < 2_000, `scoreTickers waited ${elapsed}ms`)
      assert.equal(released, false)
      const hit = scored.ideas.find((idea) => idea.ticker === 'CACHED')
      const fresh = scored.ideas.find((idea) => idea.ticker === 'FRESH')
      const below = scored.ideas.find((idea) => idea.ticker === 'BELOW')
      assert.ok(hit && fresh && below)
      assert.equal(hit.pmGapPct, 4.5)
      assert.equal(hit.pmVolume, 1000)
      assert.equal(hit.pmLive, true)
      assert.equal(hit.earningsDate, '2099-06-15')
      assert.equal(fresh.pmGapPct, null)
      assert.equal(fresh.pmVolume, null)
      assert.equal(fresh.pmLive, null)
      assert.equal(below.pmGapPct, null)
      assert.equal(below.pmVolume, null)
      assert.equal(below.pmLive, null)
      assert.equal('bars' in hit, false)
      assert.equal(scored.premarket?.attempted, 2)
      assert.equal(scored.premarket?.gapOk, 1)
      assert.equal(scored.premarket?.volumeOk, 1)
      assert.equal(scored.premarket?.pending, 1)
      assert.equal(scored.premarket?.failed, 0)
      assert.equal(scored.premarket?.http429, 0)
      assert.equal(scored.premarket?.live, true)
      assert.equal(scored.premarket?.sessionDate, '2026-12-07')
      assert.equal(scored.premarket?.warming, true)
      assert.ok((scored.premarket?.durationMs ?? 999) < 100)
      assert.deepEqual(premarketScheduledSymbols(), ['CACHED', 'FRESH'])

      release()
      await flushPremarketWarm()
      const merged = mergePremarketIntoIdeas(scored.ideas, nowMs)
      assert.equal(merged.ideas.find((idea) => idea.ticker === 'FRESH')?.pmGapPct, 5)
      assert.equal(merged.ideas.find((idea) => idea.ticker === 'FRESH')?.pmVolume, 1000)
      assert.equal(merged.ideas.find((idea) => idea.ticker === 'CACHED')?.pmGapPct, 4.5)
      assert.equal(merged.ideas.find((idea) => idea.ticker === 'BELOW')?.pmGapPct, null)
      assert.equal(merged.meta.attempted, 2)
      assert.equal(merged.meta.gapOk, 2)
      assert.equal(merged.meta.pending, 0)
      assert.equal(merged.meta.live, true)
      assert.equal(urls.some((url) => url.includes('FRESH')), true)
      assert.equal(urls.some((url) => url.includes('BELOW')), false)
      assert.equal(urls.some((url) => url.includes('CACHED')), false)
    } finally {
      release()
      await flushPremarketWarm()
    }
  })

  test('the warm waits out a scan and a breadth job before it fetches', async () => {
    const nowMs = etMs(2026, 12, 7, 8, 0)
    const events: string[] = []
    let fetches = 0
    let scanning = true
    setPremarketWarmControl({
      now: () => nowMs,
      isScanRunning: () => scanning,
      sleep: async (ms) => {
        events.push(`sleep:${ms}`)
        if (scanning) {
          assert.equal(fetches, 0)
          scanning = false
        }
      },
      fetchImpl: async (input) => {
        fetches += 1
        events.push('fetch')
        const url = String(input)
        if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('1000'))
        return jsonResponse(yahooChart([bar(2026, 12, 7, 8, 0, 105)]))
      },
      log: () => {},
    })
    notePremarketDailyBars('WAIT', [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 110, 1_000)])
    schedulePremarketWarm([{ ticker: 'WAIT', aboveSma200: true, aboveSma50: true }])
    assert.equal(fetches, 0)
    await flushPremarketWarm()
    assert.equal(events[0], 'sleep:200')
    assert.ok(events.indexOf('fetch') > 0)
    assert.ok(fetches >= 1)
    const filled = mergePremarketIntoIdeas(
      [{ ticker: 'WAIT', aboveSma200: true, aboveSma50: true } as TradingIdea],
      nowMs,
    )
    assert.equal(filled.ideas[0]?.pmGapPct, 5)
    assert.equal(filled.meta.pending, 0)

    clearPremarketCache()
    events.length = 0
    fetches = 0
    let breadth = true
    setPremarketWarmControl({
      now: () => nowMs,
      isBreadthRunning: () => breadth,
      sleep: async (ms) => {
        events.push(`sleep:${ms}`)
        if (breadth) {
          assert.equal(fetches, 0)
          breadth = false
        }
      },
      fetchImpl: async (input) => {
        fetches += 1
        events.push('fetch')
        const url = String(input)
        if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('1000'))
        return jsonResponse(yahooChart([bar(2026, 12, 7, 8, 0, 105)]))
      },
      log: () => {},
    })
    notePremarketDailyBars('WAIT', [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 110, 1_000)])
    schedulePremarketWarm([{ ticker: 'WAIT', aboveSma200: true, aboveSma50: true }])
    assert.equal(fetches, 0)
    await flushPremarketWarm()
    assert.equal(events[0], 'sleep:300')
    assert.ok(events.indexOf('fetch') > 0)
    assert.equal(mergePremarketIntoIdeas([{ ticker: 'WAIT', aboveSma200: true, aboveSma50: true } as TradingIdea], nowMs).meta.gapOk, 1)
  })

  test('a 429 backs off, honors Retry-After, and caps the wait', async () => {
    const nowMs = etMs(2026, 12, 7, 8, 0)
    const bars = [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 110, 1_000)]

    async function pass(retryAfter: string | null): Promise<{ sleeps: number[]; fetches: number; logs: string[] }> {
      clearPremarketCache()
      const sleeps: number[] = []
      const logs: string[] = []
      let fetches = 0
      setPremarketWarmControl({
        now: () => nowMs,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
        fetchImpl: async () => {
          fetches += 1
          const extra = retryAfter == null ? undefined : { 'Retry-After': retryAfter }
          return jsonResponse({ status: { rCode: 429 } }, 429, extra)
        },
        log: (line) => {
          logs.push(line)
        },
      })
      notePremarketDailyBars('ZZ', bars)
      schedulePremarketWarm([{ ticker: 'ZZ', aboveSma200: true, aboveSma50: true }])
      await flushPremarketWarm()
      return { sleeps, fetches, logs }
    }

    const honored = await pass('3')
    // Yahoo only: 2 hosts × 3 attempts. Nasdaq is not called when Yahoo has no clock-session print.
    assert.equal(honored.sleeps[0], 3_000)
    assert.equal(honored.fetches, 6)
    assert.ok(honored.sleeps.filter((ms) => ms !== 100).every((ms) => ms >= 3_000))
    assert.equal(honored.logs.length, 1)
    const logged = JSON.parse(honored.logs[0]!) as {
      premarket: string
      http429: number
      attempted: number
      nasdaqCalls: number
      skippedNasdaq: number
    }
    assert.equal(logged.premarket, 'warm')
    assert.equal(logged.http429, 6)
    assert.equal(logged.attempted, 1)
    assert.equal(logged.nasdaqCalls, 0)
    assert.equal(logged.skippedNasdaq, 1)
    const meta = mergePremarketIntoIdeas(
      [{ ticker: 'ZZ', aboveSma200: true, aboveSma50: true } as TradingIdea],
      nowMs,
    )
    assert.equal(meta.meta.http429, 6)
    assert.equal(meta.meta.failed, 1)
    assert.equal(meta.meta.pending, 0)
    assert.equal(meta.ideas[0]?.pmGapPct, null)

    const plain = await pass(null)
    assert.equal(plain.sleeps[0], 1_000)
    assert.equal(plain.sleeps[1], 2_000)
    assert.equal(plain.fetches, 6)

    const capped = await pass('100000')
    assert.equal(capped.sleeps[0], 60_000)
    assert.equal(capped.fetches, 6)
  })

  test('a prior-session print is not today: blank on the idea, pending in meta, and Nasdaq is not called', async () => {
    const monday = etMs(2026, 12, 7, 8, 0)
    const urls: string[] = []
    const logs: string[] = []
    setPremarketWarmControl({
      now: () => monday,
      sleep: async () => {},
      fetchImpl: async (input) => {
        const url = String(input)
        urls.push(url)
        if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('204'))
        if (url.includes('SWIM')) return jsonResponse(yahooChart([bar(2026, 12, 7, 10, 0, 12)]))
        if (url.includes('AMTM')) return jsonResponse(yahooChart([bar(2026, 12, 4, 8, 0, 110)]))
        return jsonResponse(yahooChart([bar(2026, 12, 7, 8, 0, 105)]))
      },
      log: (line) => {
        logs.push(line)
      },
    })
    const bars = [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 100, 1_000)]
    for (const symbol of ['SWIM', 'AMTM', 'TSLA']) notePremarketDailyBars(symbol, bars)
    const fresh: PremarketQuote = {
      pmGapPct: 4,
      pmPrice: 104,
      pmVolume: 50,
      pmSessionDate: '2026-12-07',
      pmAsOf: monday,
      pmLive: true,
      openGapPct: null,
      openGapDate: null,
      volumeDateAssumed: false,
    }
    seedPremarketCache('HMC', fresh, monday)
    schedulePremarketWarm(
      ['HMC', 'SWIM', 'AMTM', 'TSLA'].map((ticker) => ({ ticker, aboveSma200: true, aboveSma50: true })),
    )
    await flushPremarketWarm()

    assert.equal(urls.some((url) => url.includes('HMC')), false)
    assert.equal(urls.some((url) => url.includes('SWIM') && url.includes('yahoo')), true)
    assert.equal(urls.some((url) => url.includes('SWIM') && url.includes('nasdaq')), false)
    assert.equal(urls.some((url) => url.includes('AMTM') && url.includes('yahoo')), true)
    assert.equal(urls.some((url) => url.includes('AMTM') && url.includes('nasdaq')), false)
    assert.equal(urls.some((url) => url.includes('TSLA') && url.includes('yahoo')), true)
    assert.equal(urls.some((url) => url.includes('TSLA') && url.includes('nasdaq')), true)
    assert.equal(urls.filter((url) => url.includes('TSLA') && url.includes('yahoo')).length, 1)

    const ideas = ['HMC', 'SWIM', 'AMTM', 'TSLA', 'MISS'].map(
      (ticker) => ({ ticker, aboveSma200: true, aboveSma50: true }) as TradingIdea,
    )
    const merged = mergePremarketIntoIdeas(ideas, monday)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'HMC')?.pmGapPct, 4)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'TSLA')?.pmGapPct, 5)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'TSLA')?.pmVolume, 204)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'SWIM')?.pmGapPct, null)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'SWIM')?.pmPrice, null)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'SWIM')?.pmVolume, null)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'AMTM')?.pmGapPct, null)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'AMTM')?.pmVolume, null)
    assert.equal(merged.ideas.find((idea) => idea.ticker === 'AMTM')?.pmPrice, null)
    assert.equal(merged.meta.attempted, 5)
    assert.equal(merged.meta.gapOk, 2)
    assert.equal(merged.meta.volumeOk, 2)
    assert.equal(merged.meta.pending, 3)
    assert.equal(merged.meta.volumeDateAssumed, 0)
    assert.equal(logs.length, 1)
    const logged = JSON.parse(logs[0]!) as {
      todayGapOk: number
      todayVolumeOk: number
      pending: number
      nasdaqCalls: number
      skippedNasdaq: number
      gapOk: number
    }
    assert.equal(logged.todayGapOk, 1)
    assert.equal(logged.gapOk, 1)
    assert.equal(logged.todayVolumeOk, 1)
    assert.equal(logged.nasdaqCalls, 1)
    assert.equal(logged.skippedNasdaq, 2)
    assert.equal(logged.pending, 2)
  })

  test('no today print waits out noPrintTtlMs, a fresh today print is not re-fetched, and leftovers are first', async () => {
    let now = etMs(2026, 12, 7, 8, 0)
    const urls: string[] = []
    setPremarketWarmControl({
      now: () => now,
      sleep: async () => {},
      fetchImpl: async (input) => {
        const url = String(input)
        urls.push(url)
        if (url.includes('nasdaq.com')) return jsonResponse(nasdaqOk('10'))
        if (url.includes('AMTM')) return jsonResponse(yahooChart([bar(2026, 12, 4, 8, 0, 110)]))
        if (url.includes('FAIL')) return jsonResponse(yahooChart([]))
        return jsonResponse(yahooChart([bar(2026, 12, 7, 8, 0, 105)]))
      },
      log: () => {},
    })
    const bars = [daily(2026, 12, 4, 100, 1_000), daily(2026, 12, 7, 110, 1_000)]
    notePremarketDailyBars('AMTM', bars)
    notePremarketDailyBars('TSLA', bars)
    notePremarketDailyBars('FAIL', bars)

    const friday: PremarketQuote = {
      pmGapPct: 10,
      pmPrice: 110,
      pmVolume: null,
      pmSessionDate: '2026-12-04',
      pmAsOf: etMs(2026, 12, 4, 8, 0),
      pmLive: false,
      openGapPct: null,
      openGapDate: null,
      volumeDateAssumed: false,
    }
    const today: PremarketQuote = {
      ...friday,
      pmGapPct: 5,
      pmPrice: 105,
      pmVolume: 10,
      pmSessionDate: '2026-12-07',
      pmAsOf: now,
      pmLive: true,
    }
    seedPremarketCache('AMTM', friday, now - 60_000)
    seedPremarketCache('TSLA', today, now - 30_000)
    seedPremarketCache('FAIL', emptyPremarketQuote(), now - 30_000, true)

    schedulePremarketWarm(
      ['TSLA', 'AMTM', 'FAIL'].map((ticker) => ({ ticker, aboveSma200: true, aboveSma50: true })),
    )
    await flushPremarketWarm()
    assert.equal(urls.length, 0)

    now += 20_000
    runPremarketWarmTick()
    await flushPremarketWarm()
    assert.equal(urls.length, 0)

    now += 15_000
    runPremarketWarmTick()
    await flushPremarketWarm()
    assert.equal(urls.some((url) => url.includes('FAIL')), true)
    assert.equal(urls.some((url) => url.includes('nasdaq')), false)
    assert.equal(urls.some((url) => url.includes('AMTM')), false)
    assert.equal(urls.some((url) => url.includes('TSLA')), false)

    urls.length = 0
    now = etMs(2026, 12, 7, 8, 0)
    seedPremarketCache('AMTM', friday, now - PREMARKET_WARM.noPrintTtlMs)
    seedPremarketCache('TSLA', today, now - PREMARKET_CONFIG.liveTtlMs)
    schedulePremarketWarm(
      ['TSLA', 'AMTM'].map((ticker) => ({ ticker, aboveSma200: true, aboveSma50: true })),
    )
    await flushPremarketWarm()
    const firstYahoo = urls.find((url) => url.includes('yahoo'))
    assert.ok(firstYahoo?.includes('AMTM'))
    assert.equal(urls.some((url) => url.includes('AMTM') && url.includes('nasdaq')), false)
    assert.equal(urls.some((url) => url.includes('TSLA') && url.includes('nasdaq')), true)
    assert.equal(urls.filter((url) => url.includes('AMTM') && url.includes('yahoo')).length, 1)
    assert.equal(urls.filter((url) => url.includes('TSLA') && url.includes('yahoo')).length, 1)
  })
})
