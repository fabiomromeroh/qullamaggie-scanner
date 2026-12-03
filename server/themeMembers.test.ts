import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { finvizLiquidityTokens } from '../src/lib/groupPeriod.ts'
import { FinvizScreenerBlocked, screenerPageFromHtml } from './groupMembersBuild.ts'
import {
  attachThemes,
  buildThemeScreenerUrl,
  clearThemeSnapshotCache,
  formatThemeSnapshot,
  invertThemeMembers,
  loadThemeSnapshot,
  themeCatalog,
  themesForTicker,
  validateThemeSnapshot,
  writeThemeSnapshotAtomic,
  THEME_MIN_AVG_VOL,
  THEME_MIN_PRICE,
  type ThemeSnapshot,
} from './themeMembers.ts'
import { buildAndWriteThemeSnapshot, buildThemeSnapshot, parseThemeCatalog } from './themeMembersBuild.ts'

const FILTERS_HTML = readFileSync('server/fixtures/finviz-theme-filters-sample.html', 'utf8')
const SCREENER_HTML = readFileSync('server/fixtures/finviz-theme-screener-sample.html', 'utf8')

function sample(): ThemeSnapshot {
  const themes = {
    artificialintelligence: { name: 'Artificial Intelligence', tickers: ['AAPL', 'ADBE'], count: 2 },
    wearables: { name: 'Wearables', tickers: ['AAPL'], count: 1 },
  }
  const subthemes = {
    aiagi: { name: 'AI - AGI, general intelligence', theme: 'artificialintelligence', tickers: ['ADBE'], count: 1 },
    wearablessport: { name: 'Wearables - Sports', theme: 'wearables', tickers: ['AAPL'], count: 1 },
  }
  return {
    version: 1,
    source: 'finviz',
    sourceNote: 'unit sample',
    generatedAt: '2026-12-03T18:00:00.000Z',
    filters: { minPrice: 1, minAvgVolume: 50_000 },
    themes,
    subthemes,
    tickers: invertThemeMembers(themes, subthemes),
  }
}

test('buildThemeScreenerUrl uses the free screener with the $1 / 50K floor', () => {
  const tokens = finvizLiquidityTokens(THEME_MIN_PRICE, THEME_MIN_AVG_VOL)
  assert.equal(tokens.mapped, true)
  const url = new URL(buildThemeScreenerUrl('theme', 'artificialintelligence', 21, tokens.price, tokens.avgVol))
  assert.equal(url.origin + url.pathname, 'https://finviz.com/screener/stocks')
  assert.equal(url.searchParams.get('v'), '141')
  assert.equal(url.searchParams.get('f'), 'theme_artificialintelligence,sh_price_o1,sh_avgvol_o50')
  assert.equal(url.searchParams.get('r'), '21')
  const sub = new URL(buildThemeScreenerUrl('subtheme', 'aiagi', 1, tokens.price, tokens.avgVol))
  assert.equal(sub.searchParams.get('f'), 'subtheme_aiagi,sh_price_o1,sh_avgvol_o50')
  assert.throws(() => buildThemeScreenerUrl('theme', 'bad slug', 1, tokens.price, tokens.avgVol))
})

test('parseThemeCatalog reads real filter definitions: skips Any, Custom (Elite) and orphan parents', () => {
  const catalog = parseThemeCatalog(FILTERS_HTML)
  assert.ok(catalog)
  assert.deepEqual(
    catalog.themes.map((t) => t.slug),
    ['artificialintelligence', 'semiconductors', 'wearables'],
  )
  assert.equal(catalog.themes[0]!.name, 'Artificial Intelligence')
  assert.deepEqual(
    catalog.subthemes.map((s) => [s.slug, s.theme]),
    [
      ['aiadssearch', 'artificialintelligence'],
      ['aiagi', 'artificialintelligence'],
      ['semisfoundries', 'semiconductors'],
      ['wearablessport', 'wearables'],
    ],
  )
  assert.equal(catalog.subthemes.some((s) => s.slug === 'orphansub'), false)
  assert.equal(catalog.subthemes.some((s) => s.slug === 'modal'), false)
})

