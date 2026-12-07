import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { CATALYST_FETCH } from './catalystService.ts'
import { extensionAdr50Tone } from '../src/lib/extensionAdr.ts'
import {
  ideaHasCatalyst,
  ideaMatchesSearch,
  isEarningsFilterActive,
  passesEarningsStatuses,
  passesFilters,
  passesHasCatalyst,
  passesMaxExtension,
  passesMaxPctFromHigh,
  passesMinAdrPct,
  passesMinAvgDollarVol,
  passesMinRvol,
  passesRequiredFlag,
  requireAbove200On,
  showAllGroupFilters,
  type FilterableIdea,
} from '../src/lib/ideaFilters.ts'
import {
  LIQUIDITY_AVG_VOL_FLOOR,
  LIQUIDITY_DOLLAR_VOL_FLOOR,
  LIQUIDITY_PRICE_FLOOR,
  liquidityRowFromIdea,
  passesLiquidityFilters,
  readAvgDollarVol,
  type LiquidityFilters,
} from '../src/lib/liquidityFilters.ts'
import {
  DEFAULT_GOOD_RVOL,
  HIGHLIGHT_METRIC_IDS,
  activeDollarVolFloor,
  isFilterActive,
  metricHighlightSurfaceClass,
  metricHighlightTone,
  metricHighlights,
  type HighlightMetricId,
  type HighlightTone,
  type HighlightableIdea,
} from '../src/lib/metricHighlights.ts'
import { KYLE_SCORE_CONFIG } from '../src/lib/metrics.ts'
import {
  ALL_EARNINGS_STATUSES,
  DEFAULT_FILTERS,
  DEFAULT_MIN_ADR_PCT,
  DEFAULT_MIN_AVG_DOLLAR_VOL,
  GROUP_VIEW_DEFAULT_FILTERS,
  type IdeaFilters,
} from '../src/types/index.ts'

const liqOff: LiquidityFilters = { priceGt5: false, avgVol100k: false, dollarVol20m: false }
const liqOn: LiquidityFilters = { priceGt5: true, avgVol100k: true, dollarVol20m: true }

function row(partial: Record<string, unknown> = {}): FilterableIdea & HighlightableIdea {
  return {
    ticker: 'AAA',
    name: 'Aaa Corp',
    groupId: 'semiconductors',
    groupName: 'Semiconductors',
    price: 20,
    avgVolume: 1_000_000,
    aboveSma200: true,
    aboveSma50: true,
    aboveSma10: true,
    aboveSma20: true,
    tightConsolidation: true,
    rvol: 2,
    avgDollarVol: 100_000_000,
    dollarVolume: 100_000_000,
    pctFrom52wHigh: -1,
    extensionAdr50: 1,
    adrPct: 5,
    earningsStatus: 'clear',
    catalyst: 'Headline',
    hasCatalyst: true,
    catalystStatus: 'checked',
    characteristics: [],
    ...partial,
  } as FilterableIdea & HighlightableIdea
}

function open(partial: Partial<IdeaFilters> = {}): IdeaFilters {
  return { ...showAllGroupFilters(), ...partial }
}

function tone(
  id: HighlightMetricId,
  idea: FilterableIdea & HighlightableIdea,
  filters: IdeaFilters,
  liquidity: LiquidityFilters = liqOff,
): HighlightTone {
  return metricHighlightTone(id, idea, filters, liquidity)
}

function keeps(
  idea: FilterableIdea & HighlightableIdea,
  filters: IdeaFilters,
  liquidity: LiquidityFilters = liqOff,
): boolean {
  return passesFilters(idea, filters, { liquidity, groupView: true })
}

test('two greens: active pass is stronger than default-good', () => {
  const active = metricHighlightSurfaceClass('active')
  const pale = metricHighlightSurfaceClass('default')
  assert.match(active, /bg-terminal-green\/15/)
  assert.match(active, /border-terminal-green\/30/)
  assert.match(pale, /bg-terminal-green\/5/)
  assert.notEqual(active, pale)
  assert.match(metricHighlightSurfaceClass('fail'), /bg-terminal-red-dim/)
  assert.match(metricHighlightSurfaceClass('alert'), /bg-terminal-amber-dim/)
})

