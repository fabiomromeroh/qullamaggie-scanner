/**
 * Sequential background precompute of the Groups and Themes scans during the
 * NYSE cash session. One source at a time. The active dashboard file is only
 * replaced when the scan matches the source the user is looking at.
 *
 * On Render free the process sleeps after about 15 minutes without a request,
 * so these timers run only while the instance is awake. The boot warm-up
 * covers the wake.
 *
 * This loop is not the per-request dashboard path. It still runs at most one
 * pass per interval (default 15 minutes) during the session: the desired
 * source, then the other. Boot adds one onlyMissing pass. Those rates are
 * unchanged. A dashboard hit for a stale slot is capped separately at one
 * scan per slot per freshness window inside triggerSlotScan.
 */
import type { GroupPeriod } from '../src/types/index.ts'
import type { ScanSource } from '../src/lib/scanSource.ts'
import {
  isMarketPrecomputeWindow,
  isScanRunning,
  isSlotFresh,
  loadScanSlot,
  slotSummaries,
  type SlotSummary,
} from './scanCache.ts'
import { getDesiredScan, runBackgroundScan, type BackgroundScanResult } from './scanEngine.ts'

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000
const MIN_INTERVAL_MS = 60_000
const DEFAULT_PAUSE_MS = 5_000
const THEME_WARM_CAP_MS = 90_000
const BOOT_DELAY_MS = 20_000
const BOOT_WAIT_MS = 3 * 60 * 1000
const BOOT_POLL_MS = 500

export type PrecomputeTickStatus = 'skipped-closed' | 'skipped-running' | 'done' | 'partial'

export interface PrecomputeSourceResult {
  source: ScanSource
  status: 'completed' | 'skipped-running' | 'skipped-fresh' | 'error'
  error?: string
  ms?: number
}

export interface PrecomputeTickResult {
  status: PrecomputeTickStatus
  results: PrecomputeSourceResult[]
}

export interface PrecomputeDeps {
  now(): number
  isRunning(): boolean
  runScan(source: ScanSource, period: GroupPeriod, reason: string): Promise<BackgroundScanResult>
  warmThemeRanking(period: GroupPeriod): Promise<void>
  sleep(ms: number): Promise<void>
  desired(): { source: ScanSource; period: GroupPeriod }
  isFresh(source: ScanSource, period: GroupPeriod, now: number): boolean
}

export interface PrecomputeStatus {
  enabled: boolean
  intervalMs: number
  windowOpen: boolean
  lastTickAt: string | null
  lastTickStatus: string | null
  nextTickAt: string | null
  slots: { groups: SlotSummary | null; themes: SlotSummary | null }
}

/** Trading day and 09:30 <= ET clock <= 16:15. Weekends and NYSE holidays are closed. */
export function isPrecomputeWindow(epochMs: number): boolean {
  return isMarketPrecomputeWindow(epochMs)
}

function flagOff(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase()
  return value === '0' || value === 'false' || value === 'off'
}

/** Default on. `0` / `false` / `off` disables. Also off when `NODE_ENV` is `test`. */
export function isPrecomputeEnabled(): boolean {
  if (process.env.NODE_ENV === 'test') return false
  if (flagOff(process.env.SCAN_PRECOMPUTE_ENABLED)) return false
  return true
}

/** `SCAN_PRECOMPUTE_INTERVAL_MS`, default 15 minutes, minimum 60 seconds. */
export function precomputeIntervalMs(): number {
  const raw = process.env.SCAN_PRECOMPUTE_INTERVAL_MS
  if (raw != null && raw.trim() !== '') {
    const n = Number(raw)
    if (Number.isFinite(n)) return Math.max(MIN_INTERVAL_MS, Math.floor(n))
  }
  return DEFAULT_INTERVAL_MS
}

/** Pause between the two sources. `SCAN_PRECOMPUTE_PAUSE_MS`, default 5 seconds. */
export function precomputePauseMs(): number {
  const raw = process.env.SCAN_PRECOMPUTE_PAUSE_MS
  if (raw != null && raw.trim() !== '') {
    const n = Number(raw)
    if (Number.isFinite(n) && n >= 0) return Math.floor(n)
  }
  return DEFAULT_PAUSE_MS
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function logLine(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload))
}

