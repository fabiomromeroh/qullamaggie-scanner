import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  IDEA_SORT_KEYS,
  IDEA_SORT_KIND,
  ideaSortChoices,
  selectIdeaSortColumn,
  sortIdeas,
  toggleIdeaSort,
  toggleIdeaSortDir,
  type IdeaSortKey,
} from '../src/lib/ideaSort.ts'
import { THEME_CELL_COMPACT_MAX, THEME_CELL_EMPTY, themeColumnText } from '../src/lib/themeColumn.ts'
import type { ThemeCatalogData } from '../src/lib/themeFilters.ts'
import type { TradingIdea } from '../src/types/index.ts'

function row(partial: Partial<TradingIdea> & { ticker: string }): TradingIdea {
  return {
    name: partial.ticker,
    groupName: 'Group',
    earningsStatus: 'clear',
    daysToEarnings: null,
    earningsDate: null,
    catalyst: null,
    price: 10,
    dayPct: 1,
    rvol: 1,
    adrPct: 3,
    extensionAdr50: 1,
    pctFrom52wHigh: -5,
    pctAboveSma200: 1,
    priorRunPct: 10,
    tightDays: 1,
    baseLengthDays: 1,
    perf1M: 1,
    perf3M: 1,
    dollarVolume: 1_000_000,
    avgDollarVol: 1_000_000,
    kyleScore: 3,
    ...partial,
  } as TradingIdea
}

function ids(rows: readonly TradingIdea[]): string[] {
  return rows.map((idea) => idea.ticker)
}

test('toggleIdeaSort starts numbers desc and text asc, then flips, then clears', () => {
  assert.deepEqual(toggleIdeaSort(null, 'price'), { key: 'price', dir: 'desc' })
  assert.deepEqual(toggleIdeaSort({ key: 'price', dir: 'desc' }, 'price'), { key: 'price', dir: 'asc' })
  assert.equal(toggleIdeaSort({ key: 'price', dir: 'asc' }, 'price'), null)
  assert.deepEqual(toggleIdeaSort(null, 'name'), { key: 'name', dir: 'asc' })
  assert.deepEqual(toggleIdeaSort({ key: 'name', dir: 'asc' }, 'name'), { key: 'name', dir: 'desc' })
  assert.equal(toggleIdeaSort({ key: 'name', dir: 'desc' }, 'name'), null)
  assert.deepEqual(toggleIdeaSort({ key: 'price', dir: 'desc' }, 'ticker'), { key: 'ticker', dir: 'asc' })
  assert.deepEqual(toggleIdeaSort({ key: 'name', dir: 'asc' }, 'rvol'), { key: 'rvol', dir: 'desc' })
  for (const key of IDEA_SORT_KEYS) {
    assert.ok(IDEA_SORT_KIND[key] === 'number' || IDEA_SORT_KIND[key] === 'text')
  }
})

test('no sort keeps the incoming order and does not mutate it', () => {
  const rows = [row({ ticker: 'B', kyleScore: 1 }), row({ ticker: 'A', kyleScore: 5 })]
  assert.deepEqual(ids(sortIdeas(rows, null)), ['B', 'A'])
  assert.deepEqual(ids(sortIdeas(rows, null)), ids(rows))
  sortIdeas(rows, { key: 'price', dir: 'asc' })
  assert.deepEqual(ids(rows), ['B', 'A'])
})

test('numeric columns sort desc and asc with null, undefined, and NaN last', () => {
  const numeric: { key: IdeaSortKey; field: keyof TradingIdea }[] = [
    { key: 'price', field: 'price' },
    { key: 'dayPct', field: 'dayPct' },
    { key: 'rvol', field: 'rvol' },
    { key: 'adr', field: 'adrPct' },
    { key: 'ext50', field: 'extensionAdr50' },
    { key: 'hi52', field: 'pctFrom52wHigh' },
    { key: 'trend', field: 'pctAboveSma200' },
    { key: 'priorRun', field: 'priorRunPct' },
    { key: 'm1', field: 'perf1M' },
    { key: 'm3', field: 'perf3M' },
    { key: 'score', field: 'kyleScore' },
  ]
  for (const { key, field } of numeric) {
    const rows = [
      row({ ticker: 'N', [field]: Number.NaN }),
      row({ ticker: 'L', [field]: 2 }),
      row({ ticker: 'U', [field]: undefined }),
      row({ ticker: 'H', [field]: 5 }),
      row({ ticker: 'Z', [field]: null }),
    ]
    assert.deepEqual(ids(sortIdeas(rows, { key, dir: 'desc' })), ['H', 'L', 'N', 'U', 'Z'], key)
    assert.deepEqual(ids(sortIdeas(rows, { key, dir: 'asc' })), ['L', 'H', 'N', 'U', 'Z'], key)
  }
})

