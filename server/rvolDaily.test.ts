import assert from 'node:assert/strict'
import { test } from 'node:test'
import { etParts } from '../src/lib/etTime.ts'
import {
  cashSessionStillForming,
  computeIdeaMetrics,
  dailyRvolFromVolumes,
  volumesForDailyRvol,
  type DailyBar,
  type SymbolBars,
} from '../src/lib/metrics.ts'
import { isTradingDay } from '../src/lib/etTime.ts'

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

function session(year: number, month: number, day: number, volume: number): { t: number; v: number } {
  return { t: Math.floor(etMs(year, month, day, 16, 0) / 1000), v: volume }
}

/**
 * Ten quiet sessions, Thursday 2026-12-03 at 50, Friday 2026-12-04 at 250.
 * Friday vs the prior 10 is 250 / 95 = 2.63.
 */
function throughFriday(): { t: number; v: number }[] {
  const head = Array.from({ length: 10 }, (_, i) => session(2026, 11, 16 + i, 100))
  return [...head, session(2026, 12, 3, 50), session(2026, 12, 4, 250)]
}

function ratios(bars: readonly { t: number; v: number }[], nowMs: number) {
  return dailyRvolFromVolumes(volumesForDailyRvol(bars, nowMs))
}

test('dailyRvolFromVolumes is last over the prior 10 and prior 20', () => {
  const volumes = [...Array(10).fill(50), ...Array(10).fill(100), 250]
  const got = dailyRvolFromVolumes(volumes)
  assert.equal(got.rvolDaily10, 2.5)
  assert.equal(got.rvol20, 3.33)
  assert.equal(dailyRvolFromVolumes([250]).rvolDaily10, 0)
  assert.equal(dailyRvolFromVolumes([250]).rvol20, 0)
})

test('completed-session RVOL drops a partial today bar and keeps Friday on the weekend', () => {
  const friday = throughFriday()
  const during = etMs(2026, 12, 7, 11, 0)
  const beforeOpen = etMs(2026, 12, 7, 8, 0)
  const atClose = etMs(2026, 12, 7, 16, 0)
  const afterClose = etMs(2026, 12, 7, 16, 5)
  const weekend = etMs(2026, 12, 5, 12, 0)
  const partialToday = [...friday, session(2026, 12, 7, 9_000)]
  const closedToday = [...friday, session(2026, 12, 7, 400)]

  assert.equal(cashSessionStillForming(during), true)
  assert.equal(cashSessionStillForming(beforeOpen), true)
  assert.equal(cashSessionStillForming(atClose), false)
  assert.equal(cashSessionStillForming(weekend), false)

  // (a) regular session and before the open: yesterday / prior 10, not the partial bar.
  assert.deepEqual(ratios(partialToday, during), { rvolDaily10: 2.63, rvol20: 2.62 })
  assert.deepEqual(ratios(partialToday, beforeOpen), { rvolDaily10: 2.63, rvol20: 2.62 })
  assert.notEqual(ratios(partialToday, during).rvolDaily10, 81.82)

  // (b) at and after the close, today is the completed session.
  assert.deepEqual(ratios(closedToday, atClose), { rvolDaily10: 3.64, rvol20: 3.69 })
  assert.deepEqual(ratios(closedToday, afterClose), { rvolDaily10: 3.64, rvol20: 3.69 })

  // (c) weekend clock is before 16:00, and the last bar is Friday.
  assert.deepEqual(ratios(friday, weekend), { rvolDaily10: 2.63, rvol20: 2.62 })

  // A full closure is not a forming session. No bar that day → previous session.
  const holidayMorning = etMs(2026, 12, 25, 11, 0)
  assert.equal(isTradingDay('2026-12-25'), false)
  assert.equal(cashSessionStillForming(holidayMorning), false)
  const throughChristmasEve = [
    ...Array.from({ length: 10 }, (_, i) => session(2026, 12, 9 + i, 100)),
    session(2026, 12, 23, 50),
    session(2026, 12, 24, 250),
  ]
  assert.deepEqual(ratios(throughChristmasEve, holidayMorning), { rvolDaily10: 2.63, rvol20: 2.62 })
  // A bar dated the holiday itself is kept: the cash session is not forming.
  const holidayBar = [...throughChristmasEve, session(2026, 12, 25, 400)]
  assert.deepEqual(ratios(holidayBar, holidayMorning), { rvolDaily10: 3.64, rvol20: 3.69 })
})

test('computeIdeaMetrics applies the completed-session rule only to RVOL', () => {
  const closeSec = Math.floor(etMs(2026, 12, 7, 16, 0) / 1000)
  const bars: DailyBar[] = []
  for (let i = 0; i < 210; i++) {
    const volume = i === 209 ? 50_000_000 : 1_000_000
    bars.push({
      t: closeSec - (209 - i) * 86_400,
      o: 100,
      h: 101,
      l: 99,
      c: 100,
      v: volume,
    })
  }
  const snap: SymbolBars = {
    symbol: 'TEST',
    name: 'Test',
    bars,
    price: 100,
    prevClose: 100,
    provider: 'fixture',
  }
  const entry = { ticker: 'TEST', name: 'Test', groupId: 'g', groupName: 'G' }
  const during = computeIdeaMetrics(entry, snap, null, etMs(2026, 12, 7, 11, 0))
  const after = computeIdeaMetrics(entry, snap, null, etMs(2026, 12, 7, 16, 5))
  assert.ok(during && after)
  assert.equal(during.rvol, 1)
  assert.equal(during.rvolDaily10, 1)
  assert.equal(during.rvol20, 1)
  assert.equal(after.rvol, 50)
  assert.equal(after.rvolDaily10, 50)
  assert.equal(after.rvol20, 50)
  assert.equal(during.dayPct, after.dayPct)
  assert.equal(during.adrPct, after.adrPct)
  assert.equal(during.sma200, after.sma200)
  assert.equal(during.sma50, after.sma50)
  assert.equal(during.price, after.price)
  assert.equal(during.perf1M, after.perf1M)
})
