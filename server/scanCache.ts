/**
 * Persistent scan-result cache for the dashboard.
 * Written by the server scan engine; read by GET /api/market/dashboard.
 *
 * Disk cache is lost on Render free restart/sleep. We also keep the last
 * successful payload in process memory so a mid-process miss still serves
 * data until the next rescan finishes. A previous process's payload can be
 * installed from the durable snapshot (see scanSnapshotStore.ts). That copy
 * keeps its original asOf and is marked restoredFromSnapshot so it is served
 * immediately and still counts as stale.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { etParts, isTradingDay } from '../src/lib/etTime.ts'
import type { ScanProgress } from '../src/lib/scanProgress.ts'
import type { ScanSource } from '../src/lib/scanSource.ts'
import type {
  DashboardData,
  GroupPeriod,
  LeadingGroupsMeta,
  LeadingThemesMeta,
  ScanFreshness,
} from '../src/types/index.ts'
import { LEADING_STAGE1_SOURCE } from './leadingGroupsUniverse.ts'
import { LEADING_THEMES_STAGE1_SOURCE } from './leadingThemesUniverse.ts'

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
 * v13: ideas stored session prints that schema 16 drops.
 * v14: time-of-day RVOL is gone (rvolTod, rvolSource, intradayRvol). rvol is the
 * last completed session versus the prior 10. Older files are discarded.
 * v15: meta.leadingThemesMeta when Stage 1 used the top 12 themes. Ideas may
 * store universeTheme / universeThemeName. Older files are discarded.
 * v16: drops pre-market gap and volume. Older files are discarded.
 * v17: tight consolidation is the 5-session box (ADR multiple, ATR ratio,
 * shrinking ranges, volume dry-up, close in the top third). tightDetail
 * carries those fields. tightDays counts a range under 0.6× the prior
 * 20-session ADR and no longer counts a close near SMA10/20. Older files
 * are discarded.
 */
export const SCAN_CACHE_SCHEMA = 17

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
  /** Present on schema 11 scans. */
  scanFreshness: ScanFreshness
  /**
   * True only for a payload installed from the durable snapshot this process.
   * The original asOf is unchanged. Fresh scans do not set this.
   */
  restoredFromSnapshot?: boolean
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
  /**
   * True only while a background precompute holds the scan lock.
   * `scanning` stays false so the UI does not show a scan banner.
   */
  backgroundScanning: boolean
  lastBackgroundError: string | null
  lastBackgroundFinishedAt: string | null
}

const DEFAULT_CACHE_PATH = resolve(process.cwd(), 'data', 'scan-cache.json')
const STALE_MS = Number(process.env.SCAN_CACHE_STALE_MS || 45 * 60 * 1000)

/** Last successful dashboard kept in-process (survives disk wipe while process lives). */
let memoryCache: ScanCachePayload | null = null

/**
 * Applied to a payload after it is read, before it is returned.
 * An overlay must not write the file and must not call loadScanCache.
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
  return readPayloadFile(cachePath())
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

type ScanPersistedHook = (source: ScanSource, payload: ScanCachePayload) => void

let onScanPersisted: ScanPersistedHook | null = null

/** Register the durable-snapshot upload. A throw must not fail the scan. */
export function setScanPersistedHook(hook: ScanPersistedHook | null): void {
  onScanPersisted = hook
}

function notifyScanPersisted(source: ScanSource | null, payload: ScanCachePayload): void {
  if (!source || !onScanPersisted) return
  if (payload.meta?.emergencyFallback || payload.meta?.restoredFromSnapshot) return
  try {
    onScanPersisted(source, payload)
  } catch {
    /* snapshot upload must not fail the scan */
  }
}

export function saveScanCache(payload: ScanCachePayload): void {
  payload.meta.schemaVersion = SCAN_CACHE_SCHEMA
  memoryCache = payload
  writePayloadFile(cachePath(), payload)
  peekMemo = null
  notifyScanPersisted(payloadScanSource(payload), payload)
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
  // Restored snapshots keep the previous session's asOf. Age alone can look
  // fresh, and that would skip the boot rescan.
  if (cache?.meta?.restoredFromSnapshot) return true
  const age = cacheAgeMs(cache)
  if (age == null) return true
  return age > STALE_MS
}

