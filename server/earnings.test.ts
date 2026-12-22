import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  buildTickerEarnings,
  earningsCacheTtlMs,
  earningsTiming,
  EARNINGS_CACHE_TTL_MS,
  EARNINGS_RETRY_TTL_MS,
  isoDaysBetween,
  parseSecEarningsReleases,
  type EarningsSourceHealth,
} from '../src/lib/earningsEvents.ts'
import { createSymbolCache } from './ttlCache.ts'
import {
  barSessionDate,
  earningsStatusLabel,
  earningsTimingLabel,
  placeEarningsOnBars,
  resolveBadgeX,
  FUTURE_BADGE_PIN_PX,
} from '../src/lib/earningsChart.ts'

/** 09:30 America/New_York in December (EST, UTC−5). */
function decBar(iso: string): { t: number } {
  const [year, month, day] = iso.split('-').map(Number)
  return { t: Date.UTC(year!, month! - 1, day!, 14, 30, 0) / 1000 }
}

const submissions = {
  filings: {
    recent: {
      form: ['8-K', '8-K', '8-K/A', '10-Q', '8-K', '8-K', '4'],
      filingDate: ['2026-11-03', '2026-08-04', '2026-08-06', '2026-08-07', '2026-07-15', '2026-05-05', '2026-02-12'],
      acceptanceDateTime: [
        '2026-11-03T21:10:17.000Z',
        '2026-08-04T20:06:44.000Z',
        '2026-08-06T15:00:00.000Z',
        '2026-08-07T16:00:00.000Z',
        '2026-07-15T21:00:00.000Z',
        '2026-05-05T11:00:00.000Z',
        '2026-02-12T21:07:57.000Z',
      ],
      items: ['2.02,9.01', '2.02,9.01', '2.02', '2.02', '5.02,9.01', '2.02', ''],
    },
  },
}

const quarters = [
  { period: '2026-12-31', actual: 9, estimate: 9, year: 2026, quarter: 4 },
  { period: '2026-11-03', actual: 8, estimate: 8, year: 2026, quarter: 4 },
  { period: '2026-09-30', actual: 1.2, estimate: 1.0979, surprisePercent: 9.3, year: 2026, quarter: 3 },
  { period: '2026-06-30', actual: 0.5, estimate: 0.5, year: 2026, quarter: 2 },
  { period: '2026-03-31', actual: 0.4, estimate: 0.5, year: 2026, quarter: 1 },
  { period: '2025-12-31', actual: null, estimate: 0.3, year: 2025, quarter: 4 },
]

