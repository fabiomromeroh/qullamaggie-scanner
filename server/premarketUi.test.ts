import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEMO_IDEAS } from '../src/data/demoData.ts'
import {
  isMetricId,
  metricTooltipText,
} from '../src/lib/metricDefinitions.ts'
import {
  PREMARKET_POLL_MS,
  RVOL_DAILY_TOOLTIP,
  emptyPremarketFields,
  formatShareCount,
  gapCell,
  pmVolCell,
  visiblePremarket,
  premarketClockMs,
  premarketPollDelayMs,
  rvolDailyReason,
  rvolHeaderMode,
  sortByPremarket,
  type PremarketIdeaFields,
} from '../src/lib/premarket.ts'
import { etParts } from '../src/lib/rvolTod.ts'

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

function idea(partial: Partial<PremarketIdeaFields> & { ticker: string }): PremarketIdeaFields & { ticker: string } {
  return { ...emptyPremarketFields(), ...partial }
}

test('metric registry describes pre-market fields and the daily RVOL label', () => {
  const ids = [
    'pmGapPct',
    'pmPrice',
    'pmVolume',
    'openGapPct',
    'pmSessionDate',
    'pmAsOf',
    'pmLive',
    'gapColumn',
    'pmVolColumn',
  ] as const
  for (const id of ids) {
    assert.equal(isMetricId(id), true)
    const text = metricTooltipText(id)
    assert.ok(text.length > 40, id)
  }
  const gap = metricTooltipText('pmGapPct')
  assert.match(gap, /prior regular close/)
  assert.match(gap, /04:00/)
  assert.match(gap, /both the 200-day and 50-day SMAs/)
  assert.match(gap, /PM RVOL was not built/)
  assert.match(gap, /no volume/)
  const volume = metricTooltipText('pmVolume')
  assert.match(volume, /Nasdaq/)
  assert.match(volume, /PM RVOL/)
  assert.match(volume, /volume is 0/)
  const column = metricTooltipText('gapColumn')
  assert.match(column, /open/)
  assert.match(column, /PM Fri/)
  assert.match(column, /09:30/)
  assert.match(column, /sort last/)
  const rvol = metricTooltipText('rvol')
  assert.match(rvol, /prev/)
  assert.ok(rvol.includes(RVOL_DAILY_TOOLTIP))
  assert.match(rvol, /09:30/)
  assert.match(rvol, /16:00/)
})

