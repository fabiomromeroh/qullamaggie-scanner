import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scoreTickers } from './scanEngine.ts'
import type { SymbolSnapshot } from './marketProxy.ts'
import { isCatalystCandidate } from './catalystService.ts'
import { passesFilters } from '../src/lib/ideaFilters.ts'
import { DEFAULT_FILTERS } from '../src/types/index.ts'

function snapshot(symbol: string, price: number, bars: number): SymbolSnapshot {
  const daily: SymbolSnapshot['bars'] = []
  for (let i = 0; i < bars; i++) {
    const close = 100
    daily.push({
      t: 1_700_000_000 + i * 86_400,
      o: close,
      h: 102,
      l: 98,
      c: close,
      v: 2_000_000,
    })
  }
  return {
    symbol,
    name: symbol,
    price,
    prevClose: 100,
    bars: daily,
    provider: 'yahoo',
  }
}

function sessionPrintKey(key: string): boolean {
  const lower = key.toLowerCase()
  if (lower.startsWith('pm')) return true
  if (lower.startsWith('open') && lower.includes('gap')) return true
  if (lower.includes('pre' + 'market')) return true
  return false
}

function walkKeys(value: unknown, hit: string[], seen: Set<object>): void {
  if (!value || typeof value !== 'object') return
  if (seen.has(value as object)) return
  seen.add(value as object)
  if (Array.isArray(value)) {
    for (const item of value) walkKeys(item, hit, seen)
    return
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (sessionPrintKey(key)) hit.push(key)
    walkKeys(child, hit, seen)
  }
}

test('full-scan scoring keeps a below-200 name and scores names above both SMAs', async () => {
  const earningsCalls: string[][] = []
  const result = await scoreTickers(['BELOW', 'ABOVE', 'SHORT'], {
    loadSnapshot: async (symbol) => {
      if (symbol === 'BELOW') return snapshot(symbol, 50, 220)
      if (symbol === 'ABOVE') return snapshot(symbol, 150, 220)
      return snapshot(symbol, 100, 40)
    },
    loadEarnings: async (symbols) => {
      earningsCalls.push([...symbols])
      return symbols.map((symbol) => ({ symbol, earningsDate: null }))
    },
  })

  assert.deepEqual(
    result.failed.map((row) => row.ticker),
    ['SHORT'],
  )
  assert.equal(result.belowSma200Count, 1)
  const below = result.ideas.find((idea) => idea.ticker === 'BELOW')
  const above = result.ideas.find((idea) => idea.ticker === 'ABOVE')
  assert.ok(below && above)
  assert.equal(below.aboveSma200, false)
  assert.equal(below.aboveSma50, false)
  assert.equal(above.aboveSma200, true)
  assert.equal(above.aboveSma50, true)
  assert.equal(typeof above.rvol, 'number')
  assert.ok(above.rvol > 0)
  assert.equal(above.rvol, below.rvol)
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'pre' + 'market'), false)
  assert.ok(earningsCalls.length === 1)
  assert.deepEqual([...earningsCalls[0]!].sort(), ['ABOVE', 'BELOW'])
  assert.equal('bars' in below, false)
  const bytes = Buffer.byteLength(JSON.stringify(below))
  console.log(JSON.stringify({ syntheticIdeaBytes: bytes, sparklinePoints: below.sparkline.length }))
  assert.ok(bytes < 20_000, `idea payload ${bytes} bytes`)

  assert.equal(passesFilters(below, DEFAULT_FILTERS), false)
  assert.equal(
    passesFilters(below, { ...DEFAULT_FILTERS, requireAbove200: false, requireSma50: false }),
    true,
  )
  assert.equal(
    passesFilters(below, { ...DEFAULT_FILTERS, requireAbove200: false }),
    false,
  )
  assert.equal(
    isCatalystCandidate({ ...below, rvol: 9, dayPct: 8, tightConsolidation: true }),
    false,
  )
  assert.equal(isCatalystCandidate({ ...above, rvol: 2, tightConsolidation: false }), true)
})

test('a scored idea and its payload have no session-print keys', async () => {
  const result = await scoreTickers(['ABOVE'], {
    loadSnapshot: async (symbol) => snapshot(symbol, 150, 220),
    loadEarnings: async (symbols) => symbols.map((symbol) => ({ symbol, earningsDate: null })),
  })
  const idea = result.ideas.find((row) => row.ticker === 'ABOVE')
  assert.ok(idea)
  const hits: string[] = []
  walkKeys(result, hits, new Set())
  assert.deepEqual(hits, [])
  const encoded = JSON.stringify(result)
  assert.equal(encoded.toLowerCase().includes('"' + 'pm'), false)
  assert.equal(encoded.includes('"open' + 'Gap'), false)
  assert.equal(encoded.toLowerCase().includes('pre' + 'market'), false)
  assert.equal(encoded.toLowerCase().includes('pre' + '-market'), false)
})
