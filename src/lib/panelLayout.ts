/**
 * Leading-groups panel width. The default fits every column without a
 * horizontal scrollbar. Callers persist preferences; these functions only clamp.
 */
import { readJsonFrom, type KeyValueStore } from './persist'

/** Sum of GroupStrength DEFAULT column widths (# Group Leaders 1D 1W 1M 3M 6M). */
export const GROUP_DEFAULT_COLS = {
  rank: 36,
  name: 148,
  leaders: 58,
  d1: 52,
  w1: 52,
  m1: 52,
  m3: 52,
  m6: 52,
} as const

export const GROUP_COLUMNS_SUM = Object.values(GROUP_DEFAULT_COLS).reduce((sum, n) => sum + n, 0)

/**
 * Section border plus the vertical scrollbar gutter, so the default columns
 * sit inside the panel without a sideways scrollbar.
 */
export const GROUP_PANEL_CHROME = 24

export const DEFAULT_GROUPS_WIDTH = GROUP_COLUMNS_SUM + GROUP_PANEL_CHROME

export const DEFAULT_WATCHLIST_WIDTH = 280

export const PANEL_MIN = {
  groups: 240,
  watchlist: 200,
  results: 360,
} as const

export const PANEL_MAX = {
  groups: 760,
  watchlist: 440,
} as const

/** Two panel resize handles at 6px each. */
export const PANEL_HANDLE_PX = 12

export const PANEL_WIDTHS_KEY = 'qm-panel-widths-v2'
/** Previous key. Groups width stored here is ignored. */
export const PANEL_WIDTHS_KEY_V1 = 'qm-panel-widths'

export const GROUPS_COL_WIDTHS_KEY = 'qm-groups-col-widths-v2'
/** Theme table columns. The panel width stays on the groups slot. */
export const THEMES_COL_WIDTHS_KEY = 'qm-themes-col-widths-v1'

export interface PanelWidths {
  groups: number
  watchlist: number
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(n)))
}

function isWidth(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function asPartial(value: unknown): Partial<PanelWidths> | null {
  if (value == null || typeof value !== 'object') return null
  return value as Partial<PanelWidths>
}

/** Watchlist width carried from the v1 key only when it already sits in range. */
export function validWatchlistWidth(value: unknown): number | null {
  if (!isWidth(value)) return null
  const rounded = Math.round(value)
  if (rounded < PANEL_MIN.watchlist || rounded > PANEL_MAX.watchlist) return null
  return rounded
}

export function normalizePanelWidths(raw: Partial<PanelWidths> | null): PanelWidths {
  return {
    groups: clamp(raw?.groups ?? DEFAULT_GROUPS_WIDTH, PANEL_MIN.groups, PANEL_MAX.groups),
    watchlist: clamp(
      raw?.watchlist ?? DEFAULT_WATCHLIST_WIDTH,
      PANEL_MIN.watchlist,
      PANEL_MAX.watchlist,
    ),
  }
}

/**
 * v2 wins. When v2 is missing, groups falls back to the fit-all default
 * (the old groups width is never read). A valid v1 watchlist width is kept.
 */
export function resolvePanelWidths(v2raw: unknown, v1raw: unknown): PanelWidths {
  const v2 = asPartial(v2raw)
  const v1 = asPartial(v1raw)
  if (v2) {
    return normalizePanelWidths({
      groups: isWidth(v2.groups) ? v2.groups : DEFAULT_GROUPS_WIDTH,
      watchlist: isWidth(v2.watchlist) ? v2.watchlist : DEFAULT_WATCHLIST_WIDTH,
    })
  }
  return normalizePanelWidths({
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: validWatchlistWidth(v1?.watchlist) ?? DEFAULT_WATCHLIST_WIDTH,
  })
}

export function loadPanelWidths(store: KeyValueStore | null): PanelWidths {
  if (!store) return normalizePanelWidths(null)
  return resolvePanelWidths(
    readJsonFrom(store, PANEL_WIDTHS_KEY),
    readJsonFrom(store, PANEL_WIDTHS_KEY_V1),
  )
}

/** Largest groups width that still leaves the results minimum and the watchlist. */
export function maxGroupsWidth(viewportWidth: number, watchlistWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return PANEL_MAX.groups
  const watchlist = clamp(
    watchlistWidth,
    PANEL_MIN.watchlist,
    PANEL_MAX.watchlist,
  )
  const room = Math.floor(viewportWidth) - watchlist - PANEL_MIN.results - PANEL_HANDLE_PX
  return Math.min(PANEL_MAX.groups, Math.max(PANEL_MIN.groups, room))
}

/** Display width: the saved preference, capped so the results column keeps its minimum. */
export function clampGroupsWidth(
  groupsWidth: number,
  viewportWidth: number,
  watchlistWidth: number,
): number {
  const max = maxGroupsWidth(viewportWidth, watchlistWidth)
  return clamp(groupsWidth, PANEL_MIN.groups, max)
}
