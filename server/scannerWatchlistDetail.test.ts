import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { PulseIdeaResolution, PulseLookupState } from '../src/lib/pulseIdea.ts'
import { resolveScannerDetail } from '../src/lib/scannerDetail.ts'
import type { TradingIdea } from '../src/types/index.ts'

function idea(ticker: string, extra: Partial<TradingIdea> = {}): TradingIdea {
  return { ticker, name: extra.name ?? ticker, ...extra } as TradingIdea
}

const idle: PulseIdeaResolution = { kind: 'loading', ticker: '', idea: null }

test('an off-scan watchlist ticker opens the sheet while metrics load', () => {
  const loading = resolveScannerDetail({
    selectedTicker: 'amd',
    selectedIdea: null,
    lookup: { kind: 'loading', ticker: 'AMD', idea: null },
  })
  assert.deepEqual(loading, {
    open: true,
    idea: null,
    status: 'loading',
    pendingTicker: 'AMD',
  })
})

test('a lookup hit is marked outsideScan and keeps only the returned fields', () => {
  const looked = idea('AMD', { name: 'Advanced Micro Devices' })
  const resolved = resolveScannerDetail({
    selectedTicker: 'amd',
    selectedIdea: null,
    lookup: { kind: 'lookup', ticker: 'AMD', idea: looked },
  })
  assert.equal(resolved.open, true)
  assert.equal(resolved.status, 'ready')
  if (resolved.open !== true || resolved.status !== 'ready') {
    assert.fail('lookup hit should open with metrics')
  }
  assert.equal(resolved.idea.outsideScan, true)
  assert.equal(resolved.idea.name, 'Advanced Micro Devices')
  assert.equal(resolved.idea.price, undefined)
  assert.notEqual(resolved.idea, looked)

  const flagged = idea('SMCI', { outsideScan: true, price: 42 })
  const again = resolveScannerDetail({
    selectedTicker: 'SMCI',
    selectedIdea: null,
    lookup: { kind: 'lookup', ticker: 'SMCI', idea: flagged },
  })
  assert.equal(again.open, true)
  assert.equal(again.status, 'ready')
  if (again.open !== true || again.status !== 'ready') {
    assert.fail('flagged lookup should keep the same idea')
  }
  assert.equal(again.idea, flagged)
  assert.equal(again.idea.price, 42)
})

test('a failed lookup stays open with no invented metrics', () => {
  for (const status of ['not-found', 'error'] as const) {
    const lookup: PulseLookupState = { symbol: 'ZZZZ', status, idea: null }
    assert.equal(lookup.idea, null)
  }
  const resolved = resolveScannerDetail({
    selectedTicker: 'zzzz',
    selectedIdea: null,
    lookup: { kind: 'unavailable', ticker: 'ZZZZ', idea: null },
  })
  assert.deepEqual(resolved, {
    open: true,
    idea: null,
    status: 'unavailable',
    pendingTicker: 'ZZZZ',
  })
})

test('a scan row wins over a lookup, including after an off-scan ticker', () => {
  const row = idea('NVDA', { name: 'NVIDIA', price: 100, outsideScan: true, searchOverride: true })
  const other = idea('NVDA', { name: 'Not this', price: 1 })
  const resolved = resolveScannerDetail({
    selectedTicker: 'NVDA',
    selectedIdea: row,
    lookup: { kind: 'lookup', ticker: 'NVDA', idea: other },
  })
  assert.equal(resolved.open, true)
  assert.equal(resolved.status, 'ready')
  if (resolved.open !== true || resolved.status !== 'ready') {
    assert.fail('scan row should stay the selected idea')
  }
  assert.equal(resolved.idea, row)
  assert.equal(resolved.idea.name, 'NVIDIA')
  assert.equal(resolved.idea.price, 100)
})

test('a dashboard scan hit is not relabeled outsideScan', () => {
  const scan = idea('AMD', { name: 'Advanced Micro Devices', price: 80 })
  const resolved = resolveScannerDetail({
    selectedTicker: 'AMD',
    selectedIdea: null,
    lookup: { kind: 'scan', ticker: 'AMD', idea: scan },
  })
  assert.equal(resolved.open, true)
  assert.equal(resolved.status, 'ready')
  if (resolved.open !== true || resolved.status !== 'ready') {
    assert.fail('dashboard scan hit should pass through')
  }
  assert.equal(resolved.idea, scan)
  assert.equal(resolved.idea.outsideScan, undefined)
})

test('a lookup for a different symbol does not fill the open ticker', () => {
  const other = idea('NVDA', { price: 100 })
  const resolved = resolveScannerDetail({
    selectedTicker: 'AMD',
    selectedIdea: null,
    lookup: { kind: 'lookup', ticker: 'NVDA', idea: other },
  })
  assert.deepEqual(resolved, {
    open: true,
    idea: null,
    status: 'loading',
    pendingTicker: 'AMD',
  })
})

test('no ticker leaves the sheet closed', () => {
  assert.deepEqual(
    resolveScannerDetail({ selectedTicker: null, selectedIdea: null, lookup: idle }),
    { open: false },
  )
  assert.deepEqual(
    resolveScannerDetail({ selectedTicker: '   ', selectedIdea: null, lookup: idle }),
    { open: false },
  )
})

test('the scanner sheet opens for a watchlist ticker that is not a selectedIdea', () => {
  const scanner = readFileSync('src/modules/ScannerModule.tsx', 'utf8')
  const sheet = readFileSync('src/components/SplitDetailSheet.tsx', 'utf8')
  const watchlist = readFileSync('src/components/WatchlistPanel.tsx', 'utf8')
  const hook = readFileSync('src/hooks/usePulseIdea.ts', 'utf8')

  assert.match(scanner, /usePulseIdea\(lookupTicker\)/)
  assert.match(scanner, /resolveScannerDetail/)
  assert.match(scanner, /selectedIdea \|\| !selectedTicker \? null : selectedTicker/)
  assert.match(scanner, /\{detail\.open \?/)
  assert.doesNotMatch(scanner, /\{selectedIdea \?/)
  assert.match(scanner, /pendingTicker=\{detail\.pendingTicker\}/)
  assert.match(scanner, /detailStatus=\{detail\.status === 'ready' \? undefined : detail\.status\}/)
  assert.match(scanner, /ideas=\{orderedIdeas\}/)
  assert.match(scanner, /onClose=\{\(\) => setSelectedTicker\(null\)\}/)
  assert.match(scanner, /onSelect=\{setSelectedTicker\}/)
  assert.match(scanner, /onTogglePin=\{userWatchlist\.toggle\}/)
  assert.match(scanner, /onRemove=\{userWatchlist\.remove\}/)
  assert.doesNotMatch(scanner, /fetchIdeaBySymbol/)
  assert.doesNotMatch(scanner, /placement="dock"/)
  assert.match(watchlist, /onSelect\(ticker\)/)
  assert.match(hook, /fetchIdeaBySymbol/)
  assert.match(hook, /outsideScan: true/)
  assert.match(hook, /peekClientIdeaLookup/)
  assert.match(sheet, /Loading metrics…/)
  assert.match(sheet, /Metrics unavailable/)
  assert.match(sheet, /idea\?\.outsideScan/)
  assert.match(sheet, /outside scanned groups/)
  assert.match(sheet, /pendingTicker/)
})
