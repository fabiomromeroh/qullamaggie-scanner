/**
 * Persistent scan-result cache for the dashboard.
 * Written by the server scan engine; read by GET /api/market/dashboard.
 *
 * Disk cache is lost on Render free restart/sleep. We also keep the last
 * successful payload in process memory so a mid-process miss still serves
 * data until the next rescan finishes.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { ScanProgress } from '../src/lib/scanProgress.ts'
import type {
  DashboardData,
  LeadingGroupsMeta,
  LeadingThemesMeta,
  PremarketMeta,
  ScanFreshness,
} from '../src/types/index.ts'

/**
 * Bump when cached idea math changes so old files are not served as fresh.
 * v2: dayPct uses the prior session close. Yahoo `chartPreviousClose` on a
 * 1y chart is the close before that range, not yesterday, and poisoned v1.
 * v3: idea payload adds strict MA-surfer (surfer10/20/50 + surferDetail) and
 * tightConsolidation / tightDetail. Old caches are discarded.
 * v4: surfer detail is ADR-relative distance (no touch counts) and tight
 * consolidation requires price above the 50 and 200 SMAs. Catalyst fields
 * are not written into this file; they are merged onto the HTTP response.
 * v5: idea payload adds extensionAdr50 (ADR multiples from the 50 SMA).
 * v6: Range Breakout gates are ADR%, above the 50 SMA, priorRunPct, range/ADR,
 * and higher lows. Ideas store rangeBreakoutDetail. The previous
 * distance-from-high and relative-volume gates for that label are retired.
 * v7: Stage 1 is only the selected-period top-12 Finviz groups (default 1m).
 * v8: ideas store isA, rangeBaseScore, and rangeBaseDetail. isAPlus is the
 * stricter tier (checked catalyst, near ATH, longer base) on top of isA.
 * Catalyst fields are still merged onto the response and can flip isAPlus.
 * v9: isA also requires Range Breakout and tight consolidation. Ideas store
 * isAPlusPlus (A+ and a base of at least LONG_BASE_MIN_SESSIONS). isAPlus
 * and isAPlusPlus are recomputed when catalyst fields are merged.
 * v10: effective rvol is time-of-day when the scan computed it, else the
 * prior-10 daily ratio. Ideas store rvol20, rvolDaily10, rvolTod, rvolSource.
 * meta.intradayRvol counts that pass.
 * v11: meta.scanFreshness (asOf, barsAsOf, universeSize, scannedCount,
 * passedCount, groupsPeriod, groupsFetchedAt, membershipSnapshotDate).
 * Idea metrics are unchanged.
 * v12: no Stage 1.5 quote prefilter. Every Stage 1 name with enough bars is
 * scored. stage15Count is the count of scored names above both the 200 and
 * 50 SMAs (bar flags). Ideas no longer store grades, setup stage, setup type,
 * surfer flags, or range-base detail.
 * v13: ideas store pre-market gap and volume (pmGapPct, pmPrice, pmVolume,
 * pmSessionDate, pmAsOf, pmLive, openGapPct, openGapDate).
 * meta.premarket counts that pass. PM RVOL is not stored.
 * v14: time-of-day RVOL is gone (rvolTod, rvolSource, intradayRvol). rvol is the
 * last completed session versus the prior 10. Older files are discarded.
 * v15: meta.leadingThemesMeta when Stage 1 used the top 12 themes. Ideas may
 * store universeTheme / universeThemeName. Older files are discarded.
 */
export const SCAN_CACHE_SCHEMA = 15

export interface ScanCacheMeta {
  schemaVersion?: number
  stage1Source: string
  /** Top-12 Finviz groups. Null when Stage 1 did not use that universe. */
  leadingGroupsMeta?: LeadingGroupsMeta | null
  /** Top-12 themes. Null when Stage 1 did not use that universe. */
  leadingThemesMeta?: LeadingThemesMeta | null
  stage1Count: number
  /** Scored names above both the 200-day and 50-day SMAs (bar flags). */
  stage15Count: number
  /** Names sent through deep scoring (the Stage-1 list). */
  shortlistCount: number
  /** Ideas computeIdeaMetrics returned. */
  scoredCount?: number
  /** Same count as stage15Count. Logged for a before/after comparison. */
  aboveBothSmaCount?: number
  stage1Filters: Record<string, unknown>
  stage15Filters?: Record<string, unknown>
  stage15BelowSma200Count?: number
  stage15BelowSma50Count?: number
  stage15MissingSmaCount?: number
  stage15QuoteFailCount?: number
  scanDurationMs: number
  errors: string[]
  emergencyFallback: boolean
  /** Present on schema 13 scans. Absent when the pass did not run. */
  premarket?: PremarketMeta
  /** Present on schema 11 scans. */
  scanFreshness: ScanFreshness
}

export type ScanCachePayload = DashboardData & {
  meta: ScanCacheMeta
}

export type ScanStatus = {
  scanning: boolean
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
  cacheAgeMs: number | null
  cacheAsOf: string | null
  hasCache: boolean
  stage1Source: string | null
  stage1Count: number | null
  stage15Count: number | null
  shortlistCount: number | null
  emergencyFallback: boolean
  /** Null when the cache is empty or predates schema 11. */
  scanFreshness: ScanFreshness | null
  /** Set while a scan is in a phase that reports progress. Null when idle. */
  progress: ScanProgress | null
}

const DEFAULT_CACHE_PATH = resolve(process.cwd(), 'data', 'scan-cache.json')
const STALE_MS = Number(process.env.SCAN_CACHE_STALE_MS || 45 * 60 * 1000)

