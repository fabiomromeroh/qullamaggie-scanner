import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { readJsonFrom, writeJsonTo, type KeyValueStore } from '../src/lib/persist.ts'
import {
  ABOVE_200_DMA_LABEL,
  ABOVE_200_DMA_TOOLTIP,
  FILTERS_STORAGE_KEY,
  FILTERS_STORAGE_V6_KEY,
  FILTERS_STORAGE_V5_KEY,
  FILTERS_STORAGE_V1_KEY,
  FILTERS_STORAGE_V2_KEY,
  FILTERS_STORAGE_V3_KEY,
  FILTERS_STORAGE_V4_KEY,
  FILTERS_STORAGE_VERSION,
  SEARCH_POOL_NOTE,
  SHOW_ALL_GROUP_LABEL,
  selectVisibleIdeas,
  applyClearGroup,
  applyFilterChange,
  applyFilterReset,
  applyShowAllGroup,
  cloneIdeaFilters,
  countActiveFilters,
  countCatalystUnchecked,
  loadStoredScanFilters,
  matchesFilters,
  migrateStoredFilters,
  passesFilters,
  resetFilters,
  saveStoredScanFilters,
  showAllGroupFilters,
  type DashboardFilterState,
} from '../src/lib/ideaFilters.ts'
import { BAR_WINDOWS } from '../src/lib/metrics.ts'
import {
  ALL_EARNINGS_STATUSES,
  DEFAULT_EARNINGS_STATUSES,
  DEFAULT_FILTERS,
  DEFAULT_MIN_AVG_DOLLAR_VOL,
  GROUP_VIEW_DEFAULT_FILTERS,
  GROUP_VIEW_MAX_EXTENSION_ADR50,
  DEFAULT_MIN_ADR_PCT,
  MAX_EXTENSION_ADR50_PRESETS,
  MIN_ADR_PCT_PRESETS,
  NEAR_HIGHS_PRESETS,
  type IdeaFilters,
  type TradingIdea,
} from '../src/types/index.ts'

function idea(partial: Partial<TradingIdea> & Record<string, unknown> = {}): TradingIdea {
  return {
    ticker: 'AAA',
    name: 'Aaa Corp',
    groupId: 'semiconductors',
    groupName: 'Semiconductors',
    aboveSma200: true,
    aboveSma50: true,
    aboveSma10: true,
    aboveSma20: true,
    rvol: 2,
    avgDollarVol: 100_000_000,
    pctFrom52wHigh: -1,
    earningsStatus: 'clear',
    catalyst: null,
    characteristics: ['near ATH'],
    adrPct: 4,
    ...partial,
  } as TradingIdea
}

function filters(partial: Partial<IdeaFilters> = {}): IdeaFilters {
  return { ...cloneIdeaFilters(DEFAULT_FILTERS), ...partial }
}

function memoryStore(init?: Record<string, string>): KeyValueStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(init ?? {}))
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

