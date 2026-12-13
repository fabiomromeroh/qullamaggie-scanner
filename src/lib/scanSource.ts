/**
 * Which Stage-1 universe the scan uses. Persisted in this browser.
 * `groups` is the top Finviz industries. `themes` is the top theme medians.
 */
import { DEFAULT_GROUP_PERIOD, isGroupPeriod } from './groupPeriod'
import type { GroupPeriod } from '../types'
import type { KeyValueStore } from './persist'

export const SCAN_SOURCE_KEY = 'qm-scan-source-v1'

/** Same key the dashboard already uses for the groups/themes period. */
export const SCAN_PERIOD_KEY = 'qm-groups-period'

export type ScanSource = 'groups' | 'themes'

export const SCAN_SOURCES: readonly ScanSource[] = ['groups', 'themes']

/** Stored value. Anything other than `themes` is groups, including empty and junk. */
export function parseStoredScanSource(raw: string | null | undefined): ScanSource {
  return raw?.trim().toLowerCase() === 'themes' ? 'themes' : 'groups'
}

/**
 * Query param. Empty means the caller omitted it (groups).
 * Any other unknown token is invalid.
 */
export function parseScanSourceParam(raw: string | null | undefined): ScanSource | null {
  if (raw == null || !raw.trim()) return 'groups'
  const value = raw.trim().toLowerCase()
  if (value === 'groups' || value === 'themes') return value
  return null
}

export function loadScanSource(store: KeyValueStore | null): ScanSource {
  if (!store) return 'groups'
  try {
    return parseStoredScanSource(store.getItem(SCAN_SOURCE_KEY))
  } catch {
    return 'groups'
  }
}

export function saveScanSource(store: KeyValueStore | null, source: ScanSource): void {
  if (!store) return
  try {
    store.setItem(SCAN_SOURCE_KEY, source)
  } catch {
    /* quota / private mode */
  }
}

/** Stored period. Anything other than 1d, 1w, 1m, 3m, or 6m is the default. */
export function loadScanPeriod(store: KeyValueStore | null): GroupPeriod {
  if (!store) return DEFAULT_GROUP_PERIOD
  try {
    const raw = store.getItem(SCAN_PERIOD_KEY)
    if (raw && isGroupPeriod(raw)) return raw
  } catch {
    /* private mode */
  }
  return DEFAULT_GROUP_PERIOD
}

/**
 * `POST /api/market/scan/refresh` path. Includes `source` whenever the caller set one.
 * `opts.reuse` appends `reuse=fresh` so the server can activate a warm slot.
 */
export function scanRefreshPath(
  period?: string | null,
  source?: ScanSource | null,
  opts?: { reuse?: boolean },
): string {
  const params = new URLSearchParams()
  if (period) params.set('period', period)
  if (source) params.set('source', source)
  if (opts?.reuse) params.set('reuse', 'fresh')
  const query = params.toString()
  return `/api/market/scan/refresh${query ? `?${query}` : ''}`
}

function scanQuery(period?: string | null, source?: ScanSource | null): string {
  const params = new URLSearchParams()
  if (period) params.set('period', period)
  if (source) params.set('source', source)
  const query = params.toString()
  return query ? `?${query}` : ''
}

/** Dashboard cache for one source and period. Omit both only for a legacy client. */
export function dashboardPath(period?: string | null, source?: ScanSource | null): string {
  return `/api/market/dashboard${scanQuery(period, source)}`
}

/** Scan status for the same slot the dashboard is reading. */
export function scanStatusPath(period?: string | null, source?: ScanSource | null): string {
  return `/api/market/scan/status${scanQuery(period, source)}`
}