test('SEC item 2.02 dates match Finnhub quarters and ignore other filings', () => {
  assert.equal(isoDaysBetween('2026-07-26', '2026-11-03'), 100)
  assert.equal(isoDaysBetween('2026-07-25', '2026-11-03'), 101)
  const releases = parseSecEarningsReleases(submissions)
  assert.deepEqual(
    releases.map((row) => row.date),
    ['2026-05-05', '2026-08-04', '2026-11-03'],
  )
  assert.equal(releases[0]?.timing, 'bmo')
  assert.equal(releases[1]?.timing, 'amc')
  assert.equal(releases[2]?.timing, 'amc')

  const lone = parseSecEarningsReleases({
    filings: {
      recent: {
        form: ['8-K', '8-K/A', '8-K'],
        filingDate: ['2026-02-12', '2026-02-20', '2026-11-03'],
        acceptanceDateTime: ['2026-02-12T14:45:00.000Z', '2026-02-20T21:00:00.000Z', '2026-11-03T21:10:17.000Z'],
        items: ['2.02', '2.02,9.01', '2.02'],
      },
    },
  })
  assert.equal(lone[0]?.timing, null)
  assert.deepEqual(
    lone.map((row) => row.date),
    ['2026-02-12', '2026-11-03'],
  )

  const payload = buildTickerEarnings({
    symbol: 'anet',
    today: '2026-12-22',
    releases: lone.concat(releases.filter((row) => row.date !== '2026-11-03')),
    quarters,
    calendar: [
      { date: '2026-11-03', hour: 'amc', epsEstimate: 1.1, symbol: 'ANET' },
      { date: '2027-02-10', hour: 'amc', epsEstimate: 1.3137, revenueEstimate: 4_035_575_807, symbol: 'ANET' },
      { date: '2027-05-03', hour: '', epsEstimate: 1.36, symbol: 'ANET' },
      { date: '2027-02-01', hour: 'bmo', epsEstimate: 9, symbol: 'IBM' },
    ],
  })
  assert.equal(payload.symbol, 'ANET')
  assert.deepEqual(
    payload.past.map((row) => row.date),
    ['2026-02-12', '2026-05-05', '2026-08-04', '2026-11-03'],
  )
  const feb = payload.past[0]!
  assert.equal(feb.period, '2025-12-31')
  assert.equal(feb.fiscalLabel, 'Q4 2025')
  assert.equal(feb.beat, 'unknown')
  assert.equal(feb.epsActual, null)
  assert.equal(feb.epsEstimate, 0.3)
  assert.equal(feb.surprisePct, null)
  assert.equal(feb.timing, null)

  const may = payload.past[1]!
  assert.equal(may.period, '2026-03-31')
  assert.equal(may.fiscalLabel, 'Q1 2026')
  assert.equal(may.beat, 'miss')
  assert.equal(may.timing, 'bmo')
  assert.equal(may.surprisePct, ((0.4 - 0.5) / 0.5) * 100)

  const aug = payload.past[2]!
  assert.equal(aug.period, '2026-06-30')
  assert.equal(aug.fiscalLabel, 'Q2 2026')
  assert.equal(aug.beat, 'meet')
  assert.equal(aug.surprisePct, 0)
  assert.equal(aug.revenueActual, null)

  const nov = payload.past[3]!
  assert.equal(nov.period, '2026-09-30')
  assert.equal(nov.fiscalLabel, 'Q3 2026')
  assert.equal(nov.beat, 'beat')
  assert.equal(nov.epsActual, 1.2)
  assert.equal(nov.epsEstimate, 1.0979)
  assert.equal(nov.surprisePct, 9.3)
  assert.equal(nov.timing, 'amc')

  assert.equal(payload.upcoming?.date, '2027-02-10')
  assert.equal(payload.upcoming?.timing, 'amc')
  assert.equal(payload.upcoming?.epsEstimate, 1.3137)
  assert.equal(payload.upcoming?.revenueEstimate, 4_035_575_807)
  assert.equal(payload.upcoming?.beat, 'upcoming')
  assert.equal(payload.sources.dates, 'sec')
  assert.equal(payload.sources.eps, 'finnhub')
  assert.equal(payload.sources.upcoming, 'finnhub')
})

test('beat, miss, meet, unknown, and a zero estimate do not invent a surprise', () => {
  assert.equal(earningsTiming('2026-11-03T14:29:00.000Z'), 'bmo')
  assert.equal(earningsTiming('2026-11-03T14:30:00.000Z'), null)
  assert.equal(earningsTiming('2026-11-03T21:00:00.000Z'), 'amc')
  assert.equal(earningsTiming('2026-11-03T21:10:17.000Z'), 'amc')
  assert.equal(earningsTiming(null), null)
  assert.equal(earningsTiming('not-a-time'), null)

  const payload = buildTickerEarnings({
    symbol: 'ANET',
    today: '2026-12-22',
    releases: [
      { date: '2026-05-01', timing: 'amc' },
      { date: '2026-08-01', timing: 'bmo' },
      { date: '2026-11-01', timing: null },
    ],
    quarters: [
      { period: '2026-04-01', actual: 1, estimate: 0, year: 2026, quarter: 1 },
      { period: '2026-07-01', actual: 1, estimate: null, surprisePercent: 4, year: 2026, quarter: 2 },
      { period: '2026-10-01', estimate: 1.1, year: 2026, quarter: 3 },
    ],
    calendar: [],
  })
  assert.equal(payload.past[0]?.beat, 'beat')
  assert.equal(payload.past[0]?.surprisePct, null)
  assert.equal(payload.past[1]?.beat, 'unknown')
  assert.equal(payload.past[1]?.surprisePct, 4)
  assert.equal(payload.past[2]?.beat, 'unknown')
  assert.equal(payload.past[2]?.epsActual, null)
  assert.equal(payload.past[2]?.surprisePct, null)
})