test('passesFilters truth table for each normal-scan control', () => {
  const groups = [{ id: 'semiconductors', name: 'Semiconductors', rsRank: 1, description: 'Semiconductors' }]
  const cases: { name: string; row: TradingIdea; f: IdeaFilters; pass: boolean; groupView?: boolean }[] = [
    { name: 'defaults pass a coiled name above 200 and 50', row: idea(), f: filters(), pass: true },
    {
      name: 'requireAbove200 on hides below 200',
      row: idea({ aboveSma200: false }),
      f: filters({ requireAbove200: true }),
      pass: false,
    },
    {
      name: 'requireAbove200 off shows below 200 when other gates pass',
      row: idea({ aboveSma200: false, aboveSma50: true, setupStage: 'coiled' }),
      f: filters({ requireAbove200: false }),
      pass: true,
    },
    {
      name: 'requireSma50 on',
      row: idea({ aboveSma50: false }),
      f: filters({ requireSma50: true }),
      pass: false,
    },
    {
      name: 'requireSma50 off',
      row: idea({ aboveSma50: false }),
      f: filters({ requireSma50: false }),
      pass: true,
    },
    {
      name: 'requireSma10 on',
      row: idea({ aboveSma10: false }),
      f: filters({ requireSma10: true }),
      pass: false,
    },
    {
      name: 'requireSma10 off',
      row: idea({ aboveSma10: false }),
      f: filters({ requireSma10: false }),
      pass: true,
    },
    {
      name: 'requireSma20 on',
      row: idea({ aboveSma20: false }),
      f: filters({ requireSma20: true }),
      pass: false,
    },
    {
      name: 'requireSma20 off',
      row: idea({ aboveSma20: false }),
      f: filters({ requireSma20: false }),
      pass: true,
    },
    {
      name: 'watching continuation non-surfer stays visible',
      row: idea({
        setupStage: 'watching',
        setupType: 'Continuation',
        surfer10: false,
        surfer20: false,
        surfer50: false,
      }),
      f: filters(),
      pass: true,
    },
    {
      name: 'episodic pivot stays visible',
      row: idea({ setupType: 'Episodic Pivot', setupStage: 'watching' }),
      f: filters(),
      pass: true,
    },
    {
      name: 'stale surfer, stage, and setup keys do not hide',
      row: idea({
        setupStage: 'watching',
        setupType: 'Continuation',
        surfer10: false,
        surfer20: false,
        surfer50: false,
      }),
      f: {
        ...filters(),
        requireSurfer10: true,
        requireSurfer20: true,
        requireSurfer50: true,
        stages: ['coiled', 'triggering'],
        setupTypes: ['Range Breakout'],
        showAllSetups: false,
      } as IdeaFilters,
      pass: true,
    },
    {
      name: 'requireTight on hides',
      row: idea({ tightConsolidation: false }),
      f: filters({ requireTight: true }),
      pass: false,
    },
    {
      name: 'requireTight on allows',
      row: idea({ tightConsolidation: true }),
      f: filters({ requireTight: true }),
      pass: true,
    },
    {
      name: 'requireTight off',
      row: idea({ tightConsolidation: false }),
      f: filters({ requireTight: false }),
      pass: true,
    },
    {
      name: 'minRvol hides',
      row: idea({ rvol: 1 }),
      f: filters({ minRvol: 1.5 }),
      pass: false,
    },
    {
      name: 'minRvol allows',
      row: idea({ rvol: 2 }),
      f: filters({ minRvol: 1.5 }),
      pass: true,
    },
    {
      name: 'minRvol 0 allows',
      row: idea({ rvol: 0 }),
      f: filters({ minRvol: 0 }),
      pass: true,
    },
    {
      name: 'default min dollar volume hides a name under $30M',
      row: idea({ avgDollarVol: DEFAULT_MIN_AVG_DOLLAR_VOL - 1 }),
      f: filters(),
      pass: false,
    },
    {
      name: 'default min dollar volume keeps a name at $30M',
      row: idea({ avgDollarVol: DEFAULT_MIN_AVG_DOLLAR_VOL }),
      f: filters(),
      pass: true,
    },
    {
      name: 'dollarVolume alias is used when avgDollarVol is missing',
      row: idea({ avgDollarVol: undefined, dollarVolume: 1_000_000 }),
      f: filters(),
      pass: false,
    },
    {
      name: 'missing dollar volume is kept',
      row: idea({ avgDollarVol: undefined }),
      f: filters(),
      pass: true,
    },
    {
      name: 'group-view floor of 0 keeps a thin name',
      row: idea({ avgDollarVol: 1_000_000 }),
      f: filters({ minAvgDollarVol: 0 }),
      pass: true,
    },
    {
      name: 'near highs 5 hides a name 10% under',
      row: idea({ pctFrom52wHigh: -10 }),
      f: filters({ maxPctFromHigh: 5 }),
      pass: false,
    },
    {
      name: 'near highs 5 allows a name 5% under',
      row: idea({ pctFrom52wHigh: -5 }),
      f: filters({ maxPctFromHigh: 5 }),
      pass: true,
    },
    {
      name: 'near highs 5 allows a print above the high',
      row: idea({ pctFrom52wHigh: 1.2 }),
      f: filters({ maxPctFromHigh: 5 }),
      pass: true,
    },
    {
      name: 'near highs 10 hides a name 15% under',
      row: idea({ pctFrom52wHigh: -15 }),
      f: filters({ maxPctFromHigh: 10 }),
      pass: false,
    },
    {
      name: 'near highs 10 allows a name 10% under',
      row: idea({ pctFrom52wHigh: -10 }),
      f: filters({ maxPctFromHigh: 10 }),
      pass: true,
    },
    {
      name: 'near highs Any (null) allows a deep name',
      row: idea({ pctFrom52wHigh: -80 }),
      f: filters({ maxPctFromHigh: null }),
      pass: true,
    },
    {
      name: 'maxExtensionAdr50 Any keeps a large extension',
      row: idea({ extensionAdr50: 6.2 }),
      f: filters({ maxExtensionAdr50: null }),
      pass: true,
    },
    {
      name: 'maxExtensionAdr50 hides above T',
      row: idea({ extensionAdr50: 3.1 }),
      f: filters({ maxExtensionAdr50: 3 }),
      pass: false,
    },
    {
      name: 'maxExtensionAdr50 keeps equal to T',
      row: idea({ extensionAdr50: 3 }),
      f: filters({ maxExtensionAdr50: 3 }),
      pass: true,
    },
    {
      name: 'maxExtensionAdr50 keeps below T',
      row: idea({ extensionAdr50: 1.2 }),
      f: filters({ maxExtensionAdr50: 3 }),
      pass: true,
    },
    {
      name: 'maxExtensionAdr50 keeps null unknown',
      row: idea({ extensionAdr50: null }),
      f: filters({ maxExtensionAdr50: 2 }),
      pass: true,
    },
    {
      name: 'maxExtensionAdr50 keeps missing unknown',
      row: idea({ extensionAdr50: undefined }),
      f: filters({ maxExtensionAdr50: 2 }),
      pass: true,
    },
    {
      name: 'maxExtensionAdr50 keeps negative (below 50 SMA)',
      row: idea({ extensionAdr50: -1.4, aboveSma50: false }),
      f: filters({ maxExtensionAdr50: 1, requireSma50: false }),
      pass: true,
    },
    {
      name: 'earnings status hides avoid',
      row: idea({ earningsStatus: 'avoid' }),
      f: filters({ earningsStatuses: ['clear'] }),
      pass: false,
    },
    {
      name: 'earnings status all allows avoid',
      row: idea({ earningsStatus: 'avoid' }),
      f: filters({ earningsStatuses: [...ALL_EARNINGS_STATUSES] }),
      pass: true,
    },
    {
      name: 'catalyst required and missing',
      row: idea({ catalyst: null }),
      f: filters({ hasCatalyst: true }),
      pass: false,
    },
    {
      name: 'catalyst present',
      row: idea({ catalyst: 'FDA' }),
      f: filters({ hasCatalyst: true }),
      pass: true,
    },
    {
      name: 'hasCatalyst boolean wins over an empty string',
      row: idea({ catalyst: null, hasCatalyst: true, catalystStatus: 'checked' }),
      f: filters({ hasCatalyst: true }),
      pass: true,
    },
    {
      name: 'pending catalyst is excluded',
      row: idea({ catalyst: 'leftover', hasCatalyst: true, catalystStatus: 'pending' }),
      f: filters({ hasCatalyst: true }),
      pass: false,
    },
    {
      name: 'unchecked catalyst is excluded',
      row: idea({ hasCatalyst: false, catalystStatus: 'unchecked' }),
      f: filters({ hasCatalyst: true }),
      pass: false,
    },
    {
      name: 'catalyst not required',
      row: idea({ catalyst: null }),
      f: filters({ hasCatalyst: false }),
      pass: true,
    },
    {
      name: 'search miss',
      row: idea({ ticker: 'AMD', name: 'Advanced Micro Devices' }),
      f: filters({ search: 'nope' }),
      pass: false,
    },
    {
      name: 'search hit on ticker',
      row: idea({ ticker: 'AMD', name: 'Advanced Micro Devices' }),
      f: filters({ search: 'amd' }),
      pass: true,
    },
    {
      name: 'search hit on characteristic',
      row: idea({ characteristics: ['Below 200MA'] }),
      f: filters({ search: 'below 200' }),
      pass: true,
    },
    {
      name: 'empty search allows',
      row: idea(),
      f: filters({ search: '' }),
      pass: true,
    },
    {
      name: 'fallback groupId mismatch',
      row: idea({ groupId: 'other', groupName: 'Other' }),
      f: filters({ groupId: 'semiconductors' }),
      pass: false,
    },
    {
      name: 'fallback groupId match',
      row: idea({ groupId: 'semiconductors' }),
      f: filters({ groupId: 'semiconductors' }),
      pass: true,
    },
  ]

  for (const entry of cases) {
    const options = entry.f.groupId
      ? { groupView: entry.groupView, groupSource: 'fallback' as const, groups }
      : { groupView: entry.groupView }
    assert.equal(passesFilters(entry.row, entry.f, options), entry.pass, entry.name)
    assert.equal(
      matchesFilters(entry.row, entry.f, options.groupSource ?? null, groups, entry.groupView ?? false),
      entry.pass,
      `${entry.name} matchesFilters`,
    )
  }

  assert.equal(
    passesFilters(
      idea({ groupId: 'other', groupName: 'Other' }),
      filters({ groupId: 'semiconductors' }),
      { groupView: true, groupSource: 'fallback', groups },
    ),
    true,
  )
  assert.equal(
    passesFilters(
      idea({
        surfer10: false,
        surfer20: false,
        surfer50: false,
        setupStage: 'watching',
        setupType: 'Continuation',
        groupId: 'other',
      }),
      {
        ...filters(),
        requireSurfer10: true,
        stages: ['coiled', 'triggering'],
        setupTypes: ['Range Breakout'],
        groupId: 'semiconductors',
      } as IdeaFilters,
      { groupView: true, groupSource: 'fallback', groups },
    ),
    true,
  )
  assert.equal(
    passesFilters(
      idea({ tightConsolidation: true, groupId: 'other' }),
      filters({ requireTight: true, groupId: 'semiconductors' }),
      { groupView: true, groupSource: 'fallback', groups },
    ),
    true,
  )
  assert.equal(
    passesFilters(
      idea({ groupId: 'semiconductors', groupName: 'Semiconductors' }),
      filters({ groupId: 'semiconductors' }),
      { groupSource: 'finviz', groups },
    ),
    true,
  )
  assert.equal(
    passesFilters(
      idea({ groupId: 'other', groupName: 'Other Industry' }),
      filters({ groupId: 'semiconductors' }),
      { groupSource: 'finviz', groups },
    ),
    false,
  )
})

