import { ideaMatchesFinvizGroup } from './groupMatch'
import {
  liquidityRowFromIdea,
  passesLiquidityFilters,
  readAvgDollarVol,
  type LiquidityFilters,
} from './liquidityFilters'
import { passesThemeFilters, type ThemeFilters } from './themeFilters'
import {
  readJsonFrom,
  removeKeyFrom,
  writeJsonTo,
  type KeyValueStore,
} from './persist'
import { passesMinGrade } from './setupGrade'
import {
  ALL_EARNINGS_STATUSES,
  DEFAULT_EARNINGS_STATUSES,
  DEFAULT_FILTERS,
  GROUP_VIEW_DEFAULT_FILTERS,
  NEAR_HIGHS_PRESETS,
  type EarningsStatus,
  type IdeaFilters,
  type IndustryGroup,
  type MinGradeFilter,
  type TradingIdea,
} from '../types'

/** Chip label. One filter — not a set of moving-average variants. */
export const ABOVE_200_DMA_LABEL = '> 200 SMA'

/**
 * Stored normal-scan filters.
 * v7 (`qm.scanFilters.v7`) changes the earnings default from every status to
 * Clear+Alert. A blob older than v7 whose earnings list is exactly the old
 * default (clear, alert, and avoid) is rewritten to Clear+Alert. Any other
 * saved set is kept. After that, `filtersVersion` 7 keeps a later Avoid opt-in.
 * v6 (`qm.scanFilters.v6`) drops the A / A+ / A++ chips. Those keys, and the
 * already-retired Surfer, Stage, Setup type, and Show all setups keys, are
 * ignored on load so an older blob cannot hide rows.
 * v4 adds `minAdrPct`: a blob older than v4 always gets the default (3), even
 * if it carried some other value. From v4 on, an explicit null (Any) or preset
 * is kept.
 */
export const FILTERS_STORAGE_VERSION = 7
export const FILTERS_STORAGE_KEY = 'qm.scanFilters.v7'
export const FILTERS_STORAGE_V6_KEY = 'qm.scanFilters.v6'
/** Stored blobs below this version rewrite an all-three earnings list to Clear+Alert. */
export const EARNINGS_DEFAULT_SINCE = 7
export const FILTERS_STORAGE_V5_KEY = 'qm.scanFilters.v5'
export const FILTERS_STORAGE_V4_KEY = 'qm.scanFilters.v4'
export const FILTERS_STORAGE_V3_KEY = 'qm.scanFilters.v3'
/** Stored blobs below this version take DEFAULT_FILTERS.minAdrPct. */
export const MIN_ADR_PCT_SINCE = 4
export const FILTERS_STORAGE_V2_KEY = 'qm.scanFilters.v2'
export const FILTERS_STORAGE_V1_KEY = 'qm.scanFilters.v1'

export const SEARCH_POOL_NOTE =
  'Search shows matches from the whole scanned pool, ignoring filters'

/**
 * Hover text for the Above 200 DMA chip.
 * The scan scores names below the average and keeps them in the payload.
 * The chip (default on) hides them in the table.
 */
export const ABOVE_200_DMA_TOOLTIP =
  'Price above the 200-day SMA. Default on, so the table hides names at or under that average. Turn it off to show them. Group view includes them and this chip hides them until it is turned off.'

/** Group banner control: most permissive group filters, including below-200 names. */
export const SHOW_ALL_GROUP_LABEL = 'Show all (incl. below 200 DMA)'

/**
 * Row fields the shared predicate reads. `aboveSma200` may be missing on an
 * older payload; a missing flag fails the Above 200 DMA gate (no throw).
 */
