import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clampThemeRank,
  formatScanProgressBanner,
  formatScanProgressShort,
  formatThemeRankingLine,
  waitForThemeRanking,
  type ScanProgress,
  type ThemeRankSnapshot,
} from '../src/lib/scanProgress.ts'
import { getScanRuntimeStatus, setScanProgress } from './scanCache.ts'

function snap(over: Partial<ThemeRankSnapshot> = {}): ThemeRankSnapshot {
  return {
    themesReady: 0,
    themesTotal: 40,
    membersLoaded: 0,
    membersTotal: 881,
    settled: false,
    error: null,
    ...over,
  }
}

test('theme ranking text clamps ready and loaded so neither exceeds its total', () => {
  assert.equal(
    formatThemeRankingLine({ themesReady: 31, themesTotal: 40, membersLoaded: 880, membersTotal: 881 }),
    'Ranking themes: 31/40 loaded (880/881 member returns)',
  )
  assert.equal(
    formatThemeRankingLine({ themesReady: 50, themesTotal: 40, membersLoaded: 900, membersTotal: 881 }),
    'Ranking themes: 40/40 loaded (881/881 member returns)',
  )
  assert.equal(
    formatThemeRankingShortCounts(),
    'Ranking themes 31/40',
  )
})

function formatThemeRankingShortCounts(): string {
  return formatScanProgressShort({
    phase: 'themes-ranking',
    themesReady: 31,
    themesTotal: 40,
    membersLoaded: 880,
    membersTotal: 881,
    startedAt: '2026-06-15T12:00:00.000Z',
    source: 'themes',
    period: '1m',
  })!
}

test('the theme gate resolves as soon as the last theme settles', async () => {
  let ticks = 0
  const start = 10_000
  const seen: ThemeRankSnapshot[] = []
  const result = await waitForThemeRanking({
    pollMs: 500,
    capMs: 120_000,
    now: () => start + ticks * 500,
    sleep: async () => {
      ticks += 1
    },
    read: () => snap(ticks >= 3 ? { themesReady: 40, membersLoaded: 881, settled: true } : { themesReady: 31, membersLoaded: 880 }),
    onTick: (snapshot) => seen.push(snapshot),
  })
  assert.equal(result.ok, true)
  assert.equal(ticks, 3)
  assert.equal(seen.at(-1)?.themesReady, 40)
  assert.equal(seen.at(-1)?.themesTotal, 40)
  assert.ok(seen.every((row) => row.themesReady <= row.themesTotal))
  assert.ok(seen.every((row) => row.membersLoaded <= row.membersTotal))
})

test('the theme gate honours the cap and keeps the ranking text', async () => {
  let ticks = 0
  const result = await waitForThemeRanking({
    pollMs: 500,
    capMs: 1_000,
    now: () => ticks * 500,
    sleep: async () => {
      ticks += 1
    },
    read: () => snap({ themesReady: 31, membersLoaded: 880, settled: false }),
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error, 'Ranking themes: 31/40 loaded (880/881 member returns)')
  assert.equal(result.snapshot.themesReady, 31)
  assert.ok(ticks >= 2)
  assert.ok(ticks <= 3)
})

test('an empty theme ranking fails immediately', async () => {
  let slept = 0
  const result = await waitForThemeRanking({
    capMs: 120_000,
    sleep: async () => {
      slept += 1
    },
    read: () => snap({ themesTotal: 0, membersTotal: 0, error: 'Theme snapshot missing' }),
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error, 'Theme snapshot missing')
  assert.equal(slept, 0)
})

test('over-reported ready counts are clamped and do not settle a theme the reader still calls pending', () => {
  const clamped = clampThemeRank(snap({ themesReady: 19, themesTotal: 12, membersLoaded: 900, membersTotal: 881 }))
  assert.equal(clamped.themesReady, 12)
  assert.equal(clamped.themesTotal, 12)
  assert.equal(clamped.membersLoaded, 881)
  assert.equal(clamped.settled, false)
})

test('scan status exposes the progress object and clears it', () => {
  const progress: ScanProgress = {
    phase: 'themes-ranking',
    themesReady: 31,
    themesTotal: 40,
    membersLoaded: 880,
    membersTotal: 881,
    startedAt: '2026-06-15T12:00:00.000Z',
    source: 'themes',
    period: '1m',
  }
  setScanProgress(progress)
  try {
    const status = getScanRuntimeStatus()
    assert.equal(status.progress?.phase, 'themes-ranking')
    assert.equal(status.progress?.themesReady, 31)
    assert.equal(status.progress?.themesTotal, 40)
    assert.equal(status.progress?.membersLoaded, 880)
    assert.equal(status.progress?.membersTotal, 881)
    assert.equal(status.progress?.source, 'themes')
    assert.equal(status.progress?.period, '1m')
    assert.equal(status.progress?.startedAt, progress.startedAt)
    assert.ok((status.progress?.themesReady ?? 0) <= (status.progress?.themesTotal ?? 0))
    assert.equal(
      formatScanProgressBanner(status.progress, 99),
      'Ranking themes: 31/40 loaded (880/881 member returns)',
    )
    assert.equal(formatScanProgressShort(status.progress), 'Ranking themes 31/40')
  } finally {
    setScanProgress(null)
    assert.equal(getScanRuntimeStatus().progress, null)
  }
})

test('later scan phases have their own banner text', () => {
  const base: ScanProgress = {
    phase: 'scoring',
    themesReady: 40,
    themesTotal: 40,
    membersLoaded: 881,
    membersTotal: 881,
    startedAt: '2026-06-15T12:00:00.000Z',
    source: 'themes',
    period: '1m',
  }
  assert.equal(formatScanProgressBanner(base, 12), 'Scoring names…')
  assert.equal(formatScanProgressShort(base), 'Scoring names')
  assert.equal(
    formatScanProgressBanner({ ...base, phase: 'stage1', source: 'groups' }, 12),
    'Scanning US market… Stage 1 found 12 names',
  )
  assert.equal(formatScanProgressBanner({ ...base, phase: 'stage1', source: 'themes' }, 12), 'Scanning US market…')
})
