import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  PULSE_DOCK_DEFAULT,
  PULSE_DOCK_HANDLE_PX,
  PULSE_DOCK_MAX,
  PULSE_DOCK_MIN,
  PULSE_LIST_MIN,
  clampPulseDockPref,
  clampPulseDockWidth,
  nextPulseDockPref,
} from '../src/lib/pulseDockLayout.ts'

test('pulse dock width keeps a list floor and an absolute detail range', () => {
  assert.equal(PULSE_DOCK_MIN, 520)
  assert.equal(PULSE_DOCK_MAX, 1800)
  assert.equal(PULSE_DOCK_DEFAULT, 720)
  assert.equal(PULSE_LIST_MIN, 280)
  assert.equal(PULSE_DOCK_HANDLE_PX, 6)

  assert.equal(clampPulseDockPref(720), 720)
  assert.equal(clampPulseDockPref(100), PULSE_DOCK_MIN)
  assert.equal(clampPulseDockPref(99999), PULSE_DOCK_MAX)
  assert.equal(clampPulseDockPref(Number.NaN), PULSE_DOCK_DEFAULT)
  assert.equal(clampPulseDockPref(520.6), 521)

  assert.equal(clampPulseDockWidth(720, 1440), 720)
  assert.equal(clampPulseDockWidth(720, 1024), 720)
  assert.equal(clampPulseDockWidth(900, 1024), 1024 - PULSE_LIST_MIN - PULSE_DOCK_HANDLE_PX)
  assert.equal(clampPulseDockWidth(720, 0), 720)
  assert.equal(clampPulseDockWidth(720, 390), 720)
  assert.equal(clampPulseDockWidth(Number.NaN, 1600), PULSE_DOCK_DEFAULT)
})

test('a drag starts from the width on screen when the viewport is capping it', () => {
  const capped = 1024 - PULSE_LIST_MIN - PULSE_DOCK_HANDLE_PX
  assert.equal(nextPulseDockPref(1800, -40, 1024), capped - 40)
  assert.equal(nextPulseDockPref(1800, 50, 1024), capped + 50)
  assert.equal(clampPulseDockWidth(capped + 50, 1024), capped)
  assert.equal(nextPulseDockPref(720, 30, 1600), 750)
  assert.equal(nextPulseDockPref(520, -80, 1600), PULSE_DOCK_MIN)
})

test('desktop market pulse docks the detail beside the list and phones keep the full-screen sheet', () => {
  const dock = readFileSync('src/components/DockedTickerPanel.tsx', 'utf8')
  const pulse = readFileSync('src/modules/MarketPulseModule.tsx', 'utf8')
  const sheet = readFileSync('src/components/pulse/PulseDetailSheet.tsx', 'utf8')
  const split = readFileSync('src/components/SplitDetailSheet.tsx', 'utf8')
  const css = readFileSync('src/index.css', 'utf8')
  const scanner = readFileSync('src/modules/ScannerModule.tsx', 'utf8')

  assert.match(dock, /min-w-\[420px\] flex-1/)
  assert.match(dock, /ResizeHandle/)
  assert.doesNotMatch(dock, /style=\{\{ width/)
  assert.match(pulse, /relative flex min-h-0 min-w-0 flex-1 flex-col/)
  assert.match(pulse, /qm-pulse-split/)
  assert.match(pulse, /qm-pulse-main/)
  assert.match(pulse, /TickerTape/)
  assert.match(pulse, /role="tablist"/)
  assert.match(pulse, /PulseDetailSheet/)
  assert.doesNotMatch(pulse, /DockedTickerPanel/)
  assert.doesNotMatch(pulse, /CHART_MIN_PX/)
  assert.match(sheet, /SplitDetailSheet/)
  assert.match(sheet, /scanList=\{false\}/)
  assert.match(sheet, /placement="dock"/)
  assert.match(sheet, /frameWidth=\{dock\.width\}/)
  assert.match(sheet, /ResizeHandle/)
  assert.match(sheet, /invert/)
  assert.match(sheet, /Resize detail panel/)
  assert.match(split, /qm-split-sheet--dock/)
  assert.match(split, /placement === 'dock' \? frameWidth : undefined/)
  assert.doesNotMatch(scanner, /qm-split-sheet--dock/)
  assert.doesNotMatch(scanner, /placement="dock"/)

  const contentsAt = css.indexOf('.qm-pulse-split,\n.qm-pulse-main {\n  display: contents;')
  const dockAt = css.indexOf('.qm-split-sheet.qm-split-sheet--dock')
  assert.ok(contentsAt > 0 && dockAt > contentsAt)
  const mediaAt = css.lastIndexOf('@media (min-width: 1024px)', dockAt)
  assert.ok(mediaAt > contentsAt)
  assert.match(css.slice(mediaAt, css.indexOf('}', dockAt)), /position: relative/)
  assert.match(css, /--pulse-dock, 720px/)
  assert.match(css, /min-width: 280px/)
  assert.doesNotMatch(css.slice(dockAt, css.indexOf('}', dockAt) + 1), /position:\s*fixed/)
  assert.doesNotMatch(css.slice(dockAt, css.indexOf('}', dockAt) + 1), /inset:\s*0/)
  assert.match(css, /\.qm-split-sheet \{[\s\S]*position: fixed/)
  assert.match(css, /@media \(min-width: 1024px\) \{[\s\S]*\.qm-split-sheet \{[\s\S]*position: absolute/)
})