export interface FilterableIdea {
  ticker: string
  name: string
  groupId?: string
  groupName: string
  /** Last price. Unknown is kept by the liquidity toggles. */
  price?: number
  /** 20-day average share volume when known. Else derived from $vol / price. */
  avgVolume?: number
  aboveSma200?: boolean
  aboveSma50: boolean
  aboveSma10: boolean
  aboveSma20: boolean
  tightConsolidation?: boolean
  rvol: number
  /** Average dollar volume. Missing is kept when a floor is set. */
  avgDollarVol?: number
  /** Alias of avgDollarVol. Used when avgDollarVol is absent. */
  dollarVolume?: number
  pctFrom52wHigh: number
  /**
   * ADR multiples from the 50 SMA. Missing/null is treated as unknown and
   * kept when a max-extension threshold is set.
   */
  extensionAdr50?: number | null
  /** ADR% (20-session average daily range). Missing/non-finite is kept when a minimum is set. */
  adrPct?: number
  earningsStatus: EarningsStatus
  catalyst: string | null
  /** Present on merged payloads. Undefined falls back to a non-null `catalyst` string. */
  hasCatalyst?: boolean
  /** pending/unchecked are not a catalyst yet; the Has-catalyst chip excludes them. */
  catalystStatus?: 'checked' | 'pending' | 'unchecked' | 'error'
  characteristics?: readonly string[]
  /** Finviz Theme / Sub-theme slugs. Missing means untagged. */
  themes?: readonly string[]
  subthemes?: readonly string[]
  /** Theme that placed the ticker in a leading-themes scan. */
  universeThemeName?: string | null
  /** Server setup grade. Missing or null fails every grade gate except Any. */
  grade?: 'A' | 'A+' | 'A++' | null
}

export interface PassesFiltersOptions {
  /** When true, `groupId` is not applied. Every other field still applies. */
  groupView?: boolean
  groupSource?: 'finviz' | 'fallback' | null
  groups?: readonly IndustryGroup[]
  /**
   * Shared Price > $5 / Avg vol > 100K / $Vol > $20M toggles.
   * Omitted → those gates are skipped (tests and callers that only set
   * IdeaFilters). Scanner and group view pass the live shared state.
   */
  liquidity?: LiquidityFilters
  /**
   * Shared Theme / Sub-theme choice ("has this theme"). Omitted or both Any → no gate.
   * An untagged row fails while a theme filter is on.
   */
  themeFilters?: ThemeFilters
}

export interface DashboardFilterState {
  scan: IdeaFilters
  group: IdeaFilters
}

/** Missing `requireAbove200` stays ON so an older filter object keeps today's gate. */
export function requireAbove200On(filters: { requireAbove200?: boolean } | null | undefined): boolean {
  return filters?.requireAbove200 !== false
}

export function cloneIdeaFilters(filters: IdeaFilters): IdeaFilters {
  return {
    minRvol: filters.minRvol,
    minAvgDollarVol: filters.minAvgDollarVol,
    maxPctFromHigh: filters.maxPctFromHigh ?? null,
    maxExtensionAdr50: filters.maxExtensionAdr50 ?? null,
    minAdrPct: filters.minAdrPct ?? null,
    hasCatalyst: filters.hasCatalyst,
    requireAbove200: requireAbove200On(filters),
    requireSma50: filters.requireSma50,
    requireSma10: filters.requireSma10,
    requireSma20: filters.requireSma20,
    requireTight: Boolean(filters.requireTight),
    earningsStatuses: [...(filters.earningsStatuses ?? [])],
    minGrade: pickMinGrade(filters.minGrade),
    groupId: filters.groupId ?? null,
    search: filters.search ?? '',
  }
}

/**
 * Most permissive group-view filters: Above 200 DMA off, and every other
 * control wide open. Not the group baseline (that baseline still hides below-200).
 */
export function showAllGroupFilters(): IdeaFilters {
  return cloneIdeaFilters({
    ...GROUP_VIEW_DEFAULT_FILTERS,
    requireAbove200: false,
    requireSma50: false,
    requireSma10: false,
    requireSma20: false,
    requireTight: false,
    minRvol: 0,
    minAvgDollarVol: 0,
    maxPctFromHigh: null,
    maxExtensionAdr50: null,
    minAdrPct: null,
    hasCatalyst: false,
    search: '',
    groupId: null,
    earningsStatuses: [...ALL_EARNINGS_STATUSES],
    minGrade: 'any',
  })
}

function sameMembers(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...(a ?? [])].sort()
  const right = [...(b ?? [])].sort()
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false
  }
  return true
}