test('reported today is not also upcoming, and the next calendar date still is', () => {
  const payload = buildTickerEarnings({
    symbol: 'ANET',
    today: '2026-12-22',
    releases: [{ date: '2026-12-22', timing: 'bmo' }],
    quarters: [],
    calendar: [
      { date: '2026-12-22', hour: 'bmo', epsEstimate: 1.3 },
      { date: '2027-05-05', hour: 'dmh', epsEstimate: 1.4 },
    ],
  })
  assert.equal(payload.past.length, 1)
  assert.equal(payload.upcoming?.date, '2027-05-05')
  assert.equal(payload.upcoming?.timing, 'dmh')
  assert.notEqual(payload.upcoming?.date, payload.past[0]?.date)
})

test('empty providers and an ETF return no markers and do not use quarter-end dates', () => {
  const empty = buildTickerEarnings({
    symbol: 'SPY',
    today: '2026-12-22',
    releases: null,
    quarters: null,
    calendar: null,
  })
  assert.deepEqual(empty.past, [])
  assert.equal(empty.upcoming, null)
  assert.deepEqual(empty.sources, { dates: 'none', eps: 'none', upcoming: 'none' })

  const etf = buildTickerEarnings({
    symbol: 'SPY',
    today: '2026-12-22',
    releases: [],
    quarters: [],
    calendar: [],
  })
  assert.deepEqual(etf.past, [])
  assert.equal(etf.upcoming, null)

  const quartersOnly = buildTickerEarnings({
    symbol: 'ANET',
    today: '2026-12-22',
    releases: [],
    quarters: [{ period: '2026-09-30', actual: 1.2, estimate: 1.1, year: 2026, quarter: 3 }],
    calendar: null,
    upcomingFallback: { date: '2027-02-10', source: 'nasdaq' },
  })
  assert.deepEqual(quartersOnly.past, [])
  assert.equal(quartersOnly.upcoming?.date, '2027-02-10')
  assert.equal(quartersOnly.upcoming?.beat, 'upcoming')
  assert.equal(quartersOnly.upcoming?.epsEstimate, null)
  assert.equal(quartersOnly.sources.upcoming, 'nasdaq')
  assert.equal(quartersOnly.sources.dates, 'sec')
  assert.equal(quartersOnly.sources.eps, 'finnhub')
})

test('window and same-day period ends do not match the wrong quarter', () => {
  const payload = buildTickerEarnings({
    symbol: 'ANET',
    today: '2026-12-22',
    releases: [{ date: '2026-11-03', timing: 'amc' }],
    quarters: [
      { period: '2026-12-31', actual: 1, estimate: 1, year: 2026, quarter: 4 },
      { period: '2026-11-03', actual: 1, estimate: 1, year: 2026, quarter: 4 },
      { period: '2026-09-30', actual: 1.2, estimate: 1.1, year: 2026, quarter: 3 },
      { period: '2026-07-26', actual: 0.2, estimate: 0.2, year: 2026, quarter: 2 },
      { period: '2026-07-25', actual: 0.1, estimate: 0.1, year: 2026, quarter: 2 },
    ],
    calendar: [],
  })
  assert.equal(payload.past.length, 1)
  assert.equal(payload.past[0]?.period, '2026-09-30')
  assert.equal(payload.past[0]?.beat, 'beat')
})