test('active ADR pass, inclusive threshold, and unknown ADR stays uncoloured', () => {
  const on = open({ minAdrPct: 4 })
  assert.equal(isFilterActive('adrPct', on, liqOff), true)
  assert.equal(tone('adrPct', row({ adrPct: 7 }), on), 'active')
  assert.equal(keeps(row({ adrPct: 7 }), on), true)
  assert.equal(tone('adrPct', row({ adrPct: 4 }), on), 'active')
  assert.equal(passesMinAdrPct(row({ adrPct: 4 }), 4), true)
  assert.equal(keeps(row({ adrPct: 4 }), on), true)
  assert.equal(tone('adrPct', row({ adrPct: 3.99 }), on), 'none')
  assert.equal(keeps(row({ adrPct: 3.99 }), on), false)

  const off = open({ minAdrPct: null })
  assert.equal(isFilterActive('adrPct', off, liqOff), false)
  assert.equal(tone('adrPct', row({ adrPct: DEFAULT_MIN_ADR_PCT }), off), 'default')
  assert.equal(tone('adrPct', row({ adrPct: DEFAULT_MIN_ADR_PCT - 0.01 }), off), 'none')
  assert.equal(keeps(row({ adrPct: 1 }), off), true)

  for (const adrPct of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    const idea = row({ adrPct: adrPct as number })
    assert.equal(tone('adrPct', idea, on), 'none', String(adrPct))
    assert.equal(keeps(idea, on), true, String(adrPct))
    assert.equal(tone('adrPct', idea, off), 'none', String(adrPct))
  }
})

test('dollar volume uses the stricter floor, and unknown volume is uncoloured', () => {
  assert.equal(DEFAULT_MIN_AVG_DOLLAR_VOL, 30_000_000)
  assert.equal(LIQUIDITY_DOLLAR_VOL_FLOOR, 20_000_000)

  const bothHigh = open({ minAvgDollarVol: 50_000_000 })
  assert.deepEqual(activeDollarVolFloor(bothHigh, liqOn), { active: true, floor: 50_000_000 })
  assert.equal(tone('dolVol', row({ avgDollarVol: 40_000_000, dollarVolume: 40_000_000 }), bothHigh, liqOn), 'none')
  assert.equal(keeps(row({ avgDollarVol: 40_000_000 }), bothHigh, liqOn), false)
  assert.equal(tone('dolVol', row({ avgDollarVol: 60_000_000, dollarVolume: 60_000_000 }), bothHigh, liqOn), 'active')
  assert.equal(keeps(row({ avgDollarVol: 60_000_000 }), bothHigh, liqOn), true)

  const bothLow = open({ minAvgDollarVol: 10_000_000 })
  assert.deepEqual(activeDollarVolFloor(bothLow, liqOn), { active: true, floor: LIQUIDITY_DOLLAR_VOL_FLOOR })
  assert.equal(tone('dolVol', row({ avgDollarVol: 15_000_000, dollarVolume: 15_000_000 }), bothLow, liqOn), 'none')
  assert.equal(keeps(row({ avgDollarVol: 15_000_000 }), bothLow, liqOn), false)
  assert.equal(tone('dolVol', row({ avgDollarVol: 25_000_000, dollarVolume: 25_000_000 }), bothLow, liqOn), 'active')
  assert.equal(keeps(row({ avgDollarVol: 25_000_000 }), bothLow, liqOn), true)

  const onlyMin = open({ minAvgDollarVol: 10_000_000 })
  assert.deepEqual(activeDollarVolFloor(onlyMin, liqOff), { active: true, floor: 10_000_000 })
  assert.equal(tone('dolVol', row({ avgDollarVol: 15_000_000, dollarVolume: 15_000_000 }), onlyMin, liqOff), 'active')
  assert.equal(keeps(row({ avgDollarVol: 15_000_000 }), onlyMin, liqOff), true)

  const onlyToggle = open({ minAvgDollarVol: 0 })
  assert.deepEqual(activeDollarVolFloor(onlyToggle, { ...liqOff, dollarVol20m: true }), {
    active: true,
    floor: LIQUIDITY_DOLLAR_VOL_FLOOR,
  })
  assert.equal(
    tone('dolVol', row({ avgDollarVol: 20_000_000, dollarVolume: 20_000_000 }), onlyToggle, { ...liqOff, dollarVol20m: true }),
    'active',
  )
  assert.equal(
    tone('dolVol', row({ avgDollarVol: 19_999_999, dollarVolume: 19_999_999 }), onlyToggle, { ...liqOff, dollarVol20m: true }),
    'none',
  )
  assert.equal(keeps(row({ avgDollarVol: 19_999_999 }), onlyToggle, { ...liqOff, dollarVol20m: true }), false)

  const neither = open({ minAvgDollarVol: 0 })
  assert.equal(isFilterActive('dolVol', neither, liqOff), false)
  assert.deepEqual(activeDollarVolFloor(neither, liqOff), { active: false, floor: DEFAULT_MIN_AVG_DOLLAR_VOL })
  assert.equal(tone('dolVol', row({ avgDollarVol: 30_000_000, dollarVolume: 30_000_000 }), neither, liqOff), 'default')
  assert.equal(tone('dolVol', row({ avgDollarVol: 29_999_999, dollarVolume: 29_999_999 }), neither, liqOff), 'none')
  assert.equal(keeps(row({ avgDollarVol: 1 }), neither, liqOff), true)

  const missing = row({ avgDollarVol: undefined, dollarVolume: undefined })
  assert.equal(readAvgDollarVol(missing), null)
  assert.equal(tone('dolVol', missing, bothHigh, liqOn), 'none')
  assert.equal(keeps(missing, bothHigh, liqOn), true)
  assert.equal(tone('dolVol', missing, neither, liqOff), 'none')

  const alias = row({ avgDollarVol: undefined, dollarVolume: 80_000_000 })
  assert.equal(readAvgDollarVol(alias), 80_000_000)
  assert.equal(tone('dolVol', alias, open({ minAvgDollarVol: 50_000_000 }), liqOff), 'active')
})