let lastTickAt: string | null = null
let lastTickStatus: string | null = null
let nextTickAtMs: number | null = null

function noteTick(status: string): void {
  lastTickAt = new Date().toISOString()
  lastTickStatus = status
}

/**
 * One precompute pass. Never throws.
 * Outside the window, or when a scan already holds the lock, no scan starts.
 * Otherwise the active source runs first, then the other, with a pause between
 * real scans. Theme ranking is warmed immediately before the Themes scan.
 */
export async function runPrecomputeTick(
  deps: PrecomputeDeps,
  opts?: { onlyMissing?: boolean; reason?: string },
): Promise<PrecomputeTickResult> {
  const t0 = Date.now()
  try {
    let now = deps.now()
    if (!isPrecomputeWindow(now)) {
      noteTick('skipped-closed')
      logLine({ scan: 'precompute-tick', status: 'skipped-closed' })
      return { status: 'skipped-closed', results: [] }
    }
    if (deps.isRunning()) {
      noteTick('skipped-running')
      logLine({ scan: 'precompute-tick', status: 'skipped-running' })
      return { status: 'skipped-running', results: [] }
    }

    const desired = deps.desired()
    const period = desired.period
    const active: ScanSource = desired.source === 'themes' ? 'themes' : 'groups'
    const other: ScanSource = active === 'themes' ? 'groups' : 'themes'
    const order: ScanSource[] = [active, other]
    const reason = opts?.reason ?? 'precompute'
    const results: PrecomputeSourceResult[] = []
    let failed = false
    let scanned = false

    for (const source of order) {
      if (opts?.onlyMissing) {
        let fresh = false
        try {
          fresh = deps.isFresh(source, period, deps.now())
        } catch (err) {
          logLine({ scan: 'precompute-fresh-error', source, error: errorMessage(err) })
        }
        if (fresh) {
          results.push({ source, status: 'skipped-fresh' })
          continue
        }
      }

      if (scanned) {
        try {
          await deps.sleep(precomputePauseMs())
        } catch (err) {
          logLine({ scan: 'precompute-sleep-error', error: errorMessage(err) })
        }
      }

      if (source === 'themes') {
        try {
          await deps.warmThemeRanking(period)
        } catch (err) {
          console.error(JSON.stringify({ scan: 'precompute-warm-error', error: errorMessage(err) }))
        }
      }

      let scan: BackgroundScanResult
      try {
        scan = await deps.runScan(source, period, reason)
      } catch (err) {
        failed = true
        results.push({ source, status: 'error', error: errorMessage(err) })
        scanned = true
        continue
      }

      results.push({
        source,
        status: scan.status === 'completed' || scan.status === 'skipped-running' ? scan.status : 'error',
        error: scan.error,
        ms: scan.ms,
      })
      if (scan.status === 'error') failed = true
      if (scan.status === 'skipped-running') {
        const status: PrecomputeTickStatus = 'partial'
        noteTick(status)
        logLine({ scan: 'precompute-tick', status, ms: Date.now() - t0 })
        for (const row of results) logLine({ scan: 'precompute-source', ...row })
        return { status, results }
      }
      scanned = true
    }

    const status: PrecomputeTickStatus = failed ? 'partial' : 'done'
    noteTick(status)
    logLine({ scan: 'precompute-tick', status, ms: Date.now() - t0 })
    for (const row of results) logLine({ scan: 'precompute-source', ...row })
    return { status, results }
  } catch (err) {
    noteTick('partial')
    console.error(JSON.stringify({ scan: 'precompute-tick', status: 'partial', error: errorMessage(err) }))
    return { status: 'partial', results: [] }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  })
}

async function warmThemeRanking(period: GroupPeriod): Promise<void> {
  const { getThemesPerformance, flushThemeFetches } = await import('./themePerformance.ts')
  getThemesPerformance(period)
  await Promise.race([
    flushThemeFetches().catch(() => {
      /* a member fetch failure must not fail the tick */
    }),
    sleep(THEME_WARM_CAP_MS),
  ])
}

