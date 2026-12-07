import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  SCAN_CACHE_SCHEMA,
  beginScanLock,
  endScanLock,
  getScanRuntimeStatus,
  isScanRunning,
  setScanCacheAfterLoad,
} from './scanCache.ts'

function writeCache(path: string, asOf: string, stage1Count: number): void {
  writeFileSync(
    path,
    JSON.stringify({ asOf, ideas: [{ ticker: 'AAA' }], meta: { schemaVersion: SCAN_CACHE_SCHEMA, stage1Count } }),
  )
}

test('scan status reads the cache file once while it is unchanged and skips the overlay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qm-scan-status-'))
  const path = join(dir, 'scan-cache.json')
  process.env.SCAN_CACHE_PATH = path
  let overlays = 0
  setScanCacheAfterLoad(() => {
    overlays += 1
  })
  try {
    writeCache(path, '2026-12-07T21:00:00.000Z', 10)
    for (let i = 0; i < 50; i++) {
      const s = getScanRuntimeStatus()
      assert.equal(s.hasCache, true)
      assert.equal(s.stage1Count, 10)
    }
    assert.equal(overlays, 0)
    // A rewrite (different size) is picked up.
    writeCache(path, '2026-12-07T22:00:00.000Z', 1234)
    assert.equal(getScanRuntimeStatus().stage1Count, 1234)
    assert.equal(getScanRuntimeStatus().cacheAsOf, '2026-12-07T22:00:00.000Z')
  } finally {
    setScanCacheAfterLoad(null)
    delete process.env.SCAN_CACHE_PATH
  }
})

test('isScanRunning follows the scan lock without touching the cache', () => {
  assert.equal(isScanRunning(), false)
  assert.equal(beginScanLock(), true)
  assert.equal(isScanRunning(), true)
  endScanLock(null)
  assert.equal(isScanRunning(), false)
})