test('dollar volume sorts the rendered value and keeps a non-finite result last', () => {
  const rows = [
    row({ ticker: 'Z', dollarVolume: 0, avgDollarVol: Number.NaN }),
    row({ ticker: 'A', dollarVolume: 0, avgDollarVol: 5_000_000 }),
    row({ ticker: 'B', dollarVolume: 50_000_000, avgDollarVol: 1 }),
    row({ ticker: 'C', dollarVolume: Number.NaN, avgDollarVol: 9_000_000 }),
  ]
  // The cell uses `dollarVolume || avgDollarVol`, so 0 and NaN fall through to the average.
  assert.deepEqual(ids(sortIdeas(rows, { key: 'dolVol', dir: 'desc' })), ['B', 'C', 'A', 'Z'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'dolVol', dir: 'asc' })), ['A', 'C', 'B', 'Z'])
})

test('text columns sort case-insensitively and keep blanks last both ways', () => {
  const rows = [
    row({ ticker: 'B', name: 'beta' }),
    row({ ticker: 'A', name: 'Alpha' }),
    row({ ticker: 'C', name: '  ' }),
    row({ ticker: 'D', name: 'alpha' }),
    row({ ticker: 'E', name: null as unknown as string }),
  ]
  assert.deepEqual(ids(sortIdeas(rows, { key: 'name', dir: 'asc' })), ['A', 'D', 'B', 'C', 'E'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'name', dir: 'desc' })), ['B', 'A', 'D', 'C', 'E'])

  const tickers = [row({ ticker: 'msft' }), row({ ticker: 'aapl' }), row({ ticker: 'NVDA' })]
  assert.deepEqual(ids(sortIdeas(tickers, { key: 'ticker', dir: 'asc' })), ['aapl', 'msft', 'NVDA'])
  assert.deepEqual(ids(sortIdeas(tickers, { key: 'ticker', dir: 'desc' })), ['NVDA', 'msft', 'aapl'])
})

test('group sorts by the displayed group and theme name', () => {
  const rows = [
    row({ ticker: 'Z', groupName: 'zeta', universeThemeName: 'Metals' }),
    row({ ticker: 'A', groupName: 'Alpha' }),
    row({ ticker: 'B', groupName: '  ', universeThemeName: 'beta' }),
    row({ ticker: 'N', groupName: '   ', universeThemeName: ' ' }),
  ]
  assert.deepEqual(ids(sortIdeas(rows, { key: 'group', dir: 'asc' })), ['A', 'B', 'Z', 'N'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'group', dir: 'desc' })), ['Z', 'B', 'A', 'N'])
})

test('catalyst sorts by headline text, then pending or error, with blanks last', () => {
  const rows = [
    row({ ticker: 'P', catalyst: 'zzz headline', catalystStatus: 'pending' }),
    row({ ticker: 'H', catalyst: null, catalystHeadline: 'Zebra' }),
    row({ ticker: 'L', catalyst: ' apple ' }),
    row({ ticker: 'X', catalyst: '   ' }),
    row({ ticker: 'R', catalyst: null, catalystStatus: 'error' }),
  ]
  assert.deepEqual(ids(sortIdeas(rows, { key: 'catalyst', dir: 'asc' })), ['L', 'R', 'P', 'H', 'X'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'catalyst', dir: 'desc' })), ['H', 'P', 'R', 'L', 'X'])
})