test('price and average-volume liquidity floors, unknown kept and uncoloured', () => {
  assert.equal(LIQUIDITY_PRICE_FLOOR, 5)
  assert.equal(LIQUIDITY_AVG_VOL_FLOOR, 100_000)
  const priceOn = { ...liqOff, priceGt5: true }
  assert.equal(tone('price', row({ price: 5.01 }), open(), priceOn), 'active')
  assert.equal(keeps(row({ price: 5.01 }), open(), priceOn), true)
  assert.equal(tone('price', row({ price: 5 }), open(), priceOn), 'none')
  assert.equal(keeps(row({ price: 5 }), open(), priceOn), false)
  assert.equal(tone('price', row({ price: null }), open(), priceOn), 'none')
  assert.equal(keeps(row({ price: null }), open(), priceOn), true)
  assert.equal(isFilterActive('price', open(), liqOff), false)
  assert.equal(tone('price', row({ price: 10 }), open(), liqOff), 'default')
  assert.equal(tone('price', row({ price: 4 }), open(), liqOff), 'none')
  assert.equal(tone('price', row({ price: Number.NaN }), open(), priceOn), 'none')

  const volOn = { ...liqOff, avgVol100k: true }
  assert.equal(tone('avgVol', row({ avgVolume: 100_001 }), open(), volOn), 'active')
  assert.equal(keeps(row({ avgVolume: 100_001 }), open(), volOn), true)
  assert.equal(tone('avgVol', row({ avgVolume: 100_000 }), open(), volOn), 'none')
  assert.equal(keeps(row({ avgVolume: 100_000 }), open(), volOn), false)
  assert.equal(tone('avgVol', row({ avgVolume: null, price: null, avgDollarVol: null, dollarVolume: null }), open(), volOn), 'none')
  assert.equal(keeps(row({ avgVolume: null, price: null, avgDollarVol: null, dollarVolume: null }), open(), volOn), true)
  const derivedPass = row({ avgVolume: null, price: 20, avgDollarVol: 3_000_000, dollarVolume: 3_000_000 })
  assert.equal(liquidityRowFromIdea(derivedPass).avgVolume, 150_000)
  assert.equal(tone('avgVol', derivedPass, open({ minAvgDollarVol: 0 }), volOn), 'active')
  const derivedFail = row({ avgVolume: null, price: 20, avgDollarVol: 1_000_000, dollarVolume: 1_000_000 })
  assert.equal(tone('avgVol', derivedFail, open({ minAvgDollarVol: 0 }), volOn), 'none')
  assert.equal(keeps(derivedFail, open({ minAvgDollarVol: 0 }), volOn), false)
  assert.equal(tone('avgVol', row({ avgVolume: 500_000 }), open(), liqOff), 'default')
  assert.equal(tone('avgVol', row({ avgVolume: 50_000 }), open(), liqOff), 'none')
})

test('min RVOL 0 is inactive; default-good uses the 1.5 score and catalyst cutoff', () => {
  assert.equal(DEFAULT_GOOD_RVOL, KYLE_SCORE_CONFIG.rvolHigh)
  assert.equal(DEFAULT_GOOD_RVOL, 1.5)
  assert.equal(CATALYST_FETCH.rvolMin, KYLE_SCORE_CONFIG.rvolHigh)
  assert.equal(isFilterActive('rvol', open({ minRvol: 0 }), liqOff), false)
  assert.equal(isFilterActive('rvol', DEFAULT_FILTERS, liqOff), false)
  assert.equal(tone('rvol', row({ rvol: 1.5 }), open({ minRvol: 0 })), 'default')
  assert.equal(tone('rvol', row({ rvol: 1.49 }), open({ minRvol: 0 })), 'none')
  assert.equal(keeps(row({ rvol: 0.2 }), open({ minRvol: 0 })), true)

  const on = open({ minRvol: 2 })
  assert.equal(isFilterActive('rvol', on, liqOff), true)
  assert.equal(tone('rvol', row({ rvol: 2 }), on), 'active')
  assert.equal(keeps(row({ rvol: 2 }), on), true)
  assert.equal(tone('rvol', row({ rvol: 1.99 }), on), 'none')
  assert.equal(keeps(row({ rvol: 1.99 }), on), false)
  const unknown = row({ rvol: Number.NaN })
  assert.equal(tone('rvol', unknown, on), 'none')
  assert.equal(keeps(unknown, on), true)
})

