import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cloneIdeaFilters, passesFilters } from '../src/lib/ideaFilters.ts'
import { selectGroupViewRows } from '../src/lib/groupView.ts'
import type { KeyValueStore } from '../src/lib/persist.ts'
import {
  DEFAULT_THEME_FILTERS,
  THEME_FILTERS_KEY,
  countActiveThemeFilters,
  loadThemeFilters,
  parseThemeFilters,
  passesThemeFilters,
  sanitizeThemeFilters,
  saveThemeFilters,
  subthemeLabel,
  subthemeOptions,
  themeFiltersActive,
  themeLabel,
  withTheme,
  type ThemeCatalogData,
} from '../src/lib/themeFilters.ts'
import { DEFAULT_FILTERS, type TradingIdea } from '../src/types/index.ts'

function memoryStore(init?: Record<string, string>): KeyValueStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(init ?? {}))
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

const CATALOG: ThemeCatalogData = {
  generatedAt: '2026-12-03T18:00:00.000Z',
  themes: [
    { slug: 'artificialintelligence', name: 'Artificial Intelligence', count: 85 },
    { slug: 'wearables', name: 'Wearables', count: 22 },
  ],
  subthemes: [
    { slug: 'aiagi', name: 'AI - AGI, general intelligence', theme: 'artificialintelligence', count: 7 },
    { slug: 'wearablessport', name: 'Wearables - Sports', theme: 'wearables', count: 7 },
  ],
}

test('defaults to Any / Any and round-trips through storage', () => {
  assert.deepEqual(loadThemeFilters(memoryStore()), DEFAULT_THEME_FILTERS)
  const store = memoryStore()
  saveThemeFilters({ theme: 'wearables', subtheme: 'wearablessport' }, store)
  assert.ok(store.data.has(THEME_FILTERS_KEY))
  assert.deepEqual(loadThemeFilters(store), { theme: 'wearables', subtheme: 'wearablessport' })
  assert.deepEqual(parseThemeFilters('junk'), DEFAULT_THEME_FILTERS)
  assert.deepEqual(parseThemeFilters({ theme: 'Bad Slug!', subtheme: 5 }), DEFAULT_THEME_FILTERS)
})

test('matching means "has this theme"; both must hold when both are set', () => {
  const aapl = { themes: ['artificialintelligence', 'wearables'], subthemes: ['wearablessport'] }
  assert.equal(passesThemeFilters(aapl, { theme: null, subtheme: null }), true)
  assert.equal(passesThemeFilters(aapl, { theme: 'wearables', subtheme: null }), true)
  assert.equal(passesThemeFilters(aapl, { theme: 'artificialintelligence', subtheme: null }), true)
  assert.equal(passesThemeFilters(aapl, { theme: 'wearables', subtheme: 'wearablessport' }), true)
  assert.equal(passesThemeFilters(aapl, { theme: 'artificialintelligence', subtheme: 'wearablessport' }), true)
  assert.equal(passesThemeFilters(aapl, { theme: 'artificialintelligence', subtheme: 'aiagi' }), false)
  assert.equal(passesThemeFilters(aapl, { theme: 'robotics', subtheme: null }), false)
  assert.equal(passesThemeFilters(aapl, { theme: null, subtheme: 'aiagi' }), false)
})

test('an untagged row is excluded while a theme filter is on, kept when both are Any', () => {
  assert.equal(passesThemeFilters({}, { theme: 'wearables', subtheme: null }), false)
  assert.equal(passesThemeFilters({ themes: [], subthemes: [] }, { theme: null, subtheme: 'aiagi' }), false)
  assert.equal(passesThemeFilters({}, DEFAULT_THEME_FILTERS), true)
})

test('sub-theme options are scoped to the selected theme', () => {
  assert.deepEqual(subthemeOptions(CATALOG, 'wearables').map((s) => s.slug), ['wearablessport'])
  assert.equal(subthemeOptions(CATALOG, null).length, 2)
  assert.deepEqual(subthemeOptions(null, 'wearables'), [])
})

