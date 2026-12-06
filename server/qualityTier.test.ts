import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KYLE_SCORE_CONFIG, kyleScoreHeuristic } from '../src/lib/metrics.ts'
import { DEFAULT_FILTERS, GROUP_VIEW_DEFAULT_FILTERS } from '../src/types/index.ts'
import { passesFilters } from '../src/lib/ideaFilters.ts'
import type { TradingIdea } from '../src/types/index.ts'

test('kyleScore points add from the exported constants and clamp at 5', () => {
  const bare = {
    aboveSma200: true,
    aboveSma50: false,
    aboveSma10: false,
    aboveSma20: false,
    pctFrom52wHigh: -40,
    rvol: 0.5,
    adrPct: 1,
    priorRunPct: 0,
  }
  assert.equal(kyleScoreHeuristic(bare), KYLE_SCORE_CONFIG.base)
  assert.equal(
    kyleScoreHeuristic({ ...bare, aboveSma200: false }),
    KYLE_SCORE_CONFIG.below200Score,
  )

  const withSma = kyleScoreHeuristic({ ...bare, aboveSma50: true, aboveSma20: true, aboveSma10: true })
  const smaPoints =
    KYLE_SCORE_CONFIG.base +
    KYLE_SCORE_CONFIG.aboveSma50 +
    KYLE_SCORE_CONFIG.aboveSma20 +
    KYLE_SCORE_CONFIG.aboveSma10
  assert.equal(withSma, Math.round(smaPoints * 100) / 100)

  const withRvol = kyleScoreHeuristic({ ...bare, rvol: KYLE_SCORE_CONFIG.rvolHigh })
  assert.equal(
    withRvol,
    Math.round((KYLE_SCORE_CONFIG.base + KYLE_SCORE_CONFIG.rvolHighPoints) * 100) / 100,
  )
  const midRvol = kyleScoreHeuristic({ ...bare, rvol: KYLE_SCORE_CONFIG.rvolMid })
  assert.equal(
    midRvol,
    Math.round((KYLE_SCORE_CONFIG.base + KYLE_SCORE_CONFIG.rvolMidPoints) * 100) / 100,
  )

  const stacked = kyleScoreHeuristic({
    aboveSma200: true,
    aboveSma50: true,
    aboveSma10: true,
    aboveSma20: true,
    pctFrom52wHigh: -KYLE_SCORE_CONFIG.nearHighPct,
    rvol: KYLE_SCORE_CONFIG.rvolHigh,
    adrPct: KYLE_SCORE_CONFIG.adrMin,
    priorRunPct: KYLE_SCORE_CONFIG.priorRunHigh,
  })
  assert.equal(stacked, KYLE_SCORE_CONFIG.clampMax)
  assert.ok(stacked <= KYLE_SCORE_CONFIG.clampMax)
  assert.ok(stacked >= KYLE_SCORE_CONFIG.clampMin)
})

test('default Ext50 is 5 on the scan and 4 in group view', () => {
  assert.equal(DEFAULT_FILTERS.maxExtensionAdr50, 5)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, 4)
  assert.equal(DEFAULT_FILTERS.requireAbove200, true)
  assert.equal(DEFAULT_FILTERS.requireSma50, true)
  const row = {
    extensionAdr50: 5.01,
    aboveSma50: true,
    aboveSma200: true,
    earningsStatus: 'clear',
    catalyst: null,
    rvol: 1,
    pctFrom52wHigh: -1,
    aboveSma10: true,
    aboveSma20: true,
    ticker: 'AAA',
    name: 'A',
    groupName: 'G',
    adrPct: 4,
    avgDollarVol: 100_000_000,
  } as TradingIdea
  assert.equal(passesFilters(row, DEFAULT_FILTERS), false)
  assert.equal(passesFilters({ ...row, extensionAdr50: 5 }, DEFAULT_FILTERS), true)
  assert.equal(passesFilters({ ...row, extensionAdr50: null }, DEFAULT_FILTERS), true)
})