test('maxExtensionAdr50 Any keeps all; threshold excludes only known values above T', () => {
  const any = filters({ maxExtensionAdr50: null })
  for (const ext of [null, -2, 0, 1.5, 4.9, 12]) {
    assert.equal(
      passesFilters(idea({ extensionAdr50: ext, aboveSma50: true }), any),
      true,
      `Any should keep extensionAdr50=${String(ext)}`,
    )
  }
  const cap = filters({ maxExtensionAdr50: 2, requireSma50: false })
  assert.equal(passesFilters(idea({ extensionAdr50: 2.01 }), cap), false)
  assert.equal(passesFilters(idea({ extensionAdr50: 2 }), cap), true)
  assert.equal(passesFilters(idea({ extensionAdr50: null }), cap), true)
  assert.equal(passesFilters(idea({ extensionAdr50: -0.5, aboveSma50: false }), cap), true)
})

test('requireAbove200 and aboveSma200 missing fields do not throw', () => {
  const below = idea()
  delete (below as { aboveSma200?: boolean }).aboveSma200
  assert.equal(passesFilters(below, filters({ requireAbove200: true })), false)
  assert.equal(passesFilters(below, filters({ requireAbove200: false })), true)

  const legacy = filters()
  delete (legacy as { requireAbove200?: boolean }).requireAbove200
  assert.equal(passesFilters(idea({ aboveSma200: false }), legacy), false)
  assert.equal(passesFilters(idea({ aboveSma200: true }), legacy), true)
  assert.equal(passesFilters(idea({ characteristics: undefined }), filters({ search: 'aaa' })), true)
})

test('migrateStoredFilters fills requireAbove200 and rejects bad shapes', () => {
  const stored: Record<string, unknown> = { ...DEFAULT_FILTERS, minRvol: 1.25, search: 'nvda' }
  delete stored.requireAbove200
  delete stored.requireTight
  const migrated = migrateStoredFilters(stored)
  assert.equal(migrated.requireAbove200, true)
  assert.equal(migrated.minRvol, 1.25)
  assert.equal(migrated.search, 'nvda')
  assert.equal(migrated.requireSma50, true)
  assert.equal(migrated.requireTight, false)
  assert.equal('stages' in migrated, false)
  assert.equal('setupTypes' in migrated, false)
  assert.equal('requireSurfer10' in migrated, false)
  assert.equal('showAllSetups' in migrated, false)
  assert.equal(countActiveFilters(migrated), 2)

  assert.equal(migrateStoredFilters({ requireAbove200: false }).requireAbove200, false)
  assert.equal(migrateStoredFilters({ requireAbove200: true }).requireAbove200, true)
  assert.equal(migrateStoredFilters({ requireAbove200: 'yes' }).requireAbove200, true)
  assert.equal(migrateStoredFilters({ requireAbove200: 0 }).requireAbove200, true)
  assert.equal(migrateStoredFilters(null).requireAbove200, true)
  assert.equal(migrateStoredFilters(undefined).minRvol, 0)
  assert.equal(migrateStoredFilters('nope').requireAbove200, true)
  assert.equal(migrateStoredFilters([]).requireSma50, true)
  const ignoredStages = migrateStoredFilters({
    stages: ['coiled', 'triggering'],
    setupTypes: ['Range Breakout'],
    requireSurfer10: true,
    requireSurfer20: true,
    requireSurfer50: true,
    showAllSetups: false,
  })
  assert.equal('stages' in ignoredStages, false)
  assert.equal('setupTypes' in ignoredStages, false)
  assert.equal('requireSurfer10' in ignoredStages, false)
  assert.equal('showAllSetups' in ignoredStages, false)
  assert.equal(
    passesFilters(
      idea({
        setupStage: 'watching',
        setupType: 'Continuation',
        surfer10: false,
        surfer20: false,
        surfer50: false,
      }),
      ignoredStages,
    ),
    true,
  )
  assert.equal(migrateStoredFilters({ groupId: '' }).groupId, null)
  assert.equal(migrateStoredFilters({ groupId: 4 }).groupId, null)
  assert.equal(migrateStoredFilters({ minRvol: Number.NaN }).minRvol, 0)
  assert.equal(BAR_WINDOWS.dolVolSessions, 20)
  assert.equal(DEFAULT_MIN_AVG_DOLLAR_VOL, 30_000_000)
  assert.equal(DEFAULT_FILTERS.minAvgDollarVol, DEFAULT_MIN_AVG_DOLLAR_VOL)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol, DEFAULT_MIN_AVG_DOLLAR_VOL)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol, 30_000_000)
  assert.equal(migrateStoredFilters({}).minAvgDollarVol, DEFAULT_MIN_AVG_DOLLAR_VOL)
  assert.equal(migrateStoredFilters({ minAvgDollarVol: 0 }).minAvgDollarVol, 0)
  assert.equal(migrateStoredFilters({ minAvgDollarVol: Number.NaN }).minAvgDollarVol, DEFAULT_MIN_AVG_DOLLAR_VOL)
  assert.equal(migrateStoredFilters({ minAvgDollarVol: -5 }).minAvgDollarVol, 0)
  assert.equal(showAllGroupFilters().minAvgDollarVol, 0)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, minAvgDollarVol: 0 }), 1)
  assert.equal(migrateStoredFilters({}).maxExtensionAdr50, 5)
  assert.equal(migrateStoredFilters({ maxExtensionAdr50: 3 }).maxExtensionAdr50, 3)
  assert.equal(migrateStoredFilters({ maxExtensionAdr50: null }).maxExtensionAdr50, null)
  assert.equal(migrateStoredFilters({ maxExtensionAdr50: '2' }).maxExtensionAdr50, 5)
  const droppedGrades = migrateStoredFilters({
    aPlusOnly: true,
    requireA: true,
    requireAPlus: true,
    requireAPlusPlus: true,
  })
  assert.equal('requireA' in droppedGrades, false)
  assert.equal('requireAPlus' in droppedGrades, false)
  assert.equal('requireAPlusPlus' in droppedGrades, false)
  assert.equal('aPlusOnly' in droppedGrades, false)
  assert.equal(passesFilters(idea(), droppedGrades), true)
  assert.equal(migrateStoredFilters({}).maxPctFromHigh, null)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 100 }).maxPctFromHigh, null)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 150 }).maxPctFromHigh, null)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 10 }).maxPctFromHigh, 10)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 5 }).maxPctFromHigh, 5)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 8 }).maxPctFromHigh, 8)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 15 }).maxPctFromHigh, 15)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 20 }).maxPctFromHigh, 20)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: null }).maxPctFromHigh, null)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 7 }).maxPctFromHigh, 8)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 9 }).maxPctFromHigh, 8)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 12 }).maxPctFromHigh, 10)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: 99 }).maxPctFromHigh, 20)
  assert.equal(migrateStoredFilters({ maxPctFromHigh: '10' }).maxPctFromHigh, null)

  const explicit = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    requireAbove200: false,
    stages: ['watching'],
    setupTypes: ['Episodic Pivot'],
    requireSurfer50: true,
    showAllSetups: true,
    requireSma50: false,
  })
  assert.equal(explicit.requireAbove200, false)
  assert.equal('stages' in explicit, false)
  assert.equal('setupTypes' in explicit, false)
  assert.equal('requireSurfer50' in explicit, false)
  assert.equal('showAllSetups' in explicit, false)
  assert.equal(explicit.requireSma50, false)
  assert.deepEqual(migrateStoredFilters(explicit), explicit)
})