/** Last successful dashboard kept in-process (survives disk wipe while process lives). */
let memoryCache: ScanCachePayload | null = null

/**
 * Applied to a payload after it is read, before it is returned.
 * The pre-market module uses this to merge its quote cache onto ideas.
 * It must not write the file and must not call loadScanCache.
 */
let afterLoad: ((payload: ScanCachePayload) => void) | null = null

export function setScanCacheAfterLoad(hook: ((payload: ScanCachePayload) => void) | null): void {
  afterLoad = hook
}

function applyAfterLoad(payload: ScanCachePayload): ScanCachePayload {
  if (!afterLoad) return payload
  try {
    afterLoad(payload)
  } catch {
    /* overlay is best-effort and must not hide a good cache */
  }
  return payload
}

export function cachePath(): string {
  return process.env.SCAN_CACHE_PATH
    ? resolve(process.env.SCAN_CACHE_PATH)
    : DEFAULT_CACHE_PATH
}

export function getStaleMs(): number {
  return STALE_MS
}

function loadScanCacheFromDisk(): ScanCachePayload | null {
  const path = cachePath()
  if (!existsSync(path)) return null
  try {
    const raw = readFileSync(path, 'utf8')
    const data = JSON.parse(raw) as ScanCachePayload
    if (!data || !Array.isArray(data.ideas) || !data.asOf) return null
    if (data.meta?.schemaVersion !== SCAN_CACHE_SCHEMA) return null
    return data
  } catch {
    return null
  }
}

/**
 * Status-only view of the cache. Reuses the last parse while the file's mtime
 * and size are unchanged, and skips the afterLoad overlay. Callers must treat
 * the result as read-only. The full loadScanCache() parse plus overlay costs
 * hundreds of ms on a 0.1 CPU instance, and status is polled often.
 */
let peekMemo: { path: string; mtimeMs: number; size: number; payload: ScanCachePayload | null } | null = null

function peekScanCache(): ScanCachePayload | null {
  const path = cachePath()
  let mtimeMs = -1
  let size = -1
  try {
    const st = statSync(path)
    mtimeMs = st.mtimeMs
    size = st.size
  } catch {
    peekMemo = null
    if (memoryCache && memoryCache.meta?.schemaVersion === SCAN_CACHE_SCHEMA) return memoryCache
    return null
  }
  if (peekMemo && peekMemo.path === path && peekMemo.mtimeMs === mtimeMs && peekMemo.size === size) {
    return peekMemo.payload ?? (memoryCache?.meta?.schemaVersion === SCAN_CACHE_SCHEMA ? memoryCache : null)
  }
  const fromDisk = loadScanCacheFromDisk()
  peekMemo = { path, mtimeMs, size, payload: fromDisk }
  if (fromDisk) return fromDisk
  return memoryCache?.meta?.schemaVersion === SCAN_CACHE_SCHEMA ? memoryCache : null
}

export function loadScanCache(): ScanCachePayload | null {
  const fromDisk = loadScanCacheFromDisk()
  if (fromDisk) {
    memoryCache = fromDisk
    return applyAfterLoad(fromDisk)
  }
  if (memoryCache && memoryCache.meta?.schemaVersion !== SCAN_CACHE_SCHEMA) {
    memoryCache = null
  }
  return memoryCache ? applyAfterLoad(memoryCache) : null
}

export function saveScanCache(payload: ScanCachePayload): void {
  payload.meta.schemaVersion = SCAN_CACHE_SCHEMA
  memoryCache = payload
  const path = cachePath()
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(payload))
  renameSync(tmp, path)
}

export function cacheAgeMs(
  cache: ScanCachePayload | null = loadScanCache(),
): number | null {
  if (!cache?.asOf) return null
  const t = Date.parse(cache.asOf)
  if (!Number.isFinite(t)) return null
  return Date.now() - t
}

export function isCacheStale(
  cache: ScanCachePayload | null = loadScanCache(),
): boolean {
  const age = cacheAgeMs(cache)
  if (age == null) return true
  return age > STALE_MS
}

let scanning = false
let startedAt: string | null = null
let finishedAt: string | null = null
let lastError: string | null = null
let progress: ScanProgress | null = null

/** True while a scan holds the lock. Cheap: no cache read. */
export function isScanRunning(): boolean {
  return scanning
}

export function getScanRuntimeStatus(): ScanStatus {
  const cache = peekScanCache()
  return {
    scanning,
    startedAt,
    finishedAt,
    lastError,
    cacheAgeMs: cacheAgeMs(cache),
    cacheAsOf: cache?.asOf ?? null,
    hasCache: Boolean(cache?.ideas?.length),
    stage1Source: cache?.meta?.stage1Source ?? null,
    stage1Count: cache?.meta?.stage1Count ?? null,
    stage15Count: cache?.meta?.stage15Count ?? null,
    shortlistCount: cache?.meta?.shortlistCount ?? null,
    emergencyFallback: Boolean(cache?.meta?.emergencyFallback),
    scanFreshness: cache?.meta?.scanFreshness ?? null,
    progress,
  }
}

export function currentScanStartedAt(): string | null {
  return startedAt
}

export function setScanProgress(next: ScanProgress | null): void {
  progress = next
}

export function beginScanLock(): boolean {
  if (scanning) return false
  scanning = true
  startedAt = new Date().toISOString()
  lastError = null
  progress = null
  return true
}

export function endScanLock(error: string | null = null): void {
  scanning = false
  finishedAt = new Date().toISOString()
  progress = null
  if (error) lastError = error
}