test('parseThemeCatalog returns null when the page has no filter definitions', () => {
  assert.equal(parseThemeCatalog('<html><title>Just a moment...</title></html>'), null)
})

test('screenerPageFromHtml reads rows and totalCount from the theme screener fixture', () => {
  const page = screenerPageFromHtml(200, SCREENER_HTML)
  assert.deepEqual(
    page.rows.map((r) => r.ticker),
    ['AAPL', 'ADBE', 'AES'],
  )
  assert.equal(page.totalCount, 85)
  assert.throws(() => screenerPageFromHtml(403, ''), FinvizScreenerBlocked)
})

test('invertThemeMembers lists every theme and sub-theme per ticker (multi-theme)', () => {
  const inv = invertThemeMembers(sample().themes, sample().subthemes)
  assert.deepEqual(inv.AAPL, { themes: ['artificialintelligence', 'wearables'], subthemes: ['wearablessport'] })
  assert.deepEqual(inv.ADBE, { themes: ['artificialintelligence'], subthemes: ['aiagi'] })
})

test('validateThemeSnapshot accepts a good file and survives a format round trip', () => {
  const snap = sample()
  const parsed = JSON.parse(formatThemeSnapshot(snap)) as unknown
  const checked = validateThemeSnapshot(parsed)
  assert.equal(checked.ok, true)
  if (checked.ok) assert.deepEqual(checked.snapshot, snap)
})

test('validateThemeSnapshot rejects an inverted map that disagrees with the forward maps', () => {
  const raw = JSON.parse(JSON.stringify(sample())) as ThemeSnapshot
  raw.tickers.AAPL!.themes = ['artificialintelligence']
  assert.equal(validateThemeSnapshot(raw).ok, false)
  const orphan = JSON.parse(JSON.stringify(sample())) as ThemeSnapshot
  orphan.subthemes.aiagi!.theme = 'nosuchtheme'
  assert.equal(validateThemeSnapshot(orphan).ok, false)
  const count = JSON.parse(JSON.stringify(sample())) as ThemeSnapshot
  count.themes.wearables!.count = 9
  assert.equal(validateThemeSnapshot(count).ok, false)
  assert.equal(validateThemeSnapshot({ version: 2 }).ok, false)
})

test('themesForTicker / attachThemes tag known tickers and leave unknown ones empty', () => {
  const snap = sample()
  assert.deepEqual(themesForTicker(snap, 'aapl').themes, ['artificialintelligence', 'wearables'])
  assert.deepEqual(themesForTicker(snap, 'ZZZZ'), { themes: [], subthemes: [] })
  const rows = attachThemes([{ ticker: 'ADBE', x: 1 }, { ticker: 'NOPE' }, { symbol: 'AAPL' }], snap)
  assert.deepEqual(rows[0], { ticker: 'ADBE', x: 1, themes: ['artificialintelligence'], subthemes: ['aiagi'] })
  assert.deepEqual(rows[1], { ticker: 'NOPE', themes: [], subthemes: [] })
  assert.deepEqual(rows[2]?.themes, ['artificialintelligence', 'wearables'])
  // Missing snapshot: rows pass through untouched, no guessed tags.
  assert.deepEqual(attachThemes([{ ticker: 'AAPL' }], null), [{ ticker: 'AAPL' }])
})

test('themeCatalog exposes slug, label, parent and count sorted by name', () => {
  const cat = themeCatalog(sample())
  assert.deepEqual(cat.themes.map((t) => t.slug), ['artificialintelligence', 'wearables'])
  assert.deepEqual(cat.subthemes[0], {
    slug: 'aiagi',
    name: 'AI - AGI, general intelligence',
    theme: 'artificialintelligence',
    count: 1,
  })
})