test('Gap chip is PM while live, open during the cash session, and PM Fri only off today\'s session', () => {
  const liveNow = etMs(2026, 12, 7, 8, 0)
  const fridayDuringMonday = idea({
    ticker: 'NVDA',
    pmLive: false,
    pmGapPct: 4,
    pmPrice: 104,
    pmVolume: 1_400_000,
    pmSessionDate: '2026-12-04',
    pmAsOf: etMs(2026, 12, 4, 8, 0),
    openGapPct: 2,
    openGapDate: '2026-12-04',
  })
  const live = gapCell(
    idea({
      ticker: 'NVDA',
      pmLive: true,
      pmGapPct: 5,
      pmSessionDate: '2026-12-07',
      openGapPct: null,
    }),
    liveNow,
  )
  assert.deepEqual(live, { value: 5, chip: 'PM', muted: false })

  const regularNow = etMs(2026, 12, 7, 10, 15)
  const opened = gapCell(
    idea({
      ticker: 'NVDA',
      pmLive: false,
      pmGapPct: 5,
      pmSessionDate: '2026-12-07',
      openGapPct: 3.25,
      openGapDate: '2026-12-07',
    }),
    regularNow,
  )
  assert.deepEqual(opened, { value: 3.25, chip: 'open', muted: false })

  const staleLiveFlag = gapCell(fridayDuringMonday, regularNow)
  assert.deepEqual(staleLiveFlag, { value: null, chip: null, muted: false })
  assert.deepEqual(gapCell(fridayDuringMonday, liveNow), { value: null, chip: null, muted: false })
  assert.deepEqual(gapCell(fridayDuringMonday, etMs(2026, 12, 7, 4, 0)), { value: null, chip: null, muted: false })
  assert.deepEqual(pmVolCell(fridayDuringMonday, liveNow), { volume: null, weekday: null, muted: false })
  const hidden = visiblePremarket(fridayDuringMonday, liveNow)
  assert.equal(hidden.pmPrice, null)
  assert.equal(hidden.pmGapPct, null)
  assert.equal(hidden.pmVolume, null)
  assert.equal(hidden.pmSessionDate, null)
  assert.equal(hidden.pmAsOf, null)
  assert.equal(hidden.sessionLabel, null)
  assert.equal(hidden.openGapPct, null)
  const shownLive = visiblePremarket(
    idea({
      ticker: 'NVDA',
      pmLive: true,
      pmGapPct: 5,
      pmPrice: 105,
      pmVolume: 952_737,
      pmSessionDate: '2026-12-07',
      pmAsOf: liveNow,
    }),
    liveNow,
  )
  assert.equal(shownLive.pmGapPct, 5)
  assert.equal(shownLive.pmPrice, 105)
  assert.equal(shownLive.pmVolume, 952_737)
  assert.equal(shownLive.sessionLabel, 'Live')

  const fridayAfterClose = etMs(2026, 12, 4, 17, 0)
  const afterHours = gapCell(
    idea({
      ticker: 'NVDA',
      pmLive: false,
      pmGapPct: 4,
      pmSessionDate: '2026-12-04',
      openGapPct: 6,
      openGapDate: '2026-12-04',
    }),
    fridayAfterClose,
  )
  assert.deepEqual(afterHours, { value: 4, chip: 'PM Fri', muted: true })

  const weekend = gapCell(
    idea({
      ticker: 'NVDA',
      pmLive: false,
      pmGapPct: 4,
      pmSessionDate: '2026-12-04',
    }),
    etMs(2026, 12, 6, 12, 0),
  )
  assert.deepEqual(weekend, { value: 4, chip: 'PM Fri', muted: true })

  const beforeOpen = gapCell(
    idea({
      ticker: 'NVDA',
      pmLive: false,
      pmGapPct: 4,
      pmSessionDate: '2026-12-04',
    }),
    etMs(2026, 12, 7, 3, 0),
  )
  assert.equal(beforeOpen.chip, 'PM Fri')
  assert.equal(beforeOpen.muted, true)

  assert.deepEqual(gapCell(idea({ ticker: 'QUIET' }), liveNow), { value: null, chip: null, muted: false })

  const liveVol = pmVolCell(
    idea({ ticker: 'NVDA', pmLive: true, pmVolume: 952_737, pmSessionDate: '2026-12-07' }),
    liveNow,
  )
  assert.equal(liveVol.muted, false)
  assert.equal(liveVol.weekday, null)
  assert.equal(formatShareCount(952_737), '953K')
  assert.equal(formatShareCount(1_400_000), '1.4M')
  const staleVol = pmVolCell(
    idea({ ticker: 'NVDA', pmLive: false, pmVolume: 1_400_000, pmSessionDate: '2026-12-04' }),
    etMs(2026, 12, 6, 12, 0),
  )
  assert.equal(staleVol.muted, true)
  assert.equal(staleVol.weekday, 'Fri')
  assert.deepEqual(pmVolCell(idea({ ticker: 'QUIET' }), liveNow), {
    volume: null,
    weekday: null,
    muted: false,
  })
})