test('extension highlight follows the filter, not the 2/4 ADR chip heuristic', () => {
  assert.equal(DEFAULT_FILTERS.maxExtensionAdr50, 5)
  assert.equal(extensionAdr50Tone(4.5), 'red')
  const on = open({ maxExtensionAdr50: 5 })
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 4.5 }), on), 'active')
  assert.equal(keeps(row({ extensionAdr50: 4.5 }), on), true)
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 5 }), on), 'active')
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: -0.4 }), on), 'active')
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 5.01 }), on), 'fail')
  assert.equal(keeps(row({ extensionAdr50: 5.01 }), on), false)

  const off = open({ maxExtensionAdr50: null })
  assert.equal(isFilterActive('extensionAdr50', off, liqOff), false)
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 4.5 }), off), 'default')
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 5 }), off), 'default')
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 5.01 }), off), 'fail')
  assert.equal(keeps(row({ extensionAdr50: 5.01 }), off), true)
  for (const extensionAdr50 of [null, undefined, Number.NaN]) {
    const idea = row({ extensionAdr50: extensionAdr50 as number | null })
    assert.equal(tone('extensionAdr50', idea, on), 'none', String(extensionAdr50))
    assert.equal(keeps(idea, on), true, String(extensionAdr50))
  }

  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, 4)
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 4.5 }), GROUP_VIEW_DEFAULT_FILTERS, liqOff), 'fail')
  assert.equal(tone('extensionAdr50', row({ extensionAdr50: 4 }), GROUP_VIEW_DEFAULT_FILTERS, liqOff), 'active')
})

test('near highs has no default-good colour when the filter is Any', () => {
  const off = open({ maxPctFromHigh: null })
  assert.equal(isFilterActive('pctFrom52wHigh', off, liqOff), false)
  assert.equal(tone('pctFrom52wHigh', row({ pctFrom52wHigh: -1 }), off), 'none')
  assert.equal(tone('pctFrom52wHigh', row({ pctFrom52wHigh: 0 }), off), 'none')

  const on = open({ maxPctFromHigh: 5 })
  assert.equal(tone('pctFrom52wHigh', row({ pctFrom52wHigh: -5 }), on), 'active')
  assert.equal(keeps(row({ pctFrom52wHigh: -5 }), on), true)
  assert.equal(tone('pctFrom52wHigh', row({ pctFrom52wHigh: -5.01 }), on), 'none')
  assert.equal(keeps(row({ pctFrom52wHigh: -5.01 }), on), false)
  assert.equal(tone('pctFrom52wHigh', row({ pctFrom52wHigh: 2 }), on), 'active')
  const missing = row({ pctFrom52wHigh: undefined as unknown as number })
  assert.equal(tone('pctFrom52wHigh', missing, on), 'none')
  assert.equal(keeps(missing, on), true)
  const nan = row({ pctFrom52wHigh: Number.NaN })
  assert.equal(tone('pctFrom52wHigh', nan, on), 'none')
})