/**
 * How many controls differ from `baseline` (normal defaults, or the group-view
 * baseline while a group is selected). Above 200 DMA counts when it is off
 * relative to a baseline that has it on.
 */
export function countActiveFilters(
  filters: IdeaFilters,
  baseline: IdeaFilters = DEFAULT_FILTERS,
): number {
  let n = 0
  if ((filters.search ?? '').trim() !== (baseline.search ?? '').trim()) n += 1
  if (filters.minRvol !== baseline.minRvol) n += 1
  if (filters.minAvgDollarVol !== baseline.minAvgDollarVol) n += 1
  if ((filters.maxPctFromHigh ?? null) !== (baseline.maxPctFromHigh ?? null)) n += 1
  if ((filters.maxExtensionAdr50 ?? null) !== (baseline.maxExtensionAdr50 ?? null)) n += 1
  if ((filters.minAdrPct ?? null) !== (baseline.minAdrPct ?? null)) n += 1
  if ((filters.groupId ?? null) !== (baseline.groupId ?? null)) n += 1
  if (Boolean(filters.requireSma50) !== Boolean(baseline.requireSma50)) n += 1
  if (Boolean(filters.requireSma10) !== Boolean(baseline.requireSma10)) n += 1
  if (Boolean(filters.requireSma20) !== Boolean(baseline.requireSma20)) n += 1
  if (Boolean(filters.requireTight) !== Boolean(baseline.requireTight)) n += 1
  if (requireAbove200On(filters) !== requireAbove200On(baseline)) n += 1
  if (!sameMembers(filters.earningsStatuses, baseline.earningsStatuses)) n += 1
  if (pickMinGrade(filters.minGrade) !== pickMinGrade(baseline.minGrade)) n += 1
  if (Boolean(filters.hasCatalyst) !== Boolean(baseline.hasCatalyst)) n += 1
  return n
}

/** Copy `baseline`, keeping the current group selection. */
export function resetFilters(
  current: IdeaFilters,
  baseline: IdeaFilters = DEFAULT_FILTERS,
): IdeaFilters {
  return {
    ...cloneIdeaFilters(baseline),
    groupId: current.groupId ?? null,
  }
}

function pickList<T extends string>(value: unknown, allowed: readonly T[], fallback: readonly T[]): T[] {
  if (!Array.isArray(value)) return [...fallback]
  const ok = new Set<string>(allowed)
  const next: T[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !ok.has(item) || next.includes(item as T)) continue
    next.push(item as T)
  }
  return next.length ? next : [...fallback]
}

function pickMinGrade(value: unknown): MinGradeFilter {
  if (value === 'any' || value === 'A' || value === 'A+' || value === 'A++') return value
  return 'any'
}

function pickBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function pickNum(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function pickNumOrNull(value: unknown, fallback: number | null): number | null {
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return fallback
}

/**
 * Stored near-highs threshold → preset or Any.
 * 100 and any value >= 100 become null (the old free-number default hid nothing).
 * Exact presets 5, 8, 10, 15, and 20 are kept. Any other finite number snaps to
 * the nearest preset; an equal distance keeps the lower preset. Missing or
 * non-numeric values are Any.
 */
function migrateMaxPctFromHigh(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value >= 100) return null
  let best: number = NEAR_HIGHS_PRESETS[0]
  let bestDist = Math.abs(value - best)
  for (const preset of NEAR_HIGHS_PRESETS) {
    if (value === preset) return preset
    const dist = Math.abs(value - preset)
    if (dist < bestDist) {
      best = preset
      bestDist = dist
    }
  }
  return best
}

function storedFiltersVersion(src: Record<string, unknown>): number {
  const version = src.filtersVersion
  return typeof version === 'number' && Number.isFinite(version) ? version : 1
}

/**
 * Pre-v7 blobs stored every earnings status as the default. Rewrite only that
 * exact set. A customised list, including a lone Avoid or Clear+Avoid, stays.
 * v7 and newer keep a deliberate Avoid opt-in.
 */