test('daily RVOL is labelled prev from the scan timestamp, and sorts keep nulls last', () => {
  const inside = new Date(etMs(2026, 12, 7, 11, 0)).toISOString()
  const outside = new Date(etMs(2026, 12, 7, 8, 0)).toISOString()
  assert.equal(rvolHeaderMode({ asOf: inside }), 'live')
  assert.equal(rvolHeaderMode({ asOf: outside }), 'prev')
  assert.equal(rvolHeaderMode(null), 'prev')
  assert.equal(rvolHeaderMode({ asOf: 'not-a-date' }), 'prev')

  assert.equal(rvolDailyReason({ rvolSource: 'tod', aboveSma200: true, aboveSma50: true }, { asOf: outside }), null)
  assert.equal(rvolDailyReason({ rvolSource: 'daily', aboveSma200: false, aboveSma50: true }, { asOf: inside }), 'below_sma')
  assert.equal(rvolDailyReason({ rvolSource: 'daily', aboveSma200: true, aboveSma50: false }, { asOf: inside }), 'below_sma')
  assert.equal(rvolDailyReason({ rvolSource: 'daily', aboveSma200: true, aboveSma50: true }, null), 'not_requested')
  assert.equal(
    rvolDailyReason({ rvolSource: 'daily', aboveSma200: true, aboveSma50: true }, { asOf: outside }),
    'outside_hours',
  )
  assert.equal(
    rvolDailyReason({ rvolSource: 'daily', aboveSma200: true, aboveSma50: true }, { asOf: inside }),
    'lookup_failed',
  )
  assert.match(RVOL_DAILY_TOOLTIP, /Last session's RVOL/)
  assert.match(RVOL_DAILY_TOOLTIP, /09:30-16:00 ET/)

  const weekendNow = etMs(2026, 12, 6, 12, 0)
  const rows = [
    idea({ ticker: 'NULL', pmGapPct: null, pmVolume: null }),
    idea({ ticker: 'LOW', pmGapPct: 1, pmVolume: 10, pmSessionDate: '2026-12-04', pmLive: false }),
    idea({ ticker: 'HIGH', pmGapPct: 5, pmVolume: 50, pmSessionDate: '2026-12-04', pmLive: false }),
    idea({ ticker: 'ALSO', pmGapPct: null, pmVolume: null }),
  ]
  assert.deepEqual(
    sortByPremarket(rows, 'gap', 'desc', weekendNow).map((row) => row.ticker),
    ['HIGH', 'LOW', 'NULL', 'ALSO'],
  )
  assert.deepEqual(
    sortByPremarket(rows, 'gap', 'asc', weekendNow).map((row) => row.ticker),
    ['LOW', 'HIGH', 'NULL', 'ALSO'],
  )
  assert.deepEqual(
    sortByPremarket(rows, 'pmVol', 'desc', weekendNow).map((row) => row.ticker),
    ['HIGH', 'LOW', 'NULL', 'ALSO'],
  )
  assert.deepEqual(
    sortByPremarket(rows, 'pmVol', 'asc', weekendNow).map((row) => row.ticker),
    ['LOW', 'HIGH', 'NULL', 'ALSO'],
  )
  const mondayRows = [
    idea({ ticker: 'FRI', pmGapPct: 9, pmVolume: 90, pmSessionDate: '2026-12-04', pmLive: false }),
    idea({ ticker: 'TODAY', pmGapPct: 2, pmVolume: 20, pmSessionDate: '2026-12-07', pmLive: true }),
  ]
  assert.deepEqual(
    sortByPremarket(mondayRows, 'gap', 'desc', etMs(2026, 12, 7, 8, 0)).map((row) => row.ticker),
    ['TODAY', 'FRI'],
  )
  assert.deepEqual(
    sortByPremarket(mondayRows, 'pmVol', 'desc', etMs(2026, 12, 7, 8, 0)).map((row) => row.ticker),
    ['TODAY', 'FRI'],
  )

  assert.equal(PREMARKET_POLL_MS.warming, 25_000)
  assert.equal(PREMARKET_POLL_MS.live, 45_000)
  assert.equal(premarketPollDelayMs(null), null)
  assert.equal(
    premarketPollDelayMs({ attempted: 10, pending: 3, gapOk: 1, volumeOk: 1, live: false }),
    25_000,
  )
  assert.equal(
    premarketPollDelayMs({ attempted: 10, warming: true, pending: 0, gapOk: 10, volumeOk: 10, live: false }),
    25_000,
  )
  assert.equal(
    premarketPollDelayMs({ attempted: 10, pending: 0, gapOk: 2, volumeOk: 2, failed: 8, warming: false, live: false }),
    null,
  )
  assert.equal(
    premarketPollDelayMs({ attempted: 10, pending: 0, gapOk: 10, volumeOk: 10, warming: false, live: true }),
    45_000,
  )
  assert.equal(premarketPollDelayMs({ attempted: 4, gapOk: 1, volumeOk: 0, live: false }), 25_000)

  const asOf = new Date(etMs(2026, 12, 7, 8, 0)).toISOString()
  assert.equal(premarketClockMs({ asOf }, '2020-01-01T00:00:00.000Z'), Date.parse(asOf))
  assert.equal(premarketClockMs(null, '2026-12-07T15:00:00.000Z'), Date.parse('2026-12-07T15:00:00.000Z'))
  assert.equal(premarketClockMs({ asOf: 'not-a-date' }, null), 0)
  assert.equal(premarketClockMs(null, null), 0)

  for (const demo of DEMO_IDEAS) {
    assert.equal(demo.pmGapPct, null)
    assert.equal(demo.pmPrice, null)
    assert.equal(demo.pmVolume, null)
    assert.equal(demo.pmSessionDate, null)
    assert.equal(demo.pmAsOf, null)
    assert.equal(demo.pmLive, null)
    assert.equal(demo.openGapPct, null)
    assert.equal(demo.openGapDate, null)
  }
})
