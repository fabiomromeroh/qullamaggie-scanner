import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import type { ChartQuote } from '../src/lib/breadth.ts'
import { chartQuote } from '../src/lib/breadth.ts'
import { countGroupLeaders, rankGroups } from '../src/lib/groupPeriod.ts'
import { memberPeriodReturnPct, rankLeaderPool } from '../src/lib/memberPerf.ts'
import {
  buildThemePerfRows,
  median,
  periodMedian,
  rankThemeRows,
  returnsFromBreadthQuote,
  returnsFromQuoteCloses,
  themeAsGroup,
  themeCoverageFloor,
  THEME_PERF_SOURCE,
  type ThemePerf,
} from '../src/lib/themePerformance.ts'
import type { GroupPeriod } from '../src/types/index.ts'
import { MEMBER_QUOTE_TTL_MS } from './groupPerformance.ts'
import {
  assembleThemes,
  clearThemePerformanceCache,
  flushThemeFetches,
  getThemeFillStats,
  MEMBER_NULL_RETRY_MS,
  orderPendingThemeTickers,
  seedThemeMember,
  setThemeMemberFetcher,
  themesAssembleCount,
} from './themePerformance.ts'
import type { ThemeSnapshot } from './themeMembers.ts'

const PERIODS: GroupPeriod[] = ['1d', '1w', '1m', '3m', '6m']

function emptyPerf(over: Partial<ThemePerf> = {}): ThemePerf {
  return { d1: null, w1: null, m1: null, m3: null, m6: null, ...over }
}

test('median is the middle value, and an even count averages the two middles', () => {
  assert.equal(median([]), null)
  assert.equal(median([10]), 10)
  assert.equal(median([1, 10, 4]), 4)
  assert.equal(median([1, 4, 10, 20]), 7)
  assert.equal(median([1.2, 1.4]), 1.3)
})

test('period median is withheld under the coverage floor and kept when the sample meets it', () => {
  assert.equal(themeCoverageFloor(10), 3)
  assert.equal(themeCoverageFloor(20), 6)
  assert.equal(themeCoverageFloor(16), 4.8)
  assert.equal(periodMedian([1, 2], 10), null)
  assert.equal(periodMedian([10, 20, 30], 10), 20)
  assert.equal(periodMedian([1, 2, 3, 4, 5], 20), null)
  assert.equal(periodMedian([1, 2, 3, 4, 5, 6], 20), 3.5)
  assert.equal(periodMedian([1, 2, 3, 4], 16), null)
  assert.equal(periodMedian([1, 2, 3, 4, 5], 16), 3)
})

test('quote closes reproduce memberPeriodReturnPct, including a chart quote', () => {
  const bars = Array.from({ length: 140 }, (_, i) => ({
    t: 1_700_000_000 + i * 86_400,
    o: 100 + i,
    h: 101 + i,
    l: 99 + i,
    c: 100 + i,
    v: 1_000,
  }))
  const price = 250
  const prevClose = 239
  const quote = chartQuote('AAA', { price, prevClose, bars })
  assert.ok(quote?.periodClose)
  const rebuilt = returnsFromQuoteCloses(price, prevClose, quote?.periodClose)
  for (const period of PERIODS) {
    assert.equal(
      rebuilt[period],
      memberPeriodReturnPct({ bars, price, prevClose }, period),
      period,
    )
  }
  assert.equal(returnsFromBreadthQuote({ price, prevClose }), null)
  const fromBreadth = returnsFromBreadthQuote({
    price,
    prevClose,
    periodClose: { '1w': quote!.periodClose!['1w'] },
  })
  assert.equal(fromBreadth?.['1w'], rebuilt['1w'])
  assert.equal(fromBreadth?.['6m'], null)
})

test('theme rows rank with rankGroups and put a missing median last', () => {
  const rows = [
    { slug: 'alpha', name: 'Alpha', perf: emptyPerf() },
    { slug: 'mid', name: 'Mid', perf: emptyPerf({ m1: 1, d1: 9 }) },
    { slug: 'hot', name: 'Hot', perf: emptyPerf({ m1: 5 }) },
  ]
  const ranked = rankThemeRows(rows, '1m')
  const groups = rankGroups(rows.map((row) => themeAsGroup(row)), '1m')
  assert.deepEqual(
    ranked.map((row) => row.slug),
    groups.map((group) => group.id),
  )
  assert.deepEqual(
    ranked.map((row) => row.rank),
    groups.map((group) => group.rsRank),
  )
  assert.deepEqual(
    ranked.map((row) => row.slug),
    ['hot', 'mid', 'alpha'],
  )
  assert.equal(ranked[2]?.rank, 3)
})

