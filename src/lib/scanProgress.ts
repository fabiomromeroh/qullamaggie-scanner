/**
 * Scan progress shared by the status endpoint and the results banner.
 * Counts are always ready/total over the whole theme set: ready never exceeds total.
 */
import type { ScanSource } from './scanSource'
import type { GroupPeriod } from '../types'

export type ScanPhase = 'themes-ranking' | 'stage1' | 'scoring'

export interface ThemeRankCounts {
  themesReady: number
  themesTotal: number
  membersLoaded: number
  membersTotal: number
}

export interface ThemeRankSnapshot extends ThemeRankCounts {
  /** True when every theme has been resolved at least once. */
  settled: boolean
  /** Fatal snapshot error. Empty ranking stops the wait immediately. */
  error: string | null
}

export interface ScanProgress extends ThemeRankCounts {
  phase: ScanPhase
  startedAt: string
  source: ScanSource
  period: GroupPeriod
}

function whole(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.floor(value)
}

/** Clamp ready/loaded so neither count can render above its total. */
export function clampThemeRank(snapshot: ThemeRankSnapshot): ThemeRankSnapshot {
  const themesTotal = whole(snapshot.themesTotal)
  const membersTotal = whole(snapshot.membersTotal)
  const themesReady = Math.min(whole(snapshot.themesReady), themesTotal)
  const membersLoaded = Math.min(whole(snapshot.membersLoaded), membersTotal)
  const error = snapshot.error
  return {
    themesReady,
    themesTotal,
    membersLoaded,
    membersTotal,
    settled: Boolean(snapshot.settled) && !error && themesTotal > 0 && themesReady >= themesTotal,
    error,
  }
}

/** `Ranking themes: 31/40 loaded (880/881 member returns)`. */
export function formatThemeRankingLine(counts: ThemeRankCounts): string {
  const themesTotal = whole(counts.themesTotal)
  const themesReady = Math.min(whole(counts.themesReady), themesTotal)
  const membersTotal = whole(counts.membersTotal)
  const membersLoaded = Math.min(whole(counts.membersLoaded), membersTotal)
  return `Ranking themes: ${themesReady}/${themesTotal} loaded (${membersLoaded}/${membersTotal} member returns)`
}

/** Short line for the results label, for example `Ranking themes 31/40`. */
export function formatThemeRankingShort(counts: ThemeRankCounts): string {
  const themesTotal = whole(counts.themesTotal)
  const themesReady = Math.min(whole(counts.themesReady), themesTotal)
  return `Ranking themes ${themesReady}/${themesTotal}`
}

export function formatScanProgressBanner(
  progress: ScanProgress | null | undefined,
  stage1Count?: number | null,
): string | null {
  if (!progress) return null
  if (progress.phase === 'themes-ranking') return formatThemeRankingLine(progress)
  if (progress.phase === 'scoring') return 'Scoring names…'
  if (progress.phase === 'stage1' && progress.source !== 'themes' && stage1Count != null) {
    return `Scanning US market… Stage 1 found ${stage1Count} names`
  }
  if (progress.phase === 'stage1') return 'Scanning US market…'
  return null
}

export function formatScanProgressShort(progress: ScanProgress | null | undefined): string | null {
  if (!progress) return null
  if (progress.phase === 'themes-ranking') return formatThemeRankingShort(progress)
  if (progress.phase === 'scoring') return 'Scoring names'
  if (progress.phase === 'stage1') return 'Building universe'
  return null
}

export const THEME_RANK_POLL_MS = 500
export const THEME_RANK_CAP_MS = 120_000

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface ThemeRankWaitOptions {
  pollMs?: number
  capMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  read: () => ThemeRankSnapshot
  onTick?: (snapshot: ThemeRankSnapshot) => void
}

/**
 * Poll until every theme is settled, or until `capMs` (default 120s).
 * A snapshot with no themes fails immediately. The cap does not invent a top 12.
 */
export async function waitForThemeRanking(
  options: ThemeRankWaitOptions,
): Promise<
  | { ok: true; snapshot: ThemeRankSnapshot }
  | { ok: false; snapshot: ThemeRankSnapshot; error: string }
> {
  const pollMs = options.pollMs ?? THEME_RANK_POLL_MS
  const capMs = options.capMs ?? THEME_RANK_CAP_MS
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const started = now()
  for (;;) {
    const last = clampThemeRank(options.read())
    options.onTick?.(last)
    if (last.themesTotal === 0) {
      return { ok: false, snapshot: last, error: last.error ?? 'Theme ranking unavailable' }
    }
    if (last.settled && last.themesReady >= last.themesTotal) {
      return { ok: true, snapshot: last }
    }
    if (now() - started >= capMs) {
      return { ok: false, snapshot: last, error: formatThemeRankingLine(last) }
    }
    await sleep(pollMs)
  }
}