test('changing the theme clears a sub-theme that belongs to another theme', () => {
  const f = { theme: 'wearables', subtheme: 'wearablessport' }
  assert.deepEqual(withTheme(f, 'artificialintelligence', CATALOG), { theme: 'artificialintelligence', subtheme: null })
  assert.deepEqual(withTheme(f, 'wearables', CATALOG), f)
  assert.deepEqual(withTheme(f, null, CATALOG), { theme: null, subtheme: 'wearablessport' })
})

test('sanitizeThemeFilters drops slugs the catalog no longer has', () => {
  assert.deepEqual(sanitizeThemeFilters({ theme: 'gone', subtheme: null }, CATALOG), DEFAULT_THEME_FILTERS)
  assert.deepEqual(sanitizeThemeFilters({ theme: 'wearables', subtheme: 'aiagi' }, CATALOG), { theme: 'wearables', subtheme: null })
  assert.deepEqual(sanitizeThemeFilters({ theme: null, subtheme: 'aiagi' }, CATALOG), { theme: null, subtheme: 'aiagi' })
  const f = { theme: 'wearables', subtheme: null }
  assert.equal(sanitizeThemeFilters(f, null), f)
})

test('labels and active counts', () => {
  assert.equal(themeLabel(CATALOG, 'wearables'), 'Wearables')
  assert.equal(themeLabel(CATALOG, 'unknown'), 'unknown')
  assert.equal(subthemeLabel(CATALOG, 'aiagi'), 'AI - AGI, general intelligence')
  assert.equal(countActiveThemeFilters({ theme: 'wearables', subtheme: 'wearablessport' }), 2)
  assert.equal(themeFiltersActive(DEFAULT_THEME_FILTERS), false)
})

function idea(over: Partial<TradingIdea> & { ticker: string }): TradingIdea {
  return {
    name: over.ticker,
    groupId: 'g',
    groupName: 'G',
    price: 50,
    dayPct: 1,
    rvol: 2,
    rvol20: 2,
    rvolDaily10: 2,
    rvolTod: null,
    rvolSource: 'daily',
    adrPct: 5,
    pctFrom52wHigh: -2,
    perf1M: 1,
    perf3M: 1,
    avgDollarVol: 80_000_000,
    sma200: 1,
    sma50: 1,
    aboveSma200: true,
    aboveSma50: true,
    setupType: 'Range Breakout',
    setupStage: 'coiled',
    isAPlus: false,
    earningsStatus: 'clear',
    catalyst: null,
    ...over,
  } as unknown as TradingIdea
}

test('passesFilters applies the theme gate on the scanner and group view', () => {
  const filters = cloneIdeaFilters(DEFAULT_FILTERS)
  const ai = idea({ ticker: 'AI1', themes: ['artificialintelligence'], subthemes: ['aiagi'] })
  const wear = idea({ ticker: 'WR1', themes: ['wearables'], subthemes: ['wearablessport'] })
  const plain = idea({ ticker: 'PL1' })
  const themeFilters = { theme: 'artificialintelligence', subtheme: null }
  assert.equal(passesFilters(ai, filters, { themeFilters }), true)
  assert.equal(passesFilters(wear, filters, { themeFilters }), false)
  assert.equal(passesFilters(plain, filters, { themeFilters }), false)
  assert.equal(passesFilters(plain, filters, { themeFilters: DEFAULT_THEME_FILTERS }), true)
  assert.equal(passesFilters(plain, filters, {}), true)

  const sel = selectGroupViewRows([ai, wear, plain], filters, null, undefined, { theme: null, subtheme: 'wearablessport' })
  assert.deepEqual(sel.rows.map((r) => r.ticker), ['WR1'])
  assert.equal(sel.hiddenCount, 2)
})