test('a delivery 8-K just after quarter end does not take the later earnings release', () => {
  const payload = buildTickerEarnings({
    symbol: 'TSLA',
    today: '2026-12-22',
    releases: [
      { date: '2026-01-02', timing: 'bmo' },
      { date: '2026-01-28', timing: 'amc' },
      { date: '2026-04-02', timing: 'bmo' },
      { date: '2026-04-22', timing: 'amc' },
      { date: '2026-07-02', timing: 'bmo' },
      { date: '2026-07-22', timing: 'amc' },
      { date: '2026-10-02', timing: 'bmo' },
      { date: '2026-10-21', timing: 'amc' },
    ],
    quarters: [
      { period: '2025-12-31', actual: 0.5, estimate: 0.4541, year: 2025, quarter: 4 },
      { period: '2026-03-31', actual: 0.41, estimate: 0.3773, year: 2026, quarter: 1 },
      { period: '2026-06-30', actual: 0.33, estimate: 0.5191, year: 2026, quarter: 2 },
      { period: '2026-09-30', actual: 0.48, estimate: 0.4358, year: 2026, quarter: 3 },
    ],
    calendar: [],
  })
  const byDate = new Map(payload.past.map((row) => [row.date, row]))
  assert.equal(payload.past.length, 8)
  for (const date of ['2026-01-02', '2026-04-02', '2026-07-02', '2026-10-02']) {
    assert.equal(byDate.get(date)?.period, null)
    assert.equal(byDate.get(date)?.beat, 'unknown')
    assert.equal(byDate.get(date)?.epsActual, null)
  }
  assert.equal(byDate.get('2026-01-28')?.period, '2025-12-31')
  assert.equal(byDate.get('2026-01-28')?.fiscalLabel, 'Q4 2025')
  assert.equal(byDate.get('2026-01-28')?.beat, 'beat')
  assert.equal(byDate.get('2026-04-22')?.period, '2026-03-31')
  assert.equal(byDate.get('2026-04-22')?.beat, 'beat')
  assert.equal(byDate.get('2026-07-22')?.period, '2026-06-30')
  assert.equal(byDate.get('2026-07-22')?.fiscalLabel, 'Q2 2026')
  assert.equal(byDate.get('2026-07-22')?.beat, 'miss')
  assert.equal(byDate.get('2026-07-22')?.epsActual, 0.33)
  assert.equal(byDate.get('2026-10-21')?.period, '2026-09-30')
  assert.equal(byDate.get('2026-10-21')?.beat, 'beat')
  assert.equal(byDate.get('2026-10-21')?.timing, 'amc')
})

test('an extra 8-K a few weeks after quarter end does not take the later earnings release', () => {
  const payload = buildTickerEarnings({
    symbol: 'SMCI',
    today: '2026-12-22',
    releases: [
      { date: '2026-02-03', timing: 'amc' },
      { date: '2026-05-05', timing: 'amc' },
      { date: '2026-07-21', timing: 'amc' },
      { date: '2026-08-11', timing: 'amc' },
      { date: '2026-10-20', timing: 'amc' },
      { date: '2026-11-03', timing: 'amc' },
    ],
    quarters: [
      { period: '2025-12-31', actual: 0.69, estimate: 0.4976, year: 2026, quarter: 2 },
      { period: '2026-03-31', actual: 0.84, estimate: 0.6349, year: 2026, quarter: 3 },
      { period: '2026-06-30', actual: 1.7, estimate: 0.9767, year: 2026, quarter: 4 },
      { period: '2026-09-30', actual: 1.81, estimate: 1.2587, year: 2027, quarter: 1 },
    ],
    calendar: [],
  })
  const byDate = new Map(payload.past.map((row) => [row.date, row]))
  assert.equal(byDate.get('2026-02-03')?.period, '2025-12-31')
  assert.equal(byDate.get('2026-02-03')?.beat, 'beat')
  assert.equal(byDate.get('2026-05-05')?.period, '2026-03-31')
  assert.equal(byDate.get('2026-05-05')?.beat, 'beat')
  assert.equal(byDate.get('2026-07-21')?.period, null)
  assert.equal(byDate.get('2026-07-21')?.beat, 'unknown')
  assert.equal(byDate.get('2026-08-11')?.period, '2026-06-30')
  assert.equal(byDate.get('2026-08-11')?.fiscalLabel, 'Q4 2026')
  assert.equal(byDate.get('2026-08-11')?.beat, 'beat')
  assert.equal(byDate.get('2026-10-20')?.period, null)
  assert.equal(byDate.get('2026-10-20')?.beat, 'unknown')
  assert.equal(byDate.get('2026-11-03')?.period, '2026-09-30')
  assert.equal(byDate.get('2026-11-03')?.beat, 'beat')
  assert.equal(byDate.get('2026-11-03')?.epsActual, 1.81)
})

