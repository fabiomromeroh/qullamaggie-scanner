/**
 * US liquid equity scan.
 * Stage 1: members of the top-12 Finviz leading groups for the selected period.
 *          Yahoo screener if that universe cannot be built (universe floor
 *          price ≥ $1 and avg vol ≥ 100K; $5 / 100K / $20M are client UI toggles).
 * Stage 2: deep Kyle/Qullamaggie metrics on every Stage 1 name with at least
 *          200 daily bars. aboveSma200 / aboveSma50 are bar flags. The client
 *          chips hide names below those averages. Names below either average
 *          skip the intraday RVOL pass, the pre-market pass, and the catalyst lookup.
 */
import type { GroupPeriod, IndustryGroup, IntradayRvolMeta, LeadingGroupsMeta, PremarketMeta, ScanFreshness, TradingIdea } from '../src/types/index.ts'
import { barsAsOfFromEpochs } from '../src/lib/scanFreshness.ts'
import {
  aboveBothSma,
  applyEarningsToIdea,
  applyIntradayRvol,
  computeIdeaMetrics,
  computeMarketRegime,
  type SymbolBars,
} from '../src/lib/metrics.ts'
import { SCAN_UNIVERSE, WATCHLIST_GROUPS } from '../src/data/watchlist.ts'
import { FALLBACK_LEADER_NEAR_HIGH_PCT } from '../src/lib/groupPeriod.ts'
import {
  fetchEarningsBatch,
  fetchSymbolSnapshot,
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
  type IdeaGroupLabel,
} from './leadingGroupsUniverse.ts'
import { membershipSnapshotGeneratedAt } from './groupMembers.ts'
import {
  beginScanLock,
  endScanLock,
  isCacheStale,
  loadScanCache,
  saveScanCache,
  SCAN_CACHE_SCHEMA,
  type ScanCachePayload,
} from './scanCache.ts'
import { enrichWithIntradayRvol } from './intradayVolume.ts'
import {
  enrichWithPremarket,
  type PremarketPhaseResult,
  type PremarketSymbolInput,
} from './premarket.ts'
import {
  PREMARKET_CONFIG,
  applyPremarketToIdea,
  clockPmSessionDate,
  isPremarketWindow,
} from '../src/lib/premarket.ts'

const STAGE2_CONCURRENCY = Number(process.env.SCAN_STAGE2_CONCURRENCY || 3)
const STAGE2_GAP_MS = Number(process.env.SCAN_STAGE2_GAP_MS || 150)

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
  /**
   * Full scan only. Group drill-down leaves this off and stays on the daily
   * fallback (`rvolSource: 'daily'`). Only names above both the 200-day and
   * 50-day SMAs are fetched. The rest keep the daily 10-day RVOL.
   */
  intradayRvol?: boolean
  /** Test seam. Production uses fetchSymbolSnapshot. */
  loadSnapshot?: (symbol: string) => Promise<SymbolSnapshot>
  /** Test seam. Production uses enrichWithIntradayRvol. */
  loadIntradayRvol?: (
    symbols: string[],
    asOf: Date,
  ) => Promise<Map<string, { rvolTod: number | null; reason?: string }>>
  /** Test seam. Production uses fetchEarningsBatch. */
  loadEarnings?: (
    symbols: string[],
  ) => Promise<Array<{ symbol: string; earningsDate: string | null }>>
  /**
   * Test seam. Production uses enrichWithPremarket. Runs for every scoreTickers
   * call, only on names above both SMAs. A throw is caught and does not fail the scan.
   */
  loadPremarket?: (
    inputs: PremarketSymbolInput[],
    asOf: Date,
  ) => Promise<PremarketPhaseResult>
}

export interface ScoreTickersResult {
  ideas: TradingIdea[]
  failed: ScoreTickerFailure[]
  belowSma200Count: number
  /** Set when the earnings batch throws. Ideas are still returned without that overlay. */
  earningsError?: string
  /** Set when `intradayRvol` was requested. A thrown phase still fills this with all-daily. */
  intradayRvol?: IntradayRvolMeta
  /** Pre-market phase. A throw still fills this and leaves idea fields null. */
  premarket?: PremarketMeta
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
 * Concurrency and gap are the scan's STAGE2_* settings. Snapshot cache in
 * marketProxy is reused when a symbol was fetched recently.
 */
export async function scoreTickers(
  symbols: string[],
  opts?: ScoreTickersOptions,
): Promise<ScoreTickersResult> {
  const loadSnapshot =
    opts?.loadSnapshot ?? ((symbol: string) => fetchSymbolSnapshot(symbol, { preferYahoo: true }))
  const settled = await mapPool(
    symbols,
    STAGE2_CONCURRENCY,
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
      // Share bars stay off the idea. The pre-market pass reads them once, then drops them.
      return {
        idea,
        lastBarEpochMs: lastDailyBarEpochMs(snap.bars),
        dailyBars: snap.bars.map((bar) => ({ t: bar.t, c: bar.c, v: bar.v })),
      }
    },
    STAGE2_GAP_MS,
  )

