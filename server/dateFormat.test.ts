import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  formatDateTime,
  formatDateTimeZoned,
  formatTime,
  formatTimeZoned,
  formatZoneLabel,
} from '../src/lib/dateFormat.ts'
import { shownScanCopy } from '../src/lib/refreshingScanLabel.ts'

const WINTER = '2026-12-13T15:27:41.000Z'
const SUMMER = '2026-07-13T14:27:41.000Z'

test('Dublin clocks are 24-hour, and the zone is GMT in winter and IST in summer', () => {
  assert.equal(formatDateTime(WINTER), '13 Dec 2026, 15:27')
  assert.equal(formatTime(WINTER), '15:27:41')
  assert.equal(formatZoneLabel(WINTER), 'GMT')
  assert.equal(formatDateTimeZoned(WINTER), '13 Dec 2026, 15:27 GMT')
  assert.equal(formatTimeZoned(WINTER), '15:27:41 GMT')

  assert.equal(formatDateTime(SUMMER), '13 Jul 2026, 15:27')
  assert.equal(formatTime(SUMMER), '15:27:41')
  assert.equal(formatZoneLabel(SUMMER), 'IST')
  assert.equal(formatDateTimeZoned(SUMMER), '13 Jul 2026, 15:27 IST')

  assert.equal(formatDateTime('not-a-time'), null)
  assert.equal(formatTime(null), null)
  assert.equal(formatZoneLabel(''), null)
  assert.equal(formatDateTimeZoned(undefined), null)
  assert.equal(formatTimeZoned('nope'), null)
})

test('a summer scan is labelled IST, not a hard-coded winter zone', () => {
  const copy = shownScanCopy({ asOf: SUMMER, scanning: false, hasData: true })
  assert.equal(copy.asOfText, 'As of 13 Jul 2026, 15:27 IST')
})

test('scan, pulse, and breadth timestamps use the shared formatter', () => {
  const scan = readFileSync('src/lib/refreshingScanLabel.ts', 'utf8')
  const themes = readFileSync('src/components/pulse/ThemesTable.tsx', 'utf8')
  const groups = readFileSync('src/components/pulse/GroupTracker.tsx', 'utf8')
  const etf = readFileSync('src/components/pulse/EtfTable.tsx', 'utf8')
  const tape = readFileSync('src/components/pulse/TickerTape.tsx', 'utf8')
  const breadth = readFileSync('src/modules/BreadthModule.tsx', 'utf8')
  assert.match(scan, /formatDateTime/)
  assert.match(scan, /formatZoneLabel/)
  assert.doesNotMatch(scan, / IST/)
  for (const source of [themes, groups, etf, tape]) {
    assert.match(source, /formatTimeZoned/)
    assert.doesNotMatch(source, /toLocaleTimeString|toLocaleString|toLocaleDateString/)
  }
  assert.match(breadth, /formatDateTimeZoned/)
  assert.doesNotMatch(breadth, /toLocaleString\(\)/)
})