test('Finnhub period on or after the 8-K still attaches EPS to that release', () => {
  const nvda = buildTickerEarnings({
    symbol: 'NVDA',
    today: '2026-12-22',
    releases: [
      { date: '2026-02-25', timing: 'amc' },
      { date: '2026-05-20', timing: 'amc' },
      { date: '2026-08-26', timing: 'amc' },
      { date: '2026-11-17', timing: 'amc' },
    ],
    quarters: [
      { period: '2026-03-31', actual: 1.62, estimate: 1.5634, year: 2026, quarter: 4 },
      { period: '2026-06-30', actual: 1.87, estimate: 1.7922, year: 2027, quarter: 1 },
      { period: '2026-09-30', actual: 2.22, estimate: 2.1384, year: 2027, quarter: 2 },
      { period: '2026-12-31', actual: 2.68, estimate: 2.5252, year: 2027, quarter: 3 },
    ],
    calendar: [],
  })
  assert.deepEqual(
    nvda.past.map((row) => [row.date, row.period, row.beat]),
    [
      ['2026-02-25', '2026-03-31', 'beat'],
      ['2026-05-20', '2026-06-30', 'beat'],
      ['2026-08-26', '2026-09-30', 'beat'],
      ['2026-11-17', '2026-12-31', 'beat'],
    ],
  )

  const mu = buildTickerEarnings({
    symbol: 'MU',
    today: '2026-12-22',
    releases: [
      { date: '2026-03-18', timing: 'amc' },
      { date: '2026-06-24', timing: 'amc' },
      { date: '2026-09-30', timing: 'amc' },
      { date: '2026-12-17', timing: 'amc' },
    ],
    quarters: [
      { period: '2026-03-31', actual: 12.2, estimate: 9.5849, year: 2026, quarter: 2 },
      { period: '2026-06-30', actual: 25.11, estimate: 21.4019, year: 2026, quarter: 3 },
      { period: '2026-09-30', actual: 33.42, estimate: 32.5625, year: 2026, quarter: 4 },
      { period: '2026-12-31', actual: 39.93, estimate: 39.4917, year: 2027, quarter: 1 },
    ],
    calendar: [],
  })
  assert.deepEqual(
    mu.past.map((row) => [row.date, row.period, row.beat]),
    [
      ['2026-03-18', '2026-03-31', 'beat'],
      ['2026-06-24', '2026-06-30', 'beat'],
      ['2026-09-30', '2026-09-30', 'beat'],
      ['2026-12-17', '2026-12-31', 'beat'],
    ],
  )
})

test('a lone early 8-K still matches, and day 100 matches while day 101 does not', () => {
  const early = buildTickerEarnings({
    symbol: 'TSLA',
    today: '2026-12-22',
    releases: [{ date: '2026-10-02', timing: 'bmo' }],
    quarters: [{ period: '2026-09-30', actual: 0.48, estimate: 0.44, year: 2026, quarter: 3 }],
    calendar: [],
  })
  assert.equal(early.past[0]?.period, '2026-09-30')
  assert.equal(early.past[0]?.beat, 'beat')

  const day100 = buildTickerEarnings({
    symbol: 'ANET',
    today: '2026-12-22',
    releases: [{ date: '2026-11-03', timing: 'amc' }],
    quarters: [{ period: '2026-07-26', actual: 1, estimate: 1, year: 2026, quarter: 3 }],
    calendar: [],
  })
  assert.equal(day100.past[0]?.period, '2026-07-26')
  assert.equal(day100.past[0]?.beat, 'meet')

  const day101 = buildTickerEarnings({
    symbol: 'ANET',
    today: '2026-12-22',
    releases: [{ date: '2026-11-03', timing: 'amc' }],
    quarters: [{ period: '2026-07-25', actual: 1, estimate: 1, year: 2026, quarter: 3 }],
    calendar: [],
  })
  assert.equal(day101.past[0]?.period, null)
  assert.equal(day101.past[0]?.beat, 'unknown')
  assert.equal(day101.past[0]?.epsActual, null)
})