test('below the 200 SMA is a hard fail; other SMA chips are default-good only when above', () => {
  const on = open({ requireAbove200: true })
  assert.equal(tone('pctAboveSma200', row({ aboveSma200: true }), on), 'active')
  assert.equal(keeps(row({ aboveSma200: true }), on), true)
  assert.equal(tone('pctAboveSma200', row({ aboveSma200: false }), on), 'fail')
  assert.equal(keeps(row({ aboveSma200: false }), on), false)

  const off = open({ requireAbove200: false })
  assert.equal(isFilterActive('pctAboveSma200', off, liqOff), false)
  assert.equal(tone('pctAboveSma200', row({ aboveSma200: true }), off), 'default')
  assert.equal(tone('pctAboveSma200', row({ aboveSma200: false }), off), 'fail')
  assert.equal(keeps(row({ aboveSma200: false }), off), true)
  const missing = row({ aboveSma200: undefined })
  assert.equal(tone('pctAboveSma200', missing, on), 'none')
  assert.equal(keeps(missing, on), false)
  assert.equal(tone('pctAboveSma200', missing, off), 'none')

  const sma50On = open({ requireSma50: true })
  assert.equal(tone('pctAboveSma50', row({ aboveSma50: true }), sma50On), 'active')
  assert.equal(tone('pctAboveSma50', row({ aboveSma50: false }), sma50On), 'none')
  assert.equal(keeps(row({ aboveSma50: false }), sma50On), false)
  assert.equal(tone('pctAboveSma50', row({ aboveSma50: true }), open({ requireSma50: false })), 'default')
  assert.equal(tone('pctAboveSma50', row({ aboveSma50: false }), open({ requireSma50: false })), 'none')

  const sma10On = open({ requireSma10: true })
  assert.equal(tone('aboveSma10', row({ aboveSma10: true }), sma10On), 'active')
  assert.equal(tone('aboveSma10', row({ aboveSma10: false }), sma10On), 'none')
  assert.equal(keeps(row({ aboveSma10: false }), sma10On), false)
  assert.equal(isFilterActive('aboveSma10', open({ requireSma10: false }), liqOff), false)
  assert.equal(tone('aboveSma10', row({ aboveSma10: true }), open({ requireSma10: false })), 'default')

  const sma20On = open({ requireSma20: true })
  assert.equal(tone('aboveSma20', row({ aboveSma20: true }), sma20On), 'active')
  assert.equal(tone('aboveSma20', row({ aboveSma20: false }), sma20On), 'none')
  assert.equal(keeps(row({ aboveSma20: false }), sma20On), false)
  assert.equal(tone('aboveSma20', row({ aboveSma20: true }), open({ requireSma20: false })), 'default')
  assert.equal(tone('aboveSma20', row({ aboveSma20: undefined }), sma20On), 'none')
})

test('tight consolidation, earnings avoid versus all-allowed, and catalyst pending', () => {
  const tightOn = open({ requireTight: true })
  assert.equal(tone('tight', row({ tightConsolidation: true }), tightOn), 'active')
  assert.equal(keeps(row({ tightConsolidation: true }), tightOn), true)
  assert.equal(tone('tight', row({ tightConsolidation: false }), tightOn), 'none')
  assert.equal(keeps(row({ tightConsolidation: false }), tightOn), false)
  assert.equal(isFilterActive('tight', open({ requireTight: false }), liqOff), false)
  assert.equal(tone('tight', row({ tightConsolidation: true }), open({ requireTight: false })), 'default')
  assert.equal(tone('tight', row({ tightConsolidation: false }), open()), 'none')
  assert.equal(tone('tight', row({ tightConsolidation: undefined }), tightOn), 'none')

  const all = open({ earningsStatuses: [...ALL_EARNINGS_STATUSES] })
  assert.equal(isEarningsFilterActive(all.earningsStatuses), false)
  assert.equal(isFilterActive('earnings', all, liqOff), false)
  assert.equal(tone('earnings', row({ earningsStatus: 'clear' }), all), 'default')
  assert.equal(tone('earnings', row({ earningsStatus: 'alert' }), all), 'alert')
  assert.equal(keeps(row({ earningsStatus: 'alert' }), all), true)
  assert.equal(tone('earnings', row({ earningsStatus: 'avoid' }), all), 'fail')
  assert.equal(keeps(row({ earningsStatus: 'avoid' }), all), true)

  const clearOnly = open({ earningsStatuses: ['clear'] })
  assert.equal(isFilterActive('earnings', clearOnly, liqOff), true)
  assert.equal(tone('earnings', row({ earningsStatus: 'clear' }), clearOnly), 'active')
  assert.equal(keeps(row({ earningsStatus: 'clear' }), clearOnly), true)
  assert.equal(tone('earnings', row({ earningsStatus: 'avoid' }), clearOnly), 'fail')
  assert.equal(keeps(row({ earningsStatus: 'avoid' }), clearOnly), false)
  assert.equal(tone('earnings', row({ earningsStatus: 'alert' }), clearOnly), 'alert')
  assert.equal(keeps(row({ earningsStatus: 'alert' }), clearOnly), false)
  const avoidOnly = open({ earningsStatuses: ['avoid'] })
  assert.equal(tone('earnings', row({ earningsStatus: 'avoid' }), avoidOnly), 'fail')
  assert.equal(keeps(row({ earningsStatus: 'avoid' }), avoidOnly), true)
  assert.equal(tone('earnings', row({ earningsStatus: 'clear' }), avoidOnly), 'none')
  assert.equal(keeps(row({ earningsStatus: 'clear' }), avoidOnly), false)

  const catOn = open({ hasCatalyst: true })
  assert.equal(tone('catalyst', row({ hasCatalyst: true, catalystStatus: 'checked' }), catOn), 'active')
  assert.equal(keeps(row({ hasCatalyst: true, catalystStatus: 'checked' }), catOn), true)
  const pending = row({ hasCatalyst: true, catalyst: 'Later', catalystStatus: 'pending' })
  assert.equal(ideaHasCatalyst(pending), false)
  assert.equal(tone('catalyst', pending, catOn), 'none')
  assert.equal(keeps(pending, catOn), false)
  const unchecked = row({ hasCatalyst: true, catalystStatus: 'unchecked' })
  assert.equal(tone('catalyst', unchecked, catOn), 'none')
  assert.equal(tone('catalyst', unchecked, open({ hasCatalyst: false })), 'none')
  assert.equal(isFilterActive('catalyst', open({ hasCatalyst: false }), liqOff), false)
  assert.equal(
    tone('catalyst', row({ hasCatalyst: true, catalystStatus: 'checked' }), open({ hasCatalyst: false })),
    'default',
  )
  const legacy = row({ hasCatalyst: undefined, catalyst: 'Old headline', catalystStatus: undefined })
  assert.equal(ideaHasCatalyst(legacy), true)
  assert.equal(tone('catalyst', legacy, open({ hasCatalyst: false })), 'default')
  const noNews = row({ hasCatalyst: false, catalyst: null, catalystStatus: 'checked' })
  assert.equal(tone('catalyst', noNews, catOn), 'none')
  assert.equal(keeps(noNews, catOn), false)
})