test('leaders match countGroupLeaders and stay blank while a member or the scan is missing', () => {
  const tickers = Array.from({ length: 10 }, (_, i) => `T${i}`)
  const returns = new Map<string, Partial<Record<GroupPeriod, number | null>>>()
  tickers.forEach((ticker, index) => {
    const m1 = index === 1 ? -2 : index === 0 ? 5 : 1
    returns.set(ticker, { '1d': 1, '1w': 1, '1m': m1, '3m': 1, '6m': 1 })
  })
  const scan = new Set(['T0', 'T1', 'NOPE'])
  const ready = buildThemePerfRows(
    [{ slug: 'ai', name: 'AI', tickers }],
    returns,
    { period: '1m', scanTickers: scan },
  )
  const pool = rankLeaderPool(tickers.map((ticker) => ({ ticker, perf: returns.get(ticker)?.['1m'] ?? null })))
  const counted = countGroupLeaders(
    pool.filter((row) => row.perf != null),
    scan,
  )
  assert.equal(ready[0]?.leaders, counted.inScanCount)
  assert.equal(ready[0]?.leadersParsed, counted.parsedCount)
  assert.equal(ready[0]?.leaders, 1)
  assert.equal(ready[0]?.settled, true)
  assert.equal(ready[0]?.covered, 10)
  assert.equal(ready[0]?.members, 10)

  const noScan = buildThemePerfRows(
    [{ slug: 'ai', name: 'AI', tickers }],
    returns,
    { period: '1m', scanTickers: null },
  )
  assert.equal(noScan[0]?.leaders, null)
  assert.equal(noScan[0]?.leadersParsed, 10)

  const waiting = buildThemePerfRows(
    [{ slug: 'ai', name: 'AI', tickers }],
    returns,
    { period: '1m', scanTickers: scan, pending: new Set(['T3']) },
  )
  assert.equal(waiting[0]?.leaders, null)
  assert.equal(waiting[0]?.leadersParsed, 0)
  assert.equal(waiting[0]?.settled, false)
})

function miniSnapshot(
  themes: Record<string, { name: string; tickers: string[] }>,
): ThemeSnapshot {
  const mapped: ThemeSnapshot['themes'] = {}
  for (const [slug, theme] of Object.entries(themes)) {
    mapped[slug] = { name: theme.name, tickers: theme.tickers, count: theme.tickers.length }
  }
  return {
    version: 1,
    source: 'finviz',
    sourceNote: 'test',
    generatedAt: '2026-12-01T00:00:00.000Z',
    filters: { minPrice: 1, minAvgVolume: 50_000 },
    themes: mapped,
    subthemes: {},
    tickers: {},
  }
}

function breadthQuote(
  ticker: string,
  price: number,
  prevClose: number,
  periodClose: ChartQuote['periodClose'],
): ChartQuote {
  return {
    ticker,
    price,
    prevClose,
    changePct: (price / prevClose - 1) * 100,
    dollarVolume20: 1_000_000,
    barDate: '2026-12-01',
    periodClose,
  }
}

test('assembleThemes prefers breadth closes, keeps the endpoint shape, and does not block', () => {
  const snapshot = miniSnapshot({
    solar: { name: 'Solar', tickers: ['AAA', 'BBB', 'CCC'] },
  })
  const quotes = new Map<string, ChartQuote>([
    ['AAA', breadthQuote('AAA', 110, 100, { '1w': 100 })],
    ['BBB', breadthQuote('BBB', 110, 100, { '1w': 100 })],
    ['CCC', breadthQuote('CCC', 110, 100, { '1w': 100 })],
  ])
  const yahoo = new Map<string, Record<GroupPeriod, number | null>>([
    ['AAA', { '1d': 1, '1w': 1, '1m': 1, '3m': 1, '6m': 50 }],
    ['BBB', { '1d': 1, '1w': 1, '1m': 1, '3m': 1, '6m': 50 }],
    ['CCC', { '1d': 1, '1w': 1, '1m': 1, '3m': 1, '6m': 50 }],
  ])
  const body = assembleThemes({
    period: '1m',
    snapshot,
    now: Date.parse('2026-06-01T12:00:00.000Z'),
    breadth: { generatedAt: '2026-12-01T00:00:00.000Z', quotes },
    yahoo,
    scanTickers: null,
    schedule: false,
  })
  assert.equal(body.source, THEME_PERF_SOURCE)
  assert.equal(body.source, 'yahoo-member-median')
  assert.equal(body.period, '1m')
  assert.equal(body.computing, false)
  assert.equal(body.asOf, '2026-12-01T00:00:00.000Z')
  assert.equal(body.themes.length, 1)
  const row = body.themes[0]!
  assert.equal(row.slug, 'solar')
  assert.equal(row.name, 'Solar')
  assert.equal(row.members, 3)
  assert.equal(row.covered, 3)
  assert.equal(row.perf.d1, 10)
  assert.equal(row.perf.w1, 10)
  assert.equal(row.perf.m1, null)
  assert.equal(row.perf.m6, null)
  assert.equal(row.leaders, null)
  assert.equal(row.rank, 1)

  const cold = assembleThemes({
    period: '1w',
    snapshot,
    breadth: null,
    yahoo: new Map(),
    scanTickers: new Set(['AAA']),
    schedule: false,
  })
  assert.equal(cold.computing, true)
  assert.equal(cold.asOf, null)
  assert.equal(cold.themes[0]?.settled, false)
  assert.equal(cold.themes[0]?.covered, 0)
  assert.equal(cold.themes[0]?.perf.w1, null)
  assert.equal(cold.themes[0]?.leaders, null)
})

