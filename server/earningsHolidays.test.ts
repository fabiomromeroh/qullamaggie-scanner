import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isNyseHoliday, isTradingDay } from '../src/lib/etTime.ts'
import { classifyEarningsProximity, tradingDaysUntil } from '../src/lib/metrics.ts'

test('earnings days skip Christmas and New Year as well as the weekend', () => {
  assert.equal(isNyseHoliday('2026-12-25'), true)
  assert.equal(isTradingDay('2026-12-25'), false)
  assert.equal(isNyseHoliday('2027-01-01'), true)
  assert.equal(isTradingDay('2026-12-28'), true)
  assert.equal(isTradingDay('2027-01-04'), true)

  assert.equal(tradingDaysUntil('2026-12-24', '2026-12-28'), 1)
  assert.equal(tradingDaysUntil('2026-12-31', '2027-01-04'), 1)

  const christmas = classifyEarningsProximity('2026-12-28', '2026-12-24')
  assert.equal(christmas.daysToEarnings, 1)
  assert.equal(christmas.earningsStatus, 'avoid')

  const newYear = classifyEarningsProximity('2027-01-04', '2026-12-31')
  assert.equal(newYear.daysToEarnings, 1)
  assert.equal(newYear.earningsStatus, 'avoid')
})

test('a normal week is unchanged and a holiday earnings date stays non-negative', () => {
  assert.equal(tradingDaysUntil('2026-06-15', '2026-06-17'), 2)
  const midweek = classifyEarningsProximity('2026-06-17', '2026-06-15')
  assert.equal(midweek.daysToEarnings, 2)
  assert.equal(midweek.earningsStatus, 'alert')

  assert.equal(tradingDaysUntil('2026-12-21', '2026-12-21'), 0)
  assert.equal(tradingDaysUntil('2026-12-28', '2026-12-24'), -1)

  const onHoliday = tradingDaysUntil('2026-12-24', '2026-12-25')
  assert.equal(onHoliday >= 0, true)
  assert.equal(onHoliday, 0)
  const classified = classifyEarningsProximity('2026-12-25', '2026-12-24')
  assert.equal(classified.daysToEarnings, 0)
  assert.equal(classified.earningsStatus, 'avoid')
})
