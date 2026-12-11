import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { memberCountLabel } from '../src/lib/membershipFootnote.ts'

const FILTER_HOOKS = /useLiquidityFilters|passesLiquidityFilters|passesThemeFilters|useEffectiveThemeFilters|themeFiltersActive|membershipFilterFootnote/

test('Market Pulse hides liquidity and theme controls; the scanner filter bar still renders them', () => {
  const pulse = readFileSync('src/modules/MarketPulseModule.tsx', 'utf8')
  const bar = readFileSync('src/components/FiltersBar.tsx', 'utf8')
  const members = readFileSync('src/components/pulse/MemberList.tsx', 'utf8')

  assert.doesNotMatch(pulse, /LiquidityFilterBar/)
  assert.doesNotMatch(pulse, /ThemeFilterSelects/)
  assert.doesNotMatch(pulse, /items-end gap-x-4/)
  assert.match(bar, /<LiquidityFilterBar/)
  assert.match(bar, /<ThemeFilterSelects/)
  assert.doesNotMatch(members, /useLiquidityFilters/)
  assert.doesNotMatch(members, /passesThemeFilters/)
})

test('Market Pulse member list and ETF table ignore scanner liquidity and theme filters', () => {
  const members = readFileSync('src/components/pulse/MemberList.tsx', 'utf8')
  const etf = readFileSync('src/components/pulse/EtfTable.tsx', 'utf8')

  assert.doesNotMatch(members, FILTER_HOOKS)
  assert.doesNotMatch(etf, FILTER_HOOKS)
  assert.doesNotMatch(members, /Theme filter on/)
  assert.doesNotMatch(etf, /Theme filter/)
  assert.match(members, /memberCountLabel/)
  assert.match(members, /Finviz snapshot/)
  assert.match(members, /size floor only/)
  assert.match(members, /quotes unavailable/)
})

test('member count footnote is a plain count', () => {
  assert.equal(memberCountLabel(16), '16 members')
  assert.equal(memberCountLabel(1), '1 member')
})