/** Same bounds as `isPrecomputeWindow` in scanPrecompute.ts (09:30–16:15 ET inclusive). */
const PRECOMPUTE_OPEN_MINUTES = 9 * 60 + 30
const PRECOMPUTE_CLOSE_MINUTES = 16 * 60 + 15
const SLOT_CLOSE_HOUR = 16
const SLOT_CLOSE_MINUTE = 5
const DEFAULT_SLOT_FRESH_MS = 20 * 60 * 1000

/**
 * NYSE session window used by the precompute scheduler.
 * Defined here so slot freshness and the scheduler share one implementation.
 * `isPrecomputeWindow` in scanPrecompute.ts is this function.
 */
export function isMarketPrecomputeWindow(epochMs: number): boolean {
  const parts = etParts(epochMs)
  if (!isTradingDay(parts.date)) return false
  return parts.minutes >= PRECOMPUTE_OPEN_MINUTES && parts.minutes <= PRECOMPUTE_CLOSE_MINUTES
}

/** `SCAN_SLOT_FRESH_MS`, default 20 minutes. Read at call time. */
export function scanSlotFreshMs(): number {
  const raw = process.env.SCAN_SLOT_FRESH_MS
  if (raw != null && raw.trim() !== '') {
    const n = Number(raw)
    if (Number.isFinite(n) && n >= 0) return n
  }
  return DEFAULT_SLOT_FRESH_MS
}

/** Groups / themes from `meta.stage1Source`. Null for Yahoo or emergency payloads. */
export function payloadScanSource(payload: ScanCachePayload | null | undefined): ScanSource | null {
  const stage = payload?.meta?.stage1Source
  if (stage === LEADING_STAGE1_SOURCE) return 'groups'
  if (stage === LEADING_THEMES_STAGE1_SOURCE) return 'themes'
  return null
}

/** Period stored on the leading-groups or leading-themes meta. Groups wins when both are set. */
export function payloadScanPeriod(payload: ScanCachePayload | null | undefined): GroupPeriod | null {
  return payload?.meta?.leadingGroupsMeta?.period ?? payload?.meta?.leadingThemesMeta?.period ?? null
}

/**
 * Sibling of `cachePath()`: `scan-cache.json` → `scan-cache.groups.json`.
 * `SCAN_CACHE_PATH` moves the main file and both slots together.
 */
export function slotCachePath(source: ScanSource): string {
  const main = cachePath()
  const base = basename(main)
  const dot = base.lastIndexOf('.')
  const file = dot > 0 ? `${base.slice(0, dot)}.${source}${base.slice(dot)}` : `${base}.${source}.json`
  return join(dirname(main), file)
}

const slotMemory = new Map<string, ScanCachePayload>()
const slotPeek = new Map<string, { mtimeMs: number; size: number; payload: ScanCachePayload | null }>()

/** Same checks as a scan-cache file: ideas array, asOf, current schema. */
export function parseScanPayload(raw: unknown): ScanCachePayload | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as ScanCachePayload
  if (!Array.isArray(data.ideas) || !data.asOf) return null
  if (data.meta?.schemaVersion !== SCAN_CACHE_SCHEMA) return null
  return data
}

