/**
 * Last good dashboard payload, saved in this browser so a cold server can
 * still show the previous scan. The stored asOf is the scan's asOf, never
 * the time it was written. Quota failures are dropped.
 */
import type { KeyValueStore } from './persist'
import { isGroupPeriod } from './groupPeriod'
import type { ScanSource } from './scanSource'
import type { DashboardData, GroupPeriod } from '../types'

const PREFIX = 'qm.dashboard.snapshot.v1'

export interface LoadedDashboardSnapshot {
  payload: DashboardData
  /** When this browser saved the payload. Not the scan clock. */
  savedAt: string
  period: string
  matchedPeriod: boolean
}

export function dashboardSnapshotSource(payload: DashboardData | null | undefined): ScanSource | null {
  if (!payload) return null
  if (payload.leadingThemesMeta) return 'themes'
  if (payload.leadingGroupsMeta) return 'groups'
  const stage = payload.stage1Source ?? ''
  if (stage.includes('theme')) return 'themes'
  if (stage.includes('group')) return 'groups'
  return null
}

export function dashboardSnapshotPeriod(payload: DashboardData | null | undefined): GroupPeriod | null {
  const period = payload?.leadingGroupsMeta?.period ?? payload?.leadingThemesMeta?.period ?? null
  return period && isGroupPeriod(period) ? period : null
}

export function dashboardSnapshotKey(source: ScanSource, period: string): string {
  return `${PREFIX}:${source}:${period}`
}

function latestKey(source: ScanSource): string {
  return `${PREFIX}:latest:${source}`
}

function isPayload(value: unknown): value is DashboardData {
  if (!value || typeof value !== 'object') return false
  const body = value as DashboardData
  return typeof body.asOf === 'string' && body.asOf.length > 0 && Array.isArray(body.ideas) && body.ideas.length > 0
}

function readRecord(store: KeyValueStore, key: string): { payload: DashboardData; savedAt: string } | null {
  let raw: string | null
  try {
    raw = store.getItem(key)
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { savedAt?: unknown; payload?: unknown }
    if (!parsed || typeof parsed.savedAt !== 'string' || !isPayload(parsed.payload)) return null
    return { payload: parsed.payload, savedAt: parsed.savedAt }
  } catch {
    return null
  }
}

/** Persist one source's latest dashboard. Returns false when the write is skipped or throws. */
export function saveDashboardSnapshot(
  store: KeyValueStore | null,
  payload: DashboardData,
  savedAt = new Date().toISOString(),
): boolean {
  if (!store || payload.source === 'demo') return false
  const source = dashboardSnapshotSource(payload)
  const period = dashboardSnapshotPeriod(payload)
  if (!source || !period || !isPayload(payload)) return false
  try {
    store.setItem(
      dashboardSnapshotKey(source, period),
      JSON.stringify({ savedAt, payload }),
    )
    store.setItem(latestKey(source), period)
    return true
  } catch {
    return false
  }
}

/**
 * Load the saved payload for a source. Exact period wins. Otherwise the latest
 * period saved for that source. Null when nothing valid is stored.
 */
export function loadDashboardSnapshot(
  store: KeyValueStore | null,
  source: ScanSource,
  period: GroupPeriod | null,
): LoadedDashboardSnapshot | null {
  if (!store) return null
  if (period) {
    const exact = readRecord(store, dashboardSnapshotKey(source, period))
    if (exact) return { ...exact, period, matchedPeriod: true }
  }
  let latest: string | null = null
  try {
    latest = store.getItem(latestKey(source))
  } catch {
    return null
  }
  if (!latest || latest === period) return null
  const fallback = readRecord(store, dashboardSnapshotKey(source, latest))
  if (!fallback) return null
  return { ...fallback, period: latest, matchedPeriod: false }
}

export type ShownOrigin = 'server' | 'device' | null

/**
 * While the server has nothing ready: keep rows that already came from the
 * server, otherwise the copy saved on this device.
 */
export function dashboardWhileScanning(input: {
  onScreen: DashboardData | null
  onScreenOrigin: ShownOrigin
  saved: DashboardData | null
}): { data: DashboardData | null; origin: ShownOrigin } {
  if (input.onScreen && input.onScreenOrigin === 'server') {
    return { data: input.onScreen, origin: 'server' }
  }
  if (input.saved) return { data: input.saved, origin: 'device' }
  if (input.onScreen && input.onScreenOrigin === 'device') {
    return { data: input.onScreen, origin: 'device' }
  }
  return { data: null, origin: null }
}