test('pre-market fields are never pass or fail coloured', () => {
  const idea = row({
    pmGapPct: 8,
    pmVolume: 1_000_000,
    pmPrice: 21,
    pmVolPctAdv20: 400,
  } as Partial<FilterableIdea & HighlightableIdea>)
  const map = metricHighlights(idea, DEFAULT_FILTERS, liqOn)
  for (const id of ['pmGapPct', 'pmVolume', 'pmPrice', 'pmVolPctAdv20', 'pmSession', 'pmAsOf', 'openGapPct'] as const) {
    assert.equal(map[id], 'none', id)
    assert.equal(isFilterActive(id, DEFAULT_FILTERS, liqOn), false, id)
  }
})

test('each active gate agrees with passesFilters, and a pass green is not shown on a miss', () => {
  const cases: {
    name: string
    id: HighlightMetricId
    filters: IdeaFilters
    liquidity?: LiquidityFilters
    pass: FilterableIdea & HighlightableIdea
    fail: FilterableIdea & HighlightableIdea
    failTone?: HighlightTone
    unknown?: FilterableIdea & HighlightableIdea
  }[] = [
    {
      name: 'adr',
      id: 'adrPct',
      filters: open({ minAdrPct: 4 }),
      pass: row({ adrPct: 4 }),
      fail: row({ adrPct: 3 }),
      unknown: row({ adrPct: undefined as unknown as number }),
    },
    {
      name: 'min dollar vol',
      id: 'dolVol',
      filters: open({ minAvgDollarVol: 40_000_000 }),
      pass: row({ avgDollarVol: 40_000_000, dollarVolume: 40_000_000 }),
      fail: row({ avgDollarVol: 10_000_000, dollarVolume: 10_000_000 }),
      unknown: row({ avgDollarVol: undefined, dollarVolume: undefined }),
    },
    {
      name: '$20M toggle',
      id: 'dolVol',
      filters: open({ minAvgDollarVol: 0 }),
      liquidity: { ...liqOff, dollarVol20m: true },
      pass: row({ avgDollarVol: 20_000_000, dollarVolume: 20_000_000 }),
      fail: row({ avgDollarVol: 10_000_000, dollarVolume: 10_000_000 }),
      unknown: row({ avgDollarVol: null, dollarVolume: null }),
    },
    {
      name: 'price',
      id: 'price',
      filters: open(),
      liquidity: { ...liqOff, priceGt5: true },
      pass: row({ price: 5.01 }),
      fail: row({ price: 5 }),
      unknown: row({ price: null }),
    },
    {
      name: 'avg vol',
      id: 'avgVol',
      filters: open(),
      liquidity: { ...liqOff, avgVol100k: true },
      pass: row({ avgVolume: 100_001 }),
      fail: row({ avgVolume: 100_000 }),
      unknown: row({ avgVolume: null, price: null, avgDollarVol: null, dollarVolume: null }),
    },
    {
      name: 'rvol',
      id: 'rvol',
      filters: open({ minRvol: 1.5 }),
      pass: row({ rvol: 1.5 }),
      fail: row({ rvol: 1.49 }),
      unknown: row({ rvol: Number.NaN }),
    },
    {
      name: 'extension',
      id: 'extensionAdr50',
      filters: open({ maxExtensionAdr50: 5 }),
      pass: row({ extensionAdr50: 4.5 }),
      fail: row({ extensionAdr50: 6 }),
      failTone: 'fail',
      unknown: row({ extensionAdr50: null }),
    },
    {
      name: 'near highs',
      id: 'pctFrom52wHigh',
      filters: open({ maxPctFromHigh: 8 }),
      pass: row({ pctFrom52wHigh: -8 }),
      fail: row({ pctFrom52wHigh: -9 }),
      unknown: row({ pctFrom52wHigh: undefined as unknown as number }),
    },
    {
      name: 'above 200',
      id: 'pctAboveSma200',
      filters: open({ requireAbove200: true }),
      pass: row({ aboveSma200: true }),
      fail: row({ aboveSma200: false }),
      failTone: 'fail',
    },
    {
      name: 'sma50',
      id: 'pctAboveSma50',
      filters: open({ requireSma50: true }),
      pass: row({ aboveSma50: true }),
      fail: row({ aboveSma50: false }),
    },
    {
      name: 'sma10',
      id: 'aboveSma10',
      filters: open({ requireSma10: true }),
      pass: row({ aboveSma10: true }),
      fail: row({ aboveSma10: false }),
    },
    {
      name: 'sma20',
      id: 'aboveSma20',
      filters: open({ requireSma20: true }),
      pass: row({ aboveSma20: true }),
      fail: row({ aboveSma20: false }),
    },
    {
      name: 'tight',
      id: 'tight',
      filters: open({ requireTight: true }),
      pass: row({ tightConsolidation: true }),
      fail: row({ tightConsolidation: false }),
    },
    {
      name: 'earnings',
      id: 'earnings',
      filters: open({ earningsStatuses: ['clear'] }),
      pass: row({ earningsStatus: 'clear' }),
      fail: row({ earningsStatus: 'avoid' }),
      failTone: 'fail',
    },
    {
      name: 'catalyst',
      id: 'catalyst',
      filters: open({ hasCatalyst: true }),
      pass: row({ hasCatalyst: true, catalystStatus: 'checked', catalyst: 'Yes' }),
      fail: row({ hasCatalyst: true, catalystStatus: 'pending', catalyst: 'Later' }),
    },
  ]

  for (const item of cases) {
    const liquidity = item.liquidity ?? liqOff
    const passTone = tone(item.id, item.pass, item.filters, liquidity)
    assert.equal(passTone, 'active', `${item.name} pass`)
    assert.equal(keeps(item.pass, item.filters, liquidity), true, `${item.name} pass kept`)
    const failTone = tone(item.id, item.fail, item.filters, liquidity)
    assert.equal(failTone, item.failTone ?? 'none', `${item.name} fail`)
    assert.notEqual(failTone, 'active', item.name)
    assert.notEqual(failTone, 'default', item.name)
    assert.equal(keeps(item.fail, item.filters, liquidity), false, `${item.name} fail hidden`)
    if (item.unknown) {
      assert.equal(tone(item.id, item.unknown, item.filters, liquidity), 'none', `${item.name} unknown`)
      assert.equal(keeps(item.unknown, item.filters, liquidity), true, `${item.name} unknown kept`)
    }
  }
})

