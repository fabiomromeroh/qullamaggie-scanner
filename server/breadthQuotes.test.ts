import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChartQuote } from '../src/lib/breadth.ts'
import { breadthQuotesFrom, getBreadthQuotes, getBreadthQuotesVersion, resetBreadthMemory, type BreadthResult } from './breadthJob.ts'

function quote(ticker: string): ChartQuote {
  return {
    ticker,
    price: 10,
    prevClose: 9,
    changePct: 11.11,
    dollarVolume20: 1_000_000,
    barDate: '2026-06-01',
  }
}

test('getBreadthQuotes memoizes the quote map by result identity', () => {
  const first = getBreadthQuotes()
  const second = getBreadthQuotes()
  assert.equal(first, second)
  if (first && second) assert.equal(first.quotes, second.quotes)

  const result = {
    version: 1 as const,
    generatedAt: '2026-06-01T00:00:00.000Z',
    runtimeMs: 1,
    requests: 1,
    tickers: 2,
    failed: 0,
    rules: {} as BreadthResult['rules'],
    rows: [],
    quotes: [quote('BBB'), quote('AAA')],
    source: 'yahoo' as const,
  }
  const view = breadthQuotesFrom(result)
  const again = breadthQuotesFrom(result)
  assert.ok(view)
  assert.equal(view, again)
  assert.equal(view!.quotes, again!.quotes)
  assert.equal(view!.quotes.get('AAA')?.price, 10)
  assert.equal(view!.generatedAt, result.generatedAt)

  const rebuilt = breadthQuotesFrom({ ...result, quotes: [quote('AAA')] })
  assert.notEqual(rebuilt, view)
  assert.equal(breadthQuotesFrom({ ...result, quotes: [] }), null)
  assert.equal(breadthQuotesFrom(null), null)
})

test('breadth quote version bumps only when the in-memory result is replaced', () => {
  const first = getBreadthQuotesVersion()
  const quotes = getBreadthQuotes()
  assert.equal(getBreadthQuotes(), quotes)
  assert.equal(getBreadthQuotesVersion(), first)
  resetBreadthMemory()
  const replaced = getBreadthQuotesVersion()
  assert.ok(replaced > first)
  assert.equal(getBreadthQuotesVersion(), replaced)
})
