import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatScanClock,
  scanResultSourceName,
  scanResultsChip,
  scanResultsLabel,
} from '../src/lib/scanResultsLabel.ts'

/** 12:18 UTC on a summer afternoon is 13:18 in Europe/Dublin. */
const SUMMER = '2026-06-15T12:18:00.000Z'

test('scan clock uses the header time zone', () => {
  assert.equal(formatScanClock(SUMMER), '13:18')
  assert.equal(formatScanClock('2026-01-15T12:18:00.000Z'), '12:18')
  assert.equal(formatScanClock('not-a-time'), null)
  assert.equal(formatScanClock(null), null)
})

test('displayed source prefers theme meta, then group meta, then stage1Source', () => {
  assert.equal(scanResultSourceName({ leadingThemesMeta: { period: '1m' }, leadingGroupsMeta: { period: '1m' }, stage1Source: 'leading-groups-top12' }), 'Themes')
  assert.equal(scanResultSourceName({ leadingGroupsMeta: { period: '1m' }, stage1Source: 'yahoo-screener' }), 'Groups')
  assert.equal(scanResultSourceName({ stage1Source: 'leading-themes-top12' }), 'Themes')
  assert.equal(scanResultSourceName({ stage1Source: 'leading-groups-top12' }), 'Groups')
  assert.equal(scanResultSourceName({ stage1Source: 'yahoo-screener' }), null)
  assert.equal(scanResultSourceName({ stage1Source: 'emergency-fallback-universe' }), null)
  assert.equal(scanResultSourceName(null), null)
})

test('idle results keep an inline chip and no extra line', () => {
  const clock = formatScanClock(SUMMER)
  const label = scanResultsLabel({
    scanning: false,
    failed: false,
    displayedSource: 'Groups',
    displayedClock: clock,
    activeSource: 'groups',
    progressText: null,
  })
  assert.equal(scanResultsChip('Groups', clock), 'Groups · 13:18')
  assert.equal(label.chip, 'Groups · 13:18')
  assert.equal(label.notice, null)
  assert.equal(label.dim, false)

  const themes = scanResultsLabel({
    scanning: false,
    failed: false,
    displayedSource: 'Themes',
    displayedClock: clock,
    activeSource: 'themes',
    progressText: null,
  })
  assert.equal(themes.chip, 'Themes · 13:18')
  assert.equal(themes.notice, null)
})

test('a running scan labels the previous rows and dims them', () => {
  const label = scanResultsLabel({
    scanning: true,
    failed: false,
    displayedSource: 'Groups',
    displayedClock: '13:18',
    activeSource: 'themes',
    progressText: 'Ranking themes 31/40',
  })
  assert.equal(label.chip, 'Groups · 13:18')
  assert.equal(
    label.notice,
    'Previous results (Groups, 13:18) — new Themes scan running… Ranking themes 31/40',
  )
  assert.equal(label.dim, true)
})

test('a failed scan keeps the previous rows and names their source', () => {
  const label = scanResultsLabel({
    scanning: false,
    failed: true,
    displayedSource: 'Groups',
    displayedClock: '13:18',
    activeSource: 'themes',
    progressText: null,
  })
  assert.equal(label.notice, 'Scan failed, showing previous Groups results')
  assert.equal(label.dim, false)
  assert.equal(label.chip, 'Groups · 13:18')

  const themes = scanResultsLabel({
    scanning: false,
    failed: true,
    displayedSource: 'Themes',
    displayedClock: '13:18',
    activeSource: 'groups',
    progressText: null,
  })
  assert.equal(themes.notice, 'Scan failed, showing previous Themes results')
})