test('write + load round trip uses an atomic temp file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'themes-'))
  try {
    const dest = join(dir, 'finviz-theme-members.json')
    clearThemeSnapshotCache()
    assert.equal(loadThemeSnapshot(dest).ok, false)
    writeThemeSnapshotAtomic(sample(), dest)
    const loaded = loadThemeSnapshot(dest)
    assert.equal(loaded.ok, true)
    assert.equal(existsSync(join(dir, `.finviz-theme-members.json.${process.pid}.tmp`)), false)
    writeFileSync(dest, '{not json')
    clearThemeSnapshotCache()
    assert.equal(loadThemeSnapshot(dest).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the committed snapshot is valid and carries all 40 themes and 268 sub-themes', () => {
  clearThemeSnapshotCache()
  const loaded = loadThemeSnapshot('server/data/finviz-theme-members.json')
  assert.equal(loaded.ok, true)
  if (!loaded.ok) return
  const s = loaded.snapshot
  assert.equal(Object.keys(s.themes).length, 40)
  assert.equal(Object.keys(s.subthemes).length, 268)
  assert.ok(Object.keys(s.tickers).length > 500)
  assert.deepEqual(s.filters, { minPrice: 1, minAvgVolume: 50_000 })
  for (const sub of Object.values(s.subthemes)) assert.ok(s.themes[sub.theme])
})

type FetchFn = typeof globalThis.fetch

async function withStubbedFetch<T>(
  respond: (url: URL) => { status: number; body: string },
  run: (calls: URL[]) => Promise<T>,
): Promise<T> {
  const real: FetchFn = globalThis.fetch
  const calls: URL[] = []
  globalThis.fetch = (async (input: Parameters<FetchFn>[0]) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    calls.push(url)
    const { status, body } = respond(url)
    return new Response(body, { status })
  }) as FetchFn
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = real
  }
}

function pageFor(url: URL): { status: number; body: string } {
  if (!url.searchParams.get('f')) return { status: 200, body: FILTERS_HTML }
  const filter = url.searchParams.get('f')!.split(',')[0]!
  if (filter === 'theme_artificialintelligence') return { status: 200, body: SCREENER_HTML }
  const ticker = filter.startsWith('subtheme_') ? 'ADBE' : 'AMD'
  return {
    status: 200,
    body: `<script>{"rows":[{"text":{"ticker":"${ticker}","company":"X"}}],"totalCount":1,"firstRow":0}</script>`,
  }
}

test('buildThemeSnapshot walks every catalog theme and sub-theme and inverts per ticker', async () => {
  const snap = await withStubbedFetch(pageFor, async (calls) => {
    const built = await buildThemeSnapshot({ now: () => new Date('2026-12-03T18:00:00.000Z') })
    const filters = calls.map((u) => u.searchParams.get('f')).filter(Boolean)
    assert.equal(filters.length, 7) // 3 themes + 4 sub-themes, one short page each
    assert.ok(filters.every((f) => f!.endsWith(',sh_price_o1,sh_avgvol_o50')))
    assert.ok(calls.every((u) => u.hostname === 'finviz.com'))
    return built
  })
  assert.deepEqual(Object.keys(snap.themes).sort(), ['artificialintelligence', 'semiconductors', 'wearables'])
  assert.deepEqual(snap.themes.artificialintelligence!.tickers, ['AAPL', 'ADBE', 'AES'])
  assert.equal(snap.subthemes.aiagi!.theme, 'artificialintelligence')
  assert.deepEqual(snap.tickers.ADBE, { themes: ['artificialintelligence'], subthemes: ['aiadssearch', 'aiagi', 'semisfoundries', 'wearablessport'] })
  assert.equal(snap.generatedAt, '2026-12-03T18:00:00.000Z')
})

test('a Finviz 403 aborts the build and never writes or replaces the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'themes-block-'))
  try {
    const dest = join(dir, 'finviz-theme-members.json')
    writeFileSync(dest, 'previous good snapshot')
    // Catalog page loads, then the first theme page is blocked.
    const respond = (url: URL) =>
      url.searchParams.get('f') ? { status: 403, body: 'Forbidden' } : { status: 200, body: FILTERS_HTML }
    await withStubbedFetch(respond, async () => {
      await assert.rejects(buildAndWriteThemeSnapshot(dest), /blocked/i)
    })
    assert.equal(readFileSync(dest, 'utf8'), 'previous good snapshot')
    // Blocked on the very first (catalog) request.
    await withStubbedFetch(() => ({ status: 403, body: '' }), async () => {
      await assert.rejects(buildThemeSnapshot(), FinvizScreenerBlocked)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