function migrateEarningsStatuses(
  src: Record<string, unknown>,
  version: number,
  fallback: readonly EarningsStatus[],
): EarningsStatus[] {
  const picked = pickList(src.earningsStatuses, ALL_EARNINGS_STATUSES, fallback)
  if (version < EARNINGS_DEFAULT_SINCE && sameMembers(picked, ALL_EARNINGS_STATUSES)) {
    return [...DEFAULT_EARNINGS_STATUSES]
  }
  return picked
}

/**
 * Accepts an older object (for example one read from storage) that has no
 * `requireAbove200` and fills that field with true. Explicit `false` is kept.
 * Invalid shapes fall back field-by-field and do not throw.
 *
 * Grade chips (`requireA`, `requireAPlus`, `requireAPlusPlus`, `aPlusOnly`),
 * Surfer (`requireSurfer10` / `20` / `50`), `stages`, `setupTypes`, and
 * `showAllSetups` are ignored. They are not copied onto the result, so a
 * saved A+ chip or a coiled-only list cannot hide rows.
 */
export function migrateStoredFilters(raw: unknown): IdeaFilters {
  const base = cloneIdeaFilters(DEFAULT_FILTERS)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const src = raw as Record<string, unknown>
  const version = storedFiltersVersion(src)
  return {
    minRvol: pickNum(src.minRvol, base.minRvol),
    minAvgDollarVol: Math.max(0, pickNum(src.minAvgDollarVol, base.minAvgDollarVol)),
    maxPctFromHigh: migrateMaxPctFromHigh(src.maxPctFromHigh),
    maxExtensionAdr50: pickNumOrNull(src.maxExtensionAdr50, base.maxExtensionAdr50),
    minAdrPct:
      version < MIN_ADR_PCT_SINCE
        ? base.minAdrPct
        : pickNumOrNull(src.minAdrPct, base.minAdrPct),
    hasCatalyst: pickBool(src.hasCatalyst, base.hasCatalyst),
    requireAbove200: src.requireAbove200 === false ? false : true,
    requireSma50: pickBool(src.requireSma50, base.requireSma50),
    requireSma10: pickBool(src.requireSma10, base.requireSma10),
    requireSma20: pickBool(src.requireSma20, base.requireSma20),
    requireTight: pickBool(src.requireTight, false),
    earningsStatuses: migrateEarningsStatuses(src, version, base.earningsStatuses),
    minGrade: pickMinGrade(src.minGrade),
    groupId: typeof src.groupId === 'string' && src.groupId.trim() ? src.groupId : null,
    search: typeof src.search === 'string' ? src.search : '',
  }
}

function browserStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function resolveStore(store?: KeyValueStore | null): KeyValueStore | null {
  if (store !== undefined) return store
  return browserStore()
}

function withLegacyVersion(raw: unknown, version = 1): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const src = raw as Record<string, unknown>
  if (typeof src.filtersVersion === 'number') return src
  return { ...src, filtersVersion: version }
}

function promoteStoredFilters(
  kv: KeyValueStore,
  raw: unknown,
  legacyVersion: number,
  removeKey?: string,
): IdeaFilters {
  const migrated = migrateStoredFilters(withLegacyVersion(raw, legacyVersion))
  saveStoredScanFilters(migrated, kv)
  if (removeKey) removeKeyFrom(kv, removeKey)
  return migrated
}

