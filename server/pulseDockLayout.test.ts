import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  memberCompactCells,
  pulseListShowsExtra,
  selectPulseCompactKeys,
  selectPulsePhoneKeys,
} from '../src/lib/pulseCompact.ts'
import {
  PULSE_DOCK_HANDLE_PX,
  PULSE_DOCK_WIDTH_KEY,
  PULSE_LIST_DEFAULT,
  PULSE_LIST_MAX,
  PULSE_LIST_MIN,
  PULSE_LIST_WIDTH_KEY,
  isLegacyPulseDockWidth,
  nextPulseListPref,
  pulseSplitWidths,
  resolvePulseListPref,
} from '../src/lib/pulseDockLayout.ts'
import {
  SPLIT_LIST_DEFAULT,
  SPLIT_LIST_MAX,
  SPLIT_LIST_MIN,
  clampListWidth,
} from '../src/lib/splitLayout.ts'

test('pulse list width reuses the scanner narrow-list range', () => {
  assert.equal(PULSE_LIST_MIN, SPLIT_LIST_MIN)
  assert.equal(PULSE_LIST_MAX, SPLIT_LIST_MAX)
  assert.equal(PULSE_LIST_DEFAULT, SPLIT_LIST_DEFAULT)
  assert.equal(SPLIT_LIST_MIN, 220)
  assert.equal(SPLIT_LIST_MAX, 320)
  assert.equal(SPLIT_LIST_DEFAULT, 260)
  assert.equal(PULSE_DOCK_HANDLE_PX, 6)
  assert.equal(PULSE_LIST_WIDTH_KEY, 'qm-pulse-list-width')
  assert.equal(PULSE_DOCK_WIDTH_KEY, 'qm-pulse-dock-width')
})

test('the dock takes the width left after the compact list and the handle', () => {
  for (const viewport of [1024, 1440, 1920]) {
    const split = pulseSplitWidths(SPLIT_LIST_DEFAULT, viewport)
    assert.equal(split.list, SPLIT_LIST_DEFAULT)
    assert.equal(split.dock, viewport - SPLIT_LIST_DEFAULT - PULSE_DOCK_HANDLE_PX)
    assert.equal(split.list + split.dock + PULSE_DOCK_HANDLE_PX, viewport)
    assert.ok(split.dock > split.list)
  }

  assert.equal(pulseSplitWidths(300, 1440).list, 300)
  assert.equal(pulseSplitWidths(300, 1440).dock, 1440 - 300 - PULSE_DOCK_HANDLE_PX)
  assert.equal(pulseSplitWidths(100, 1600).list, SPLIT_LIST_MIN)
  assert.equal(pulseSplitWidths(100, 1600).dock, 1600 - SPLIT_LIST_MIN - PULSE_DOCK_HANDLE_PX)
  assert.equal(pulseSplitWidths(900, 1600).list, SPLIT_LIST_MAX)
  assert.equal(pulseSplitWidths(900, 1600).dock, 1600 - SPLIT_LIST_MAX - PULSE_DOCK_HANDLE_PX)
  assert.equal(pulseSplitWidths(260, 400).list, clampListWidth(260, 400, true))
  assert.equal(
    pulseSplitWidths(260, 400).dock,
    400 - clampListWidth(260, 400, true) - PULSE_DOCK_HANDLE_PX,
  )
  assert.deepEqual(pulseSplitWidths(260, 0), { list: 0, dock: 0 })
  assert.deepEqual(pulseSplitWidths(Number.NaN, 1440).list, SPLIT_LIST_DEFAULT)
})

test('a drag keeps the list inside the scanner limits', () => {
  assert.equal(nextPulseListPref(260, 20), 280)
  assert.equal(nextPulseListPref(260, 80), SPLIT_LIST_MAX)
  assert.equal(nextPulseListPref(260, -80), SPLIT_LIST_MIN)
  assert.equal(nextPulseListPref(300, -5), 295)
  assert.equal(nextPulseListPref(220.4, 0), 220)
  assert.equal(nextPulseListPref(Number.NaN, 15), SPLIT_LIST_DEFAULT + 15)
})

