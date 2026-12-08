import assert from 'node:assert/strict'
import { test } from 'node:test'
import { afterDashboardRead, decidePoll } from '../src/lib/scanFollowState.ts'

test('refresh POST followed by a cached dashboard read keeps scanning while the server scans', () => {
  const next = afterDashboardRead({
    phase: 'following',
    refreshRequested: true,
    outcome: { ok: true, scanning: false },
    statusScanning: true,
  })
  assert.deepEqual(next, { scanning: true, phase: 'following' })
})

test('refresh POST: status unreadable keeps following (poll loop retries, capped)', () => {
  const next = afterDashboardRead({
    phase: 'following',
    refreshRequested: true,
    outcome: { ok: true, scanning: false },
    statusScanning: null,
  })
  assert.equal(next.scanning, true)
})

test('refresh POST: server already finished, so no scanning state', () => {
  const next = afterDashboardRead({
    phase: 'following',
    refreshRequested: true,
    outcome: { ok: true, scanning: false },
    statusScanning: false,
  })
  assert.equal(next.scanning, false)
})

test('plain load (initial page load) while server scans keeps scanning; plain load when idle does not', () => {
  assert.equal(
    afterDashboardRead({ phase: 'idle', refreshRequested: false, outcome: { ok: true, scanning: false }, statusScanning: true }).scanning,
    true,
  )
  assert.equal(
    afterDashboardRead({ phase: 'following', refreshRequested: false, outcome: { ok: true, scanning: false }, statusScanning: true }).scanning,
    true,
  )
  assert.equal(
    afterDashboardRead({ phase: 'following', refreshRequested: false, outcome: { ok: true, scanning: false }, statusScanning: false }).scanning,
    false,
  )
})

test('cold start: dashboard says scanning', () => {
  const next = afterDashboardRead({
    phase: 'idle',
    refreshRequested: false,
    outcome: { ok: false, scanning: true },
    statusScanning: null,
  })
  assert.deepEqual(next, { scanning: true, phase: 'following' })
})

test('poll decisions: running, finished with cache, failed, empty, capped, status error', () => {
  assert.equal(decidePoll({ status: { scanning: true }, elapsedMs: 0, capMs: 1000 }).kind, 'continue')
  assert.equal(decidePoll({ status: null, elapsedMs: 0, capMs: 1000 }).kind, 'continue')
  assert.equal(decidePoll({ status: { scanning: false, hasCache: true }, elapsedMs: 0, capMs: 1000 }).kind, 'load-results')
  const failed = decidePoll({ status: { scanning: false, hasCache: true, lastError: 'boom' }, elapsedMs: 0, capMs: 1000 })
  assert.deepEqual(failed, { kind: 'failed', message: 'boom' })
  assert.equal(decidePoll({ status: { scanning: false, hasCache: false }, elapsedMs: 0, capMs: 1000 }).kind, 'empty')
  assert.equal(decidePoll({ status: { scanning: true }, elapsedMs: 1000, capMs: 1000 }).kind, 'capped')
})
