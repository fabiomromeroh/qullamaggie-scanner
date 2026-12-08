import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ThemePerf, ThemePerfRow } from '../src/lib/themePerformance.ts'
import {
  LEADING_THEMES_COUNT,
  LEADING_THEMES_PERIOD,
  LEADING_THEMES_STAGE1_SOURCE,
  universeFromThemes,
} from './leadingThemesUniverse.ts'
import type { ThemeSnapshot } from './themeMembers.ts'

function perf(m1: number | null): ThemePerf {
  return { d1: m1, w1: m1, m1, m3: m1, m6: m1 }
}

function row(
  slug: string,
  name: string,
  m1: number | null,
  settled: boolean | undefined = true,
): ThemePerfRow {
  return {
    slug,
    name,
    members: 10,
    covered: m1 == null ? 0 : 10,
    perf: perf(m1),
    leaders: null,
    leadersParsed: 0,
    settled: settled as boolean,
    rank: 0,
  }
}

function snapshot(
  themes: Record<string, { name: string; tickers: string[] }>,
): ThemeSnapshot {
  const mapped: ThemeSnapshot['themes'] = {}
  for (const [slug, theme] of Object.entries(themes)) {
    mapped[slug] = { name: theme.name, tickers: theme.tickers, count: theme.tickers.length }
  }
  return {
    version: 1,
    source: 'finviz',
    sourceNote: 'test',
    generatedAt: '2026-12-01T00:00:00.000Z',
    filters: { minPrice: 1, minAvgVolume: 50_000 },
    themes: mapped,
    subthemes: {},
    tickers: {},
  }
}

test('leading themes count matches the groups universe', () => {
  assert.equal(LEADING_THEMES_COUNT, 12)
  assert.equal(LEADING_THEMES_PERIOD, '1m')
  assert.equal(LEADING_THEMES_STAGE1_SOURCE, 'leading-themes-top12')
})

test('top 12 themes dedupe tickers, cap the list, and label the better-ranked theme', () => {
  const themes: ThemePerfRow[] = []
  const members: Record<string, { name: string; tickers: string[] }> = {}
  for (let i = 0; i < 13; i++) {
    const slug = `t${String(i).padStart(2, '0')}`
    const name = `Theme ${i}`
    themes.push(row(slug, name, 100 - i))
    members[slug] = { name, tickers: [`S${i}`] }
  }
  members.t00 = { name: 'Theme 0', tickers: ['aaa', 'DUP', 'BOTH'] }
  members.t01 = { name: 'Theme 1', tickers: ['dup', 'BBB'] }
  members.t12 = { name: 'Theme 12', tickers: ['ZZZ', 'BOTH'] }
  const built = universeFromThemes(themes, snapshot(members))
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.equal(built.meta.themes.length, 12)
  assert.equal(built.meta.themes.some((theme) => theme.slug === 't12'), false)
  assert.equal(built.meta.themes[0]?.slug, 't00')
  assert.equal(built.meta.themes[0]?.perf, 100)
  assert.equal(built.hits.filter((hit) => hit.symbol === 'DUP').length, 1)
  assert.equal(built.hits.some((hit) => hit.symbol === 'ZZZ'), false)
  assert.equal(built.lookup('DUP')?.themeId, 't00')
  assert.equal(built.lookup('DUP')?.themeName, 'Theme 0')
  assert.equal(built.lookup('BBB')?.themeName, 'Theme 1')
  assert.equal(built.lookup('BOTH')?.themeId, 't00')
  assert.equal(built.lookup('ZZZ')?.themeName, 'Theme 12')
  assert.equal(built.lookup('NOPE'), null)
  assert.equal(built.leadingSymbols.has('BBB'), true)
  assert.equal(built.meta.symbolCount, built.hits.length)

  const capped = universeFromThemes(themes, snapshot(members), { cap: 2 })
  assert.equal(capped.ok, true)
  if (!capped.ok) return
  assert.deepEqual(
    capped.hits.map((hit) => hit.symbol),
    ['AAA', 'DUP'],
  )
  assert.equal(capped.meta.symbolCount, 2)
  assert.equal(capped.leadingSymbols.has('BBB'), true)
})

test('a missing median is left out, and fewer than 12 eligible themes still scan', () => {
  const themes = [
    row('none', 'None', null),
    row('hot', 'Hot', 8),
    row('warm', 'Warm', 3),
  ]
  const members = snapshot({
    none: { name: 'None', tickers: ['NO'] },
    hot: { name: 'Hot', tickers: ['HOT'] },
    warm: { name: 'Warm', tickers: ['WARM'] },
  })
  const built = universeFromThemes(themes, members, { count: 12 })
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.deepEqual(
    built.meta.themes.map((theme) => theme.slug),
    ['hot', 'warm'],
  )
  assert.deepEqual(
    built.hits.map((hit) => hit.symbol),
    ['HOT', 'WARM'],
  )
})

test('an unsettled theme blocks the universe, and an empty ranking is an error', () => {
  const members = snapshot({
    hot: { name: 'Hot', tickers: ['HOT'] },
    wait: { name: 'Wait', tickers: ['WAIT'] },
  })
  const pending = universeFromThemes(
    [row('hot', 'Hot', 5), row('wait', 'Wait', null, false)],
    members,
  )
  assert.equal(pending.ok, false)
  if (pending.ok) return
  assert.equal(pending.incomplete, true)
  assert.equal(pending.error, 'Ranking themes: 1/2 loaded')

  const empty = universeFromThemes([row('hot', 'Hot', null), row('wait', 'Wait', null)], members)
  assert.equal(empty.ok, false)
  if (empty.ok) return
  assert.equal(empty.incomplete, undefined)
  assert.equal(empty.error, 'leading-themes universe empty')

  const missing = universeFromThemes([row('hot', 'Hot', 5)], null)
  assert.equal(missing.ok, false)
  if (missing.ok) return
  assert.match(missing.error, /build:themes/)
})

test('an unsettled theme is counted against every theme, not the top-12 cut', () => {
  const themes: ThemePerfRow[] = []
  const members: Record<string, { name: string; tickers: string[] }> = {}
  for (let i = 0; i < 40; i++) {
    const slug = `t${String(i).padStart(2, '0')}`
    themes.push(row(slug, `Theme ${i}`, i < 19 ? 1 : null, i < 19))
    members[slug] = { name: `Theme ${i}`, tickers: [`S${i}`] }
  }
  const built = universeFromThemes(themes, snapshot(members), { count: 12 })
  assert.equal(built.ok, false)
  if (built.ok) return
  assert.equal(built.incomplete, true)
  assert.equal(built.error, 'Ranking themes: 19/40 loaded')

  const withMembers = universeFromThemes(themes, snapshot(members), {
    count: 12,
    membersLoaded: 900,
    membersTotal: 881,
  })
  assert.equal(withMembers.ok, false)
  if (withMembers.ok) return
  assert.equal(withMembers.error, 'Ranking themes: 19/40 loaded (881/881 member returns)')
})

test('a row that omits settled is treated as ready', () => {
  const themes = [row('hot', 'Hot', 4, undefined)]
  const built = universeFromThemes(
    themes,
    snapshot({ hot: { name: 'Hot', tickers: ['HOT'] } }),
  )
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.equal(built.hits[0]?.symbol, 'HOT')
})