test('a legacy qm-pulse-dock-width does not keep the dock narrow', () => {
  for (const legacy of [520, 720, 900, 1800]) {
    assert.equal(isLegacyPulseDockWidth(legacy), true)
    for (const viewport of [1440, 1920]) {
      const pref = resolvePulseListPref(undefined, legacy)
      const split = pulseSplitWidths(pref, viewport)
      assert.equal(pref, SPLIT_LIST_DEFAULT)
      assert.equal(split.list, SPLIT_LIST_DEFAULT)
      assert.equal(split.dock, viewport - SPLIT_LIST_DEFAULT - PULSE_DOCK_HANDLE_PX)
      assert.notEqual(split.dock, legacy)
      assert.ok(split.dock > 1000)
    }
  }

  assert.equal(resolvePulseListPref(null, 720), SPLIT_LIST_DEFAULT)
  assert.equal(resolvePulseListPref(720, 720), SPLIT_LIST_DEFAULT)
  assert.equal(resolvePulseListPref(99999), SPLIT_LIST_DEFAULT)
  assert.equal(resolvePulseListPref('720'), SPLIT_LIST_DEFAULT)
  assert.equal(resolvePulseListPref(Number.NaN, 720), SPLIT_LIST_DEFAULT)

  const custom = pulseSplitWidths(resolvePulseListPref(300, 720), 1440)
  assert.equal(custom.list, 300)
  assert.equal(custom.dock, 1440 - 300 - PULSE_DOCK_HANDLE_PX)
  assert.equal(resolvePulseListPref(260.4), 260)
  assert.equal(resolvePulseListPref(319.6), 320)
})

test('compact pulse columns keep the name, the active period, and one extra when it fits', () => {
  const themes = [
    { key: 'rank' },
    { key: 'name', name: true },
    { key: 'members', extra: true },
    { key: 'leaders' },
    { key: 'd1', period: true },
    { key: 'w1', period: true },
    { key: 'm3', period: true },
  ]
  assert.deepEqual(selectPulseCompactKeys(themes, 'm3', false, 'm3'), ['name', 'm3'])
  assert.deepEqual(selectPulseCompactKeys(themes, 'm3', true, 'm3'), ['name', 'm3', 'members'])
  assert.deepEqual(selectPulseCompactKeys(themes, 'name', false, 'm3'), ['name', 'm3'])
  assert.deepEqual(selectPulseCompactKeys(themes, 'd1', false, 'm3'), ['name', 'd1'])
  assert.equal(pulseListShowsExtra(279), false)
  assert.equal(pulseListShowsExtra(280), true)

  const groups = [
    { key: 'name', name: true },
    { key: 'day', period: true },
    { key: 'week', period: true, extra: true },
    { key: 'ytd', period: true },
  ]
  assert.deepEqual(selectPulseCompactKeys(groups, 'day', false, 'day'), ['name', 'day'])
  assert.deepEqual(selectPulseCompactKeys(groups, 'day', true, 'day'), ['name', 'day', 'week'])
  assert.deepEqual(selectPulseCompactKeys(groups, 'week', true, 'day'), ['name', 'week'])

  const etfs = [
    { key: 'ticker', name: true },
    { key: 'name' },
    { key: 'price', extra: true },
    { key: 'perfDay', period: true },
    { key: 'perfYear', period: true },
  ]
  assert.deepEqual(selectPulseCompactKeys(etfs, 'perfDay', false, 'perfDay'), ['ticker', 'perfDay'])
  assert.deepEqual(selectPulseCompactKeys(etfs, 'perfDay', true, 'perfDay'), ['ticker', 'perfDay', 'price'])
  assert.deepEqual(selectPulseCompactKeys(etfs, 'perfYear', false, 'perfDay'), ['ticker', 'perfYear'])

  assert.deepEqual(selectPulseCompactKeys([{ key: 'a' }, { key: 'b' }], 'a', true), ['a', 'b'])

  const phoneThemes = [
    { key: 'rank' },
    { key: 'name', name: true },
    { key: 'members' },
    { key: 'leaders' },
    { key: 'd1', period: true, day: true },
    { key: 'w1', period: true, week: true },
    { key: 'm3', period: true },
  ]
  assert.deepEqual(selectPulsePhoneKeys(phoneThemes, 'm3', 'm3'), ['name', 'm3', 'd1'])
  assert.deepEqual(selectPulsePhoneKeys(phoneThemes, 'd1', 'm3'), ['name', 'd1', 'w1'])
  assert.deepEqual(selectPulsePhoneKeys(phoneThemes, 'w1', 'm3'), ['name', 'w1', 'd1'])
  assert.deepEqual(selectPulsePhoneKeys(phoneThemes, 'name', 'm3'), ['name', 'm3', 'd1'])
  assert.deepEqual(selectPulsePhoneKeys(phoneThemes, 'leaders', 'm3'), ['name', 'm3', 'd1'])

  const phoneGroups = [
    { key: 'name', name: true },
    { key: 'day', period: true, day: true },
    { key: 'week', period: true, week: true },
    { key: 'ytd', period: true },
  ]
  assert.deepEqual(selectPulsePhoneKeys(phoneGroups, 'day', 'day'), ['name', 'day', 'week'])
  assert.deepEqual(selectPulsePhoneKeys(phoneGroups, 'ytd', 'day'), ['name', 'ytd', 'day'])

  const phoneEtfs = [
    { key: 'ticker', name: true },
    { key: 'name' },
    { key: 'price' },
    { key: 'perfDay', period: true, day: true },
    { key: 'perfWeek', period: true, week: true },
    { key: 'perfYear', period: true },
  ]
  assert.deepEqual(selectPulsePhoneKeys(phoneEtfs, 'perfDay', 'perfDay'), ['ticker', 'perfDay', 'perfWeek'])
  assert.deepEqual(selectPulsePhoneKeys(phoneEtfs, 'perfYear', 'perfDay'), ['ticker', 'perfYear', 'perfDay'])
  assert.deepEqual(selectPulsePhoneKeys([{ key: 'a' }, { key: 'b' }], 'a'), ['a', 'b'])

  assert.deepEqual(memberCompactCells(false, 220), {
    ticker: true,
    pct: true,
    price: true,
    company: true,
  })
  assert.deepEqual(memberCompactCells(true, 260), {
    ticker: true,
    pct: true,
    price: false,
    company: false,
  })
  assert.deepEqual(memberCompactCells(true, 300), {
    ticker: true,
    pct: true,
    price: true,
    company: false,
  })
})