test('transient source failures use a short earnings cache TTL', async () => {
  const ok: EarningsSourceHealth = { secFailed: false, epsFailed: false, calendarFailed: false }
  assert.equal(earningsCacheTtlMs(ok), EARNINGS_CACHE_TTL_MS)
  assert.equal(EARNINGS_CACHE_TTL_MS, 6 * 60 * 60 * 1000)
  assert.equal(earningsCacheTtlMs({ ...ok, secFailed: true }), EARNINGS_RETRY_TTL_MS)
  assert.equal(earningsCacheTtlMs({ ...ok, epsFailed: true }), EARNINGS_RETRY_TTL_MS)
  assert.equal(earningsCacheTtlMs({ ...ok, calendarFailed: true }), EARNINGS_RETRY_TTL_MS)
  assert.equal(EARNINGS_RETRY_TTL_MS, 3 * 60 * 1000)
  assert.ok(EARNINGS_RETRY_TTL_MS >= 2 * 60 * 1000)
  assert.ok(EARNINGS_RETRY_TTL_MS <= 5 * 60 * 1000)

  let now = 1_000
  let calls = 0
  const cache = createSymbolCache<{ health: EarningsSourceHealth; n: number }>({
    ttlMs: EARNINGS_CACHE_TTL_MS,
    negativeTtlMs: EARNINGS_RETRY_TTL_MS,
    isNegative: (row) => earningsCacheTtlMs(row.health) !== EARNINGS_CACHE_TTL_MS,
  })
  const clock = () => now
  await cache.get('MSFT', async () => {
    calls += 1
    return { health: { ...ok, epsFailed: true }, n: 1 }
  }, clock)
  now += 60_000
  await cache.get('MSFT', async () => {
    calls += 1
    return { health: ok, n: 2 }
  }, clock)
  assert.equal(calls, 1)
  now += EARNINGS_RETRY_TTL_MS
  const refreshed = await cache.get('MSFT', async () => {
    calls += 1
    return { health: ok, n: 2 }
  }, clock)
  assert.equal(calls, 2)
  assert.equal(refreshed.n, 2)
  now += 60_000
  await cache.get('MSFT', async () => {
    calls += 1
    return { health: ok, n: 3 }
  }, clock)
  assert.equal(calls, 2)
})

