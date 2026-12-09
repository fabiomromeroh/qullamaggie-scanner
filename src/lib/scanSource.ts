/**
 * Which Stage-1 universe the scan uses. Persisted in this browser.
 * `groups` is the top Finviz industries. `themes` is the top theme medians.
 */
import type { KeyValueStore } from './persist'

export const SCAN_SOURCE_KEY = 'qm-scan-source-v1'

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