test('desktop market pulse docks the detail beside a narrow list and phones keep the full-screen sheet', () => {
  const dock = readFileSync('src/components/DockedTickerPanel.tsx', 'utf8')
  const pulse = readFileSync('src/modules/MarketPulseModule.tsx', 'utf8')
  const sheet = readFileSync('src/components/pulse/PulseDetailSheet.tsx', 'utf8')
  const split = readFileSync('src/components/SplitDetailSheet.tsx', 'utf8')
  const css = readFileSync('src/index.css', 'utf8')
  const scanner = readFileSync('src/modules/ScannerModule.tsx', 'utf8')
  const layout = readFileSync('src/lib/pulseDockLayout.ts', 'utf8')
  const widthHook = readFileSync('src/hooks/usePulseDockWidth.ts', 'utf8')
  const compactHook = readFileSync('src/hooks/usePulseCompact.ts', 'utf8')
  const viewportMq = readFileSync('src/lib/viewport.ts', 'utf8')
  const table = readFileSync('src/components/pulse/SortableTable.tsx', 'utf8')
  const themes = readFileSync('src/components/pulse/ThemesTable.tsx', 'utf8')
  const groups = readFileSync('src/components/pulse/GroupTracker.tsx', 'utf8')
  const etf = readFileSync('src/components/pulse/EtfTable.tsx', 'utf8')
  const members = readFileSync('src/components/pulse/MemberList.tsx', 'utf8')

  assert.match(layout, /clampListWidth/)
  assert.match(layout, /clampListPref/)
  assert.match(layout, /SPLIT_LIST_MIN/)
  assert.doesNotMatch(layout, /=\s*720/)
  assert.match(widthHook, /PULSE_LIST_WIDTH_KEY/)
  assert.match(widthHook, /resolvePulseListPref/)
  assert.doesNotMatch(widthHook, /writeJson\(PULSE_DOCK_WIDTH_KEY/)
  assert.match(compactHook, /min-width: 1024px/)
  assert.match(compactHook, /detailOpen && desktop/)

  assert.match(dock, /min-w-\[420px\] flex-1/)
  assert.match(dock, /ResizeHandle/)
  assert.doesNotMatch(dock, /style=\{\{ width/)
  assert.match(pulse, /relative flex min-h-0 min-w-0 flex-1 flex-col/)
  assert.match(pulse, /qm-pulse-split/)
  assert.match(pulse, /qm-pulse-split--open/)
  assert.match(pulse, /qm-pulse-main/)
  assert.match(pulse, /--pulse-list/)
  assert.match(pulse, /TickerTape/)
  assert.match(pulse, /role="tablist"/)
  assert.match(pulse, /overflow-x-auto/)
  assert.match(pulse, /PulseDetailSheet/)
  assert.match(pulse, /dockWidth=\{dock\.dockWidth\}/)
  assert.match(pulse, /usePulseDockWidth/)
  assert.doesNotMatch(pulse, /DockedTickerPanel/)
  assert.doesNotMatch(pulse, /CHART_MIN_PX/)
  assert.match(sheet, /SplitDetailSheet/)
  assert.match(sheet, /scanList=\{false\}/)
  assert.match(sheet, /placement="dock"/)
  assert.match(sheet, /frameWidth=\{dockWidth\}/)
  assert.match(sheet, /ResizeHandle/)
  assert.match(sheet, /Resize pulse list/)
  assert.doesNotMatch(sheet, /invert/)
  assert.doesNotMatch(sheet, /usePulseDockWidth/)
  assert.match(split, /qm-split-sheet--dock/)
  assert.match(split, /placement === 'dock' \? frameWidth : undefined/)
  assert.doesNotMatch(scanner, /qm-split-sheet--dock/)
  assert.doesNotMatch(scanner, /placement="dock"/)

  assert.match(table, /if \(!compact\) return columns/)
  assert.match(table, /selectPulseCompactKeys/)
  assert.match(table, /selectPulsePhoneKeys/)
  assert.match(table, /aria-label="Period"/)
  assert.match(table, /qm-pulse-phone-extra/)
  assert.match(compactHook, /PHONE_MQ/)
  assert.match(viewportMq, /max-width: 767\.98px/)
  assert.match(themes, /phone=\{phone\}/)
  assert.match(themes, /phoneDay: day/)
  assert.match(themes, /phoneWeek: week/)
  assert.match(groups, /phone=\{phone\}/)
  assert.match(groups, /phoneDay: true/)
  assert.match(groups, /phoneWeek: true/)
  assert.match(etf, /phone=\{phone\}/)
  assert.match(etf, /phoneDay: true/)
  assert.match(etf, /phoneWeek: true/)
  assert.match(etf, /phone && row\.name/)
  assert.match(themes, /compactName: true/)
  assert.match(themes, /compactPeriod: true/)
  assert.match(themes, /compactExtra: true/)
  assert.match(themes, /compact=\{compact\}/)
  assert.match(groups, /compactName: true/)
  assert.match(groups, /compactPeriod: true/)
  assert.match(groups, /compact=\{compact\}/)
  assert.match(etf, /compactName: true/)
  assert.match(etf, /compactPeriod: true/)
  assert.match(etf, /compactExtra: true/)
  assert.match(etf, /memberCompactCells/)
  assert.match(members, /memberCompactCells/)
  assert.match(members, /cells\.company/)
  assert.match(members, /cells\.price/)
  assert.match(members, /TickerLink/)

  const contentsAt = css.indexOf('.qm-pulse-split,\n.qm-pulse-main {\n  display: contents;')
  const dockAt = css.indexOf('.qm-split-sheet.qm-split-sheet--dock')
  assert.ok(contentsAt > 0 && dockAt > contentsAt)
  const mediaAt = css.lastIndexOf('@media (min-width: 1024px)', dockAt)
  assert.ok(mediaAt > contentsAt)
  assert.match(css.slice(mediaAt, css.indexOf('}', dockAt)), /position: relative/)
  assert.match(css, /--pulse-list, 260px/)
  assert.match(css, /qm-pulse-split--open \.qm-pulse-main/)
  assert.match(css.slice(dockAt, css.indexOf('}', dockAt) + 1), /flex:\s*1 1 auto/)
  assert.doesNotMatch(css, /--pulse-dock, 720px/)
  assert.doesNotMatch(css.slice(mediaAt, css.indexOf('}', dockAt)), /min-width:\s*280px/)
  assert.doesNotMatch(css.slice(dockAt, css.indexOf('}', dockAt) + 1), /position:\s*fixed/)
  assert.doesNotMatch(css.slice(dockAt, css.indexOf('}', dockAt) + 1), /inset:\s*0/)
  assert.match(css, /\.qm-split-sheet \{[\s\S]*position: fixed/)
  assert.match(css, /@media \(min-width: 1024px\) \{[\s\S]*\.qm-split-sheet \{[\s\S]*position: absolute/)
})