test('date-to-bar snapping: exact, weekend, before the first bar, and a future upcoming date', () => {
  const bars = ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22'].map(decBar)
  for (const [index, iso] of ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22'].entries()) {
    assert.equal(barSessionDate(bars[index]!.t), iso)
  }
  const placed = placeEarningsOnBars(
    [
      { date: '2026-12-18', role: 'past' as const },
      { date: '2026-12-19', role: 'past' as const },
      { date: '2026-12-01', role: 'past' as const },
      { date: '2026-12-24', role: 'past' as const },
      { date: '2026-12-22', role: 'upcoming' as const },
      { date: '2026-12-23', role: 'upcoming' as const },
      { date: '2026-12-26', role: 'upcoming' as const },
    ],
    bars,
  )
  const byDate = new Map(placed.map((row) => [row.event.date, row]))
  const exact = byDate.get('2026-12-18')
  assert.equal(exact?.mode, 'bar')
  if (exact?.mode === 'bar') {
    assert.equal(exact.barIndex, 1)
    assert.equal(exact.time, bars[1]!.t)
  }
  const saturday = byDate.get('2026-12-19')
  assert.equal(saturday?.mode, 'bar')
  if (saturday?.mode === 'bar') assert.equal(saturday.barIndex, 1)
  assert.equal(byDate.has('2026-12-01'), false)
  assert.equal(byDate.has('2026-12-24'), false)
  const upcomingOnBar = byDate.get('2026-12-22')
  assert.equal(upcomingOnBar?.mode, 'bar')
  if (upcomingOnBar?.mode === 'bar') assert.equal(upcomingOnBar.barIndex, 3)
  const nextSession = byDate.get('2026-12-23')
  assert.equal(nextSession?.mode, 'future')
  if (nextSession?.mode === 'future') assert.equal(nextSession.logicalIndex, 4)
  const weekendAhead = byDate.get('2026-12-26')
  assert.equal(weekendAhead?.mode, 'future')
  if (weekendAhead?.mode === 'future') assert.equal(weekendAhead.logicalIndex, 6)

  const tie = placeEarningsOnBars(
    [{ date: '2026-12-19', role: 'past' as const }],
    [decBar('2026-12-17'), decBar('2026-12-21')],
  )
  assert.equal(tie[0]?.mode, 'bar')
  if (tie[0]?.mode === 'bar') {
    assert.equal(tie[0].barIndex, 1)
    assert.equal(barSessionDate(tie[0].time), '2026-12-21')
  }
  assert.deepEqual(placeEarningsOnBars([{ date: '2026-12-22', role: 'upcoming' }], []), [])
})

test('future badge pins to the plot edge and a bar outside the plot hides', () => {
  assert.deepEqual(resolveBadgeX('bar', 120, 400), { x: 120, visible: true })
  assert.equal(resolveBadgeX('bar', -4, 400).visible, false)
  assert.equal(resolveBadgeX('bar', 401, 400).visible, false)
  assert.deepEqual(resolveBadgeX('future', 360, 400), { x: 360, visible: true })
  assert.deepEqual(resolveBadgeX('future', null, 400), { x: 400 - FUTURE_BADGE_PIN_PX, visible: true })
  assert.deepEqual(resolveBadgeX('future', 480, 400), { x: 400 - FUTURE_BADGE_PIN_PX, visible: true })
  assert.equal(resolveBadgeX('future', -8, 400).visible, false)
  assert.equal(resolveBadgeX('future', null, 0).visible, false)
})

test('popover copy names beat, miss, inline, an unestimated report, and upcoming timing', () => {
  assert.equal(earningsStatusLabel('beat'), 'Beat')
  assert.equal(earningsStatusLabel('miss'), 'Miss')
  assert.equal(earningsStatusLabel('meet'), 'Inline')
  assert.equal(earningsStatusLabel('unknown'), 'Reported (no estimate)')
  assert.equal(earningsStatusLabel('upcoming'), 'Upcoming')
  assert.equal(earningsTimingLabel('bmo'), 'Before open')
  assert.equal(earningsTimingLabel('amc'), 'After close')
  assert.equal(earningsTimingLabel('dmh'), 'During session')
  assert.equal(earningsTimingLabel(null), null)
})

test('ticker earnings route is registered on the daily chart', () => {
  const server = readFileSync(resolve(process.cwd(), 'server/tickerDetail.ts'), 'utf8')
  const chart = readFileSync(resolve(process.cwd(), 'src/components/DailyChartPanel.tsx'), 'utf8')
  assert.match(server, /summary\|intraday\|fundamentals\|filings\|earnings/)
  assert.match(server, /qullamaggie-scanner \(github\.com\/fabiomromeroh\/qullamaggie-scanner\)/)
  assert.match(server, /qullamaggie-scanner research@example\.com/)
  assert.match(chart, /\/api\/ticker\/\$\{encodeURIComponent\(symbol\)\}\/earnings/)
  assert.match(chart, /EarningsBadges/)
  assert.match(chart, /subscribeVisibleLogicalRangeChange/)
  assert.match(chart, /aria-label="Earnings"/)
  assert.doesNotMatch(chart, /rightOffsetPixels\s*:/)
})