test('passesFilters stays the AND of the per-metric helpers', () => {
  const ideas = [
    row(),
    row({ aboveSma200: false, adrPct: 2, extensionAdr50: 9, rvol: 0.2, price: 4, avgVolume: 10 }),
    row({ adrPct: Number.NaN, extensionAdr50: null, avgDollarVol: undefined, dollarVolume: undefined }),
    row({ pctFrom52wHigh: 3, extensionAdr50: -2, earningsStatus: 'avoid', tightConsolidation: false }),
    row({ hasCatalyst: true, catalystStatus: 'pending', earningsStatus: 'alert', aboveSma50: false }),
    row({ ticker: 'ZZZZ' }),
  ]
  const filters: IdeaFilters[] = [
    showAllGroupFilters(),
    { ...DEFAULT_FILTERS },
    { ...GROUP_VIEW_DEFAULT_FILTERS },
    open({ minAdrPct: 4, minRvol: 1.5, maxExtensionAdr50: 2, maxPctFromHigh: 5, requireTight: true, hasCatalyst: true, earningsStatuses: ['clear'], search: 'aaa' }),
    open({ minAvgDollarVol: 50_000_000, requireAbove200: true, requireSma10: true, requireSma20: true, requireSma50: true }),
  ]
  const liquidities: Array<LiquidityFilters | undefined> = [undefined, liqOff, liqOn]
  for (const idea of ideas) {
    for (const filtersOf of filters) {
      for (const liquidity of liquidities) {
        const expected = helpersPass(idea, filtersOf, liquidity)
        assert.equal(
          passesFilters(idea, filtersOf, { liquidity, groupView: true }),
          expected,
          `${idea.ticker} ${filtersOf.minAdrPct} liq=${Boolean(liquidity?.priceGt5)}`,
        )
      }
    }
  }
})

