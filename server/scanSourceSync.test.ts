import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  displayedToScanSource,
  reconcileScanSource,
  sourceMismatchNotice,
  type ScanSourceSyncInput,
} from '../src/lib/scanSourceSync.ts'
import { scanResultSourceName } from '../src/lib/scanResultsLabel.ts'

const idle: ScanSourceSyncInput = {
  selected: 'themes',
  displayed: 'Groups',
  scanning: false,
  loading: false,
  switchPending: false,
  restoreTried: false,
}

test('stored Themes, server booted on Groups: first settled load restores the stored choice', () => {
  // The reported bug: toggle Themes, rows Groups 08:41, no scan running.
  assert.deepEqual(reconcileScanSource(idle), { kind: 'restore', source: 'themes' })
})

test('after the restore was tried, a toggle that still disagrees reverts to the rows', () => {
  assert.deepEqual(reconcileScanSource({ ...idle, restoreTried: true }), {
    kind: 'revert',
    source: 'groups',
  })
  assert.deepEqual(
    reconcileScanSource({ ...idle, selected: 'groups', displayed: 'Themes', restoreTried: true }),
    { kind: 'revert', source: 'themes' },
  )
})

test('a running scan, a loading read or a pending switch may differ from the rows', () => {
  assert.deepEqual(reconcileScanSource({ ...idle, scanning: true }), { kind: 'none' })
  assert.deepEqual(reconcileScanSource({ ...idle, loading: true, restoreTried: true }), { kind: 'none' })
  assert.deepEqual(reconcileScanSource({ ...idle, switchPending: true, restoreTried: true }), {
    kind: 'none',
  })
})

test('matching source needs no action', () => {
  assert.deepEqual(reconcileScanSource({ ...idle, selected: 'groups' }), { kind: 'none' })
  assert.deepEqual(reconcileScanSource({ ...idle, displayed: 'Themes' }), { kind: 'none' })
})

test('unknown rows source (no rows, emergency list) is never reconciled', () => {
  assert.deepEqual(reconcileScanSource({ ...idle, displayed: null, restoreTried: true }), { kind: 'none' })
})

test('failed switch: the same state after the restore reverts instead of showing a wrong toggle', () => {
  // restore tried -> switch POST failed -> scanning false, rows still Groups.
  const action = reconcileScanSource({ ...idle, restoreTried: true })
  assert.equal(action.kind, 'revert')
  assert.equal(sourceMismatchNotice('themes', 'groups'), 'Could not switch to Themes. Showing Groups results.')
})

test('rows source comes from the server stage-1 meta', () => {
  assert.equal(displayedToScanSource(scanResultSourceName({ stage1Source: 'leading-groups-top12' })), 'groups')
  assert.equal(displayedToScanSource(scanResultSourceName({ stage1Source: 'leading-themes-top12' })), 'themes')
  assert.equal(displayedToScanSource(scanResultSourceName({ stage1Source: 'yahoo' })), null)
})
