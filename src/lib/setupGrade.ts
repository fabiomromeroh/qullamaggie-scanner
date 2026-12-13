/**
 * Setup grade A / A+ / A++.
 *
 * Filled on the server after the catalyst merge. The scan cache does not store
 * a grade. Missing inputs stay ungraded (`null`). Nothing here is guessed.
 *
 * A — every one of these, or the grade is null:
 * - `aboveSma50 === true` and `aboveSma200 === true`
 * - `tightConsolidation === true`
 * - `extensionAdr50` is finite and strictly under {@link GRADE_MAX_EXTENSION_ADR50}
 * - an active range breakout. There is no stored consolidation-high price.
 *   `tightDetail.closeSpreadPct` is (max close − min close) / min close × 100
 *   over `TIGHT_CONFIG.recentWindow` (5) sessions, so a spread at or under
 *   {@link GRADE_BREAKOUT_CLOSE_SPREAD_PCT} means every close in that window,
 *   including the latest, is within 3% of the window's highest close.
 *   `tightDetail.nearHigh` (within `TIGHT_CONFIG.nearHighMaxPct` of the 52-week
 *   high) is required as well. Official tight consolidation already implies
 *   nearHigh, but a partial object must say so. A missing `tightDetail` or a
 *   non-finite close spread is not an A. The tight rule does not cap this
 *   spread; the 3% check belongs to the grade.
 *
 * A+ — an A, plus both of these. Failing either one stays A (it does not wipe the grade):
 * - `catalystStatus === 'checked'` and `hasCatalyst === true`. The news window
 *   is `CATALYST_WINDOW_HOURS` (48). Any other status (unchecked, pending,
 *   error, or missing) caps the grade at A and sets `catalystUnknown`. A
 *   checked lookup with `hasCatalyst` false stays A and `catalystUnknown` is false.
 * - `pctFrom52wHigh` is finite and >= −{@link GRADE_NEAR_ATH_PCT}. There is no
 *   all-time-high field on an idea. The "near ATH" characteristic uses this same
 *   `pctFrom52wHigh` against the high of the last `BAR_WINDOWS.high52Sessions`
 *   (252) sessions. Yahoo daily history here is about 260 sessions, so that high
 *   is the 52-week high, not a true ATH. `athSource` is `'52w'`. A missing
 *   percent blocks A+ only.
 *
 * A++ — an A+, plus `baseLengthDays` >= {@link GRADE_LONG_BASE_DAYS}. That field
 * is the trailing narrow-range streak from `BASE_LENGTH_PROXY` (cap 40). Thirty
 * sessions is longer than the 5-session tight window and the 15-session
 * `tightDays` lookback. A missing or shorter base stays A+ and is not promoted.
 * `tightDetail.days` is the configured window (always 5), not a base length.
 */
import type { MinGradeFilter, SetupGrade, SetupGradeDetail, TradingIdea } from '../types'

/** ADR extension from the 50 SMA must be strictly below this for an A. */
export const GRADE_MAX_EXTENSION_ADR50 = 5

/**
 * Active range breakout: `tightDetail.closeSpreadPct` must be at or under this.
 * The spread is the 5-session close range, so the latest close is within this
 * percent of the window's highest close.
 */
export const GRADE_BREAKOUT_CLOSE_SPREAD_PCT = 3

/**
 * A+ high band: `pctFrom52wHigh` >= −this. Same 5% band as the near-ATH
 * characteristic. The source is the 52-week high, not a true ATH.
 */
export const GRADE_NEAR_ATH_PCT = 5

/**
 * A++ base: `baseLengthDays` >= this. The proxy caps at 40, so 30 is a long
 * streak inside that window.
 */
export const GRADE_LONG_BASE_DAYS = 30

/** Grade filter choices, weakest to strongest. `any` hides nothing. */
export const MIN_GRADE_FILTERS = ['any', 'A', 'A+', 'A++'] as const

export interface SetupGradeInput {
  aboveSma50?: boolean
  aboveSma200?: boolean
  tightConsolidation?: boolean
  extensionAdr50?: number | null
  tightDetail?: {
    closeSpreadPct?: number | null
    nearHigh?: boolean
  } | null
  hasCatalyst?: boolean
  catalystStatus?: 'checked' | 'pending' | 'unchecked' | 'error' | null
  pctFrom52wHigh?: number | null
  baseLengthDays?: number | null
}

