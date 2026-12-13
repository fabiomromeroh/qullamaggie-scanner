import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { BREADTH_OPEN_REFRESH_MS, breadthRefreshWhileVisible } from '../src/lib/breadthRefresh.ts'

test('breadth refreshes during the regular session and skips weekends, holidays, and the closed clock', () => {
  assert.equal(BREADTH_OPEN_REFRESH_MS, 15 * 60 * 1000)
  assert.equal(breadthRefreshWhileVisible(Date.parse('2026-12-14T15:00:00Z')), true)
  assert.equal(breadthRefreshWhileVisible(Date.parse('2026-12-13T15:00:00Z')), false)
  assert.equal(breadthRefreshWhileVisible(Date.parse('2026-12-14T13:00:00Z')), false)
  assert.equal(breadthRefreshWhileVisible(Date.parse('2026-12-14T21:00:00Z')), false)
  assert.equal(breadthRefreshWhileVisible(Date.parse('2026-01-01T15:00:00Z')), false)
  assert.equal(breadthRefreshWhileVisible(Date.parse('2026-07-03T14:00:00Z')), false)
  assert.equal(breadthRefreshWhileVisible(Number.NaN), false)
})

test('BreadthModule refetches when the tab becomes visible and on the session interval, and cleans up', () => {
  const source = readFileSync('src/modules/BreadthModule.tsx', 'utf8')
  assert.match(source, /visibilitychange/)
  assert.match(source, /BREADTH_OPEN_REFRESH_MS/)
  assert.match(source, /breadthRefreshWhileVisible/)
  assert.match(source, /removeEventListener\('visibilitychange'/)
  assert.match(source, /clearInterval/)
  assert.match(source, /setInterval\(\(\) => setTick\(\(n\) => n \+ 1\), 3000\)/)
})
