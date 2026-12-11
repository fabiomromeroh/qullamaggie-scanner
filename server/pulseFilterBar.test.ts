import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('Market Pulse hides liquidity and theme controls; the scanner filter bar still renders them', () => {
  const pulse = readFileSync('src/modules/MarketPulseModule.tsx', 'utf8')
  const bar = readFileSync('src/components/FiltersBar.tsx', 'utf8')
  const members = readFileSync('src/components/pulse/MemberList.tsx', 'utf8')

  assert.doesNotMatch(pulse, /LiquidityFilterBar/)
  assert.doesNotMatch(pulse, /ThemeFilterSelects/)
  assert.doesNotMatch(pulse, /items-end gap-x-4/)
  assert.match(bar, /<LiquidityFilterBar/)
  assert.match(bar, /<ThemeFilterSelects/)
  assert.match(members, /useLiquidityFilters/)
  assert.match(members, /passesThemeFilters/)
})
