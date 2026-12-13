import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { passesFilters, showAllGroupFilters } from '../src/lib/ideaFilters.ts'
import { sortIdeas } from '../src/lib/ideaSort.ts'
import { computeIdeaMetrics, type DailyBar } from '../src/lib/metrics.ts'
import {
  applySetupGrade,
  formatSetupGrade,
  GRADE_BREAKOUT_CLOSE_SPREAD_PCT,
  GRADE_LONG_BASE_DAYS,
  GRADE_MAX_EXTENSION_ADR50,
  GRADE_NEAR_ATH_PCT,
  type SetupGradeInput,
} from '../src/lib/setupGrade.ts'
import { isMetricId, metricTooltipText } from '../src/lib/metricDefinitions.ts'
import { DEMO_IDEAS } from '../src/data/demoData.ts'
import type { TradingIdea } from '../src/types/index.ts'

function row(partial: SetupGradeInput & { ticker?: string } = {}): TradingIdea {
  return applySetupGrade({
    ticker: partial.ticker ?? 'AAA',
    name: 'Aaa',
    groupName: 'Semiconductors',
    aboveSma50: true,
    aboveSma10: true,
    aboveSma20: true,
    aboveSma200: true,
    tightConsolidation: true,
    extensionAdr50: 2,
    tightDetail: {
      closeSpreadPct: 2,
      nearHigh: true,
    },
    hasCatalyst: false,
    catalystStatus: 'unchecked',
    pctFrom52wHigh: -2,
    baseLengthDays: 10,
    rvol: 1,
    earningsStatus: 'clear',
    ...partial,
  } as TradingIdea)
}

test('setup grade thresholds and each tier', () => {
  assert.equal(GRADE_MAX_EXTENSION_ADR50, 5)
  assert.equal(GRADE_BREAKOUT_CLOSE_SPREAD_PCT, 3)
  assert.equal(GRADE_NEAR_ATH_PCT, 5)
  assert.equal(GRADE_LONG_BASE_DAYS, 30)

  const a = row()
  assert.equal(a.grade, 'A')
  assert.equal(a.gradeDetail?.catalystUnknown, true)
  assert.equal(a.gradeDetail?.athSource, '52w')
  assert.equal(formatSetupGrade(a), 'A · catalyst ?')

  const plus = row({ hasCatalyst: true, catalystStatus: 'checked', pctFrom52wHigh: -5, baseLengthDays: 29 })
  assert.equal(plus.grade, 'A+')
  assert.equal(plus.gradeDetail?.catalystUnknown, false)
  assert.equal(plus.gradeDetail?.nearAth, true)
  assert.equal(plus.gradeDetail?.longBase, false)
  assert.equal(formatSetupGrade(plus), 'A+')

  const plusPlus = row({
    hasCatalyst: true,
    catalystStatus: 'checked',
    pctFrom52wHigh: -GRADE_NEAR_ATH_PCT,
    baseLengthDays: GRADE_LONG_BASE_DAYS,
  })
  assert.equal(plusPlus.grade, 'A++')
  assert.equal(plusPlus.gradeDetail?.longBase, true)
  assert.equal(formatSetupGrade(plusPlus), 'A++')

  const shortOfPlusPlus = row({
    hasCatalyst: true,
    catalystStatus: 'checked',
    baseLengthDays: GRADE_LONG_BASE_DAYS - 1,
  })
  assert.equal(shortOfPlusPlus.grade, 'A+')
})

