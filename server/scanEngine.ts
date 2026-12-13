/**
 * US liquid equity scan.
 * Stage 1: members of the top-12 Finviz leading groups for the selected period.
 *          Yahoo screener if that universe cannot be built (universe floor
 *          price ≥ $1 and avg vol ≥ 100K; $5 / 100K / $20M are client UI toggles).
 * Stage 2: deep Kyle/Qullamaggie metrics on every Stage 1 name with at least
 *          200 daily bars. aboveSma200 / aboveSma50 are bar flags. The client
 *          chips hide names below those averages. Names below either average
 *          skip the catalyst lookup.
 */
import type { ScanSource } from '../src/lib/scanSource.ts'
import type {
  GroupPeriod,
  IndustryGroup,
  LeadingGroupsMeta,
  LeadingThemesMeta,
  MarketRegime,
  ScanFreshness,
  TradingIdea,
} from '../src/types/index.ts'
import { barsAsOfFromEpochs } from '../src/lib/scanFreshness.ts'
import { waitForThemeRanking, type ThemeRankCounts } from '../src/lib/scanProgress.ts'
import {
  aboveBothSma,
  applyEarningsToIdea,
  attachSpy10gt20,
  computeIdeaMetrics,
  computeMarketRegime,
  type SymbolBars,
} from '../src/lib/metrics.ts'
import { SCAN_UNIVERSE, WATCHLIST_GROUPS } from '../src/data/watchlist.ts'
import { FALLBACK_LEADER_NEAR_HIGH_PCT } from '../src/lib/groupPeriod.ts'
import {
  fetchEarningsBatch,
  fetchSymbolSnapshot,
  isSnapshotServedLocally,
  type SymbolSnapshot,
} from './marketProxy.ts'
import {
  MIN_AVG_DAILY_VOL,
  MIN_PRICE,
  STAGE1_CAP,
  runYahooEquityScreener,
  type ScreenerHit,
} from './yahooScreener.ts'
import {
  LEADING_GROUPS_PERIOD,
  LEADING_STAGE1_SOURCE,
  buildLeadingGroupsUniverse,
  industryLabelLookup,
  type IdeaGroupLabel,
} from './leadingGroupsUniverse.ts'
import {
  LEADING_THEMES_STAGE1_SOURCE,
  buildLeadingThemesUniverse,
  type IdeaThemeLabel,
} from './leadingThemesUniverse.ts'
import { loadMembershipSnapshot, membershipSnapshotGeneratedAt } from './groupMembers.ts'
import {
  activateScanSlot,
  beginBackgroundScanLock,
  beginScanLock,
  clearSlotScanPending,
  currentScanStartedAt,
  endBackgroundScanLock,
  endScanLock,
  getScanLockKind,
  getScanLockTarget,
  isCacheStale,
  isScanRunning,
  isSlotFresh,
  loadScanCache,
  loadScanSlot,
  markSlotScanPending,
  saveScanCache,
  saveScanSlot,
  scanSlotFreshMs,
  setScanLockTarget,
  setScanProgress,
  unmarkSlotScanPending,
  SCAN_CACHE_SCHEMA,
  payloadScanPeriod,
  payloadScanSource,
  type ScanCachePayload,
} from './scanCache.ts'
import { ensureSnapshotPersistence } from './scanSnapshotStore.ts'

ensureSnapshotPersistence()

export const SCAN_STAGE2_DEFAULTS = {
  concurrency: 6,
  gapMs: 25,
} as const

/** `SCAN_STAGE2_CONCURRENCY` beats the default. An explicit override beats the env. */
export function stage2Concurrency(override?: number): number {
  if (override != null && Number.isFinite(override) && override >= 1) return Math.floor(override)
  const raw = process.env.SCAN_STAGE2_CONCURRENCY
  if (raw != null && raw.trim() !== '') {
    const env = Number(raw)
    if (Number.isFinite(env) && env >= 1) return Math.floor(env)
  }
  return SCAN_STAGE2_DEFAULTS.concurrency
}

/** `SCAN_STAGE2_GAP_MS` beats the default. An explicit override beats the env. `0` disables the gap. */
export function stage2GapMs(override?: number): number {
  if (override != null && Number.isFinite(override) && override >= 0) return override
  const raw = process.env.SCAN_STAGE2_GAP_MS
  if (raw != null && raw.trim() !== '') {
    const env = Number(raw)
    if (Number.isFinite(env) && env >= 0) return env
  }
  return SCAN_STAGE2_DEFAULTS.gapMs
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'other'
  )
}

function snapToBars(snap: SymbolSnapshot): SymbolBars {
  return {
    symbol: snap.symbol,
    name: snap.name,
    bars: snap.bars,
    price: snap.price,
    prevClose: snap.prevClose,
    regularMarketTime: snap.regularMarketTime,
    gmtoffset: snap.gmtoffset,
    exchangeTimezoneName: snap.exchangeTimezoneName,
    provider: snap.provider,
  }
}