function helpersPass(
  idea: FilterableIdea,
  f: IdeaFilters,
  liquidity: LiquidityFilters | undefined,
): boolean {
  if (!passesRequiredFlag(requireAbove200On(f), idea.aboveSma200)) return false
  if (!passesRequiredFlag(Boolean(f.requireSma50), idea.aboveSma50)) return false
  if (!passesRequiredFlag(Boolean(f.requireSma10), idea.aboveSma10)) return false
  if (!passesRequiredFlag(Boolean(f.requireSma20), idea.aboveSma20)) return false
  if (!passesRequiredFlag(Boolean(f.requireTight), idea.tightConsolidation)) return false
  if (!passesMinRvol(idea, f.minRvol)) return false
  if (!passesMinAvgDollarVol(idea, f.minAvgDollarVol)) return false
  if (liquidity && !passesLiquidityFilters(liquidityRowFromIdea(idea), liquidity)) return false
  if (!passesMaxPctFromHigh(idea, f.maxPctFromHigh)) return false
  if (!passesMaxExtension(idea, f.maxExtensionAdr50)) return false
  if (!passesMinAdrPct(idea, f.minAdrPct)) return false
  if (!passesEarningsStatuses(idea, f.earningsStatuses)) return false
  if (!passesHasCatalyst(idea, f.hasCatalyst)) return false
  if (!ideaMatchesSearch(idea, f.search ?? '')) return false
  return true
}

test('detail panel wires the live filters and leaves other RVOL and pre-market cells plain', () => {
  const root = process.cwd()
  const drawer = readFileSync(resolve(root, 'src/components/DetailDrawer.tsx'), 'utf8')
  const sheet = readFileSync(resolve(root, 'src/components/SplitDetailSheet.tsx'), 'utf8')
  const scanner = readFileSync(resolve(root, 'src/modules/ScannerModule.tsx'), 'utf8')
  assert.match(scanner, /liquidity=\{liquidity\}/)
  assert.match(sheet, /filters=\{filters\}/)
  assert.match(sheet, /liquidity=\{liquidity\}/)
  assert.match(drawer, /metricHighlights\(idea, filters, liquidity\)/)
  assert.match(drawer, /ext50ChipClass\(highlights\.extensionAdr50\)/)
  assert.match(drawer, /tone=\{highlights\.rvol\}/)
  assert.match(drawer, /tone=\{highlights\.adrPct\}/)
  assert.match(drawer, /tone=\{highlights\.dolVol\}/)
  assert.match(drawer, /tone=\{highlights\.extensionAdr50\}/)
  assert.match(drawer, /tone=\{highlights\.pctFrom52wHigh\}/)
  assert.match(drawer, /tone=\{highlights\.pctAboveSma200\}/)
  assert.match(drawer, /tone=\{highlights\.pctAboveSma50\}/)
  assert.match(drawer, /tone=\{highlights\.tight\}/)
  assert.match(drawer, /highlights\.price/)
  assert.match(drawer, /highlights\.earnings/)
  assert.match(drawer, /highlights\.catalyst/)
  assert.match(drawer, /id="highlightLegend"/)
  assert.doesNotMatch(drawer, /Active pass/)
  assert.doesNotMatch(drawer, /Default good/)
  assert.doesNotMatch(drawer, /Hard fail/)
  const defs = readFileSync(resolve(root, 'src/lib/metricDefinitions.ts'), 'utf8')
  assert.match(defs, /Active pass/)
  assert.match(defs, /Default good/)
  assert.match(defs, /Hard fail/)
  assert.doesNotMatch(drawer, /extensionAdr50Tone/)
  assert.doesNotMatch(drawer, /RVOL TOD/)
  assert.doesNotMatch(drawer, /RVOL 10D/)
  assert.doesNotMatch(drawer, /id="rvolTod"/)
  assert.doesNotMatch(drawer, /id="rvolDaily10"/)
  for (const id of ['rvol20', 'pmPrice', 'pmGapPct', 'pmVolume', 'pmSessionDate', 'pmAsOf', 'openGapPct']) {
    const cell = drawer.match(new RegExp(`<MetricCell\\s+id="${id}"[\\s\\S]*?\\/>`))
    assert.ok(cell, id)
    assert.doesNotMatch(cell[0], /tone=/, id)
  }
  assert.doesNotMatch(drawer, /pmVolPctAdv20/)
  assert.doesNotMatch(drawer, /PM RVOL/)
  assert.equal(HIGHLIGHT_METRIC_IDS.includes('avgVol'), true)
  assert.doesNotMatch(drawer, /label="Avg vol"/)
})
