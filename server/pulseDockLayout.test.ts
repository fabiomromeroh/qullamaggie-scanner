import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('market pulse overlays the scanner detail sheet and leaves the dock component intact', () => {
  const dock = readFileSync('src/components/DockedTickerPanel.tsx', 'utf8')
  const pulse = readFileSync('src/modules/MarketPulseModule.tsx', 'utf8')
  const sheet = readFileSync('src/components/pulse/PulseDetailSheet.tsx', 'utf8')
  assert.match(dock, /min-w-\[420px\] flex-1/)
  assert.match(dock, /ResizeHandle/)
  assert.doesNotMatch(dock, /style=\{\{ width/)
  assert.match(pulse, /relative flex min-h-0 min-w-0 flex-1 flex-col/)
  assert.match(pulse, /PulseDetailSheet/)
  assert.doesNotMatch(pulse, /DockedTickerPanel/)
  assert.doesNotMatch(pulse, /CHART_MIN_PX/)
  assert.match(sheet, /SplitDetailSheet/)
  assert.match(sheet, /scanList=\{false\}/)
})