test('equal values keep the incoming order', () => {
  const rows = [
    row({ ticker: 'A', price: 10, name: 'Same', kyleScore: 4 }),
    row({ ticker: 'B', price: 10, name: 'same', kyleScore: 4 }),
    row({ ticker: 'C', price: 10, name: 'Same', kyleScore: 4 }),
  ]
  assert.deepEqual(ids(sortIdeas(rows, { key: 'price', dir: 'asc' })), ['A', 'B', 'C'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'price', dir: 'desc' })), ['A', 'B', 'C'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'name', dir: 'desc' })), ['A', 'B', 'C'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'score', dir: 'asc' })), ['A', 'B', 'C'])
})

test('pin sorts starred names and keeps the rest in place', () => {
  const rows = [row({ ticker: 'A' }), row({ ticker: 'B' }), row({ ticker: 'C' })]
  const starred = (ticker: string) => ticker === 'B' || ticker === 'C'
  assert.deepEqual(ids(sortIdeas(rows, { key: 'pin', dir: 'desc' }, { starred })), ['B', 'C', 'A'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'pin', dir: 'asc' }, { starred })), ['A', 'B', 'C'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'pin', dir: 'desc' })), ['A', 'B', 'C'])
})

test('tight sorts by tightDays then baseLengthDays, blanks last both ways', () => {
  const rows = [
    row({ ticker: 'A', tightDays: 4, baseLengthDays: Number.NaN }),
    row({ ticker: 'B', tightDays: 4, baseLengthDays: 1 }),
    row({ ticker: 'C', tightDays: 9, baseLengthDays: 0 }),
    row({ ticker: 'D', tightDays: Number.NaN, baseLengthDays: 100 }),
    row({ ticker: 'E', tightDays: 4, baseLengthDays: 8 }),
  ]
  assert.deepEqual(ids(sortIdeas(rows, { key: 'tight', dir: 'desc' })), ['C', 'E', 'B', 'A', 'D'])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'tight', dir: 'asc' })), ['B', 'E', 'A', 'C', 'D'])
})

test('earn sorts avoid, alert, then clear by soonest days, with unknown last', () => {
  const rows = [
    row({ ticker: 'U', earningsStatus: 'clear', daysToEarnings: null, earningsDate: null }),
    row({ ticker: 'CFAR', earningsStatus: 'clear', daysToEarnings: 20, earningsDate: '2026-06-01' }),
    row({ ticker: 'CNEAR', earningsStatus: 'clear', daysToEarnings: 5, earningsDate: '2026-02-01' }),
    row({ ticker: 'AL', earningsStatus: 'alert', daysToEarnings: 2, earningsDate: '2026-01-03' }),
    row({ ticker: 'AV0', earningsStatus: 'avoid', daysToEarnings: 0, earningsDate: '2026-01-01' }),
    row({ ticker: 'AV1', earningsStatus: 'avoid', daysToEarnings: 1, earningsDate: '2026-01-02' }),
    row({ ticker: 'U2', earningsStatus: 'clear', daysToEarnings: null, earningsDate: '  ' }),
    row({ ticker: 'AVN', earningsStatus: 'avoid', daysToEarnings: null, earningsDate: null }),
  ]
  assert.deepEqual(ids(sortIdeas(rows, { key: 'earn', dir: 'desc' })), [
    'AV0',
    'AV1',
    'AVN',
    'AL',
    'CNEAR',
    'CFAR',
    'U',
    'U2',
  ])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'earn', dir: 'asc' })), [
    'CFAR',
    'CNEAR',
    'AL',
    'AV1',
    'AV0',
    'AVN',
    'U',
    'U2',
  ])
})