export interface ScoreTickerFailure {
  ticker: string
  reason: string
}

export interface ScoreTickersOptions {
  /** Force group id/name (Finviz drill-down). Wins over `describe`. */
  groupOverride?: { groupId: string; groupName: string }
  /** Per-symbol name and industry when the caller already knows them. */
  describe?: (symbol: string) => { name: string; groupId: string; groupName: string }
  /** Test seam. Production uses fetchSymbolSnapshot. */
  loadSnapshot?: (symbol: string) => Promise<SymbolSnapshot>
  /** Test seam. Production uses fetchEarningsBatch. */
  loadEarnings?: (
    symbols: string[],
  ) => Promise<Array<{ symbol: string; earningsDate: string | null }>>
  /** Overrides `SCAN_STAGE2_CONCURRENCY` and the default of 6. */
  concurrency?: number
  /** Overrides `SCAN_STAGE2_GAP_MS` and the default of 25. */
  gapMs?: number
  /**
   * When this returns true the stage-2 gap is skipped for that symbol.
   * A custom `loadSnapshot` without `isCached` is treated as a network fetch.
   */
  isCached?: (symbol: string) => boolean
}

export interface ScoreTickersResult {
  ideas: TradingIdea[]
  failed: ScoreTickerFailure[]
  belowSma200Count: number
  /** Set when the earnings batch throws. Ideas are still returned without that overlay. */
  earningsError?: string
  /**
   * Unix milliseconds of the last daily bar on each symbol `computeIdeaMetrics`
   * scored. `DailyBar.t` is unix seconds; this value is that max `t` × 1000.
   */
  lastBarEpochMs?: number[]
}

/**
 * Stage-2 scoring used by the full scan and by group drill-down:
 * snapshot → computeIdeaMetrics → earnings batch.
 * Names below the 200-day SMA stay in the result (`aboveSma200` false).
 * Concurrency defaults to 6 and the gap to 25ms (`SCAN_STAGE2_*` overrides).
 * Symbols already served from the local snapshot cache skip the gap.
 */
export async function scoreTickers(
  symbols: string[],
  opts?: ScoreTickersOptions,
): Promise<ScoreTickersResult> {
  const loadSnapshot =
    opts?.loadSnapshot ?? ((symbol: string) => fetchSymbolSnapshot(symbol, { preferYahoo: true }))
  // Cached names skip the pause. A custom loader with no isCached hook still pauses.
  const needsGap = (symbol: string): boolean =>
    !(opts?.isCached
      ? opts.isCached(symbol)
      : opts?.loadSnapshot
        ? false
        : isSnapshotServedLocally(symbol))
  const settled = await mapPool(
    symbols,
    stage2Concurrency(opts?.concurrency),
    async (symbol) => {
      const snap = await loadSnapshot(symbol)
      const described = opts?.describe?.(symbol)
      const idea = computeIdeaMetrics(
        {
          ticker: symbol,
          name: described?.name || symbol,
          groupId: opts?.groupOverride?.groupId ?? described?.groupId ?? 'other',
          groupName: opts?.groupOverride?.groupName ?? described?.groupName ?? 'Other',
        },
        snapToBars(snap),
      )
      if (!idea) throw new Error(`Insufficient history for ${symbol}`)
      // Same bar computeIdeaMetrics uses: max timestamp after it sorts by t.
      return {
        idea,
        lastBarEpochMs: lastDailyBarEpochMs(snap.bars),
      }
    },
    stage2GapMs(opts?.gapMs),
    needsGap,
  )

  const ideas: TradingIdea[] = []
  const failed: ScoreTickerFailure[] = []
  const lastBarEpochMs: number[] = []
  let belowSma200Count = 0
  for (let i = 0; i < settled.length; i++) {
    const result = settled[i]!
    const symbol = symbols[i]!
    if (result.status === 'fulfilled') {
      if (result.value.lastBarEpochMs != null) lastBarEpochMs.push(result.value.lastBarEpochMs)
      if (!result.value.idea.aboveSma200) belowSma200Count += 1
      ideas.push(result.value.idea)
    } else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
      failed.push({ ticker: symbol, reason })
    }
  }

  let earningsError: string | undefined
  if (ideas.length) {
    try {
      const loadEarnings = opts?.loadEarnings ?? fetchEarningsBatch
      const rows = await loadEarnings(ideas.map((idea) => idea.ticker))
      if (rows.length) {
        const earnMap = new Map(
          rows.map((row) => [row.symbol.toUpperCase(), row.earningsDate] as const),
        )
        for (let i = 0; i < ideas.length; i++) {
          const ticker = ideas[i]!.ticker.toUpperCase()
          ideas[i] = applyEarningsToIdea(ideas[i]!, earnMap.get(ticker) ?? null)
        }
      }
    } catch (err) {
      earningsError = err instanceof Error ? err.message : String(err)
    }
  }

  return {
    ideas,
    failed,
    belowSma200Count,
    earningsError,
    lastBarEpochMs,
  }
}