function productionDeps(): PrecomputeDeps {
  return {
    now: () => Date.now(),
    isRunning: () => isScanRunning(),
    runScan: (source, period, reason) => runBackgroundScan(source, period, reason),
    warmThemeRanking,
    sleep,
    desired: () => getDesiredScan(),
    isFresh: (source, period, now) => isSlotFresh(loadScanSlot(source), period, now, source),
  }
}

let stopped = true
let tickInFlight = false
let intervalTimer: ReturnType<typeof setTimeout> | null = null
let bootTimer: ReturnType<typeof setTimeout> | null = null
let disabledLogged = false

async function safeTick(opts?: { onlyMissing?: boolean; reason?: string }): Promise<void> {
  if (stopped || tickInFlight) return
  tickInFlight = true
  try {
    await runPrecomputeTick(productionDeps(), opts)
  } catch (err) {
    console.error(JSON.stringify({ scan: 'precompute-tick', status: 'error', error: errorMessage(err) }))
  } finally {
    tickInFlight = false
  }
}

async function bootWarmup(): Promise<void> {
  try {
    if (stopped) return
    if (!isPrecomputeWindow(Date.now())) return
    const deadline = Date.now() + BOOT_WAIT_MS
    while (!stopped && isScanRunning() && Date.now() < deadline) {
      await sleep(BOOT_POLL_MS)
    }
    if (stopped || isScanRunning()) return
    if (!isPrecomputeWindow(Date.now())) return
    await safeTick({ onlyMissing: true, reason: 'precompute-boot' })
  } catch (err) {
    console.error(JSON.stringify({ scan: 'precompute-boot-error', error: errorMessage(err) }))
  }
}

function clearTimers(): void {
  if (intervalTimer) {
    clearTimeout(intervalTimer)
    intervalTimer = null
  }
  if (bootTimer) {
    clearTimeout(bootTimer)
    bootTimer = null
  }
}

function scheduleNext(): void {
  if (stopped) return
  const delay = precomputeIntervalMs()
  nextTickAtMs = Date.now() + delay
  intervalTimer = setTimeout(() => {
    void safeTick()
      .catch(() => {
        /* safeTick already swallows; this is a second guard */
      })
      .finally(() => {
        scheduleNext()
      })
  }, delay)
  intervalTimer.unref()
}

/**
 * Start the precompute loop. No-op (one log line) when disabled.
 * Returns a stop handle. Timers are unref'd so they do not keep the process up alone.
 */
export function startScanPrecompute(): { stop: () => void } {
  if (!isPrecomputeEnabled()) {
    if (!disabledLogged) {
      disabledLogged = true
      logLine({
        scan: 'precompute-start',
        intervalMs: precomputeIntervalMs(),
        enabled: false,
        windowOpen: isPrecomputeWindow(Date.now()),
      })
    }
    return { stop() {} }
  }
  if (!stopped) {
    return { stop: stopPrecompute }
  }
  stopped = false
  logLine({
    scan: 'precompute-start',
    intervalMs: precomputeIntervalMs(),
    enabled: true,
    windowOpen: isPrecomputeWindow(Date.now()),
  })
  scheduleNext()
  bootTimer = setTimeout(() => {
    void bootWarmup().catch(() => {
      /* bootWarmup already swallows */
    })
  }, BOOT_DELAY_MS)
  bootTimer.unref()
  return { stop: stopPrecompute }
}

function stopPrecompute(): void {
  stopped = true
  nextTickAtMs = null
  clearTimers()
}

export function getPrecomputeStatus(): PrecomputeStatus {
  return {
    enabled: isPrecomputeEnabled(),
    intervalMs: precomputeIntervalMs(),
    windowOpen: isPrecomputeWindow(Date.now()),
    lastTickAt,
    lastTickStatus,
    nextTickAt: nextTickAtMs == null ? null : new Date(nextTickAtMs).toISOString(),
    slots: slotSummaries(),
  }
}