function readPayloadFile(path: string): ScanCachePayload | null {
  if (!existsSync(path)) return null
  try {
    return parseScanPayload(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}

function writePayloadFile(path: string, payload: ScanCachePayload): void {
  payload.meta.schemaVersion = SCAN_CACHE_SCHEMA
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(payload))
  renameSync(tmp, path)
}

/** Last payload saved for `source`. Disk when the file is present, else process memory. */
export function loadScanSlot(source: ScanSource): ScanCachePayload | null {
  const path = slotCachePath(source)
  let mtimeMs = -1
  let size = -1
  try {
    const st = statSync(path)
    mtimeMs = st.mtimeMs
    size = st.size
  } catch {
    slotPeek.delete(path)
    const mem = slotMemory.get(path)
    if (mem && mem.meta?.schemaVersion === SCAN_CACHE_SCHEMA) return mem
    return null
  }
  const memo = slotPeek.get(path)
  if (memo && memo.mtimeMs === mtimeMs && memo.size === size) {
    if (memo.payload) return memo.payload
    const mem = slotMemory.get(path)
    return mem && mem.meta?.schemaVersion === SCAN_CACHE_SCHEMA ? mem : null
  }
  const fromDisk = readPayloadFile(path)
  slotPeek.set(path, { mtimeMs, size, payload: fromDisk })
  if (fromDisk) {
    slotMemory.set(path, fromDisk)
    return fromDisk
  }
  return null
}

/** Atomic slot write. Does not touch the active dashboard cache. */
export function saveScanSlot(source: ScanSource, payload: ScanCachePayload): void {
  payload.meta.schemaVersion = SCAN_CACHE_SCHEMA
  const path = slotCachePath(source)
  slotMemory.set(path, payload)
  writePayloadFile(path, payload)
  slotPeek.delete(path)
  notifyScanPersisted(source, payload)
}

/**
 * Put a durable snapshot into slot memory without writing disk and without
 * uploading it again. The payload's asOf is left as stored.
 */
export function installRestoredScanPayload(source: ScanSource, payload: ScanCachePayload): void {
  payload.meta.restoredFromSnapshot = true
  payload.meta.schemaVersion = SCAN_CACHE_SCHEMA
  const path = slotCachePath(source)
  slotMemory.set(path, payload)
  slotPeek.delete(path)
}

/** Serve a restored payload from the active cache without writing disk. */
export function publishRestoredMainCache(payload: ScanCachePayload): void {
  payload.meta.restoredFromSnapshot = true
  payload.meta.schemaVersion = SCAN_CACHE_SCHEMA
  memoryCache = payload
  peekMemo = null
}

/**
 * Copy the slot into the active cache (`saveScanCache`) so `/dashboard` serves it.
 * Returns null when that slot is missing.
 */
export function activateScanSlot(source: ScanSource): ScanCachePayload | null {
  const payload = loadScanSlot(source)
  if (!payload) return null
  saveScanCache(payload)
  return payload
}

export interface SlotSummary {
  asOf: string
  period: GroupPeriod | null
  ideas: number
}

export function slotSummaries(): { groups: SlotSummary | null; themes: SlotSummary | null } {
  const summarize = (source: ScanSource): SlotSummary | null => {
    const payload = loadScanSlot(source)
    if (!payload?.asOf) return null
    return {
      asOf: payload.asOf,
      period: payloadScanPeriod(payload),
      ideas: payload.ideas.length,
    }
  }
  return { groups: summarize('groups'), themes: summarize('themes') }
}

function previousIsoDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  const utc = Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000
  const dt = new Date(utc)
  const yyyy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/** Epoch of `hour:minute` America/New_York on `isoDate`. DST-safe via `etParts`. */
function epochAtEtClock(isoDate: string, hour: number, minute: number): number | null {
  const [y, m, d] = isoDate.split('-').map(Number)
  if (!y || !m || !d) return null
  // EST is UTC−5, EDT is UTC−4. Keep the guess whose ET parts land on that clock.
  for (const offsetHours of [5, 4]) {
    const guess = Date.UTC(y, m - 1, d, hour + offsetHours, minute, 0, 0)
    const parts = etParts(guess)
    if (parts.date === isoDate && parts.hour === hour && parts.minute === minute) return guess
  }
  return null
}

/**
 * 16:05 ET on the latest NYSE trading day whose close is already at or before `nowMs`.
 * A Monday pre-open check therefore uses Friday's close, not Monday's future close.
 */
function lastCompletedCloseMs(nowMs: number): number | null {
  let date = etParts(nowMs).date
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(date)) {
      const closeMs = epochAtEtClock(date, SLOT_CLOSE_HOUR, SLOT_CLOSE_MINUTE)
      if (closeMs != null && closeMs <= nowMs) return closeMs
    }
    date = previousIsoDate(date)
  }
  return null
}

/**
 * True when `payload` is the requested period and source, is not an emergency
 * fallback, and is either younger than `SCAN_SLOT_FRESH_MS` or was taken at or
 * after 16:05 ET of the last completed session while the precompute window is closed.
 */
