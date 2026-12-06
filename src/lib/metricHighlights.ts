/**
 * Colours for the ticker detail panel.
 *
 * Two greens:
 * - `active` — the matching filter is on, the value is known, and it passes
 *   the same predicate `passesFilters` uses.
 * - `default` — that filter is off (Any / 0 / inactive) and the value still
 *   meets the scanner's existing default.
 *
 * `fail` is only below the 200 SMA, earnings `avoid`, or an ADR extension
 * past the active max (or `DEFAULT_FILTERS.maxExtensionAdr50`, which is 5,
 * when that filter is off). `alert` is earnings about two days out and stays
 * amber instead of green. `none` is unknown, a miss that is not a hard fail,
 * or a field with no filter — including every pre-market field.
 *
 * `extensionAdr50Tone` (2 / 4 ADR) is not used. A 4.5 ADR extension with the
 * filter at 5 is a pass.
 */
import {
  ideaHasCatalyst,
  isEarningsFilterActive,
  isMaxExtensionActive,
  isMinAdrPctActive,
  isMinAvgDollarVolActive,
  isMinRvolActive,
  isNearHighsActive,
  passesEarningsStatuses,
  passesMaxExtension,
  passesMaxPctFromHigh,
  passesMinAdrPct,
  passesMinAvgDollarVol,
  passesMinRvol,
  requireAbove200On,
} from './ideaFilters'
import {
  avgVolumeAboveLiquidityFloor,
  dollarVolMeetsLiquidityFloor,
  LIQUIDITY_DOLLAR_VOL_FLOOR,
  liquidityRowFromIdea,
  priceAboveLiquidityFloor,
  readAvgDollarVol,
  type LiquidityFilters,
} from './liquidityFilters'
import { KYLE_SCORE_CONFIG } from './metrics'
import {
  DEFAULT_FILTERS,
  DEFAULT_MIN_ADR_PCT,
  DEFAULT_MIN_AVG_DOLLAR_VOL,
  type EarningsStatus,
  type IdeaFilters,
} from '../types'

/**
 * Default-good RVOL when Min RVOL is off (stored 0).
 * Same cutoff `kyleScoreHeuristic` uses (`rvol >= KYLE_SCORE_CONFIG.rvolHigh`)
 * and the same 1.5 catalyst-candidate cutoff (`CATALYST_FETCH.rvolMin`).
 */
export const DEFAULT_GOOD_RVOL = KYLE_SCORE_CONFIG.rvolHigh

export const HIGHLIGHT_METRIC_IDS = [
  'adrPct',
  'dolVol',
  'price',
  'avgVol',
  'rvol',
  'extensionAdr50',
  'pctFrom52wHigh',
  'pctAboveSma200',
  'pctAboveSma50',
  'aboveSma10',
  'aboveSma20',
  'tight',
  'earnings',
  'catalyst',
  'pmGapPct',
  'pmVolume',
  'pmPrice',
  'pmVolPctAdv20',
  'pmSession',
  'pmAsOf',
  'openGapPct',
] as const

export type HighlightMetricId = (typeof HIGHLIGHT_METRIC_IDS)[number]

/** `active` is the clear green. `default` is the paler green. */
export type HighlightTone = 'active' | 'default' | 'fail' | 'alert' | 'none'

export type MetricHighlightMap = Record<HighlightMetricId, HighlightTone>

const PREMARKET_IDS: readonly HighlightMetricId[] = [
  'pmGapPct',
  'pmVolume',
  'pmPrice',
  'pmVolPctAdv20',
  'pmSession',
  'pmAsOf',
  'openGapPct',
]

