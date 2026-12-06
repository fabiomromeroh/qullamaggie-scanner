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

test('full-scan scoring keeps a below-200 name and skips intraday RVOL for it', async () => {
  const intradaySymbols: string[][] = []
  const earningsCalls: string[][] = []
  const premarketSymbols: string[][] = []
  const result = await scoreTickers(['BELOW', 'ABOVE', 'SHORT'], {
    intradayRvol: true,
    loadSnapshot: async (symbol) => {
      if (symbol === 'BELOW') return snapshot(symbol, 50, 220)
      if (symbol === 'ABOVE') return snapshot(symbol, 150, 220)
      return snapshot(symbol, 100, 40)
    },
    loadIntradayRvol: async (symbols) => {
      intradaySymbols.push([...symbols])
      return new Map(symbols.map((symbol) => [symbol, { rvolTod: 2.2 }]))
    },
    loadEarnings: async (symbols) => {
      earningsCalls.push([...symbols])
      return symbols.map((symbol) => ({ symbol, earningsDate: null }))
    },
    loadPremarket: async (inputs) => {
      premarketSymbols.push(inputs.map((row) => row.symbol))
      return {
        quotes: new Map(),
        meta: {
          attempted: inputs.length,
          gapOk: 0,
          volumeOk: 0,
          failed: 0,
          http429: 0,
          source: 'yahoo-chart+nasdaq',
          sessionDate: null,
          live: false,
          durationMs: 0,
          volumeDateAssumed: 0,
        },
      }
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
  assert.equal(below.rvolSource, 'daily')
  assert.equal(below.rvolTod, null)
  assert.equal(above.aboveSma200, true)
  assert.equal(above.aboveSma50, true)
  assert.equal(above.rvolSource, 'tod')
  assert.equal(above.rvolTod, 2.2)
  assert.deepEqual(intradaySymbols, [['ABOVE']])
  assert.deepEqual(premarketSymbols, [['ABOVE']])
  assert.equal(below.pmGapPct, null)
  assert.equal(below.pmVolume, null)
  assert.equal(above.pmGapPct, null)
  assert.equal(above.pmLive, null)
  assert.equal(result.intradayRvol?.tod, 1)
  assert.equal(result.intradayRvol?.daily, 1)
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