/** Normal-scan filters from `qm.scanFilters.v7`, else v6, else v5, else v4, else v3, else v2, else a one-time v1 migration, else defaults. */
export function loadStoredScanFilters(store?: KeyValueStore | null): IdeaFilters {
  const kv = resolveStore(store)
  if (!kv) return cloneIdeaFilters(DEFAULT_FILTERS)
  if (kv.getItem(FILTERS_STORAGE_KEY) != null) {
    return migrateStoredFilters(readJsonFrom(kv, FILTERS_STORAGE_KEY))
  }
  if (kv.getItem(FILTERS_STORAGE_V6_KEY) != null) {
    return promoteStoredFilters(
      kv,
      readJsonFrom(kv, FILTERS_STORAGE_V6_KEY),
      6,
      FILTERS_STORAGE_V6_KEY,
    )
  }
  if (kv.getItem(FILTERS_STORAGE_V5_KEY) != null) {
    return promoteStoredFilters(
      kv,
      readJsonFrom(kv, FILTERS_STORAGE_V5_KEY),
      5,
      FILTERS_STORAGE_V5_KEY,
    )
  }
  if (kv.getItem(FILTERS_STORAGE_V4_KEY) != null) {
    return promoteStoredFilters(
      kv,
      readJsonFrom(kv, FILTERS_STORAGE_V4_KEY),
      4,
      FILTERS_STORAGE_V4_KEY,
    )
  }
  if (kv.getItem(FILTERS_STORAGE_V3_KEY) != null) {
    return promoteStoredFilters(
      kv,
      readJsonFrom(kv, FILTERS_STORAGE_V3_KEY),
      3,
      FILTERS_STORAGE_V3_KEY,
    )
  }
  if (kv.getItem(FILTERS_STORAGE_V2_KEY) != null) {
    return promoteStoredFilters(
      kv,
      readJsonFrom(kv, FILTERS_STORAGE_V2_KEY),
      2,
      FILTERS_STORAGE_V2_KEY,
    )
  }
  if (kv.getItem(FILTERS_STORAGE_V1_KEY) == null) return cloneIdeaFilters(DEFAULT_FILTERS)
  return promoteStoredFilters(
    kv,
    readJsonFrom(kv, FILTERS_STORAGE_V1_KEY),
    1,
    FILTERS_STORAGE_V1_KEY,
  )
}

/** Write the current normal-scan filters as v7. Retired grade, surfer, stage, and setup keys are dropped. */
export function saveStoredScanFilters(filters: IdeaFilters, store?: KeyValueStore | null): void {
  const kv = resolveStore(store)
  if (!kv) return
  const normalized = migrateStoredFilters({ ...filters, filtersVersion: FILTERS_STORAGE_VERSION })
  writeJsonTo(kv, FILTERS_STORAGE_KEY, { ...normalized, filtersVersion: FILTERS_STORAGE_VERSION })
}

/**
 * Has-catalyst predicate. A real `hasCatalyst` boolean wins. Older payloads
 * that only have the display string still match. Pending and unchecked rows
 * never match, so the chip does not treat "not looked up yet" as a no.
 */
export function ideaHasCatalyst(idea: {
  catalyst?: string | null
  hasCatalyst?: boolean
  catalystStatus?: 'checked' | 'pending' | 'unchecked' | 'error'
}): boolean {
  if (idea.catalystStatus === 'pending' || idea.catalystStatus === 'unchecked') return false
  if (idea.hasCatalyst !== undefined) return idea.hasCatalyst
  return Boolean(idea.catalyst)
}

/**
 * Rows that pass every other filter but have not been news-checked yet.
 * Shown next to the Has-catalyst chip so those names are not silently dropped.
 */
export function countCatalystUnchecked(
  ideas: readonly FilterableIdea[],
  filters: IdeaFilters,
  options: PassesFiltersOptions = {},
): number {
  if (!filters.hasCatalyst) return 0
  const relaxed: IdeaFilters = { ...filters, hasCatalyst: false }
  return ideas.filter((idea) => {
    if (!passesFilters(idea, relaxed, options)) return false
    return idea.catalystStatus === 'pending' || idea.catalystStatus === 'unchecked'
  }).length
}

/** Trimmed search box. Empty after trim means no search. */
export function searchQuery(filters: { search?: string } | null | undefined): string {
  return (filters?.search ?? '').trim()
}

/**
 * Ticker prefix or exact (case-insensitive), plus the existing haystack
 * includes() over ticker, name, group name, and tags.
 */
export function ideaMatchesSearch(idea: FilterableIdea, search: string): boolean {
  const q = search.trim().toLowerCase()
  if (!q) return true
  const ticker = idea.ticker.toLowerCase()
  if (ticker === q || ticker.startsWith(q)) return true
  const hay =
    `${idea.ticker} ${idea.name} ${idea.groupName} ${idea.universeThemeName ?? ''} ${(idea.characteristics ?? []).join(' ')}`.toLowerCase()
  return hay.includes(q)
}