test('active-filter counter and reset include > 200 SMA', () => {
  assert.equal(ABOVE_200_DMA_LABEL, '> 200 SMA')
  assert.equal(countActiveFilters(DEFAULT_FILTERS), 0)
  assert.equal(countActiveFilters(GROUP_VIEW_DEFAULT_FILTERS, GROUP_VIEW_DEFAULT_FILTERS), 0)

  const off = { ...DEFAULT_FILTERS, requireAbove200: false }
  assert.equal(countActiveFilters(off), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, requireAbove200: false, minRvol: 2 }), 2)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, requireTight: true }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, maxExtensionAdr50: 3 }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, maxExtensionAdr50: null }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, maxExtensionAdr50: 5 }), 0)
  assert.equal(
    countActiveFilters(
      { ...GROUP_VIEW_DEFAULT_FILTERS, maxExtensionAdr50: GROUP_VIEW_MAX_EXTENSION_ADR50 },
      GROUP_VIEW_DEFAULT_FILTERS,
    ),
    0,
  )
  assert.equal(
    countActiveFilters(
      { ...GROUP_VIEW_DEFAULT_FILTERS, maxExtensionAdr50: null },
      GROUP_VIEW_DEFAULT_FILTERS,
    ),
    1,
  )
  assert.equal(
    countActiveFilters(
      { ...GROUP_VIEW_DEFAULT_FILTERS, minAvgDollarVol: 0 },
      GROUP_VIEW_DEFAULT_FILTERS,
    ),
    1,
  )
  assert.equal(
    countActiveFilters(
      { ...GROUP_VIEW_DEFAULT_FILTERS, minAvgDollarVol: DEFAULT_MIN_AVG_DOLLAR_VOL },
      GROUP_VIEW_DEFAULT_FILTERS,
    ),
    0,
  )
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, maxPctFromHigh: 10 }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, maxPctFromHigh: null }), 0)
  assert.equal(DEFAULT_FILTERS.maxPctFromHigh, null)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxPctFromHigh, null)
  assert.equal(
    countActiveFilters(
      { ...GROUP_VIEW_DEFAULT_FILTERS, maxExtensionAdr50: 2 },
      GROUP_VIEW_DEFAULT_FILTERS,
    ),
    1,
  )
  assert.equal(
    countActiveFilters({ ...DEFAULT_FILTERS, requireTight: true }, DEFAULT_FILTERS),
    1,
  )

  const legacy = { ...DEFAULT_FILTERS } as IdeaFilters
  delete (legacy as { requireAbove200?: boolean }).requireAbove200
  assert.equal(countActiveFilters(legacy), 0)

  const restored = resetFilters(off)
  assert.equal(restored.requireAbove200, true)
  assert.equal(countActiveFilters(restored), 0)

  const groupDirty: IdeaFilters = {
    ...GROUP_VIEW_DEFAULT_FILTERS,
    requireAbove200: false,
    groupId: 'semiconductors',
    minRvol: 1.5,
  }
  assert.equal(countActiveFilters(groupDirty, GROUP_VIEW_DEFAULT_FILTERS), 3)
  const groupRestored = resetFilters(groupDirty, GROUP_VIEW_DEFAULT_FILTERS)
  assert.equal(groupRestored.requireAbove200, true)
  assert.equal(groupRestored.requireSma50, false)
  assert.equal(groupRestored.minRvol, 0)
  assert.equal(groupRestored.groupId, 'semiconductors')
  assert.equal(countActiveFilters(groupRestored, GROUP_VIEW_DEFAULT_FILTERS), 1)

  const showAll = showAllGroupFilters()
  assert.equal(showAll.requireAbove200, false)
  assert.equal(showAll.requireSma50, false)
  assert.equal(showAll.requireSma10, false)
  assert.equal(showAll.requireSma20, false)
  assert.equal(showAll.requireTight, false)
  assert.equal(showAll.minRvol, 0)
  assert.equal(showAll.maxPctFromHigh, null)
  assert.equal(showAll.maxExtensionAdr50, null)
  assert.equal(DEFAULT_FILTERS.maxExtensionAdr50, 5)
  assert.equal(GROUP_VIEW_MAX_EXTENSION_ADR50, 4)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, GROUP_VIEW_MAX_EXTENSION_ADR50)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, 4)
  assert.ok((MAX_EXTENSION_ADR50_PRESETS as readonly number[]).includes(GROUP_VIEW_MAX_EXTENSION_ADR50))
  assert.equal('requireA' in showAll, false)
  assert.equal('requireAPlus' in showAll, false)
  assert.equal('requireAPlusPlus' in DEFAULT_FILTERS, false)
  assert.equal('requireAPlusPlus' in GROUP_VIEW_DEFAULT_FILTERS, false)
  assert.equal(showAll.hasCatalyst, false)
  assert.equal(showAll.search, '')
  assert.equal(showAll.earningsStatuses.length, ALL_EARNINGS_STATUSES.length)
  assert.equal(showAll.minAdrPct, null)
  // > 200 SMA off, Min DolVol 0, Max ADR ext Any, ADR% Any, earnings Avoid on.
  assert.equal(countActiveFilters(showAll, GROUP_VIEW_DEFAULT_FILTERS), 5)
})