/** Unix ms of the newest daily bar. `t` is unix seconds. */
function lastDailyBarEpochMs(bars: readonly { t: number }[]): number | null {
  let maxSec = Number.NEGATIVE_INFINITY
  for (const bar of bars) {
    if (typeof bar.t === 'number' && Number.isFinite(bar.t) && bar.t > maxSec) maxSec = bar.t
  }
  if (maxSec === Number.NEGATIVE_INFINITY) return null
  return maxSec * 1000
}

export async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
  gapMs: number,
  needsGap?: (item: T) => boolean,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      try {
        if (gapMs > 0 && i > 0 && (needsGap ? needsGap(items[i]!) : true)) await sleep(gapMs)
        const value = await fn(items[i]!)
        results[i] = { status: 'fulfilled', value }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  }
  const n = Math.min(concurrency, Math.max(1, items.length))
  await Promise.all(Array.from({ length: n }, () => worker()))
  return results
}

function resolveGroup(
  hit: ScreenerHit | undefined,
  fallbackTicker: string,
): { groupId: string; groupName: string; name: string } {
  const industry = hit?.industry?.trim()
  const sector = hit?.sector?.trim()
  const label = industry || sector || 'Other'
  const known = SCAN_UNIVERSE.find((e) => e.ticker === fallbackTicker)
  if (known) {
    const g = WATCHLIST_GROUPS.find((x) => x.id === known.groupId)
    return {
      groupId: known.groupId,
      groupName: g?.name ?? known.groupId,
      name: hit?.longName || hit?.shortName || known.name,
    }
  }
  return {
    groupId: slugify(label),
    groupName: label,
    name: hit?.longName || hit?.shortName || fallbackTicker,
  }
}

export function buildDynamicGroups(ideas: TradingIdea[]): IndustryGroup[] {
  const byGroup = new Map<string, TradingIdea[]>()
  const names = new Map<string, string>()
  for (const idea of ideas) {
    const list = byGroup.get(idea.groupId) ?? []
    list.push(idea)
    byGroup.set(idea.groupId, list)
    names.set(idea.groupId, idea.groupName)
  }

  const groups: IndustryGroup[] = []
  for (const [id, members] of byGroup) {
    const avg = (pick: (i: TradingIdea) => number) =>
      members.length ? members.reduce((s, m) => s + pick(m), 0) / members.length : 0
    const perf1m = Math.round(avg((m) => m.perf1M) * 100) / 100
    const perf3m = Math.round(avg((m) => m.perf3M) * 100) / 100
    const perf6m = Math.round(avg((m) => m.perf6M) * 100) / 100
    const staticDesc = WATCHLIST_GROUPS.find((g) => g.id === id)?.description
    groups.push({
      id,
      name: names.get(id) ?? id,
      rsRank: 0,
      leaderCount: members.filter((m) => m.pctFrom52wHigh >= -FALLBACK_LEADER_NEAR_HIGH_PCT).length,
      dayPct: Math.round(avg((m) => m.dayPct) * 100) / 100,
      weekPct: Math.round(avg((m) => m.perf1M / 4) * 100) / 100,
      monthPct: perf1m,
      perf1m,
      perf3m,
      perf6m,
      description:
        staticDesc ?? `${names.get(id) ?? id} (dynamic from scan survivors)`,
      source: 'internal',
    })
  }

  groups.sort((a, b) => (b.perf3m ?? 0) - (a.perf3m ?? 0) || (b.perf1m ?? 0) - (a.perf1m ?? 0))
  groups.forEach((g, i) => {
    g.rsRank = i + 1
  })
  return groups
}

const EMPTY_THEME_RANK: ThemeRankCounts = {
  themesReady: 0,
  themesTotal: 0,
  membersLoaded: 0,
  membersTotal: 0,
}

function publishProgress(
  phase: 'themes-ranking' | 'stage1' | 'scoring',
  source: ScanSource,
  period: GroupPeriod,
  counts: ThemeRankCounts,
): void {
  setScanProgress({
    phase,
    themesReady: counts.themesReady,
    themesTotal: counts.themesTotal,
    membersLoaded: counts.membersLoaded,
    membersTotal: counts.membersTotal,
    startedAt: currentScanStartedAt() ?? new Date().toISOString(),
    source,
    period,
  })
}

async function loadIndustryLookup(
  period: GroupPeriod,
): Promise<(symbol: string) => IdeaGroupLabel | null> {
  const loaded = loadMembershipSnapshot()
  if (!loaded.ok) return () => null
  let groups: IndustryGroup[] | null = null
  try {
    const { getIndustryGroups } = await import('./finvizGroups.ts')
    const response = await getIndustryGroups()
    if (response.source === 'finviz') groups = response.groups
  } catch {
    groups = null
  }
  return industryLabelLookup(loaded.snapshot, groups, period)
}

