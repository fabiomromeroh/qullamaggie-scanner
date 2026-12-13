import type { EarningsStatus, TradingIdea } from '../types'
import { compareNullable } from './perfWindows'
import { gradeRank } from './setupGrade'
import { sortByColumn, toggleSort, type SortColumn, type SortDir, type SortKind } from './tableSort'
import { THEME_CELL_EMPTY, themeColumnText } from './themeColumn'
import type { ThemeCatalogData } from './themeFilters'

/**
 * Scan-results columns. Numeric columns start descending; text columns start ascending.
 * `pin`, `tight`, and `earn` are numeric kinds with their own value rules.
 */
export const IDEA_SORT_KEYS = [
  'pin',
  'ticker',
  'name',
  'group',
  'theme',
  'price',
  'dayPct',
  'rvol',
  'adr',
  'ext50',
  'hi52',
  'trend',
  'priorRun',
  'tight',
  'm1',
  'm3',
  'dolVol',
  'score',
  'grade',
  'earn',
  'catalyst',
] as const

export type IdeaSortKey = (typeof IDEA_SORT_KEYS)[number]

/** Mobile Sort select labels. They name the same columns as the desktop headers. */
const IDEA_SORT_LABEL: Record<IdeaSortKey, string> = {
  pin: 'Watchlist',
  ticker: 'Ticker',
  name: 'Company',
  group: 'Group',
  theme: 'Theme',
  price: 'Price',
  dayPct: 'Day%',
  rvol: 'RVOL',
  adr: 'ADR%',
  ext50: 'Ext50',
  hi52: '% 52w Hi',
  trend: 'Trend',
  priorRun: 'Prior run%',
  tight: 'Tight',
  m1: '1M',
  m3: '3M',
  dolVol: 'DolVol',
  score: 'Score',
  grade: 'Grade',
  earn: 'Earn',
  catalyst: 'Catalyst',
}

export interface IdeaSortChoice {
  /** Empty string restores the incoming order. */
  value: '' | IdeaSortKey
  label: string
}

/** Default order, then each scan-results column, for the mobile Sort select. */
export function ideaSortChoices(): IdeaSortChoice[] {
  return [
    { value: '', label: 'Default order' },
    ...IDEA_SORT_KEYS.map((key) => ({ value: key, label: IDEA_SORT_LABEL[key] })),
  ]
}

export interface IdeaColumnSort {
  key: IdeaSortKey
  dir: SortDir
}

/** `null` means the table's incoming order (score / rank from the server and filters). */
export type IdeaSortState = IdeaColumnSort | null

export const IDEA_SORT_KIND: Record<IdeaSortKey, SortKind> = {
  pin: 'number',
  ticker: 'text',
  name: 'text',
  group: 'text',
  theme: 'text',
  price: 'number',
  dayPct: 'number',
  rvol: 'number',
  adr: 'number',
  ext50: 'number',
  hi52: 'number',
  trend: 'number',
  priorRun: 'number',
  tight: 'number',
  m1: 'number',
  m3: 'number',
  dolVol: 'number',
  score: 'number',
  grade: 'number',
  earn: 'number',
  catalyst: 'text',
}

export interface IdeaSortOptions {
  /** Pinned or on the watchlist. Both count as the starred state. */
  starred?: (ticker: string) => boolean
  /**
   * Labels for the Theme column. Missing catalog sorts by slug, the same
   * fallback `themeLabel` uses, so the order still matches the cell.
   */
  themeCatalog?: ThemeCatalogData | null
}

/**
 * A new column uses the Market Pulse rule (numbers desc, text asc).
 * The next click on that column flips direction.
 * A third click clears the sort and restores the incoming order.
 */
export function toggleIdeaSort(current: IdeaSortState, key: IdeaSortKey): IdeaSortState {
  const kind = IDEA_SORT_KIND[key]
  if (current == null || current.key !== key) {
    const started = toggleSort({ key: '', dir: 'asc' }, key, kind)
    return { key, dir: started.dir }
  }
  const initial: SortDir = kind === 'number' ? 'desc' : 'asc'
  if (current.dir === initial) {
    const flipped = toggleSort(current, key, kind)
    return { key, dir: flipped.dir }
  }
  return null
}

/**
 * Apply the mobile Sort select.
 * Default or an unknown value clears the sort.
 * The same column keeps its direction.
 * A new column uses the header's first-click direction.
 */
export function selectIdeaSortColumn(current: IdeaSortState, value: string): IdeaSortState {
  if (!(IDEA_SORT_KEYS as readonly string[]).includes(value)) return null
  const key = value as IdeaSortKey
  if (current != null && current.key === key) return current
  return toggleIdeaSort(null, key)
}

/** Flip asc/desc. Default order has no direction, so this leaves it alone. */
export function toggleIdeaSortDir(current: IdeaSortState): IdeaSortState {
  if (current == null) return null
  const flipped = toggleSort(current, current.key, IDEA_SORT_KIND[current.key])
  return { key: current.key, dir: flipped.dir }
}

function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Case-insensitive text. Blank and whitespace-only values become null so they sort last. */
function foldText(value: string | null | undefined): string | null {
  if (value == null) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.toLowerCase()
}

function displayedGroup(idea: TradingIdea): string | null {
  const group = foldText(idea.groupName)
  const theme = foldText(idea.universeThemeName)
  if (group && theme) return `${group} · ${theme}`
  return group ?? theme
}