/**
 * Table pipeline. `passesFilters` stays the strict AND of every gate.
 * When search is non-empty, every haystack match is visible; rows that fail
 * the other gates carry `searchOverride: true`.
 */
export function selectVisibleIdeas<T extends FilterableIdea>(
  ideas: readonly T[],
  filters: IdeaFilters,
  options: PassesFiltersOptions = {},
): Array<T & { searchOverride?: boolean }> {
  const q = searchQuery(filters)
  if (!q) {
    return ideas.filter((idea) => passesFilters(idea, filters, options))
  }
  const rows: Array<T & { searchOverride?: boolean }> = []
  for (const idea of ideas) {
    if (!ideaMatchesSearch(idea, q)) continue
    const pass = passesFilters(idea, filters, options)
    rows.push(pass ? { ...idea, searchOverride: false } : { ...idea, searchOverride: true })
  }
  return rows
}

export function applySearchOverride<T extends FilterableIdea>(
  ideas: readonly T[],
  filters: IdeaFilters,
  options: PassesFiltersOptions = {},
): Array<T & { searchOverride?: boolean }> {
  return selectVisibleIdeas(ideas, filters, options)
}

/** A boolean chip is on. Missing `flag` fails when the chip is required. */
export function passesRequiredFlag(required: boolean, flag: boolean | undefined): boolean {
  if (required && !flag) return false
  return true
}

/** Positive Min RVOL. `0` (the stored blank) hides nothing. */
export function isMinRvolActive(minRvol: number | null | undefined): boolean {
  return typeof minRvol === 'number' && Number.isFinite(minRvol) && minRvol > 0
}

/**
 * Min RVOL gate. A non-numeric threshold hides nothing. The comparison is the
 * same one the table has always used (`rvol < min`), including a blank stored as 0.
 */
export function passesMinRvol(
  idea: { rvol: number },
  minRvol: number | null | undefined,
): boolean {
  if (typeof minRvol === 'number' && idea.rvol < minRvol) return false
  return true
}

/** Min DolVol is on when the floor is a finite number above 0. `0` hides nothing. */
export function isMinAvgDollarVolActive(minAvgDollarVol: number | null | undefined): boolean {
  return typeof minAvgDollarVol === 'number' && Number.isFinite(minAvgDollarVol) && minAvgDollarVol > 0
}

/**
 * Min average dollar volume. Unknown (`avgDollarVol` and `dollarVolume` both
 * missing or non-finite) is kept. A known value below the floor fails.
 */
export function passesMinAvgDollarVol(
  idea: { avgDollarVol?: number | null; dollarVolume?: number | null },
  minAvgDollarVol: number | null | undefined,
): boolean {
  if (!isMinAvgDollarVolActive(minAvgDollarVol)) return true
  const dol = readAvgDollarVol(idea)
  if (dol != null && dol < (minAvgDollarVol as number)) return false
  return true
}

/** Near highs is on when `maxPctFromHigh` is a finite number. Null is Any. */
export function isNearHighsActive(maxPctFromHigh: number | null | undefined): boolean {
  return typeof maxPctFromHigh === 'number' && Number.isFinite(maxPctFromHigh)
}

/**
 * Distance under the 52-week high. A non-number is 0, matching the table
 * (a print above the high is also 0). Non-finite numbers stay non-finite.
 */
export function distanceFrom52wHigh(pctFrom52wHigh: unknown): number {
  const pct = typeof pctFrom52wHigh === 'number' ? pctFrom52wHigh : 0
  return Math.abs(Math.min(0, pct))
}

/** Near-highs gate. Null threshold hides nothing. */
export function passesMaxPctFromHigh(
  idea: { pctFrom52wHigh?: number | null },
  maxPctFromHigh: number | null | undefined,
): boolean {
  if (!isNearHighsActive(maxPctFromHigh)) return true
  if (distanceFrom52wHigh(idea.pctFrom52wHigh) > (maxPctFromHigh as number)) return false
  return true
}