export async function runFullScan(
  period: GroupPeriod = LEADING_GROUPS_PERIOD,
  source: ScanSource = 'groups',
): Promise<ScanCachePayload> {
  const t0 = Date.now()
  const errors: string[] = []
  let emergencyFallback = false
  let stage1Source = 'yahoo-screener'
  let stage1Filters: Record<string, unknown> = {
    minPrice: MIN_PRICE,
    minAvgDailyVol3m: MIN_AVG_DAILY_VOL,
    quoteType: 'EQUITY',
    region: 'us',
  }

  let hits: ScreenerHit[] = []
  let leadingGroupsMeta: LeadingGroupsMeta | null = null
  let leadingThemesMeta: LeadingThemesMeta | null = null
  let lookup: ((symbol: string) => IdeaGroupLabel | null) | null = null
  let themeLookup: ((symbol: string) => IdeaThemeLabel | null) | null = null
  let industryLookup: ((symbol: string) => IdeaGroupLabel | null) | null = null
  /** Unique top-12 members before the stage-1 cap. */
  let universeSizeBeforeFilter: number | null = null
  let groupsPeriodForFreshness: GroupPeriod | null = null
  let groupsFetchedAt: string | null = null
  let themeRank: ThemeRankCounts = EMPTY_THEME_RANK
  try {
    if (source === 'themes') {
      const { readThemeRank } = await import('./themePerformance.ts')
      const waited = await waitForThemeRanking({
        read: () => readThemeRank(period),
        onTick: (snapshot) => {
          themeRank = snapshot
          publishProgress('themes-ranking', source, period, snapshot)
        },
      })
      themeRank = waited.snapshot
      if (!waited.ok) throw new Error(waited.error)
      publishProgress('stage1', source, period, themeRank)
      const built = await buildLeadingThemesUniverse({ cap: STAGE1_CAP, period })
      if (!built.ok) throw new Error(built.error)
      if (built.hits.length < 20) {
        throw new Error(`leading-themes universe too thin (${built.hits.length})`)
      }
      hits = built.hits
      themeLookup = built.lookup
      leadingThemesMeta = built.meta
      universeSizeBeforeFilter = built.leadingSymbols.size
      groupsPeriodForFreshness = built.meta.period
      stage1Source = LEADING_THEMES_STAGE1_SOURCE
      stage1Filters = {
        universe: LEADING_THEMES_STAGE1_SOURCE,
        period: built.meta.period,
        leadingThemeCount: built.meta.themes.length,
        symbolCount: built.meta.symbolCount,
        snapshotGeneratedAt: built.meta.snapshotGeneratedAt,
        stage1Cap: STAGE1_CAP,
      }
      industryLookup = await loadIndustryLookup(period)
    } else {
      publishProgress('stage1', source, period, themeRank)
      const built = await buildLeadingGroupsUniverse({ cap: STAGE1_CAP, period })
      if (!built.ok) throw new Error(built.error)
      if (built.hits.length < 20) {
        throw new Error(`leading-groups universe too thin (${built.hits.length})`)
      }
      hits = built.hits
      lookup = built.lookup
      leadingGroupsMeta = built.meta
      universeSizeBeforeFilter = built.leadingSymbols.size
      groupsPeriodForFreshness = built.meta.period
      groupsFetchedAt = built.groupsFetchedAt
      stage1Source = LEADING_STAGE1_SOURCE
      stage1Filters = {
        universe: LEADING_STAGE1_SOURCE,
        period: built.meta.period,
        leadingGroupCount: built.meta.groups.length,
        symbolCount: built.meta.symbolCount,
        snapshotGeneratedAt: built.meta.snapshotGeneratedAt,
        stage1Cap: STAGE1_CAP,
      }
    }
  } catch (err) {
    publishProgress('stage1', source, period, themeRank)
    const message = err instanceof Error ? err.message : String(err)
    errors.push(`stage1 ${source === 'themes' ? 'leading-themes' : 'leading-groups'}: ${message}`)
    lookup = null
    themeLookup = null
    industryLookup = null
    leadingGroupsMeta = null
    leadingThemesMeta = null
    universeSizeBeforeFilter = null
    groupsPeriodForFreshness = null
    groupsFetchedAt = null
    try {
      const screen = await runYahooEquityScreener()
      hits = screen.hits
      stage1Source = screen.source
      stage1Filters = { ...stage1Filters, ...screen.filters }
      errors.push(...screen.errors)
    } catch (yahooErr) {
      errors.push(`stage1: ${yahooErr instanceof Error ? yahooErr.message : String(yahooErr)}`)
    }

    if (hits.length < 20) {
      emergencyFallback = true
      stage1Source = 'emergency-fallback-universe'
      errors.push(
        `Yahoo screen failed or too thin (${hits.length}) — using emergency SCAN_UNIVERSE (${SCAN_UNIVERSE.length} names)`,
      )
      hits = SCAN_UNIVERSE.map((e) => ({
        symbol: e.ticker,
        shortName: e.name,
        quoteType: 'EQUITY',
      }))
    }
  }

  const stage1Hits = hits.slice(0, STAGE1_CAP)
  const hitBySym = new Map(stage1Hits.map((h) => [h.symbol.toUpperCase(), h]))
  const shortlist = stage1Hits

  publishProgress('scoring', source, period, themeRank)
  const scored = await scoreTickers(
    shortlist.map((hit) => hit.symbol),
    {
      describe(symbol) {
        const group = resolveGroup(hitBySym.get(symbol.toUpperCase()), symbol)
        if (source === 'themes') {
          const industry = industryLookup?.(symbol)
          return {
            name: industry?.company || group.name,
            groupId: industry?.groupId ?? group.groupId,
            groupName: industry?.groupName ?? group.groupName,
          }
        }
        const snap = lookup?.(symbol)
        if (!snap) return { name: group.name, groupId: group.groupId, groupName: group.groupName }
        return { name: group.name, groupId: snap.groupId, groupName: snap.groupName }
      },
    },
  )
  const ideas = scored.ideas
  if (themeLookup) {
    for (const idea of ideas) {
      const theme = themeLookup(idea.ticker)
      if (!theme) continue
      idea.universeTheme = theme.themeId
      idea.universeThemeName = theme.themeName
    }
  }
  let aboveBoth = 0
  let below200 = 0
  let below50 = 0
  for (const idea of ideas) {
    if (idea.aboveSma200 !== true) below200 += 1
    if (idea.aboveSma50 !== true) below50 += 1
    if (aboveBothSma(idea)) aboveBoth += 1
  }
  const failCount = scored.failed.length
  for (const failure of scored.failed) {
    if (errors.length < 40) errors.push(`${failure.ticker}: ${failure.reason}`)
  }
  if (scored.earningsError) {
    errors.push(`earnings: ${scored.earningsError}`)
  }

  let marketRegime: MarketRegime | null = null
  try {
    const qqq = await fetchSymbolSnapshot('QQQ', { preferYahoo: true })
    marketRegime = computeMarketRegime(qqq.bars)
  } catch (err) {
    errors.push(`qqq regime: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (marketRegime) {
    try {
      const spy = await fetchSymbolSnapshot('SPY', { preferYahoo: true })
      marketRegime = attachSpy10gt20(marketRegime, spy.bars)
    } catch (err) {
      errors.push(`spy regime: ${err instanceof Error ? err.message : String(err)}`)
      marketRegime = attachSpy10gt20(marketRegime, null)
    }
  }

  if (!ideas.length) {
    throw new Error(
      `Scan produced zero ideas (stage1=${stage1Hits.length}, scored=0, fails=${failCount}). ${errors.slice(0, 3).join(' | ')}`,
    )
  }

  const asOf = new Date().toISOString()
  const scanFreshness: ScanFreshness = {
    asOf,
    barsAsOf: barsAsOfFromEpochs(scored.lastBarEpochMs ?? []),
    universeSize: universeSizeBeforeFilter ?? stage1Hits.length,
    scannedCount: stage1Hits.length,
    passedCount: ideas.length,
    groupsPeriod: groupsPeriodForFreshness,
    groupsFetchedAt,
    membershipSnapshotDate: membershipSnapshotGeneratedAt(),
  }

  const payload: ScanCachePayload = {
    source: 'live',
    asOf,
    groups: buildDynamicGroups(ideas),
    ideas,
    marketRegime,
    scanUniverseSize: stage1Hits.length,
    scanHitCount: ideas.length,
    scanFailCount: failCount,
    scanBelow200Count: below200,
    meta: {
      schemaVersion: SCAN_CACHE_SCHEMA,
      stage1Source,
      leadingGroupsMeta,
      leadingThemesMeta,
      stage1Count: stage1Hits.length,
      stage15Count: aboveBoth,
      shortlistCount: stage1Hits.length,
      scoredCount: ideas.length,
      aboveBothSmaCount: aboveBoth,
      stage1Filters,
      stage15Filters: {
        source: 'bar-flags',
        requireAbove200Sma: false,
        requireAbove50Sma: false,
      },
      stage15BelowSma200Count: below200,
      stage15BelowSma50Count: below50,
      stage15MissingSmaCount: 0,
      stage15QuoteFailCount: 0,
      scanDurationMs: Date.now() - t0,
      errors: errors.slice(0, 50),
      emergencyFallback,
      scanFreshness,
    },
  }

  console.log(
    JSON.stringify({
      scan: 'scored',
      scored: ideas.length,
      aboveBoth,
      ms: payload.meta.scanDurationMs,
    }),
  )

  commitScanResult(source, period, payload)
  return payload
}

/**
 * Default source and period for param-less dashboard, status, refresh, boot,
 * and precompute. A request that names `?source=&period=` does not write these,
 * so two clients on different sources never retarget each other's scan.
 */
let desiredScanPeriod: GroupPeriod = LEADING_GROUPS_PERIOD
let desiredScanSource: ScanSource = 'groups'
let engineEpoch = 0

type FullScanFn = (period: GroupPeriod, source: ScanSource) => Promise<ScanCachePayload>

let runFullScanOverride: FullScanFn | null = null

/** Test seam. Pass null to restore the real `runFullScan`. */
export function __setRunFullScanForTest(fn: FullScanFn | null): void {
  runFullScanOverride = fn
}

export function __resetScanEngineForTest(): void {
  engineEpoch += 1
  runFullScanOverride = null
  desiredScanPeriod = LEADING_GROUPS_PERIOD
  desiredScanSource = 'groups'
  pendingSlotScans.clear()
  slotAttemptAt.clear()
  clearSlotScanPending()
}

export function getDesiredScan(): { source: ScanSource; period: GroupPeriod } {
  return { source: desiredScanSource, period: desiredScanPeriod }
}

const MAX_SCAN_PASSES = 3
const BACKGROUND_WAIT_MS = 150_000
const BACKGROUND_POLL_MS = 250

/**
 * Always store the result in its source slot. Publish to the active dashboard
 * cache only when this run still matches the source and period a param-less
 * client is using. Slot requests do not change that pair, so a themes scan
 * cannot replace what a groups client is served.
 */
function commitScanResult(source: ScanSource, period: GroupPeriod, payload: ScanCachePayload): void {
  saveScanSlot(source, payload)
  if (source !== desiredScanSource || period !== desiredScanPeriod) return
  saveScanCache(payload)
  void import('./catalystService.ts')
    .then((mod) => mod.scheduleCatalystEnrichment(payload.ideas))
    .catch(() => {
      /* enrichment is best-effort and must not fail the scan */
    })
}

function cacheMatchesDesired(payload: ScanCachePayload, source: ScanSource, period: GroupPeriod): boolean {
  const gotSource = payloadScanSource(payload)
  const gotPeriod = payloadScanPeriod(payload)
  // Unknown source (Yahoo / emergency) counts as a match so the loop can stop.
  if (gotSource != null && gotSource !== source) return false
  if (gotPeriod != null && gotPeriod !== period) return false
  return true
}

async function invokeFullScan(period: GroupPeriod, source: ScanSource): Promise<ScanCachePayload> {
  if (!runFullScanOverride) return runFullScan(period, source)
  const payload = await runFullScanOverride(period, source)
  if (!payload?.meta || !payload.asOf || !Array.isArray(payload.ideas)) {
    throw new Error('scan produced no payload')
  }
  commitScanResult(source, period, payload)
  return payload
}

async function waitForBackgroundScan(): Promise<void> {
  const deadline = Date.now() + BACKGROUND_WAIT_MS
  while (Date.now() < deadline) {
    if (!isScanRunning()) return
    if (getScanLockKind() !== 'background') return
    await sleep(BACKGROUND_POLL_MS)
  }
}

export type BackgroundScanResult = {
  status: 'completed' | 'skipped-running' | 'error'
  error?: string
  ms?: number
}

/**
 * One scan that does not change the desired source or period and does not
 * flip the user-visible scanning flag. Never throws.
 */
export async function runBackgroundScan(
  source: ScanSource,
  period: GroupPeriod,
  reason: string,
): Promise<BackgroundScanResult> {
  const epochAtBackground = engineEpoch
  const t0 = Date.now()
  let error: string | null = null
  let held = false
  try {
    if (!beginBackgroundScanLock()) return { status: 'skipped-running' }
    held = true
    setScanLockTarget({ source, period })
    console.log(JSON.stringify({ scan: 'bg-start', source, period, reason }))
    try {
      await invokeFullScan(period, source)
      const ms = Date.now() - t0
      console.log(JSON.stringify({ scan: 'bg-done', source, period, reason, ms }))
      return { status: 'completed', ms }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      const ms = Date.now() - t0
      console.error(JSON.stringify({ scan: 'bg-error', source, period, reason, error }))
      return { status: 'error', error, ms }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
    return { status: 'error', error, ms: Date.now() - t0 }
  } finally {
    if (held) {
      endBackgroundScanLock(error)
      scheduleSlotDrain(epochAtBackground)
    }
  }
}

export async function triggerScan(
  reason: string,
  period?: GroupPeriod,
  source?: ScanSource,
  opts?: { reuseFresh?: boolean },
): Promise<{ started: boolean; status: string; error?: string }> {
  if (period) desiredScanPeriod = period
  if (source) desiredScanSource = source

  if (opts?.reuseFresh) {
    const slot = loadScanSlot(desiredScanSource)
    if (isSlotFresh(slot, desiredScanPeriod, Date.now(), desiredScanSource)) {
      const activated = activateScanSlot(desiredScanSource)
      console.log(
        JSON.stringify({
          scan: 'served-cached',
          source: desiredScanSource,
          period: desiredScanPeriod,
          asOf: activated?.asOf ?? slot?.asOf ?? null,
        }),
      )
      return { started: false, status: 'served-cached' }
    }
  }

  if (isScanRunning() && getScanLockKind() === 'background') {
    await waitForBackgroundScan()
  }
  if (!beginScanLock()) {
    return { started: false, status: 'already-scanning' }
  }
  const epochAtScan = engineEpoch
  setScanLockTarget({ source: desiredScanSource, period: desiredScanPeriod })
  console.log(
    JSON.stringify({ scan: 'start', reason, period: desiredScanPeriod, source: desiredScanSource }),
  )
  try {
    let result: ScanCachePayload | null = null
    for (let pass = 0; pass < MAX_SCAN_PASSES; pass++) {
      const periodNow = desiredScanPeriod
      const sourceNow = desiredScanSource
      setScanLockTarget({ source: sourceNow, period: periodNow })
      result = await invokeFullScan(periodNow, sourceNow)
      const desiredUnchanged = desiredScanPeriod === periodNow && desiredScanSource === sourceNow
      const cache = loadScanCache()
      const cacheMatches = cache != null && cacheMatchesDesired(cache, desiredScanSource, desiredScanPeriod)
      if (desiredUnchanged && cacheMatches) break
      if (!desiredUnchanged) {
        const slot = loadScanSlot(desiredScanSource)
        if (isSlotFresh(slot, desiredScanPeriod, Date.now(), desiredScanSource)) {
          const activated = activateScanSlot(desiredScanSource)
          if (activated) {
            result = activated
            break
          }
        }
        continue
      }
      break
    }
    if (!result) throw new Error('scan produced no result')
    console.log(
      JSON.stringify({
        scan: 'done',
        reason,
        period: result.meta.leadingThemesMeta?.period ?? result.meta.leadingGroupsMeta?.period ?? period,
        stage1: result.meta.stage1Count,
        stage15: result.meta.stage15Count,
        scored: result.meta.scoredCount,
        aboveBoth: result.meta.aboveBothSmaCount,
        hits: result.scanHitCount,
        source: result.meta.stage1Source,
        leadingGroups: result.meta.leadingGroupsMeta?.groups.length ?? 0,
        leadingThemes: result.meta.leadingThemesMeta?.themes.length ?? 0,
        ms: result.meta.scanDurationMs,
        emergencyFallback: result.meta.emergencyFallback,
      }),
    )
    endScanLock(null)
    scheduleSlotDrain(epochAtScan)
    return { started: true, status: 'completed' }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(JSON.stringify({ scan: 'error', reason, error: msg }))
    endScanLock(msg)
    scheduleSlotDrain(epochAtScan)
    return { started: true, status: 'error', error: msg }
  }
}

type PendingSlotScan = {
  reason: string
  source: ScanSource
  period: GroupPeriod
  ifStale: boolean
  reuseFresh: boolean
}

const pendingSlotScans = new Map<string, PendingSlotScan>()
/** When a dashboard-triggered scan for this slot last started. Caps retries. */
const slotAttemptAt = new Map<string, number>()

type SlotClaim = { kind: 'served-cached' } | { kind: 'already' } | { kind: 'run' }

function slotScanKey(source: ScanSource, period: GroupPeriod): string {
  return `${source}:${period}`
}

/**
 * Per-request slot scan. Does not change `desiredScanSource` / `desiredScanPeriod`
 * and does not activate the shared dashboard cache (`reuseFresh` only reports
 * served-cached; it does not copy the slot onto the legacy cache).
 *
 * Dashboard budget (`opts.ifStale`): at most one scan per slot per freshness
 * window. The window is `isSlotFresh` — `SCAN_SLOT_FRESH_MS` (default 20 minutes)
 * while the market precompute window is open, or the after-close rule when it
 * is shut, which can keep a post-close slot fresh until the next session.
 * A failed attempt is not started again until `SCAN_SLOT_FRESH_MS` has passed.
 * Concurrent hits share the one scan lock. If that lock is busy, one run per
 * slot is queued and starts when the lock frees, so N waiting clients still
 * cause one scan for that slot. A manual refresh (no `ifStale`) may scan even
 * when the slot is fresh. Boot (`kickScanOnBoot`) and the precompute loop do
 * not call this function, so their rates stay as they are: boot at most one
 * scan, precompute one pass per interval (default 15 minutes) for the desired
 * source and then the other.
 */
export async function triggerSlotScan(
  reason: string,
  source: ScanSource,
  period: GroupPeriod,
  opts?: { reuseFresh?: boolean; ifStale?: boolean },
): Promise<{ started: boolean; status: string; error?: string }> {
  const epoch = engineEpoch
  if (!opts?.ifStale && isScanRunning() && getScanLockKind() === 'background') {
    await waitForBackgroundScan()
    if (epoch !== engineEpoch) return { started: false, status: 'already-scanning' }
  }
  const claim = claimSlotScan(reason, source, period, opts)
  if (claim.kind === 'served-cached') {
    console.log(
      JSON.stringify({
        scan: 'served-cached',
        source,
        period,
        asOf: loadScanSlot(source)?.asOf ?? null,
        slot: true,
      }),
    )
    return { started: false, status: 'served-cached' }
  }
  if (claim.kind !== 'run') return { started: false, status: 'already-scanning' }
  return finishSlotScan(reason, source, period, epoch)
}

function claimSlotScan(
  reason: string,
  source: ScanSource,
  period: GroupPeriod,
  opts?: { reuseFresh?: boolean; ifStale?: boolean },
): SlotClaim {
  const now = Date.now()
  const key = slotScanKey(source, period)
  const fresh = isSlotFresh(loadScanSlot(source), period, now, source)
  if ((opts?.ifStale || opts?.reuseFresh) && fresh) return { kind: 'served-cached' }
  const running = getScanLockTarget()
  const sameRunning =
    isScanRunning() && running?.source === source && running?.period === period
  if (sameRunning || pendingSlotScans.has(key)) return { kind: 'already' }
  if (opts?.ifStale) {
    const attempted = slotAttemptAt.get(key)
    if (attempted != null && now - attempted < scanSlotFreshMs()) return { kind: 'already' }
  }
  if (isScanRunning()) {
    pendingSlotScans.set(key, {
      reason,
      source,
      period,
      ifStale: Boolean(opts?.ifStale),
      reuseFresh: Boolean(opts?.reuseFresh),
    })
    markSlotScanPending(source, period)
    return { kind: 'already' }
  }
  if (!beginScanLock()) {
    pendingSlotScans.set(key, {
      reason,
      source,
      period,
      ifStale: Boolean(opts?.ifStale),
      reuseFresh: Boolean(opts?.reuseFresh),
    })
    markSlotScanPending(source, period)
    return { kind: 'already' }
  }
  setScanLockTarget({ source, period })
  pendingSlotScans.delete(key)
  unmarkSlotScanPending(source, period)
  slotAttemptAt.set(key, now)
  return { kind: 'run' }
}

async function finishSlotScan(
  reason: string,
  source: ScanSource,
  period: GroupPeriod,
  epoch: number,
): Promise<{ started: boolean; status: string; error?: string }> {
  let error: string | null = null
  try {
    console.log(JSON.stringify({ scan: 'start', reason, period, source, slot: true }))
    const result = await invokeFullScan(period, source)
    if (epoch !== engineEpoch) return { started: true, status: 'completed' }
    if (!result) throw new Error('scan produced no result')
    console.log(
      JSON.stringify({
        scan: 'done',
        reason,
        source,
        period,
        slot: true,
        asOf: result.asOf,
      }),
    )
    return { started: true, status: 'completed' }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
    if (epoch !== engineEpoch) return { started: true, status: 'error', error }
    console.error(JSON.stringify({ scan: 'error', reason, source, period, error, slot: true }))
    return { started: true, status: 'error', error }
  } finally {
    if (epoch === engineEpoch) {
      endScanLock(error)
      scheduleSlotDrain(epoch)
    }
  }
}

let drainTail: Promise<void> = Promise.resolve()

function scheduleSlotDrain(epoch: number): void {
  if (epoch !== engineEpoch) return
  drainTail = drainTail
    .then(() => drainOneSlotScan(epoch))
    .catch(() => {
      /* a queued slot scan must not surface on the request that released the lock */
    })
}

async function drainOneSlotScan(epoch: number): Promise<void> {
  if (epoch !== engineEpoch) return
  if (isScanRunning() || pendingSlotScans.size === 0) return
  const next = pendingSlotScans.values().next().value as PendingSlotScan | undefined
  if (!next) return
  pendingSlotScans.delete(slotScanKey(next.source, next.period))
  unmarkSlotScanPending(next.source, next.period)
  if (epoch !== engineEpoch) return
  if (
    next.ifStale &&
    isSlotFresh(loadScanSlot(next.source), next.period, Date.now(), next.source)
  ) {
    scheduleSlotDrain(epoch)
    return
  }
  const claim = claimSlotScan(next.reason, next.source, next.period, {
    ifStale: next.ifStale,
    reuseFresh: next.reuseFresh,
  })
  if (claim.kind !== 'run') {
    if (pendingSlotScans.size > 0) scheduleSlotDrain(epoch)
    return
  }
  await finishSlotScan(next.reason, next.source, next.period, epoch)
}

export function kickScanOnBoot(): void {
  const cache = loadScanCache()
  if (cache && !isCacheStale(cache)) {
    console.log(
      JSON.stringify({
        scan: 'cache-hot',
        asOf: cache.asOf,
        stage1: cache.meta?.stage1Count,
        hits: cache.scanHitCount,
      }),
    )
    return
  }
  void triggerScan(cache ? 'boot-stale' : 'boot-missing')
}