export function isSlotFresh(
  payload: ScanCachePayload | null | undefined,
  period: string | null | undefined,
  now: number,
  source?: ScanSource | null,
): boolean {
  if (!payload?.asOf || !period) return false
  if (payload.meta?.emergencyFallback) return false
  // Previous-session snapshots are shown immediately but never reused as a fresh slot.
  if (payload.meta?.restoredFromSnapshot) return false
  const gotSource = payloadScanSource(payload)
  if (source) {
    if (gotSource !== source) return false
  } else if (gotSource == null) {
    return false
  }
  const gotPeriod = payloadScanPeriod(payload)
  if (gotPeriod !== period) return false
  const asOfMs = Date.parse(payload.asOf)
  if (!Number.isFinite(asOfMs)) return false
  if (now - asOfMs <= scanSlotFreshMs()) return true
  if (isMarketPrecomputeWindow(now)) return false
  const cutoff = lastCompletedCloseMs(now)
  if (cutoff == null) return false
  return asOfMs >= cutoff
}

type ScanLockKind = 'foreground' | 'background'

export interface ScanLockTarget {
  source: ScanSource
  period: GroupPeriod
}

let lockHeld = false
let lockKind: ScanLockKind | null = null
let lockTarget: ScanLockTarget | null = null
let startedAt: string | null = null
let finishedAt: string | null = null
let lastError: string | null = null
let progress: ScanProgress | null = null
let lastBackgroundError: string | null = null
let lastBackgroundFinishedAt: string | null = null
let lastFinishedTarget: ScanLockTarget | null = null
let lastFinishedError: string | null = null
let lastBackgroundTarget: ScanLockTarget | null = null
/** One queued dashboard/refresh run per source+period while the lock is busy. */
const pendingSlotKeys = new Set<string>()

function slotKey(source: ScanSource, period: GroupPeriod): string {
  return `${source}:${period}`
}

export function setScanLockTarget(target: ScanLockTarget | null): void {
  lockTarget = target
}

export function getScanLockTarget(): ScanLockTarget | null {
  return lockTarget
}

export function markSlotScanPending(source: ScanSource, period: GroupPeriod): void {
  pendingSlotKeys.add(slotKey(source, period))
}

export function unmarkSlotScanPending(source: ScanSource, period: GroupPeriod): void {
  pendingSlotKeys.delete(slotKey(source, period))
}

export function isSlotScanPending(source: ScanSource, period: GroupPeriod): boolean {
  return pendingSlotKeys.has(slotKey(source, period))
}

export function clearSlotScanPending(): void {
  pendingSlotKeys.clear()
}

/** True while a foreground or background scan holds the lock. Cheap: no cache read. */
export function isScanRunning(): boolean {
  return lockHeld
}

/** Which scan holds the mutex, or null when idle. */
export function getScanLockKind(): ScanLockKind | null {
  return lockKind
}

function statusFromCache(
  cache: ScanCachePayload | null,
  fields: {
    scanning: boolean
    startedAt: string | null
    finishedAt: string | null
    lastError: string | null
    progress: ScanProgress | null
    backgroundScanning: boolean
    lastBackgroundError: string | null
    lastBackgroundFinishedAt: string | null
  },
): ScanStatus {
  return {
    scanning: fields.scanning,
    startedAt: fields.startedAt,
    finishedAt: fields.finishedAt,
    lastError: fields.lastError,
    cacheAgeMs: cacheAgeMs(cache),
    cacheAsOf: cache?.asOf ?? null,
    hasCache: Boolean(cache?.ideas?.length),
    stage1Source: cache?.meta?.stage1Source ?? null,
    stage1Count: cache?.meta?.stage1Count ?? null,
    stage15Count: cache?.meta?.stage15Count ?? null,
    shortlistCount: cache?.meta?.shortlistCount ?? null,
    emergencyFallback: Boolean(cache?.meta?.emergencyFallback),
    scanFreshness: cache?.meta?.scanFreshness ?? null,
    progress: fields.progress,
    backgroundScanning: fields.backgroundScanning,
    lastBackgroundError: fields.lastBackgroundError,
    lastBackgroundFinishedAt: fields.lastBackgroundFinishedAt,
  }
}

function targetMatches(target: ScanLockTarget | null, source: ScanSource, period?: GroupPeriod): boolean {
  if (!target || target.source !== source) return false
  if (period != null && target.period !== period) return false
  return true
}