export interface HighlightableIdea {
  price?: number | null
  avgVolume?: number | null
  avgDollarVol?: number | null
  dollarVolume?: number | null
  adrPct?: number | null
  rvol?: number | null
  pctFrom52wHigh?: number | null
  extensionAdr50?: number | null
  aboveSma200?: boolean
  aboveSma50?: boolean
  aboveSma10?: boolean
  aboveSma20?: boolean
  tightConsolidation?: boolean
  earningsStatus?: EarningsStatus | null
  catalyst?: string | null
  hasCatalyst?: boolean
  catalystStatus?: 'checked' | 'pending' | 'unchecked' | 'error'
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Stricter average-dollar-volume floor the DolVol box colours against.
 * Both gates off → the $30M default, marked inactive.
 */
export function activeDollarVolFloor(
  filters: IdeaFilters,
  liquidity?: LiquidityFilters | null,
): { active: boolean; floor: number } {
  const floors: number[] = []
  if (isMinAvgDollarVolActive(filters.minAvgDollarVol)) floors.push(filters.minAvgDollarVol)
  if (liquidity?.dollarVol20m) floors.push(LIQUIDITY_DOLLAR_VOL_FLOOR)
  if (floors.length === 0) return { active: false, floor: DEFAULT_MIN_AVG_DOLLAR_VOL }
  return { active: true, floor: Math.max(...floors) }
}

/** True when that metric's filter is on. Pre-market ids are never active. */
export function isFilterActive(
  id: HighlightMetricId,
  filters: IdeaFilters,
  liquidity?: LiquidityFilters | null,
): boolean {
  switch (id) {
    case 'adrPct':
      return isMinAdrPctActive(filters.minAdrPct)
    case 'dolVol':
      return activeDollarVolFloor(filters, liquidity).active
    case 'price':
      return Boolean(liquidity?.priceGt5)
    case 'avgVol':
      return Boolean(liquidity?.avgVol100k)
    case 'rvol':
      return isMinRvolActive(filters.minRvol)
    case 'extensionAdr50':
      return isMaxExtensionActive(filters.maxExtensionAdr50)
    case 'pctFrom52wHigh':
      return isNearHighsActive(filters.maxPctFromHigh)
    case 'pctAboveSma200':
      return requireAbove200On(filters)
    case 'pctAboveSma50':
      return Boolean(filters.requireSma50)
    case 'aboveSma10':
      return Boolean(filters.requireSma10)
    case 'aboveSma20':
      return Boolean(filters.requireSma20)
    case 'tight':
      return Boolean(filters.requireTight)
    case 'earnings':
      return isEarningsFilterActive(filters.earningsStatuses)
    case 'catalyst':
      return Boolean(filters.hasCatalyst)
    default:
      return false
  }
}

function knownPassTone(active: boolean, passes: boolean): HighlightTone {
  if (!passes) return 'none'
  return active ? 'active' : 'default'
}

function adrTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  if (finiteNumber(idea.adrPct) == null) return 'none'
  const active = isMinAdrPctActive(filters.minAdrPct)
  const threshold = active ? filters.minAdrPct : DEFAULT_MIN_ADR_PCT
  return knownPassTone(active, passesMinAdrPct(idea, threshold))
}

function dollarVolTone(
  idea: HighlightableIdea,
  filters: IdeaFilters,
  liquidity?: LiquidityFilters | null,
): HighlightTone {
  const dol = readAvgDollarVol(idea)
  if (dol == null) return 'none'
  const spec = activeDollarVolFloor(filters, liquidity)
  if (!spec.active) return knownPassTone(false, passesMinAvgDollarVol(idea, spec.floor))
  const minOk = !isMinAvgDollarVolActive(filters.minAvgDollarVol)
    || passesMinAvgDollarVol(idea, filters.minAvgDollarVol)
  const liqOk = !liquidity?.dollarVol20m || dollarVolMeetsLiquidityFloor(dol) === true
  return knownPassTone(true, minOk && liqOk)
}

function priceTone(idea: HighlightableIdea, liquidity?: LiquidityFilters | null): HighlightTone {
  const known = priceAboveLiquidityFloor(idea.price)
  if (known == null) return 'none'
  return knownPassTone(Boolean(liquidity?.priceGt5), known)
}

/**
 * Average share volume is not drawn as its own box. The tone is still computed
 * so it stays aligned with the Avg vol > 100k toggle (derived volume included).
 */
function avgVolTone(idea: HighlightableIdea, liquidity?: LiquidityFilters | null): HighlightTone {
  const known = avgVolumeAboveLiquidityFloor(liquidityRowFromIdea(idea).avgVolume)
  if (known == null) return 'none'
  return knownPassTone(Boolean(liquidity?.avgVol100k), known)
}

function rvolTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  const rvol = finiteNumber(idea.rvol)
  if (rvol == null) return 'none'
  if (!isMinRvolActive(filters.minRvol)) {
    return rvol >= DEFAULT_GOOD_RVOL ? 'default' : 'none'
  }
  return knownPassTone(true, passesMinRvol({ rvol }, filters.minRvol))
}

function extensionTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  const ext = finiteNumber(idea.extensionAdr50)
  if (ext == null) return 'none'
  const active = isMaxExtensionActive(filters.maxExtensionAdr50)
  const limit = active ? filters.maxExtensionAdr50 : DEFAULT_FILTERS.maxExtensionAdr50
  if (!passesMaxExtension({ extensionAdr50: ext }, limit)) return 'fail'
  return active ? 'active' : 'default'
}

function nearHighTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  if (!isNearHighsActive(filters.maxPctFromHigh)) return 'none'
  if (finiteNumber(idea.pctFrom52wHigh) == null) return 'none'
  return knownPassTone(true, passesMaxPctFromHigh(idea, filters.maxPctFromHigh))
}

function smaTone(flag: boolean | undefined, active: boolean, hardFailBelow: boolean): HighlightTone {
  if (typeof flag !== 'boolean') return 'none'
  if (!flag) return hardFailBelow ? 'fail' : 'none'
  return active ? 'active' : 'default'
}

function tightTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  if (typeof idea.tightConsolidation !== 'boolean') return 'none'
  if (!idea.tightConsolidation) return 'none'
  return filters.requireTight ? 'active' : 'default'
}

function earningsTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  const status = idea.earningsStatus
  if (status !== 'clear' && status !== 'alert' && status !== 'avoid') return 'none'
  if (status === 'avoid') return 'fail'
  // Alert stays the existing amber warning. It is not painted as a pass.
  if (status === 'alert') return 'alert'
  const active = isEarningsFilterActive(filters.earningsStatuses)
  if (active && !passesEarningsStatuses({ earningsStatus: status }, filters.earningsStatuses)) return 'none'
  return active ? 'active' : 'default'
}

function catalystTone(idea: HighlightableIdea, filters: IdeaFilters): HighlightTone {
  // Same predicate as the Has-catalyst chip. Pending and unchecked are not a pass.
  if (!ideaHasCatalyst(idea)) return 'none'
  return filters.hasCatalyst ? 'active' : 'default'
}

export function metricHighlightTone(
  id: HighlightMetricId,
  idea: HighlightableIdea,
  filters: IdeaFilters,
  liquidity?: LiquidityFilters | null,
): HighlightTone {
  switch (id) {
    case 'adrPct':
      return adrTone(idea, filters)
    case 'dolVol':
      return dollarVolTone(idea, filters, liquidity)
    case 'price':
      return priceTone(idea, liquidity)
    case 'avgVol':
      return avgVolTone(idea, liquidity)
    case 'rvol':
      return rvolTone(idea, filters)
    case 'extensionAdr50':
      return extensionTone(idea, filters)
    case 'pctFrom52wHigh':
      return nearHighTone(idea, filters)
    case 'pctAboveSma200':
      return smaTone(idea.aboveSma200, requireAbove200On(filters), true)
    case 'pctAboveSma50':
      return smaTone(idea.aboveSma50, Boolean(filters.requireSma50), false)
    case 'aboveSma10':
      return smaTone(idea.aboveSma10, Boolean(filters.requireSma10), false)
    case 'aboveSma20':
      return smaTone(idea.aboveSma20, Boolean(filters.requireSma20), false)
    case 'tight':
      return tightTone(idea, filters)
    case 'earnings':
      return earningsTone(idea, filters)
    case 'catalyst':
      return catalystTone(idea, filters)
    default:
      return 'none'
  }
}

export function metricHighlights(
  idea: HighlightableIdea,
  filters: IdeaFilters,
  liquidity?: LiquidityFilters | null,
): MetricHighlightMap {
  const map = {} as MetricHighlightMap
  for (const id of HIGHLIGHT_METRIC_IDS) {
    map[id] = PREMARKET_IDS.includes(id) ? 'none' : metricHighlightTone(id, idea, filters, liquidity)
  }
  return map
}

/** Border and background for a metric box. `none` is the existing neutral cell. */
export function metricHighlightSurfaceClass(tone: HighlightTone): string {
  switch (tone) {
    case 'active':
      return 'border-terminal-green/30 bg-terminal-green/15'
    case 'default':
      return 'border-terminal-green/15 bg-terminal-green/5'
    case 'fail':
      return 'border-terminal-red/40 bg-terminal-red-dim'
    case 'alert':
      return 'border-terminal-amber/40 bg-terminal-amber-dim'
    default:
      return 'border-terminal-border bg-terminal-bg'
  }
}

/** Value text. Active pass uses the same green as the rest of the terminal. */
export function metricHighlightValueClass(tone: HighlightTone): string {
  switch (tone) {
    case 'active':
      return 'text-terminal-green'
    case 'default':
      return 'text-terminal-green/80'
    case 'fail':
      return 'text-terminal-red'
    case 'alert':
      return 'text-terminal-amber'
    default:
      return 'text-terminal-fg'
  }
}
