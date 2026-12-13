import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { filtersStartExpanded } from '../src/lib/filtersExpanded.ts'

test('phones collapse filters when nothing was saved; a saved choice and desktop stay put', () => {
  assert.equal(filtersStartExpanded(null, true), false)
  assert.equal(filtersStartExpanded(null, false), true)
  assert.equal(filtersStartExpanded('1', true), true)
  assert.equal(filtersStartExpanded('0', false), false)
  assert.equal(filtersStartExpanded('maybe', true), false)

  const bar = readFileSync('src/components/FiltersBar.tsx', 'utf8')
  assert.match(bar, /filtersStartExpanded/)
  assert.match(bar, /isPhoneViewport/)
  assert.match(bar, /qm-filters-expanded/)
})

test('phone header stats are a compact wrapping line under the title', () => {
  const css = readFileSync('src/index.css', 'utf8')
  const header = readFileSync('src/components/Header.tsx', 'utf8')
  const phoneAt = css.indexOf('@media (max-width: 767.98px)')
  assert.ok(phoneAt > 0)
  const phone = css.slice(phoneAt, css.indexOf('@media', phoneAt + 10))
  assert.match(phone, /\.qm-header-mobile-stats\s*\{[^}]*display:\s*flex/)
  assert.match(phone, /flex-wrap:\s*wrap/)
  assert.match(phone, /font-size:\s*9px/)
  assert.match(phone, /\.qm-phone-warn/)
  assert.match(header, /qm-header-mobile-stats/)
  assert.match(header, /QQQ 10/)
  assert.match(header, /SPY 10/)
  assert.match(header, /Scan/)
  assert.match(header, /Univ/)
  assert.match(header, /SMA/)
  assert.match(header, /Deep/)
  assert.match(header, /Shown/)
  assert.match(header, /asOfText/)
})