/**
 * Param-less: the active dashboard cache and the single foreground lock (legacy clients).
 * With `source` (and optional `period`): that slot's asOf and progress. A scan of the
 * other slot does not set `scanning` here, so a polling client follows only its own slot.
 * A period that does not match the slot is a cache miss (`hasCache` false) until a scan
 * for that period replaces the slot.
 */
export function getScanRuntimeStatus(query?: { source?: ScanSource; period?: GroupPeriod }): ScanStatus {
  if (!query?.source) {
    const cache = peekScanCache()
    const foreground = lockKind === 'foreground'
    return statusFromCache(cache, {
      scanning: foreground,
      startedAt,
      finishedAt,
      lastError,
      // Hide progress during a background run. Idle and foreground still report the stored value.
      progress: lockKind === 'background' ? null : progress,
      backgroundScanning: lockKind === 'background',
      lastBackgroundError,
      lastBackgroundFinishedAt,
    })
  }

  const source = query.source
  const period = query.period
  const slot = loadScanSlot(source)
  const periodOk = period == null || payloadScanPeriod(slot) === period
  const foreground = lockKind === 'foreground' && targetMatches(lockTarget, source, period)
  const background = lockKind === 'background' && targetMatches(lockTarget, source, period)
  const pending = period != null && isSlotScanPending(source, period)
  const finishedHere = targetMatches(lastFinishedTarget, source, period)
  const backgroundHere = targetMatches(lastBackgroundTarget, source, period)
  return statusFromCache(periodOk ? slot : null, {
    scanning: foreground || pending,
    startedAt: foreground ? startedAt : null,
    finishedAt: finishedHere ? finishedAt : null,
    lastError: finishedHere && !foreground && !pending ? lastFinishedError : null,
    progress: foreground ? progress : null,
    backgroundScanning: background,
    lastBackgroundError: backgroundHere ? lastBackgroundError : null,
    lastBackgroundFinishedAt: backgroundHere ? lastBackgroundFinishedAt : null,
  })
}

export function currentScanStartedAt(): string | null {
  return startedAt
}

export function setScanProgress(next: ScanProgress | null): void {
  // A background run must not overwrite the foreground progress the UI polls.
  if (lockKind === 'background') return
  progress = next
}

export function beginScanLock(): boolean {
  if (lockHeld) return false
  lockHeld = true
  lockKind = 'foreground'
  startedAt = new Date().toISOString()
  lastError = null
  progress = null
  return true
}

export function endScanLock(error: string | null = null): void {
  if (lockKind !== 'foreground') return
  if (lockTarget) {
    lastFinishedTarget = { source: lockTarget.source, period: lockTarget.period }
    lastFinishedError = error
  }
  lockHeld = false
  lockKind = null
  lockTarget = null
  finishedAt = new Date().toISOString()
  progress = null
  if (error) lastError = error
}

/** Same mutex as `beginScanLock`. Does not touch foreground status fields. */
export function beginBackgroundScanLock(): boolean {
  if (lockHeld) return false
  lockHeld = true
  lockKind = 'background'
  return true
}

/** Release a background hold. Foreground `startedAt` / `finishedAt` / `lastError` stay as they were. */
export function endBackgroundScanLock(error: string | null = null): void {
  if (lockKind !== 'background') return
  lastBackgroundTarget = lockTarget ? { source: lockTarget.source, period: lockTarget.period } : null
  lockHeld = false
  lockKind = null
  lockTarget = null
  lastBackgroundFinishedAt = new Date().toISOString()
  lastBackgroundError = error
}

/** Test seam. Clears memory, slot memos, and both locks. Does not delete disk files. */
export function __resetScanCacheForTest(): void {
  memoryCache = null
  peekMemo = null
  slotMemory.clear()
  slotPeek.clear()
  lockHeld = false
  lockKind = null
  lockTarget = null
  startedAt = null
  finishedAt = null
  lastError = null
  progress = null
  lastBackgroundError = null
  lastBackgroundFinishedAt = null
  lastFinishedTarget = null
  lastFinishedError = null
  lastBackgroundTarget = null
  pendingSlotKeys.clear()
}