  const ideas: TradingIdea[] = []
  const failed: ScoreTickerFailure[] = []
  const lastBarEpochMs: number[] = []
  const dailyBarsByTicker = new Map<string, { t: number; c: number; v: number }[]>()
  let belowSma200Count = 0
  for (let i = 0; i < settled.length; i++) {
    const result = settled[i]!
    const symbol = symbols[i]!
    if (result.status === 'fulfilled') {
      if (result.value.lastBarEpochMs != null) lastBarEpochMs.push(result.value.lastBarEpochMs)
      if (!result.value.idea.aboveSma200) belowSma200Count += 1
      ideas.push(result.value.idea)
      dailyBarsByTicker.set(result.value.idea.ticker.toUpperCase(), result.value.dailyBars)
    } else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
      failed.push({ ticker: symbol, reason })
    }
  }

  let intradayRvol: IntradayRvolMeta | undefined
  if (opts?.intradayRvol) {
    const asOf = new Date()
    const eligible = ideas.filter((idea) => aboveBothSma(idea))
    try {
      const loadIntraday = opts.loadIntradayRvol ?? enrichWithIntradayRvol
      const bySymbol = await loadIntraday(
        eligible.map((idea) => idea.ticker),
        asOf,
      )
      let tod = 0
      let daily = 0
      let errors = 0
      for (let i = 0; i < ideas.length; i++) {
        const idea = ideas[i]!
        if (!aboveBothSma(idea)) {
          daily += 1
          continue
        }
        const row = bySymbol.get(idea.ticker.toUpperCase())
        if (!row || row.reason === 'error' || row.reason === 'timeout') errors += 1
        const next = applyIntradayRvol(idea, row?.rvolTod ?? null)
        ideas[i] = next
        if (next.rvolSource === 'tod') tod += 1
        else daily += 1
      }
      intradayRvol = { asOf: asOf.toISOString(), tod, daily, errors }
    } catch (err) {
      // enrichWithIntradayRvol does not throw; this keeps a bug from failing the scan.
      intradayRvol = {
        asOf: asOf.toISOString(),
        tod: 0,
        daily: ideas.length,
        errors: ideas.length,
      }
      console.log(
        JSON.stringify({
          intradayRvol: 'fallback',
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    }
  }

  // Earnings and pre-market start together. A pre-market failure must not
  // skip earnings, and neither failure fails the scan. Catalyst enrichment
  // is scheduled after this function returns.
  const pmStarted = Date.now()
  const pmAsOf = new Date()
  const pmInputs: PremarketSymbolInput[] = []
  for (const idea of ideas) {
    if (!aboveBothSma(idea)) continue
    const ticker = idea.ticker.toUpperCase()
    pmInputs.push({ symbol: ticker, dailyBars: dailyBarsByTicker.get(ticker) ?? [] })
  }
  const loadPremarket = opts?.loadPremarket ?? enrichWithPremarket
  const premarketWork = loadPremarket(pmInputs, pmAsOf).then(
    (phase) => ({ ok: true as const, phase }),
    (err: unknown) => ({ ok: false as const, err }),
  )
  const earningsWork = (async () => {
    if (!ideas.length) return { ok: true as const, rows: [] as Array<{ symbol: string; earningsDate: string | null }> }
    const loadEarnings = opts?.loadEarnings ?? fetchEarningsBatch
    const rows = await loadEarnings(ideas.map((idea) => idea.ticker))
    return { ok: true as const, rows }
  })().then(
    (result) => result,
    (err: unknown) => ({ ok: false as const, err }),
  )

  const [pmSettled, earnSettled] = await Promise.all([premarketWork, earningsWork])

  let earningsError: string | undefined
  if (!earnSettled.ok) {
    earningsError = earnSettled.err instanceof Error ? earnSettled.err.message : String(earnSettled.err)
  } else if (earnSettled.rows.length) {
    const earnMap = new Map(
      earnSettled.rows.map((row) => [row.symbol.toUpperCase(), row.earningsDate] as const),
    )
    for (let i = 0; i < ideas.length; i++) {
      const ticker = ideas[i]!.ticker.toUpperCase()
      ideas[i] = applyEarningsToIdea(ideas[i]!, earnMap.get(ticker) ?? null)
    }
  }

  let premarket: PremarketMeta
  if (!pmSettled.ok) {
    // enrichWithPremarket does not throw; this keeps a bug from failing the scan.
    premarket = {
      attempted: pmInputs.length,
      gapOk: 0,
      volumeOk: 0,
      failed: pmInputs.length,
      http429: 0,
      source: PREMARKET_CONFIG.source,
      sessionDate: clockPmSessionDate(pmAsOf.getTime()),
      live: isPremarketWindow(pmAsOf.getTime()),
      durationMs: Date.now() - pmStarted,
      volumeDateAssumed: 0,
    }
    console.log(
      JSON.stringify({
        premarket: 'fallback',
        error: pmSettled.err instanceof Error ? pmSettled.err.message : String(pmSettled.err),
      }),
    )
  } else {
    premarket = pmSettled.phase.meta
    const quotes = pmSettled.phase.quotes
    for (let i = 0; i < ideas.length; i++) {
      const idea = ideas[i]!
      if (!aboveBothSma(idea)) continue
      ideas[i] = applyPremarketToIdea(idea, quotes.get(idea.ticker.toUpperCase()) ?? null)
    }
  }

  return { ideas, failed, belowSma200Count, earningsError, intradayRvol, premarket, lastBarEpochMs }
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

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
  gapMs: number,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      try {
        if (gapMs > 0 && i > 0) await sleep(gapMs)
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

export async function runFullScan(
  period: GroupPeriod = LEADING_GROUPS_PERIOD,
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
  let lookup: ((symbol: string) => IdeaGroupLabel | null) | null = null
  /** Unique top-12 members before the stage-1 cap. */
  let universeSizeBeforeFilter: number | null = null
  let groupsPeriodForFreshness: GroupPeriod | null = null
  let groupsFetchedAt: string | null = null
  try {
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
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    errors.push(`stage1 leading-groups: ${message}`)
    lookup = null
    leadingGroupsMeta = null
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

  const scored = await scoreTickers(
    shortlist.map((hit) => hit.symbol),
    {
      intradayRvol: true,
      describe(symbol) {
        const group = resolveGroup(hitBySym.get(symbol.toUpperCase()), symbol)
        const snap = lookup?.(symbol)
        if (!snap) return { name: group.name, groupId: group.groupId, groupName: group.groupName }
        return { name: group.name, groupId: snap.groupId, groupName: snap.groupName }
      },
    },
  )
  const ideas = scored.ideas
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

  let marketRegime = null
  try {
    const qqq = await fetchSymbolSnapshot('QQQ', { preferYahoo: true })
    marketRegime = computeMarketRegime(qqq.bars)
  } catch (err) {
    errors.push(`qqq regime: ${err instanceof Error ? err.message : String(err)}`)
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
      intradayRvol: scored.intradayRvol,
      premarket: scored.premarket,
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

  saveScanCache(payload)
  void import('./catalystService.ts')
    .then((mod) => mod.scheduleCatalystEnrichment(payload.ideas))
    .catch(() => {
      /* enrichment is best-effort and must not fail the scan */
    })
  return payload
}

let desiredScanPeriod: GroupPeriod = LEADING_GROUPS_PERIOD

export async function triggerScan(
  reason: string,
  period?: GroupPeriod,
): Promise<{ started: boolean; status: string }> {
  if (period) desiredScanPeriod = period
  if (!beginScanLock()) {
    return { started: false, status: 'already-scanning' }
  }
  console.log(JSON.stringify({ scan: 'start', reason, period: desiredScanPeriod }))
  try {
    let result: ScanCachePayload
    for (;;) {
      const periodNow = desiredScanPeriod
      result = await runFullScan(periodNow)
      if (desiredScanPeriod === periodNow) break
    }
    console.log(
      JSON.stringify({
        scan: 'done',
        reason,
        period: result.meta.leadingGroupsMeta?.period ?? period,
        stage1: result.meta.stage1Count,
        stage15: result.meta.stage15Count,
        scored: result.meta.scoredCount,
        aboveBoth: result.meta.aboveBothSmaCount,
        hits: result.scanHitCount,
        source: result.meta.stage1Source,
        leadingGroups: result.meta.leadingGroupsMeta?.groups.length ?? 0,
        ms: result.meta.scanDurationMs,
        emergencyFallback: result.meta.emergencyFallback,
      }),
    )
    endScanLock(null)
    return { started: true, status: 'completed' }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(JSON.stringify({ scan: 'error', reason, error: msg }))
    endScanLock(msg)
    return { started: true, status: 'error' }
  }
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