/** Matches the cell: pending and error win, otherwise the headline or category text. */
function displayedCatalyst(idea: TradingIdea): string | null {
  if (idea.catalystStatus === 'pending') return 'pending'
  if (idea.catalystStatus === 'error') return 'error'
  const headline = foldText(idea.catalystHeadline) ?? foldText(idea.catalyst)
  if (headline) return headline
  const labels = (idea.catalystCategories ?? [])
    .map((label) => foldText(label))
    .filter((label): label is string => label != null)
  if (labels.length > 0) return labels.join(', ')
  return null
}

/** Same expression the DolVol cell renders. Non-finite results sort last. */
function displayedDollarVolume(idea: TradingIdea): number | null {
  const shown = idea.dollarVolume || idea.avgDollarVol
  return finite(shown)
}

const EARN_RANK: Record<EarningsStatus, number> = {
  avoid: 3,
  alert: 2,
  clear: 1,
}

function earnRank(status: EarningsStatus | null | undefined): number | null {
  if (status === 'avoid' || status === 'alert' || status === 'clear') return EARN_RANK[status]
  return null
}

/**
 * No status, or a clear row with no date and no day count (the "—" cell).
 * Avoid / alert stay sortable even when the day count is missing.
 */
function earnUnknown(idea: TradingIdea): boolean {
  if (earnRank(idea.earningsStatus) == null) return true
  const days = finite(idea.daysToEarnings)
  const dated = typeof idea.earningsDate === 'string' && idea.earningsDate.trim() !== ''
  return idea.earningsStatus === 'clear' && days == null && !dated
}

/**
 * Urgency: avoid, then alert, then dated clear. Fewer days is more urgent.
 * Descending puts the most urgent names first. Unknown stays last either way.
 */
function compareEarn(a: TradingIdea, b: TradingIdea, dir: SortDir): number {
  const aUnknown = earnUnknown(a)
  const bUnknown = earnUnknown(b)
  if (aUnknown && bUnknown) return 0
  if (aUnknown) return 1
  if (bUnknown) return -1
  const byStatus = compareNullable(earnRank(a.earningsStatus), earnRank(b.earningsStatus), dir)
  if (byStatus !== 0) return byStatus
  // Negate days so "sooner" follows the same direction as higher urgency.
  const aDays = finite(a.daysToEarnings)
  const bDays = finite(b.daysToEarnings)
  return compareNullable(aDays == null ? null : -aDays, bDays == null ? null : -bDays, dir)
}

/** tightDays, then baseLengthDays. A missing tightDays stays last and ignores base length. */
function compareTight(a: TradingIdea, b: TradingIdea, dir: SortDir): number {
  const byDays = compareNullable(finite(a.tightDays), finite(b.tightDays), dir)
  if (byDays !== 0) return byDays
  if (finite(a.tightDays) == null || finite(b.tightDays) == null) return 0
  return compareNullable(finite(a.baseLengthDays), finite(b.baseLengthDays), dir)
}

/** Same string the Theme cell paints. The em dash and blanks sort last. */
function displayedTheme(idea: TradingIdea, catalog: ThemeCatalogData | null | undefined): string | null {
  const text = themeColumnText(idea, catalog).text
  if (text === THEME_CELL_EMPTY) return null
  return foldText(text)
}

function simpleColumn(
  key: IdeaSortKey,
  starred: (ticker: string) => boolean,
  catalog: ThemeCatalogData | null | undefined,
): SortColumn<TradingIdea> | null {
  switch (key) {
    case 'pin':
      return { value: (row) => (starred(row.ticker) ? 1 : 0) }
    case 'ticker':
      return { text: (row) => foldText(row.ticker) }
    case 'name':
      return { text: (row) => foldText(row.name) }
    case 'group':
      return { text: (row) => displayedGroup(row) }
    case 'theme':
      return { text: (row) => displayedTheme(row, catalog) }
    case 'price':
      return { value: (row) => finite(row.price) }
    case 'dayPct':
      return { value: (row) => finite(row.dayPct) }
    case 'rvol':
      return { value: (row) => finite(row.rvol) }
    case 'adr':
      return { value: (row) => finite(row.adrPct) }
    case 'ext50':
      return { value: (row) => finite(row.extensionAdr50) }
    case 'hi52':
      return { value: (row) => finite(row.pctFrom52wHigh) }
    case 'trend':
      return { value: (row) => finite(row.pctAboveSma200) }
    case 'priorRun':
      return { value: (row) => finite(row.priorRunPct) }
    case 'm1':
      return { value: (row) => finite(row.perf1M) }
    case 'm3':
      return { value: (row) => finite(row.perf3M) }
    case 'dolVol':
      return { value: (row) => displayedDollarVolume(row) }
    case 'score':
      return { value: (row) => finite(row.kyleScore) }
    case 'grade':
      return { value: (row) => gradeRank(row.grade) }
    case 'catalyst':
      return { text: (row) => displayedCatalyst(row) }
    default:
      return null
  }
}

/**
 * Sort the rows the table is about to paint.
 * Null sort returns a copy of the incoming order.
 * Equal keys keep that order (stable). Blank, null, undefined, and NaN sort last in both directions.
 */
export function sortIdeas(
  rows: readonly TradingIdea[],
  sort: IdeaSortState,
  options?: IdeaSortOptions,
): TradingIdea[] {
  if (sort == null) return [...rows]
  const starred = options?.starred ?? (() => false)
  const catalog = options?.themeCatalog ?? null
  if (sort.key === 'tight') return [...rows].sort((a, b) => compareTight(a, b, sort.dir))
  if (sort.key === 'earn') return [...rows].sort((a, b) => compareEarn(a, b, sort.dir))
  return sortByColumn(rows, simpleColumn(sort.key, starred, catalog) ?? undefined, sort.dir)
}