/** Max ADR extension is on when the threshold is a finite number. Null is Any. */
export function isMaxExtensionActive(maxExtensionAdr50: number | null | undefined): boolean {
  return typeof maxExtensionAdr50 === 'number' && Number.isFinite(maxExtensionAdr50)
}

/**
 * Max ADR extension from the 50 SMA. A known value strictly above T fails.
 * Unknown is kept. Negative (below the 50 SMA) passes.
 */
export function passesMaxExtension(
  idea: { extensionAdr50?: number | null },
  maxExtensionAdr50: number | null | undefined,
): boolean {
  if (!isMaxExtensionActive(maxExtensionAdr50)) return true
  const ext = idea.extensionAdr50
  if (typeof ext === 'number' && Number.isFinite(ext) && ext > (maxExtensionAdr50 as number)) return false
  return true
}

/** Min ADR% is on when the threshold is a finite number. Null is Any. */
export function isMinAdrPctActive(minAdrPct: number | null | undefined): boolean {
  return typeof minAdrPct === 'number' && Number.isFinite(minAdrPct)
}

/**
 * Min ADR%. Inclusive (`adrPct >= N`) although the chip is labelled "> N".
 * Unknown ADR is kept.
 */
export function passesMinAdrPct(
  idea: { adrPct?: number | null },
  minAdrPct: number | null | undefined,
): boolean {
  if (!isMinAdrPctActive(minAdrPct)) return true
  const adr = idea.adrPct
  if (typeof adr === 'number' && Number.isFinite(adr) && adr < (minAdrPct as number)) return false
  return true
}

/**
 * True when the allowed set is a non-empty proper subset of
 * {@link ALL_EARNINGS_STATUSES}. All three statuses and an empty list both
 * hide nothing. Clear+Alert is a proper subset, so this is true for the
 * default. The active-filter counter compares against the baseline instead.
 */
export function isEarningsFilterActive(
  statuses: readonly EarningsStatus[] | undefined | null,
): boolean {
  if (!statuses?.length) return false
  return ALL_EARNINGS_STATUSES.some((status) => !statuses.includes(status))
}

/** Earnings-status gate. An empty or missing list hides nothing. */
export function passesEarningsStatuses(
  idea: { earningsStatus: EarningsStatus },
  earningsStatuses: readonly EarningsStatus[] | undefined,
): boolean {
  if (earningsStatuses?.length && !earningsStatuses.includes(idea.earningsStatus)) return false
  return true
}

/** Has-catalyst gate. Off hides nothing. Pending and unchecked are not a catalyst. */
export function passesHasCatalyst(
  idea: Parameters<typeof ideaHasCatalyst>[0],
  hasCatalyst: boolean | undefined,
): boolean {
  if (hasCatalyst && !ideaHasCatalyst(idea)) return false
  return true
}

/**
 * Shared predicate for the scanner table and group drill-down.
 * Every filter value is applied as written. `groupView` skips only `groupId`.
 * Above 200 DMA is a client chip (`requireAbove200`). A missing value means on.
 * Group view does not exempt below-200 names from the other gates; its baseline
 * is just more permissive.
 * Each numeric and flag gate is the helper above so the detail-panel highlight
 * cannot drift from the table.
 */