test('group edits do not clobber scan filters; reset and show-all are separate', () => {
  let state: DashboardFilterState = {
    scan: cloneIdeaFilters({ ...DEFAULT_FILTERS, minRvol: 2 }),
    group: cloneIdeaFilters(GROUP_VIEW_DEFAULT_FILTERS),
  }
  state = applyFilterChange(state, { ...state.scan, groupId: 'semiconductors' }, false)
  assert.equal(state.scan.minRvol, 2)
  assert.equal(state.scan.groupId, 'semiconductors')
  assert.equal(state.group.requireAbove200, true)
  assert.equal(state.group.requireSma50, false)
  assert.equal(state.group.minRvol, 0)
  assert.equal(state.group.minAvgDollarVol, DEFAULT_MIN_AVG_DOLLAR_VOL)
  assert.equal(state.group.minAvgDollarVol, 30_000_000)
  assert.equal(state.group.maxExtensionAdr50, GROUP_VIEW_MAX_EXTENSION_ADR50)
  assert.equal(state.group.maxExtensionAdr50, 4)

  state = applyFilterChange(
    state,
    { ...state.group, groupId: 'semiconductors', minRvol: 1.5, requireAbove200: false },
    true,
  )
  assert.equal(state.scan.minRvol, 2)
  assert.equal(state.scan.requireAbove200, true)
  assert.equal(state.group.minRvol, 1.5)
  assert.equal(state.group.requireAbove200, false)
  assert.equal(state.group.groupId, null)

  state = applyFilterChange(state, { ...state.group, groupId: 'software', minRvol: 9 }, true)
  assert.equal(state.scan.groupId, 'software')
  assert.equal(state.scan.minRvol, 2)
  assert.equal(state.group.minRvol, 0)
  assert.equal(state.group.requireAbove200, true)
  assert.equal(state.group.minAvgDollarVol, 30_000_000)
  assert.equal(state.group.maxExtensionAdr50, 4)

  state = applyShowAllGroup(state)
  assert.equal(state.group.requireAbove200, false)
  assert.equal(state.scan.minRvol, 2)
  assert.equal(state.scan.groupId, 'software')

  state = applyFilterReset(state)
  assert.equal(state.scan.minRvol, 0)
  assert.equal(state.scan.requireSma50, true)
  assert.equal(state.scan.requireAbove200, true)
  assert.equal(state.scan.groupId, 'software')
  assert.equal(state.group.requireAbove200, true)
  assert.equal(state.group.requireSma50, false)

  state = applyClearGroup(state)
  assert.equal(state.scan.groupId, null)
  assert.equal(state.scan.requireSma50, true)
  assert.equal(state.group.requireAbove200, true)
  assert.equal(state.group.requireSma50, false)
})

test('group view defaults to $30M Min DolVol and max ADR ext 4', () => {
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol, 30_000_000)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, 4)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol, DEFAULT_MIN_AVG_DOLLAR_VOL)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, GROUP_VIEW_MAX_EXTENSION_ADR50)
  assert.deepEqual([...MAX_EXTENSION_ADR50_PRESETS], [5, 4, 3, 2, 1])

  const fat = idea({ avgDollarVol: 40_000_000 })
  assert.equal(
    passesFilters({ ...fat, extensionAdr50: 4.5 }, GROUP_VIEW_DEFAULT_FILTERS, { groupView: true }),
    false,
  )
  assert.equal(
    passesFilters({ ...fat, extensionAdr50: 3.9 }, GROUP_VIEW_DEFAULT_FILTERS, { groupView: true }),
    true,
  )
  assert.equal(
    passesFilters({ ...fat, extensionAdr50: 4 }, GROUP_VIEW_DEFAULT_FILTERS, { groupView: true }),
    true,
  )
  assert.equal(
    passesFilters(idea({ avgDollarVol: 20_000_000, extensionAdr50: 1 }), GROUP_VIEW_DEFAULT_FILTERS, {
      groupView: true,
    }),
    false,
  )
  assert.equal(
    passesFilters(idea({ avgDollarVol: 40_000_000, extensionAdr50: 1 }), GROUP_VIEW_DEFAULT_FILTERS, {
      groupView: true,
    }),
    true,
  )

  const opened = applyFilterChange(
    {
      scan: cloneIdeaFilters(DEFAULT_FILTERS),
      group: cloneIdeaFilters({
        ...GROUP_VIEW_DEFAULT_FILTERS,
        minAvgDollarVol: 0,
        maxExtensionAdr50: null,
        minRvol: 9,
      }),
    },
    { ...DEFAULT_FILTERS, groupId: 'semiconductors' },
    false,
  )
  assert.equal(opened.group.minAvgDollarVol, 30_000_000)
  assert.equal(opened.group.maxExtensionAdr50, 4)
  assert.equal(opened.group.minRvol, 0)
})