test('missing inputs and failed gates stay ungraded', () => {
  assert.equal(row({ aboveSma200: false, hasCatalyst: true, catalystStatus: 'checked', baseLengthDays: 40 }).grade, null)
  assert.equal(row({ aboveSma50: false }).grade, null)
  assert.equal(row({ aboveSma200: undefined }).grade, null)
  assert.equal(row({ tightConsolidation: false }).grade, null)
  assert.equal(row({ extensionAdr50: null }).grade, null)
  assert.equal(row({ extensionAdr50: undefined }).grade, null)
  assert.equal(row({ extensionAdr50: GRADE_MAX_EXTENSION_ADR50 }).grade, null)
  assert.equal(row({ extensionAdr50: GRADE_MAX_EXTENSION_ADR50 - 0.01 }).grade, 'A')
  assert.equal(row({ tightDetail: null }).grade, null)
  assert.equal(row({ tightDetail: { closeSpreadPct: 2, nearHigh: false } }).grade, null)
  assert.equal(row({ tightDetail: { closeSpreadPct: GRADE_BREAKOUT_CLOSE_SPREAD_PCT + 0.01, nearHigh: true } }).grade, null)
  assert.equal(row({ tightDetail: { closeSpreadPct: GRADE_BREAKOUT_CLOSE_SPREAD_PCT, nearHigh: true } }).grade, 'A')
  assert.equal(row({ tightDetail: { nearHigh: true } }).grade, null)
  const below = row({ aboveSma200: false })
  assert.equal(below.grade, null)
  assert.equal(formatSetupGrade(below), '—')
  assert.ok(below.gradeDetail?.reasons.includes('sma200'))
})

test('unchecked catalyst caps a qualifying setup at A', () => {
  for (const catalystStatus of ['unchecked', 'pending', 'error', null] as const) {
    const graded = row({
      catalystStatus,
      hasCatalyst: true,
      pctFrom52wHigh: -1,
      baseLengthDays: 40,
    })
    assert.equal(graded.grade, 'A', String(catalystStatus))
    assert.equal(graded.gradeDetail?.catalystUnknown, true)
    assert.equal(formatSetupGrade(graded), 'A · catalyst ?')
  }
  const knownQuiet = row({ catalystStatus: 'checked', hasCatalyst: false, pctFrom52wHigh: -1, baseLengthDays: 40 })
  assert.equal(knownQuiet.grade, 'A')
  assert.equal(knownQuiet.gradeDetail?.catalystUnknown, false)
  assert.equal(formatSetupGrade(knownQuiet), 'A')

  const farFromHigh = row({ catalystStatus: 'checked', hasCatalyst: true, pctFrom52wHigh: -5.01, baseLengthDays: 40 })
  assert.equal(farFromHigh.grade, 'A')
  assert.equal(farFromHigh.gradeDetail?.nearAth, false)

  const missingHigh = row({
    catalystStatus: 'checked',
    hasCatalyst: true,
    pctFrom52wHigh: null,
    baseLengthDays: 40,
  })
  assert.equal(missingHigh.grade, 'A')
  assert.ok(missingHigh.gradeDetail?.reasons.includes('ath-missing'))

  const missingBase = row({
    catalystStatus: 'checked',
    hasCatalyst: true,
    pctFrom52wHigh: -1,
    baseLengthDays: null,
  })
  assert.equal(missingBase.grade, 'A+')
  assert.ok(missingBase.gradeDetail?.reasons.includes('base-missing'))
})

test('grade sort is A++ then A+ then A then blank, blanks last both ways', () => {
  const rows = [
    row({ ticker: 'BLANK', aboveSma200: false }),
    row({ ticker: 'PP', hasCatalyst: true, catalystStatus: 'checked', baseLengthDays: 30 }),
    row({ ticker: 'A' }),
    row({ ticker: 'P', hasCatalyst: true, catalystStatus: 'checked', baseLengthDays: 10 }),
  ]
  assert.deepEqual(
    sortIdeas(rows, { key: 'grade', dir: 'desc' }).map((idea) => idea.ticker),
    ['PP', 'P', 'A', 'BLANK'],
  )
  assert.deepEqual(
    sortIdeas(rows, { key: 'grade', dir: 'asc' }).map((idea) => idea.ticker),
    ['A', 'P', 'PP', 'BLANK'],
  )
})