export function passesFilters(
  idea: FilterableIdea,
  f: IdeaFilters,
  options: PassesFiltersOptions = {},
): boolean {
  const groupView = options.groupView === true
  if (!passesRequiredFlag(requireAbove200On(f), idea.aboveSma200)) return false
  if (!passesRequiredFlag(Boolean(f.requireSma50), idea.aboveSma50)) return false
  if (!passesRequiredFlag(Boolean(f.requireSma10), idea.aboveSma10)) return false
  if (!passesRequiredFlag(Boolean(f.requireSma20), idea.aboveSma20)) return false
  if (!passesRequiredFlag(Boolean(f.requireTight), idea.tightConsolidation)) return false
  if (!passesMinRvol(idea, f.minRvol)) return false
  if (!passesMinAvgDollarVol(idea, f.minAvgDollarVol)) return false
  // Shared liquidity toggles. Unknown values are kept. When the $20M $vol
  // toggle is on together with minAvgDollarVol, the stricter floor wins.
  if (options.liquidity && !passesLiquidityFilters(liquidityRowFromIdea(idea), options.liquidity)) {
    return false
  }
  if (options.themeFilters && !passesThemeFilters(idea, options.themeFilters)) return false
  // Near highs: null is Any (no filter). A print above the high has distance 0.
  if (!passesMaxPctFromHigh(idea, f.maxPctFromHigh)) return false
  // Max ADR extension from 50 SMA. Unknown is kept. Negative always passes.
  if (!passesMaxExtension(idea, f.maxExtensionAdr50)) return false
  // Min ADR%: inclusive (>= N) although the UI labels it "> N". Unknown ADR is kept.
  if (!passesMinAdrPct(idea, f.minAdrPct)) return false
  if (!passesEarningsStatuses(idea, f.earningsStatuses)) return false
  if (!passesMinGrade(idea, f.minGrade)) return false
  if (!passesHasCatalyst(idea, f.hasCatalyst)) return false
  if (!groupView && f.groupId) {
    const groups = options.groups ?? []
    if (options.groupSource === 'finviz') {
      const group = groups.find((item) => item.id === f.groupId)
      if (!group || !ideaMatchesFinvizGroup(
        { groupId: idea.groupId ?? '', groupName: idea.groupName },
        group,
      )) {
        return false
      }
    } else if (idea.groupId !== f.groupId) {
      return false
    }
  }
  if (!ideaMatchesSearch(idea, f.search ?? '')) return false
  return true
}

/** Normal-scan wrapper. `groupView` is retained so older callers keep compiling. */
export function matchesFilters(
  idea: TradingIdea,
  f: IdeaFilters,
  groupSource: 'finviz' | 'fallback' | null,
  groups: IndustryGroup[],
  groupView = false,
): boolean {
  return passesFilters(idea, f, { groupView, groupSource, groups })
}

/**
 * Route a filter-bar edit to the scan state or the group-view state.
 * Changing `groupId` resets group filters to {@link GROUP_VIEW_DEFAULT_FILTERS}
 * and does not copy group-view fields onto the scan filters.
 */
export function applyFilterChange(
  state: DashboardFilterState,
  next: IdeaFilters,
  groupViewActive: boolean,
): DashboardFilterState {
  const nextGroupId = next.groupId ?? null
  const groupChanged = nextGroupId !== (state.scan.groupId ?? null)
  if (groupChanged) {
    const scan = groupViewActive
      ? { ...state.scan, groupId: nextGroupId }
      : cloneIdeaFilters({ ...next, groupId: nextGroupId })
    return {
      scan,
      group: cloneIdeaFilters(GROUP_VIEW_DEFAULT_FILTERS),
    }
  }
  if (groupViewActive) {
    return {
      scan: state.scan,
      group: cloneIdeaFilters({ ...next, groupId: null }),
    }
  }
  return {
    scan: cloneIdeaFilters(next),
    group: state.group,
  }
}

/** Filter-bar Reset: normal scan back to defaults (group kept); group baseline restored. */
export function applyFilterReset(state: DashboardFilterState): DashboardFilterState {
  return {
    scan: { ...cloneIdeaFilters(DEFAULT_FILTERS), groupId: state.scan.groupId ?? null },
    group: cloneIdeaFilters(GROUP_VIEW_DEFAULT_FILTERS),
  }
}

/** Leave the group. Scan filter fields stay; the next group starts from its baseline. */
export function applyClearGroup(state: DashboardFilterState): DashboardFilterState {
  return {
    scan: { ...state.scan, groupId: null },
    group: cloneIdeaFilters(GROUP_VIEW_DEFAULT_FILTERS),
  }
}

/** Show every group member, including names below the 200-day SMA. */
export function applyShowAllGroup(state: DashboardFilterState): DashboardFilterState {
  return {
    scan: state.scan,
    group: showAllGroupFilters(),
  }
}