export interface SetupGradeEvaluation {
  grade: SetupGrade | null
  gradeDetail: SetupGradeDetail
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** A++ = 3, A+ = 2, A = 1. Blank is null so it sorts last. */
export function gradeRank(grade: SetupGrade | null | undefined): number | null {
  if (grade === 'A++') return 3
  if (grade === 'A+') return 2
  if (grade === 'A') return 1
  return null
}

/** Cell text. Ungraded is an em dash. An A with an unknown catalyst says so. */
export function formatSetupGrade(idea: {
  grade?: SetupGrade | null
  gradeDetail?: { catalystUnknown?: boolean } | null
}): string {
  if (idea.grade == null) return '—'
  if (idea.grade === 'A' && idea.gradeDetail?.catalystUnknown) return 'A · catalyst ?'
  return idea.grade
}

/**
 * Grade gate. `any` and a missing filter hide nothing. A null grade fails
 * every other choice.
 */
export function passesMinGrade(
  idea: { grade?: SetupGrade | null },
  minGrade: MinGradeFilter | null | undefined,
): boolean {
  if (minGrade == null || minGrade === 'any') return true
  const rank = gradeRank(idea.grade)
  const need = gradeRank(minGrade)
  if (rank == null || need == null) return false
  return rank >= need
}

export function evaluateSetupGrade(idea: SetupGradeInput): SetupGradeEvaluation {
  const aboveSma50 = idea.aboveSma50 === true
  const aboveSma200 = idea.aboveSma200 === true
  const tightConsolidation = idea.tightConsolidation === true
  const extension = idea.extensionAdr50
  const extensionOk = finite(extension) && extension < GRADE_MAX_EXTENSION_ADR50
  const detail = idea.tightDetail
  const closeSpreadPct = detail != null && finite(detail.closeSpreadPct) ? detail.closeSpreadPct : null
  const nearHigh = detail?.nearHigh === true
  const closeSpreadOk = closeSpreadPct != null && closeSpreadPct <= GRADE_BREAKOUT_CLOSE_SPREAD_PCT
  const activeBreakout = tightConsolidation && nearHigh && closeSpreadOk
  const catalystStatus = idea.catalystStatus ?? null
  const catalystUnknown = catalystStatus !== 'checked'
  const hasCatalyst = idea.hasCatalyst === true
  const pctFrom52wHigh = finite(idea.pctFrom52wHigh) ? idea.pctFrom52wHigh : null
  const nearAth = pctFrom52wHigh != null && pctFrom52wHigh >= -GRADE_NEAR_ATH_PCT
  const baseLengthDays = finite(idea.baseLengthDays) ? idea.baseLengthDays : null
  const longBase = baseLengthDays != null && baseLengthDays >= GRADE_LONG_BASE_DAYS
  const reasons: string[] = []

  if (!aboveSma50) reasons.push('sma50')
  if (!aboveSma200) reasons.push('sma200')
  if (!tightConsolidation) reasons.push('tight')
  if (!extensionOk) reasons.push(finite(extension) ? 'extension' : 'extension-missing')
  if (detail == null || closeSpreadPct == null) reasons.push('breakout-missing')
  else {
    if (!nearHigh) reasons.push('near-high')
    if (!closeSpreadOk) reasons.push('close-spread')
  }

  const qualifiesA = reasons.length === 0
  let grade: SetupGrade | null = null
  if (qualifiesA) {
    const catalystOk = !catalystUnknown && hasCatalyst
    const plus = catalystOk && nearAth
    if (plus && longBase) grade = 'A++'
    else if (plus) grade = 'A+'
    else grade = 'A'
    if (!plus) {
      if (catalystUnknown) reasons.push('catalyst-unknown')
      else if (!hasCatalyst) reasons.push('no-catalyst')
      else if (pctFrom52wHigh == null) reasons.push('ath-missing')
      else reasons.push('not-near-ath')
    } else if (!longBase) {
      reasons.push(baseLengthDays == null ? 'base-missing' : 'base-short')
    }
  }

  return {
    grade,
    gradeDetail: {
      aboveSma50,
      aboveSma200,
      tightConsolidation,
      extensionOk,
      activeBreakout,
      nearHigh,
      closeSpreadPct,
      hasCatalyst,
      catalystStatus,
      catalystUnknown,
      nearAth,
      longBase,
      baseLengthDays,
      pctFrom52wHigh,
      athSource: '52w',
      reasons,
    },
  }
}

/** Copy the idea and stamp `grade` / `gradeDetail`. Does not invent missing inputs. */
export function applySetupGrade<T extends SetupGradeInput>(
  idea: T,
): T & Pick<TradingIdea, 'grade' | 'gradeDetail'> {
  const evaluated = evaluateSetupGrade(idea)
  return { ...idea, grade: evaluated.grade, gradeDetail: evaluated.gradeDetail }
}

export function applySetupGrades<T extends SetupGradeInput>(
  ideas: readonly T[],
): Array<T & Pick<TradingIdea, 'grade' | 'gradeDetail'>> {
  return ideas.map((idea) => applySetupGrade(idea))
}