const NOW = 1_700_000_000_000
const MEMBER_PERF = { '1d': 1, '1w': 2, '1m': 4, '3m': 5, '6m': 6 }

describe('theme member stale-while-revalidate', { concurrency: false }, () => {
  afterEach(async () => {
    await flushThemeFetches()
    setThemeMemberFetcher(null)
    clearThemePerformanceCache()
  })

  test('a settled theme stays settled after the member TTL passes', () => {
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers: ['AAA', 'BBB', 'CCC'] } })
    for (const ticker of ['AAA', 'BBB', 'CCC']) {
      seedThemeMember(ticker, MEMBER_PERF, NOW - MEMBER_QUOTE_TTL_MS - 5_000)
    }
    const body = assembleThemes({
      period: '1m',
      snapshot,
      now: NOW,
      breadth: null,
      schedule: false,
    })
    assert.equal(body.computing, false)
    assert.equal(body.themes[0]?.settled, true)
    assert.equal(body.themes[0]?.perf.m1, 4)
    assert.equal(getThemeFillStats().membersLoaded, 3)
    assert.equal(getThemeFillStats().membersTotal, 3)
    assert.equal(getThemeFillStats().themesReady, 1)
    const again = assembleThemes({
      period: '1m',
      snapshot,
      now: NOW + 1,
      breadth: null,
      schedule: false,
    })
    assert.equal(again, body)
  })

  test('a null ticker stays resolved past the short failure TTL', async () => {
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers: ['AAA', 'BBB', 'CCC'] } })
    let calls = 0
    setThemeMemberFetcher(async () => {
      calls += 1
      return null
    })
    for (const ticker of ['AAA', 'BBB', 'CCC']) {
      seedThemeMember(ticker, null, NOW - 90_000)
    }
    const body = assembleThemes({
      period: '1m',
      snapshot,
      now: NOW,
      breadth: null,
      schedule: true,
    })
    await flushThemeFetches()
    assert.equal(calls, 0)
    assert.equal(body.themes[0]?.settled, true)
    assert.equal(body.computing, false)
  })

  test('a null ticker is retried in the background without flipping the theme pending', async () => {
    // Not real symbols. A breadth quote for CCC is reused and never fetched.
    const tickers = ['ZZQA', 'ZZQB', 'ZZQC']
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers } })
    let calls = 0
    setThemeMemberFetcher(async () => {
      calls += 1
      return MEMBER_PERF
    })
    for (const ticker of tickers) {
      seedThemeMember(ticker, null, NOW - MEMBER_NULL_RETRY_MS - 1_000)
    }
    const body = assembleThemes({
      period: '1m',
      snapshot,
      now: NOW,
      breadth: null,
      schedule: true,
    })
    assert.equal(body.themes[0]?.settled, true)
    assert.equal(body.computing, false)
    await flushThemeFetches()
    assert.equal(calls, 3)
    const after = assembleThemes({
      period: '1m',
      snapshot,
      now: NOW + 10,
      breadth: null,
      schedule: false,
    })
    assert.equal(after.themes[0]?.settled, true)
    assert.equal(after.computing, false)
  })

  test('a ticker that has never resolved is pending', () => {
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers: ['AAA', 'BBB', 'CCC'] } })
    const body = assembleThemes({
      period: '1m',
      snapshot,
      now: NOW,
      breadth: null,
      schedule: false,
    })
    assert.equal(body.computing, true)
    assert.equal(body.themes[0]?.settled, false)
    assert.equal(getThemeFillStats().membersLoaded, 0)
    assert.equal(getThemeFillStats().membersTotal, 3)
    assert.equal(getThemeFillStats().themesReady, 0)
  })

  test('assembleThemes reuses the cached response until period or an epoch changes', () => {
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers: ['AAA', 'BBB', 'CCC'] } })
    for (const ticker of ['AAA', 'BBB', 'CCC']) seedThemeMember(ticker, MEMBER_PERF, NOW)
    const scanTickers = new Set(['AAA'])
    const input = {
      period: '1m' as const,
      snapshot,
      now: NOW,
      breadth: null,
      breadthEpoch: 1,
      scanTickers,
      scanEpoch: 1,
      snapshotMtime: 1_000,
      schedule: false as const,
    }
    const before = themesAssembleCount()
    const first = assembleThemes(input)
    assert.equal(first.computing, false)
    const second = assembleThemes({ ...input, now: NOW + 5 })
    assert.equal(second, first)
    assert.equal(themesAssembleCount(), before + 1)

    const periodChanged = assembleThemes({ ...input, period: '6m' })
    assert.notEqual(periodChanged, first)
    const breadthChanged = assembleThemes({ ...input, breadthEpoch: 2 })
    assert.notEqual(breadthChanged, first)
    const scanChanged = assembleThemes({ ...input, scanEpoch: 2 })
    assert.notEqual(scanChanged, first)
    const mtimeChanged = assembleThemes({ ...input, snapshotMtime: 2_000 })
    assert.notEqual(mtimeChanged, first)
    assert.equal(themesAssembleCount(), before + 5)
  })

  test('a partial theme fill stays cached until fill stats change', () => {
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers: ['AAA', 'BBB', 'CCC'] } })
    seedThemeMember('AAA', MEMBER_PERF, NOW)
    const input = {
      period: '1m' as const,
      snapshot,
      now: NOW,
      breadth: null,
      schedule: false as const,
      breadthEpoch: 4,
      scanEpoch: 4,
      snapshotMtime: 4,
    }
    const before = themesAssembleCount()
    const first = assembleThemes(input)
    assert.equal(first.computing, true)
    assert.equal(getThemeFillStats().membersLoaded, 1)
    assert.equal(getThemeFillStats().membersTotal, 3)
    assert.equal(assembleThemes(input), first)
    assert.equal(themesAssembleCount(), before + 1)

    seedThemeMember('BBB', MEMBER_PERF, NOW)
    seedThemeMember('CCC', MEMBER_PERF, NOW)
    const filled = assembleThemes(input)
    assert.notEqual(filled, first)
    assert.equal(filled.computing, false)
    assert.equal(getThemeFillStats().membersLoaded, 3)
    assert.equal(getThemeFillStats().themesReady, 1)
    assert.equal(themesAssembleCount(), before + 2)
  })

  test('a cache hit still schedules stale member refreshes', async () => {
    const tickers = ['ZZQA', 'ZZQB', 'ZZQC']
    const snapshot = miniSnapshot({ solar: { name: 'Solar', tickers } })
    let calls = 0
    setThemeMemberFetcher(async () => {
      calls += 1
      return MEMBER_PERF
    })
    for (const ticker of tickers) seedThemeMember(ticker, MEMBER_PERF, NOW - MEMBER_QUOTE_TTL_MS - 1)
    const base = {
      period: '1m' as const,
      snapshot,
      now: NOW,
      breadth: null,
      breadthEpoch: 7,
      scanEpoch: 7,
      snapshotMtime: 7,
    }
    const first = assembleThemes({ ...base, schedule: false })
    assert.equal(first.computing, false)
    const seen = themesAssembleCount()
    const second = assembleThemes({ ...base, schedule: true })
    assert.equal(second, first)
    assert.equal(themesAssembleCount(), seen)
    await flushThemeFetches()
    assert.equal(calls, 3)
  })

  test('pending tickers of the best-ranked partial theme are fetched first', () => {
    const snapshot = miniSnapshot({
      hot: { name: 'Hot', tickers: ['BBB', 'AAA'] },
      cold: { name: 'Cold', tickers: ['CCC', 'AAA'] },
    })
    const ordered = orderPendingThemeTickers(
      [
        { slug: 'hot', rank: 1, settled: false },
        { slug: 'cold', rank: 2, settled: false },
      ],
      snapshot,
      new Set(['CCC', 'BBB', 'AAA']),
    )
    assert.deepEqual(ordered, ['AAA', 'BBB', 'CCC'])
  })
})