test('UI copy and README use the single > 200 SMA filter label', () => {
  const root = process.cwd()
  const bar = readFileSync(resolve(root, 'src/components/FiltersBar.tsx'), 'utf8')
  const table = readFileSync(resolve(root, 'src/components/IdeasTable.tsx'), 'utf8')
  const readme = readFileSync(resolve(root, 'README.md'), 'utf8')
  assert.equal(ABOVE_200_DMA_LABEL, '> 200 SMA')
  assert.match(ABOVE_200_DMA_TOOLTIP, /Price above the 200-day SMA/)
  assert.match(ABOVE_200_DMA_TOOLTIP, /Turn it off to show them/)
  assert.match(ABOVE_200_DMA_TOOLTIP, /Group view includes them/)
  assert.match(bar, /ABOVE_200_DMA_LABEL/)
  assert.match(bar, /ABOVE_200_DMA_TOOLTIP/)
  assert.equal(SHOW_ALL_GROUP_LABEL, 'Show all (incl. below 200 DMA)')
  assert.match(table, /SHOW_ALL_GROUP_LABEL/)
  assert.match(bar, /> 10 SMA/)
  assert.match(bar, /> 20 SMA/)
  assert.match(bar, /> 50 SMA/)
  assert.doesNotMatch(bar, /10MA Surfer/)
  assert.doesNotMatch(bar, /20MA Surfer/)
  assert.doesNotMatch(bar, /50MA Surfer/)
  assert.doesNotMatch(bar, /Surfer \(ADR-based\)/)
  assert.doesNotMatch(bar, /Show all setups/)
  assert.doesNotMatch(bar, /filterShowAllSetups/)
  assert.doesNotMatch(bar, /Default stages/)
  assert.match(bar, /Tight consolidation/)
  assert.match(bar, /SEARCH_POOL_NOTE/)
  assert.doesNotMatch(bar, /opacity-40/)
  assert.match(readme, /## Search/)
  assert.doesNotMatch(readme, /Search & Show all setups/)
  assert.match(readme, /qm\.scanFilters\.v6/)
  assert.match(readme, /qm\.scanFilters\.v5/)
  assert.match(readme, /qm\.scanFilters\.v3/)
  assert.match(readme, /GET \/api\/market\/idea\/:symbol/)
  assert.deepEqual([...NEAR_HIGHS_PRESETS], [5, 8, 10, 15, 20])
  assert.match(bar, /Min DolVol/)
  assert.match(bar, /aria-label="Min DolVol"/)
  assert.match(bar, /filterMinDollarVol/)
  assert.match(readme, /Min DolVol/)
  assert.match(readme, /LEADING_GROUPS_PERIOD/)
  assert.match(readme, /leading-groups-top12/)
  assert.match(bar, /Near highs ≤/)
  assert.match(bar, /aria-label="Near highs ≤"/)
  assert.match(bar, /NEAR_HIGHS_PRESETS/)
  assert.match(bar, /\{t\}%/)
  assert.doesNotMatch(bar, /Max % from high/)
  assert.match(bar, /Max ADR extension from 50 SMA/)
  assert.match(readme, /Near highs ≤/)
  assert.match(readme, /Any \| 5% \| 8% \| 10% \| 15% \| 20%/)
  assert.doesNotMatch(readme, /Max % from high/)
  assert.match(bar, /filterMaxExtensionAdr50/)
  assert.match(bar, /return 'Clear'/)
  assert.match(bar, /return 'Alert'/)
  assert.match(bar, /return 'Avoid'/)
  assert.doesNotMatch(bar, /label="Stage"/)
  assert.doesNotMatch(bar, /label="Setup type"/)
  let cursor = -1
  for (const label of [
    'Search',
    'Group',
    'Theme',
    'Numeric',
    'SMA',
    'Tight consolidation',
    'Earnings',
    'Other',
  ]) {
    const at = bar.indexOf(`<FilterGroup label="${label}"`, cursor + 1)
    assert.ok(at > cursor, label)
    cursor = at
  }
  assert.match(readme, /Above 200 DMA/)
  assert.match(readme, /ONE filter/)
  assert.match(
    readme,
    /scores names below the 200-day and 50-day SMAs and keeps them in the payload/,
  )
})

test('has-catalyst filter excludes pending and unchecked in both views', () => {
  const rows = [
    idea({ ticker: 'PEN', catalystStatus: 'pending', hasCatalyst: false, catalyst: 'leftover' }),
    idea({ ticker: 'CHK', catalystStatus: 'checked', hasCatalyst: true, catalyst: 'FDA approval' }),
    idea({ ticker: 'OLD', catalyst: 'FDA' }),
    idea({ ticker: 'UN', catalystStatus: 'unchecked', hasCatalyst: false }),
  ]
  const on = filters({ hasCatalyst: true })
  assert.equal(passesFilters(rows[0]!, on), false)
  assert.equal(passesFilters(rows[1]!, on), true)
  assert.equal(passesFilters(rows[2]!, on), true)
  assert.equal(passesFilters(rows[0]!, on, { groupView: true }), false)
  assert.equal(passesFilters(rows[1]!, on, { groupView: true }), true)
  assert.equal(countCatalystUnchecked(rows, on), 2)
  assert.equal(countCatalystUnchecked(rows, on, { groupView: true }), 2)
  assert.equal(countCatalystUnchecked(rows, filters({ hasCatalyst: false })), 0)
  const migrated = migrateStoredFilters({ hasCatalyst: true, requireSurfer10: true })
  assert.equal(migrated.hasCatalyst, true)
  assert.equal('requireSurfer10' in migrated, false)
})

test('stored scan filters drop surfer, stage, and setup keys on the way to v5', () => {
  const legacyAll = {
    ...DEFAULT_FILTERS,
    setupTypes: ['Range Breakout', 'Episodic Pivot', 'Continuation'],
    stages: ['coiled', 'triggering'],
    requireSurfer10: true,
    showAllSetups: false,
    minRvol: 1.5,
  }
  const dropped = migrateStoredFilters(legacyAll)
  assert.equal(dropped.minRvol, 1.5)
  assert.equal('setupTypes' in dropped, false)
  assert.equal('stages' in dropped, false)
  assert.equal('requireSurfer10' in dropped, false)
  assert.equal('showAllSetups' in dropped, false)
  assert.equal(
    passesFilters(
      idea({ setupStage: 'watching', setupType: 'Continuation', surfer10: false }),
      dropped,
    ),
    true,
  )

  const store = memoryStore()
  writeJsonTo(store, FILTERS_STORAGE_V1_KEY, legacyAll)
  const loaded = loadStoredScanFilters(store)
  assert.equal(loaded.minRvol, 1.5)
  assert.equal('setupTypes' in loaded, false)
  assert.equal(store.getItem(FILTERS_STORAGE_V1_KEY), null)
  const saved = readJsonFrom(store, FILTERS_STORAGE_KEY) as Record<string, unknown>
  assert.equal(saved.filtersVersion, FILTERS_STORAGE_VERSION)
  assert.equal(saved.setupTypes, undefined)
  assert.equal(saved.stages, undefined)
  assert.equal(saved.requireSurfer10, undefined)
  assert.equal(saved.showAllSetups, undefined)

  saveStoredScanFilters(
    {
      ...loaded,
      setupTypes: ['Range Breakout'],
      stages: ['coiled', 'triggering'],
      requireSurfer10: true,
      showAllSetups: true,
    } as IdeaFilters,
    store,
  )
  const resaved = readJsonFrom(store, FILTERS_STORAGE_KEY) as Record<string, unknown>
  assert.equal(resaved.setupTypes, undefined)
  assert.equal(resaved.stages, undefined)
  assert.equal(resaved.requireSurfer10, undefined)
  assert.equal(resaved.showAllSetups, undefined)
  assert.equal(
    passesFilters(
      idea({ setupStage: 'watching', setupType: 'Episodic Pivot', surfer10: false }),
      loadStoredScanFilters(store),
    ),
    true,
  )

  const corrupt = memoryStore({
    [FILTERS_STORAGE_KEY]: '{not json',
    [FILTERS_STORAGE_V1_KEY]: JSON.stringify({ ...legacyAll, setupTypes: ['Episodic Pivot'], minRvol: 4 }),
  })
  assert.doesNotThrow(() => loadStoredScanFilters(corrupt))
  assert.equal(loadStoredScanFilters(corrupt).minRvol, DEFAULT_FILTERS.minRvol)
  assert.ok(corrupt.getItem(FILTERS_STORAGE_V1_KEY))
  assert.equal('requireAPlusPlus' in loadStoredScanFilters(null), false)
})

test('v5 scan filters drop grade chips so they cannot stay active', () => {
  const store = memoryStore()
  writeJsonTo(store, FILTERS_STORAGE_V5_KEY, {
    ...DEFAULT_FILTERS,
    requireA: true,
    requireAPlus: true,
    requireAPlusPlus: true,
    aPlusOnly: true,
    stages: ['coiled'],
    setupTypes: ['Range Breakout'],
    requireSurfer10: true,
    showAllSetups: false,
    minRvol: 1.2,
    filtersVersion: 5,
  })
  const loaded = loadStoredScanFilters(store)
  assert.equal(store.getItem(FILTERS_STORAGE_V5_KEY), null)
  assert.equal('requireA' in loaded, false)
  assert.equal('requireAPlus' in loaded, false)
  assert.equal('requireAPlusPlus' in loaded, false)
  assert.equal('aPlusOnly' in loaded, false)
  assert.equal('stages' in loaded, false)
  assert.equal('requireSurfer10' in loaded, false)
  assert.equal(loaded.minRvol, 1.2)
  assert.equal(loaded.requireAbove200, true)
  assert.equal(loaded.requireSma50, true)
  const saved = readJsonFrom(store, FILTERS_STORAGE_KEY) as Record<string, unknown>
  assert.equal(saved.filtersVersion, 7)
  assert.equal(FILTERS_STORAGE_KEY, 'qm.scanFilters.v7')
  assert.equal(saved.requireA, undefined)
  assert.equal(saved.requireAPlus, undefined)
  assert.equal(saved.requireAPlusPlus, undefined)
  assert.equal(saved.aPlusOnly, undefined)
  assert.equal(passesFilters(idea(), loaded), true)
})

test('stage, setup type, and surfer do not hide; dolvol and ext50 still do', () => {
  const continuationWatching = idea({
    setupType: 'Continuation',
    setupStage: 'watching',
    surfer10: false,
    surfer20: false,
    surfer50: false,
  })
  assert.equal(passesFilters(continuationWatching, filters()), true)

  const lowVol = idea({
    setupType: 'Continuation',
    setupStage: 'watching',
    avgDollarVol: 1_000_000,
  })
  assert.equal(passesFilters(lowVol, filters()), false)

  const stretched = idea({
    setupType: 'Continuation',
    setupStage: 'watching',
    extensionAdr50: 9,
  })
  assert.equal(passesFilters(stretched, filters()), false)

  const okExt = idea({
    setupType: 'Episodic Pivot',
    setupStage: 'watching',
    extensionAdr50: 4,
  })
  assert.equal(passesFilters(okExt, filters()), true)
})

test('stored scan filters promote v2 and v4 to v5 and ignore retired keys', () => {
  const v2AllThree = {
    ...DEFAULT_FILTERS,
    setupTypes: ['Range Breakout', 'Episodic Pivot', 'Continuation'],
    stages: ['watching', 'coiled', 'triggering'],
    showAllSetups: true,
    requireSurfer20: true,
    minRvol: 2,
    filtersVersion: 2,
  }
  const fromV2 = migrateStoredFilters(v2AllThree)
  assert.equal('setupTypes' in fromV2, false)
  assert.equal('showAllSetups' in fromV2, false)
  assert.equal('requireSurfer20' in fromV2, false)
  assert.equal(fromV2.minRvol, 2)
  assert.equal(fromV2.minAdrPct, DEFAULT_FILTERS.minAdrPct)

  const store = memoryStore()
  writeJsonTo(store, FILTERS_STORAGE_V2_KEY, v2AllThree)
  const loaded = loadStoredScanFilters(store)
  assert.equal('setupTypes' in loaded, false)
  assert.equal('stages' in loaded, false)
  assert.equal(loaded.minRvol, 2)
  assert.equal(store.getItem(FILTERS_STORAGE_V2_KEY), null)
  const saved = readJsonFrom(store, FILTERS_STORAGE_KEY) as Record<string, unknown>
  assert.equal(saved.filtersVersion, FILTERS_STORAGE_VERSION)
  assert.equal(FILTERS_STORAGE_VERSION, 7)
  assert.equal(FILTERS_STORAGE_KEY, 'qm.scanFilters.v7')
  assert.equal(saved.showAllSetups, undefined)
  assert.equal(saved.setupTypes, undefined)

  const v4Store = memoryStore()
  writeJsonTo(v4Store, FILTERS_STORAGE_V4_KEY, {
    ...DEFAULT_FILTERS,
    stages: ['coiled', 'triggering'],
    setupTypes: ['Range Breakout'],
    requireSurfer10: true,
    showAllSetups: false,
    minRvol: 1.5,
    minAdrPct: null,
    filtersVersion: 4,
  })
  const fromV4 = loadStoredScanFilters(v4Store)
  assert.equal(fromV4.minRvol, 1.5)
  assert.equal(fromV4.minAdrPct, null)
  assert.equal('stages' in fromV4, false)
  assert.equal('setupTypes' in fromV4, false)
  assert.equal('requireSurfer10' in fromV4, false)
  assert.equal(v4Store.getItem(FILTERS_STORAGE_V4_KEY), null)
  assert.equal(
    passesFilters(
      idea({ setupStage: 'watching', setupType: 'Continuation', surfer10: false, surfer50: false }),
      fromV4,
    ),
    true,
  )
})

test('search override shows a row that fails dolvol', () => {
  const hidden = idea({
    ticker: 'MRNA',
    name: 'Moderna',
    groupName: 'Biotechnology',
    setupType: 'Continuation',
    setupStage: 'watching',
    avgDollarVol: 1_000,
  })
  const visibleOk = idea({ ticker: 'NVDA', name: 'NVIDIA' })
  const f = filters({ search: 'MRNA' })
  assert.equal(passesFilters(hidden, f), false)
  assert.equal(passesFilters(visibleOk, f), false)

  const rows = selectVisibleIdeas([hidden, visibleOk], f)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.ticker, 'MRNA')
  assert.equal(rows[0]!.searchOverride, true)

  const prefix = selectVisibleIdeas([hidden], filters({ search: 'MR' }))
  assert.equal(prefix.length, 1)
  assert.equal(prefix[0]!.searchOverride, true)

  const none = selectVisibleIdeas([hidden, visibleOk], filters())
  assert.equal(none.some((row) => row.ticker === 'MRNA'), false)
  assert.equal(SEARCH_POOL_NOTE, 'Search shows matches from the whole scanned pool, ignoring filters')
})

