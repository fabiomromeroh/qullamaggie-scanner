/**
 * Stage-1 universe: members of the top themes for the selected period.
 * Themes are ranked with the same `rankGroups` semantics as the panel
 * (median member return, nulls last). Membership is
 * server/data/finviz-theme-members.json.
 */
import type { GroupPeriod, LeadingThemeRef, LeadingThemesMeta } from '../src/types/index.ts'
import { DEFAULT_GROUP_PERIOD } from '../src/lib/groupPeriod.ts'
import { formatThemeRankingLine } from '../src/lib/scanProgress.ts'
import {
  LEADING_THEMES_COUNT,
  rankThemeRows,
  themePeriodValue,
  type ThemePerfRow,
} from '../src/lib/themePerformance.ts'
import { capUniverse } from './leadingGroupsUniverse.ts'
import { loadThemeSnapshot, type ThemeSnapshot } from './themeMembers.ts'
import type { ScreenerHit } from './yahooScreener.ts'

export { LEADING_THEMES_COUNT }
export const LEADING_THEMES_PERIOD: GroupPeriod = DEFAULT_GROUP_PERIOD
export const LEADING_THEMES_STAGE1_SOURCE = 'leading-themes-top12'

export interface IdeaThemeLabel {
  themeId: string
  themeName: string
}

export interface LeadingThemesOk {
  ok: true
  hits: ScreenerHit[]
  meta: LeadingThemesMeta
  /** Unique members of the selected top themes, before the Stage-1 cap. */
  leadingSymbols: Set<string>
  lookup: (symbol: string) => IdeaThemeLabel | null
}

export interface LeadingThemesErr {
  ok: false
  error: string
  /**
   * True when member returns are still loading, so a top-12 cut would be a guess.
   * The scan must not fall through to the Yahoo screen in that case.
   */
  incomplete?: boolean
}

export type LeadingThemesResult = LeadingThemesOk | LeadingThemesErr

export interface ThemeUniverseOptions {
  count?: number
  period?: GroupPeriod
  /** When set, keep only the first `cap` symbols (theme rank order). */
  cap?: number
  /** Unique members whose return has been resolved. Included in the pending error. */
  membersLoaded?: number
  /** Unique members across every theme. Included in the pending error. */
  membersTotal?: number
}

interface MembershipHit {
  slug: string
  name: string
  rank: number | null
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function preferHit(hits: readonly MembershipHit[], topSlugs: ReadonlySet<string>): MembershipHit | null {
  if (!hits.length) return null
  const inTop = hits.filter((hit) => topSlugs.has(hit.slug))
  const pool = inTop.length ? inTop : hits
  let best = pool[0]!
  for (const hit of pool) {
    if (hit.rank == null) continue
    if (best.rank == null || hit.rank < best.rank) best = hit
  }
  return best
}

/**
 * Top `count` themes that have a real median for `period`.
 * A theme with `settled === false` makes the whole universe incomplete:
 * that theme could still enter the top 12, so cutting now would be a guess.
 */
export function universeFromThemes(
  themes: readonly ThemePerfRow[],
  snapshot: ThemeSnapshot | null,
  options: ThemeUniverseOptions = {},
): LeadingThemesResult {
  if (!snapshot) {
    return { ok: false, error: 'Theme snapshot missing; run npm run build:themes' }
  }
  const period = options.period ?? LEADING_THEMES_PERIOD
  const count = options.count ?? LEADING_THEMES_COUNT
  const ranked = rankThemeRows(themes, period)
  if (ranked.some((row) => row.settled === false)) {
    const total = ranked.length
    const ready = Math.min(
      total,
      ranked.filter((row) => row.settled !== false).length,
    )
    const error =
      options.membersTotal == null
        ? `Ranking themes: ${ready}/${total} loaded`
        : formatThemeRankingLine({
            themesReady: ready,
            themesTotal: total,
            membersLoaded: options.membersLoaded ?? 0,
            membersTotal: options.membersTotal,
          })
    return {
      ok: false,
      incomplete: true,
      error,
    }
  }
  const eligible = ranked.filter((row) => themePeriodValue(row.perf, period) != null)
  const top = eligible.slice(0, Math.max(0, count))
  if (!top.length) return { ok: false, error: 'leading-themes universe empty' }

  const rankBySlug = new Map<string, number>()
  for (const row of ranked) rankBySlug.set(row.slug, row.rank)
  const topSlugs = new Set(top.map((row) => row.slug))

  const index = new Map<string, MembershipHit[]>()
  for (const [rawSlug, theme] of Object.entries(snapshot.themes)) {
    const slug = rawSlug.trim().toLowerCase()
    const hit = { slug, name: theme.name, rank: rankBySlug.get(slug) ?? null }
    for (const raw of theme.tickers) {
      const symbol = raw.trim().toUpperCase()
      if (!symbol) continue
      const list = index.get(symbol) ?? []
      list.push(hit)
      index.set(symbol, list)
    }
  }

  const ordered: ScreenerHit[] = []
  const leadingSymbols = new Set<string>()
  const seen = new Set<string>()
  const metaThemes: LeadingThemeRef[] = []

  for (const row of top) {
    const theme = snapshot.themes[row.slug]
    const unique = new Set<string>()
    for (const raw of theme?.tickers ?? []) {
      const symbol = raw.trim().toUpperCase()
      if (symbol) unique.add(symbol)
    }
    metaThemes.push({
      slug: row.slug,
      name: theme?.name ?? row.name,
      rank: row.rank,
      memberCount: unique.size,
      perf: finiteOrNull(themePeriodValue(row.perf, period)),
    })
    for (const symbol of unique) {
      if (seen.has(symbol)) continue
      seen.add(symbol)
      leadingSymbols.add(symbol)
      ordered.push({ symbol, quoteType: 'EQUITY' })
    }
  }

  if (!ordered.length) return { ok: false, error: 'leading-themes universe empty' }
  const hits = options.cap == null ? ordered : capUniverse(ordered, options.cap)

  const lookup = (symbol: string): IdeaThemeLabel | null => {
    const hitsFor = index.get(symbol.trim().toUpperCase())
    if (!hitsFor?.length) return null
    const chosen = preferHit(hitsFor, topSlugs)
    if (!chosen) return null
    return { themeId: chosen.slug, themeName: chosen.name }
  }

  return {
    ok: true,
    hits,
    leadingSymbols,
    lookup,
    meta: {
      period,
      themes: metaThemes,
      symbolCount: hits.length,
      snapshotGeneratedAt: snapshot.generatedAt,
    },
  }
}

export async function buildLeadingThemesUniverse(
  options: ThemeUniverseOptions = {},
): Promise<LeadingThemesResult> {
  const period = options.period ?? LEADING_THEMES_PERIOD
  const { getThemeFillStats, getThemesPerformance } = await import('./themePerformance.ts')
  const payload = getThemesPerformance(period)
  if (payload.error && payload.themes.length === 0) {
    return { ok: false, error: payload.error }
  }
  const loaded = loadThemeSnapshot()
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const stats = getThemeFillStats()
  return universeFromThemes(payload.themes, loaded.snapshot, {
    ...options,
    period,
    membersLoaded: stats.membersLoaded,
    membersTotal: stats.membersTotal,
  })
}
