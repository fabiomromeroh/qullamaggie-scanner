import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyDashboardResponse } from '../src/adapters/providers/liveFetch.ts'
import {
  dashboardWhileScanning,
  loadDashboardSnapshot,
  saveDashboardSnapshot,
} from '../src/lib/dashboardSnapshotStore.ts'
import type { KeyValueStore } from '../src/lib/persist.ts'
import { formatHeaderAsOf, shownScanCopy } from '../src/lib/refreshingScanLabel.ts'
import type { DashboardData } from '../src/types/index.ts'

const ASOF = '2026-12-10T21:12:00.000Z'
const CLOCK = '10 Dec 2026, 21:12'

function memoryStore(opts?: { quota?: boolean }): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (opts?.quota) throw new Error('quota')
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

function dash(source: 'groups' | 'themes', period: '1m' | '3m', asOf = ASOF): DashboardData {
  const themes = source === 'themes'
  return {
    source: 'live',
    asOf,
    groups: [],
    ideas: [{ ticker: themes ? 'THM' : 'GRP' } as DashboardData['ideas'][number]],
    stage1Source: themes ? 'leading-themes-top12' : 'leading-groups-top12',
    leadingGroupsMeta: themes ? null : { period, groups: [], symbolCount: 1, snapshotGeneratedAt: null },
    leadingThemesMeta: themes ? { period, themes: [], symbolCount: 1, snapshotGeneratedAt: null } : null,
    restoredSnapshot: true,
    servedStale: true,
  }
}

test('formatHeaderAsOf uses the scan clock in Dublin and does not invent one', () => {
  assert.equal(formatHeaderAsOf(ASOF), CLOCK)
  assert.equal(formatHeaderAsOf('not-a-time'), null)
  assert.equal(formatHeaderAsOf(null), null)
  assert.equal(formatHeaderAsOf(''), null)
})

test('stale and restored rows are labelled with their own asOf while refreshing', () => {
  const copy = shownScanCopy({
    asOf: ASOF,
    scanning: true,
    hasData: true,
    restoredSnapshot: true,
    servedStale: true,
  })
  assert.equal(copy.asOfText, `As of ${CLOCK} IST · previous scan, refreshing…`)
  assert.equal(copy.refreshingBadge, `Refreshing — showing results from ${CLOCK}`)
  assert.equal(copy.asOfText.includes('11 Dec 2026'), false)

  const idle = shownScanCopy({
    asOf: ASOF,
    scanning: false,
    hasData: true,
    servedStale: true,
  })
  assert.equal(idle.asOfText, `As of ${CLOCK} IST · previous scan`)
  assert.equal(idle.refreshingBadge, null)
})

test('on-device rows are never labelled as the live scan', () => {
  const copy = shownScanCopy({
    asOf: ASOF,
    scanning: true,
    hasData: true,
    restoredSnapshot: true,
    servedStale: true,
    savedOnDevice: true,
  })
  assert.equal(copy.asOfText, `As of ${CLOCK} IST · previous results (saved on this device) · refreshing…`)
  assert.equal(copy.refreshingBadge, `Refreshing — showing results from ${CLOCK}`)
  assert.equal(copy.asOfText.includes('previous scan'), false)

  const parked = shownScanCopy({
    asOf: ASOF,
    scanning: false,
    hasData: true,
    savedOnDevice: true,
  })
  assert.equal(parked.asOfText, `As of ${CLOCK} IST · previous results (saved on this device)`)
  assert.equal(parked.refreshingBadge, 'Previous results')
})

test('a fresh payload keeps the plain clock while a user refresh runs', () => {
  const copy = shownScanCopy({
    asOf: ASOF,
    scanning: true,
    hasData: true,
  })
  assert.equal(copy.asOfText, `As of ${CLOCK} IST`)
  assert.equal(copy.refreshingBadge, null)
  assert.equal(shownScanCopy({ scanning: true, hasData: false, asOf: ASOF }).asOfText, 'As of —')
  assert.equal(shownScanCopy({ scanning: true, hasData: false }).refreshingBadge, null)
})

test('local snapshot save and load keep the payload asOf and survive a quota error', () => {
  const store = memoryStore()
  const payload = dash('groups', '1m')
  assert.equal(saveDashboardSnapshot(store, payload, '2026-12-11T14:27:00.000Z'), true)
  const loaded = loadDashboardSnapshot(store, 'groups', '1m')
  assert.equal(loaded?.payload.asOf, ASOF)
  assert.equal(loaded?.savedAt, '2026-12-11T14:27:00.000Z')
  assert.equal(loaded?.matchedPeriod, true)
  assert.notEqual(loaded?.payload.asOf, loaded?.savedAt)

  assert.equal(saveDashboardSnapshot(store, dash('groups', '3m', '2026-12-09T18:00:00.000Z'), '2026-12-11T15:00:00.000Z'), true)
  const exact = loadDashboardSnapshot(store, 'groups', '1m')
  assert.equal(exact?.payload.asOf, ASOF)
  const fallback = loadDashboardSnapshot(store, 'groups', '6m')
  assert.equal(fallback?.matchedPeriod, false)
  assert.equal(fallback?.payload.asOf, '2026-12-09T18:00:00.000Z')
  assert.equal(loadDashboardSnapshot(store, 'themes', '1m'), null)

  assert.equal(saveDashboardSnapshot(store, { ...payload, source: 'demo' }), false)
  const quota = memoryStore({ quota: true })
  assert.equal(saveDashboardSnapshot(quota, payload), false)
  assert.equal(quota.map.size, 0)

  store.map.set('qm.dashboard.snapshot.v1:themes:1m', '{')
  assert.equal(loadDashboardSnapshot(store, 'themes', '1m'), null)
})

test('while the server is empty, server rows win and otherwise the device copy is used', () => {
  const saved = dash('themes', '1m')
  const server = dash('groups', '1m', '2026-12-11T10:00:00.000Z')
  assert.deepEqual(
    dashboardWhileScanning({ onScreen: server, onScreenOrigin: 'server', saved }),
    { data: server, origin: 'server' },
  )
  assert.deepEqual(
    dashboardWhileScanning({ onScreen: null, onScreenOrigin: null, saved }),
    { data: saved, origin: 'device' },
  )
  assert.deepEqual(
    dashboardWhileScanning({ onScreen: null, onScreenOrigin: null, saved: null }),
    { data: null, origin: null },
  )
})

test('a dashboard body that already has ideas is ready even while scanning is set', () => {
  const ready = classifyDashboardResponse(200, {
    scanning: true,
    asOf: ASOF,
    ideas: [{ ticker: 'AAA' }],
  })
  assert.deepEqual(ready, { kind: 'ready' })
  const cold = classifyDashboardResponse(202, { scanning: true, message: 'Scan cache empty — background scan started' })
  assert.equal(cold.kind, 'scanning')
  if (cold.kind === 'scanning') assert.match(cold.message, /Scan cache empty/)
  const down = classifyDashboardResponse(502, { error: 'backend down' })
  assert.deepEqual(down, { kind: 'error', message: 'backend down' })
})