test('Min ADR% filter: presets, defaults, inclusive gate, independent of setup gates', () => {
  assert.deepEqual([...MIN_ADR_PCT_PRESETS], [3, 4, 5, 6])
  assert.equal(DEFAULT_MIN_ADR_PCT, 3)
  assert.equal(DEFAULT_FILTERS.minAdrPct, 3)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.minAdrPct, 3)
  const open: IdeaFilters = { ...showAllGroupFilters(), minAdrPct: 4 }
  // Inclusive: exactly N passes, just below fails.
  assert.equal(passesFilters(idea({ adrPct: 4 }), open), true)
  assert.equal(passesFilters(idea({ adrPct: 3.99 }), open), false)
  assert.equal(passesFilters(idea({ adrPct: 6.5 }), open), true)
  // Unknown ADR is kept.
  assert.equal(passesFilters(idea({ adrPct: Number.NaN }), open), true)
  // Any (null) hides nothing.
  assert.equal(passesFilters(idea({ adrPct: 1 }), { ...open, minAdrPct: null }), true)
  // Independent of setup type: a Continuation row with ADR 2 still fails > 3.
  assert.equal(
    passesFilters(idea({ adrPct: 2, setupType: 'Continuation' }), { ...open, minAdrPct: 3 }),
    false,
  )
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, minAdrPct: 5 }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, minAdrPct: null }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, minAdrPct: 3 }), 0)
  assert.equal(cloneIdeaFilters({ ...DEFAULT_FILTERS, minAdrPct: 6 }).minAdrPct, 6)
})