test('the scan results headers sort in place and report that order', () => {
  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  assert.match(table, /sortIdeas\(/)
  assert.match(table, /toggleIdeaSort/)
  assert.match(table, /pulse-sort-hint/)
  assert.match(table, /aria-sort/)
  assert.match(table, /onDisplayedChange\?\.\(ideas\)/)
  assert.match(table, /▲/)
  assert.match(table, /▼/)
  assert.match(table, /↕/)
  assert.match(table, /cursor-pointer/)
})

test('mobile sort lists default order and every column, and shares header direction', () => {
  const choices = ideaSortChoices()
  assert.deepEqual(
    choices.map((choice) => choice.label),
    [
      'Default order',
      'Watchlist',
      'Ticker',
      'Company',
      'Group',
      'Theme',
      'Price',
      'Day%',
      'RVOL',
      'ADR%',
      'Ext50',
      '% 52w Hi',
      'Trend',
      'Prior run%',
      'Tight',
      '1M',
      '3M',
      'DolVol',
      'Score',
      'Grade',
      'Earn',
      'Catalyst',
    ],
  )
  assert.deepEqual(choices.map((choice) => choice.value), ['', ...IDEA_SORT_KEYS])

  assert.equal(selectIdeaSortColumn({ key: 'price', dir: 'asc' }, ''), null)
  assert.equal(selectIdeaSortColumn({ key: 'price', dir: 'asc' }, 'nope'), null)
  assert.deepEqual(selectIdeaSortColumn(null, 'price'), { key: 'price', dir: 'desc' })
  assert.deepEqual(selectIdeaSortColumn(null, 'name'), { key: 'name', dir: 'asc' })
  assert.deepEqual(selectIdeaSortColumn({ key: 'price', dir: 'asc' }, 'price'), { key: 'price', dir: 'asc' })
  assert.deepEqual(selectIdeaSortColumn({ key: 'name', dir: 'desc' }, 'rvol'), { key: 'rvol', dir: 'desc' })
  assert.equal(toggleIdeaSortDir(null), null)
  assert.deepEqual(toggleIdeaSortDir({ key: 'price', dir: 'desc' }), { key: 'price', dir: 'asc' })
  assert.deepEqual(toggleIdeaSortDir({ key: 'name', dir: 'asc' }), { key: 'name', dir: 'desc' })

  const rows = [row({ ticker: 'A', price: 1 }), row({ ticker: 'B', price: 5 })]
  const byPrice = selectIdeaSortColumn(null, 'price')
  assert.deepEqual(ids(sortIdeas(rows, byPrice)), ['B', 'A'])
  assert.deepEqual(ids(sortIdeas(rows, toggleIdeaSortDir(byPrice))), ['A', 'B'])
  assert.deepEqual(ids(sortIdeas(rows, selectIdeaSortColumn(byPrice, ''))), ['A', 'B'])
})

test('the mobile card list has a sort select above the cards and hides it with no rows', () => {
  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  const emptyAt = table.indexOf('No ideas match current filters.')
  const controlAt = table.indexOf('<MobileIdeaSort')
  const cardAt = table.indexOf('<IdeaCard')
  assert.ok(emptyAt !== -1 && controlAt !== -1 && cardAt !== -1)
  assert.ok(controlAt > emptyAt)
  assert.ok(controlAt < cardAt)
  const control = table.slice(table.indexOf('function MobileIdeaSort'), table.indexOf('function columnAriaSort'))
  assert.match(control, /md:hidden/)
  assert.match(control, /aria-label="Sort"/)
  assert.match(control, /ideaSortChoices\(/)
  assert.match(control, /selectIdeaSortColumn/)
  assert.match(control, /toggleIdeaSortDir/)
  assert.match(control, /▲\/▼/)
  assert.match(control, /disabled=\{sort == null\}/)
})

const THEME_CATALOG: ThemeCatalogData = {
  generatedAt: '2026-01-01T00:00:00.000Z',
  themes: [
    { slug: 'cybersecurity', name: 'Cybersecurity', count: 2 },
    { slug: 'wearables', name: 'Wearables', count: 1 },
    { slug: 'alpha', name: 'Alpha', count: 1 },
  ],
  subthemes: [
    { slug: 'network', name: 'Network', theme: 'cybersecurity', count: 1 },
    { slug: 'longsub', name: 'X'.repeat(30), theme: 'wearables', count: 1 },
    { slug: 'other', name: 'Other', theme: 'alpha', count: 1 },
  ],
}

test('theme column text uses the first slug, a compact child sub-theme, and lists the rest', () => {
  assert.equal(THEME_CELL_COMPACT_MAX, 40)
  assert.equal('Cybersecurity · Network'.length <= THEME_CELL_COMPACT_MAX, true)
  const shown = themeColumnText(
    { themes: ['cybersecurity', 'wearables'], subthemes: ['network', 'other'] },
    THEME_CATALOG,
  )
  assert.equal(shown.text, 'Cybersecurity · Network')
  assert.match(shown.title, /Cybersecurity, Wearables/)
  assert.match(shown.title, /Sub-themes: Network, Other/)

  const long = themeColumnText({ themes: ['wearables'], subthemes: ['longsub'] }, THEME_CATALOG)
  assert.equal(long.text, 'Wearables')
  assert.match(long.title, /Wearables/)
  assert.match(long.title, /X{30}/)

  const foreign = themeColumnText({ themes: ['wearables'], subthemes: ['other'] }, THEME_CATALOG)
  assert.equal(foreign.text, 'Wearables')
  assert.match(foreign.title, /Sub-themes: Other/)

  assert.deepEqual(themeColumnText({}, THEME_CATALOG), { text: THEME_CELL_EMPTY, title: '' })
  assert.deepEqual(themeColumnText({ themes: [], subthemes: [] }, null), { text: THEME_CELL_EMPTY, title: '' })
  assert.equal(
    themeColumnText({ themes: ['  '], subthemes: [''], universeThemeName: 'Cybersecurity' } as never, THEME_CATALOG)
      .text,
    THEME_CELL_EMPTY,
  )
  assert.equal(themeColumnText({ themes: ['cybersecurity'] }, null).text, 'cybersecurity')
  assert.equal(
    themeColumnText({ themes: ['cybersecurity'], subthemes: ['network'] }, null).text,
    'cybersecurity',
  )
})

test('theme sorts by the displayed label and keeps blanks last both ways', () => {
  assert.equal(IDEA_SORT_KIND.theme, 'text')
  assert.deepEqual(IDEA_SORT_KEYS.slice(0, 6), ['pin', 'ticker', 'name', 'group', 'theme', 'price'])
  assert.deepEqual(toggleIdeaSort(null, 'theme'), { key: 'theme', dir: 'asc' })
  assert.deepEqual(toggleIdeaSort({ key: 'theme', dir: 'asc' }, 'theme'), { key: 'theme', dir: 'desc' })
  assert.equal(toggleIdeaSort({ key: 'theme', dir: 'desc' }, 'theme'), null)

  const rows = [
    row({ ticker: 'Z', themes: [] }),
    row({ ticker: 'B', themes: ['cybersecurity'], subthemes: ['network'] }),
    row({ ticker: 'A', themes: ['wearables'], subthemes: ['longsub'] }),
    row({ ticker: 'N' }),
    row({ ticker: 'C', themes: ['wearables'] }),
    row({ ticker: 'M', themes: ['cybersecurity', 'alpha'], subthemes: ['network'] }),
  ]
  // Visible text: B and M "Cybersecurity · Network", A and C "Wearables", Z and N blank.
  assert.deepEqual(ids(sortIdeas(rows, { key: 'theme', dir: 'asc' }, { themeCatalog: THEME_CATALOG })), [
    'B',
    'M',
    'A',
    'C',
    'Z',
    'N',
  ])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'theme', dir: 'desc' }, { themeCatalog: THEME_CATALOG })), [
    'A',
    'C',
    'B',
    'M',
    'Z',
    'N',
  ])
  assert.deepEqual(ids(sortIdeas(rows, { key: 'theme', dir: 'asc' })), ['B', 'M', 'A', 'C', 'Z', 'N'])
})

test('scan results headers are Company then Group then Theme, and sticky headers stay sticky', () => {
  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  const keys = [...table.matchAll(/<ResizableTh[\s\S]*?colKey="([A-Za-z0-9]+)"/g)].map((match) => match[1])
  assert.deepEqual(keys, [...IDEA_SORT_KEYS])
  assert.match(table, /label="Company"/)
  assert.match(table, />\s*Company\s*</)
  assert.doesNotMatch(table, /label="Name"/)
  assert.match(table, /colKey="theme"[\s\S]*hidden lg:table-cell/)
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
  assert.match(css, /th\.qm-th-resizable\.sticky\s*\{[^}]*position:\s*sticky/)
})