test('grade filter keeps the chosen tier and hides a blank grade', () => {
  const open = showAllGroupFilters()
  const blank = row({ ticker: 'BLANK', aboveSma200: false })
  const a = row({ ticker: 'A' })
  const plus = row({ ticker: 'P', hasCatalyst: true, catalystStatus: 'checked' })
  const plusPlus = row({ ticker: 'PP', hasCatalyst: true, catalystStatus: 'checked', baseLengthDays: 30 })
  assert.equal(open.minGrade, 'any')
  assert.equal(passesFilters(blank, open), true)
  assert.equal(passesFilters(blank, { ...open, minGrade: 'A' }), false)
  assert.equal(passesFilters(a, { ...open, minGrade: 'A' }), true)
  assert.equal(passesFilters(a, { ...open, minGrade: 'A+' }), false)
  assert.equal(passesFilters(plus, { ...open, minGrade: 'A+' }), true)
  assert.equal(passesFilters(plus, { ...open, minGrade: 'A++' }), false)
  assert.equal(passesFilters(plusPlus, { ...open, minGrade: 'A++' }), true)
  assert.equal(passesFilters(plusPlus, { ...open, minGrade: 'A' }), true)
})

test('grade column, filter, and tooltip are wired', () => {
  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  const bar = readFileSync(resolve(process.cwd(), 'src/components/FiltersBar.tsx'), 'utf8')
  const sort = readFileSync(resolve(process.cwd(), 'src/lib/ideaSort.ts'), 'utf8')
  assert.match(table, /colKey="grade"/)
  assert.match(table, /formatSetupGrade/)
  assert.match(table, /<GradeReadout idea=\{idea\} \/>/)
  assert.match(bar, /aria-label="Grade"/)
  assert.match(bar, /A or better/)
  assert.match(bar, /A\+ or better/)
  assert.match(bar, /DEFAULT_EARNINGS_STATUSES/)
  assert.match(sort, /grade: 'Grade'/)
  assert.equal(isMetricId('setupGrade'), true)
  assert.equal(isMetricId('filterMinGrade'), true)
  assert.equal(isMetricId('aPlus'), false)
  assert.equal(isMetricId('aPlusPlus'), false)
  const tip = metricTooltipText('setupGrade')
  assert.match(tip, /A · catalyst \?/)
  assert.match(tip, /52-week high/)
  assert.match(tip, new RegExp(String(GRADE_LONG_BASE_DAYS)))
  assert.match(tip, /not a true all-time high/)
})

test('yahoo daily fixture is graded from real bars and stays at most A', () => {
  const fixture = JSON.parse(
    readFileSync(resolve(process.cwd(), 'server/fixtures/yahoo-daily-nvda-amd-aapl-smci.json'), 'utf8'),
  ) as { symbols: Record<string, { bars: DailyBar[] }> }
  const bySymbol: Record<string, string> = {}
  for (const symbol of Object.keys(fixture.symbols).sort()) {
    const bars = [...fixture.symbols[symbol]!.bars].sort((a, b) => a.t - b.t)
    const idea = computeIdeaMetrics(
      { ticker: symbol, name: symbol, groupId: 'test', groupName: 'Test' },
      { symbol, bars, provider: 'yahoo-fixture' },
    )
    assert.ok(idea, symbol)
    const graded = applySetupGrade(idea!)
    bySymbol[symbol] = graded.grade ?? 'blank'
    assert.notEqual(graded.grade, 'A+')
    assert.notEqual(graded.grade, 'A++')
    if (graded.grade === 'A') assert.equal(graded.gradeDetail?.catalystUnknown, true)
    assert.equal(graded.gradeDetail?.athSource, '52w')
  }
  // The 5-session box does not pass on this fixture, so none of these names grade A.
  assert.deepEqual(bySymbol, { AAPL: 'blank', AMD: 'blank', NVDA: 'blank', SMCI: 'blank' })

  const semis = JSON.parse(
    readFileSync(resolve(process.cwd(), 'server/fixtures/semiconductors-3m-group.sample.json'), 'utf8'),
  ) as { ideas: SetupGradeInput[] }
  const semi = { A: 0, 'A+': 0, 'A++': 0, blank: 0 }
  for (const idea of semis.ideas) {
    const key = applySetupGrade(idea).grade ?? 'blank'
    semi[key] += 1
  }
  assert.deepEqual(semi, { A: 0, 'A+': 0, 'A++': 0, blank: 20 })

  const demo = { A: 0, 'A+': 0, 'A++': 0, blank: 0 }
  for (const idea of DEMO_IDEAS) {
    const key = idea.grade ?? 'blank'
    demo[key] += 1
  }
  assert.deepEqual(demo, { A: 8, 'A+': 3, 'A++': 0, blank: 10 })
})