test('stored filters older than v4 take Min ADR% default; v4 and v5 keep explicit Any', () => {
  const fromV3 = migrateStoredFilters({ ...DEFAULT_FILTERS, minAdrPct: null, minRvol: 2, filtersVersion: 3 })
  assert.equal(fromV3.minAdrPct, 3)
  assert.equal(fromV3.minRvol, 2)
  const legacy = { ...DEFAULT_FILTERS, filtersVersion: 3 } as Record<string, unknown>
  delete legacy.minAdrPct
  assert.equal(migrateStoredFilters(legacy).minAdrPct, 3)
  assert.equal(migrateStoredFilters({ ...DEFAULT_FILTERS, minAdrPct: null, filtersVersion: 4 }).minAdrPct, null)
  assert.equal(migrateStoredFilters({ ...DEFAULT_FILTERS, minAdrPct: 5, filtersVersion: 4 }).minAdrPct, 5)
  assert.equal(migrateStoredFilters({ ...DEFAULT_FILTERS, minAdrPct: null, filtersVersion: 5 }).minAdrPct, null)
  assert.equal(migrateStoredFilters({ ...DEFAULT_FILTERS, minAdrPct: 6, filtersVersion: 5 }).minAdrPct, 6)

  const store = memoryStore()
  writeJsonTo(store, FILTERS_STORAGE_V3_KEY, { ...DEFAULT_FILTERS, minAdrPct: undefined, minRvol: 1.5, filtersVersion: 3 })
  const loaded = loadStoredScanFilters(store)
  assert.equal(loaded.minAdrPct, 3)
  assert.equal(loaded.minRvol, 1.5)
  assert.equal(store.getItem(FILTERS_STORAGE_V3_KEY), null)
  const saved = readJsonFrom(store, FILTERS_STORAGE_KEY) as { filtersVersion: number; minAdrPct: number | null }
  assert.equal(saved.filtersVersion, 7)
  assert.equal(saved.minAdrPct, 3)

  saveStoredScanFilters({ ...loaded, minAdrPct: null }, store)
  assert.equal(loadStoredScanFilters(store).minAdrPct, null)
})

test('earnings default is Clear+Alert, and only the old all-three default migrates', () => {
  assert.deepEqual([...DEFAULT_EARNINGS_STATUSES], ['clear', 'alert'])
  assert.deepEqual(DEFAULT_FILTERS.earningsStatuses, ['clear', 'alert'])
  assert.deepEqual(GROUP_VIEW_DEFAULT_FILTERS.earningsStatuses, ['clear', 'alert'])
  assert.equal(DEFAULT_FILTERS.minGrade, 'any')
  assert.equal(countActiveFilters(DEFAULT_FILTERS), 0)
  assert.deepEqual(
    resetFilters({ ...DEFAULT_FILTERS, earningsStatuses: ['avoid'], minGrade: 'A++' }).earningsStatuses,
    ['clear', 'alert'],
  )
  assert.equal(
    resetFilters({ ...DEFAULT_FILTERS, earningsStatuses: ['avoid'], minGrade: 'A++' }).minGrade,
    'any',
  )
  assert.equal(
    countActiveFilters({ ...DEFAULT_FILTERS, earningsStatuses: [...ALL_EARNINGS_STATUSES] }),
    1,
  )
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, earningsStatuses: ['clear'] }), 1)
  assert.equal(countActiveFilters({ ...DEFAULT_FILTERS, minGrade: 'A+' }), 1)
  assert.equal(passesFilters(idea({ earningsStatus: 'avoid' }), DEFAULT_FILTERS), false)
  assert.equal(passesFilters(idea({ earningsStatus: 'alert' }), DEFAULT_FILTERS), true)
  assert.equal(
    passesFilters(
      idea({ earningsStatus: 'avoid' }),
      { ...DEFAULT_FILTERS, earningsStatuses: [...ALL_EARNINGS_STATUSES] },
    ),
    true,
  )

  const oldDefault = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    earningsStatuses: ['clear', 'alert', 'avoid'],
    filtersVersion: 6,
  })
  assert.deepEqual(oldDefault.earningsStatuses, ['clear', 'alert'])

  const unordered = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    earningsStatuses: ['avoid', 'clear', 'alert'],
  })
  assert.deepEqual(unordered.earningsStatuses, ['clear', 'alert'])

  const clearAndAvoid = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    earningsStatuses: ['clear', 'avoid'],
    filtersVersion: 6,
  })
  assert.deepEqual(clearAndAvoid.earningsStatuses, ['clear', 'avoid'])

  const avoidOnly = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    earningsStatuses: ['avoid'],
    filtersVersion: 1,
  })
  assert.deepEqual(avoidOnly.earningsStatuses, ['avoid'])

  const clearOnly = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    earningsStatuses: ['clear'],
    filtersVersion: 6,
  })
  assert.deepEqual(clearOnly.earningsStatuses, ['clear'])

  const optedIn = migrateStoredFilters({
    ...DEFAULT_FILTERS,
    earningsStatuses: ['clear', 'alert', 'avoid'],
    minGrade: 'A++',
    filtersVersion: 7,
  })
  assert.deepEqual(optedIn.earningsStatuses, ['clear', 'alert', 'avoid'])
  assert.equal(optedIn.minGrade, 'A++')
  assert.equal(migrateStoredFilters({ ...DEFAULT_FILTERS, minGrade: 'nope', filtersVersion: 7 }).minGrade, 'any')

  const store = memoryStore()
  writeJsonTo(store, FILTERS_STORAGE_V6_KEY, {
    ...DEFAULT_FILTERS,
    earningsStatuses: ['clear', 'alert', 'avoid'],
    filtersVersion: 6,
    minRvol: 1.1,
  })
  const loaded = loadStoredScanFilters(store)
  assert.deepEqual(loaded.earningsStatuses, ['clear', 'alert'])
  assert.equal(loaded.minRvol, 1.1)
  assert.equal(loaded.minGrade, 'any')
  assert.equal(store.getItem(FILTERS_STORAGE_V6_KEY), null)
  const saved = readJsonFrom(store, FILTERS_STORAGE_KEY) as {
    filtersVersion: number
    earningsStatuses: string[]
  }
  assert.equal(saved.filtersVersion, 7)
  assert.deepEqual(saved.earningsStatuses, ['clear', 'alert'])

  saveStoredScanFilters({ ...loaded, earningsStatuses: ['clear', 'alert', 'avoid'] }, store)
  assert.deepEqual(loadStoredScanFilters(store).earningsStatuses, ['clear', 'alert', 'avoid'])
  assert.equal(
    (readJsonFrom(store, FILTERS_STORAGE_KEY) as { filtersVersion: number }).filtersVersion,
    7,
  )

  const customStore = memoryStore()
  writeJsonTo(customStore, FILTERS_STORAGE_V6_KEY, {
    ...DEFAULT_FILTERS,
    earningsStatuses: ['avoid'],
    filtersVersion: 6,
  })
  assert.deepEqual(loadStoredScanFilters(customStore).earningsStatuses, ['avoid'])
})

test('FiltersBar renders the ADR% select with > labels and Any', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/components/FiltersBar.tsx'), 'utf8')
  assert.match(src, /id="filterMinAdrPct"/)
  assert.match(src, /MIN_ADR_PCT_PRESETS\.map/)
  assert.match(src, /`> \$\{t\}`/)
  assert.match(src, /aria-label="Min ADR%"/)
})
