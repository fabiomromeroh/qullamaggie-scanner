/**
 * Breadth background job: Yahoo 2y daily bars for every US-listed common stock
 * (server/breadthUniverse.ts, Finviz snapshot fallback) → per-day Stockbee-style
 * counts (src/lib/breadth.ts).
 *
 * Measured 2026-12-07 on Render free (0.1 CPU), 5587 tickers, no committed
 * snapshot (the runtime cache is os.tmpdir(), so a deploy starts from zero):
 * - Overlapping the US session and the scanner: 2.25 tickers/s
 *   (runtimeMs 2,483,996, generatedAt 19:29:13Z).
 * - A later run peaked near 9/s and averaged 6.8/s
 *   (3719 → 3905 → 4081 done at 20:54:52 / 20:55:12 / 20:55:33Z).
 * That gate was BREADTH_CONCURRENCY default 3, a 50ms pause per ticker, and
 * the shared Yahoo queue of 4, so scans starved breadth. Locally, 150 tickers
 * at concurrency 3 + 50ms were 26.1/s; concurrency 8 with no pause were 58/s
 * (0 failures, 0 HTTP 429s) but still capped at 4 by that shared queue; 300
 * at a requested 12 were 40.4/s.
 * This job uses its own Yahoo path (default concurrency 8, env
 * BREADTH_CONCURRENCY still overrides, no per-ticker pause) and backs off on
 * HTTP 429 and 5xx bursts. Bars are folded into counters and discarded.
 * The per-ticker fetch stays 2y: today's counts, 252-bar highs and the 200-day
 * average still need that history. What changes is the fold. A completed
 * session is frozen (not partial, and either before today's ET date or
 * computed at/after 16:05 ET on its own date) and is not accumulated again.
 * The run counts today plus any date in the window that is missing or still
 * partial, merges those counts with the frozen rows, and recomputes
 * ratio5/ratio10. GET /api/breadth returns the cached rows immediately while
 * that job runs — it does not wait, and it does not invent today's numbers.
 * POST /api/breadth/recompute?full=1 ignores frozen rows and rebuilds every day.
 *
 *   GET  /api/breadth                    latest rows + job (history is served while a run is in progress)
 *   POST /api/breadth/recompute          refresh today and missing days; reuse frozen sessions
 *   POST /api/breadth/recompute?full=1   recompute every session
 *
 * When the watchlist Worker is configured, the runtime cache JSON is also
 * stored at /scan-snapshot?source=breadth (KV key scan-snapshot:breadth).
 * No extra environment variables. Boot restores that copy when it is newer
 * than the temp file and the committed snapshot, then the job computes only
 * today and any missing day. The restore times out after 8s and does not
 * block the process from listening. Without the Worker config, behavior is
 * unchanged.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  accumulateStock,
  BREADTH_RULES,
  breadthNeedsRefresh,
  chartQuote,
  type BreadthRow,
  type ChartQuote,
  type DayCounts,
} from '../src/lib/breadth.ts'
import { mergeBreadthHistory, planBreadthReuse } from '../src/lib/breadthHistory.ts'
import { sendJson, membershipUniverse } from './pulseShared.ts'
import { fetchBreadthDailySeries, YahooStatusError } from './yahooClient.ts'
import { getBreadthSummary } from './breadthSummary.ts'
import { loadBreadthUniverse, type UniverseSource } from './breadthUniverse.ts'
import {
  breadthKvConfigured,
  fetchStoredBreadth,
  noteBreadthPersisted,
  __resetBreadthKvStoreForTest,
} from './breadthSnapshotStore.ts'

/** Own-queue default. The shared Yahoo gate stays at YAHOO_CONCURRENCY (4). */
const BREADTH_DEFAULT_CONCURRENCY = 8
const BREADTH_MIN_CONCURRENCY = 2
const BREADTH_BACKOFF_BASE_MS = 500
const BREADTH_BACKOFF_CAP_MS = 30_000
const BREADTH_SUCCESS_RAMP = 8
const BREADTH_5XX_BURST = 3
const BREADTH_MAX_ATTEMPTS = 4

export function breadthConcurrency(override?: number): number {
  if (override != null && Number.isFinite(override) && override >= 1) return Math.floor(override)
  const raw = process.env.BREADTH_CONCURRENCY
  if (raw != null && raw !== '') {
    const env = Number(raw)
    if (Number.isFinite(env) && env >= 1) return Math.floor(env)
  }
  return BREADTH_DEFAULT_CONCURRENCY
}

function tickersPerSecond(count: number, elapsedMs: number): number {
  if (count <= 0 || elapsedMs <= 0) return 0
  return Math.round((count / (elapsedMs / 1000)) * 10) / 10
}

type SleepFn = (ms: number) => Promise<void>
type NowFn = () => number

/**
 * Concurrency gate for breadth chart fetches. HTTP 429 halves the limit (min 2)
 * and arms one shared backoff (exponential, Retry-After honored, cap 30s). A run
 * of 5xx does the same. Successes ramp the limit back toward the start value.
 * Theme member fills use their own gate from this factory so a 429 there does
 * not cut the breadth job's limit, and the other way around.
 */
export function createBreadthGate(maxConcurrency: number, sleep: SleepFn, now: NowFn) {
  let limit = maxConcurrency
  let inFlight = 0
  let backoffUntil = 0
  let penaltyStreak = 0
  let streak5xx = 0
  let streakOk = 0
  let backoffArmed = false
  const slotWaiters: Array<() => void> = []
  let backoffWaiters: Array<() => void> = []

  function pump(): void {
    if (now() < backoffUntil) return
    while (slotWaiters.length > 0 && inFlight < limit) {
      inFlight += 1
      const wake = slotWaiters.shift()
      wake?.()
    }
  }

  function armBackoff(): void {
    if (backoffArmed) return
    backoffArmed = true
    void (async () => {
      while (now() < backoffUntil) {
        const wait = backoffUntil - now()
        if (wait <= 0) break
        await sleep(wait)
      }
      backoffArmed = false
      if (now() < backoffUntil) {
        armBackoff()
        return
      }
      const queued = backoffWaiters
      backoffWaiters = []
      for (const wake of queued) wake()
      pump()
    })()
  }

  function penalize(retryAfterMs: number | null, streak: number): void {
    if (limit > BREADTH_MIN_CONCURRENCY) {
      limit = Math.max(BREADTH_MIN_CONCURRENCY, Math.floor(limit / 2))
    }
    const exp = Math.min(BREADTH_BACKOFF_CAP_MS, BREADTH_BACKOFF_BASE_MS * 2 ** Math.max(0, streak - 1))
    const honored = retryAfterMs != null && retryAfterMs > 0 ? retryAfterMs : 0
    const delay = Math.min(BREADTH_BACKOFF_CAP_MS, Math.max(exp, honored))
    backoffUntil = Math.max(backoffUntil, now() + delay)
    armBackoff()
  }

  return {
    async acquire(): Promise<void> {
      for (;;) {
        if (now() < backoffUntil) {
          armBackoff()
          await new Promise<void>((resolve) => {
            backoffWaiters.push(resolve)
          })
          continue
        }
        if (inFlight < limit) {
          inFlight += 1
          return
        }
        await new Promise<void>((resolve) => {
          slotWaiters.push(resolve)
        })
        return
      }
    },
    release(): void {
      inFlight = Math.max(0, inFlight - 1)
      pump()
    },
    note429(retryAfterMs: number | null): void {
      streak5xx = 0
      streakOk = 0
      penaltyStreak += 1
      penalize(retryAfterMs, penaltyStreak)
    },
    note5xx(): void {
      streakOk = 0
      streak5xx += 1
      if (streak5xx >= BREADTH_5XX_BURST) {
        streak5xx = 0
        penaltyStreak += 1
        penalize(null, penaltyStreak)
      }
    },
    noteSuccess(): void {
      streak5xx = 0
      penaltyStreak = 0
      streakOk += 1
      if (streakOk >= BREADTH_SUCCESS_RAMP && limit < maxConcurrency) {
        limit += 1
        streakOk = 0
        pump()
      }
    },
  }
}

export const BREADTH_DAYS = Number(process.env.BREADTH_DAYS) || 60

export interface BreadthResult {
  version: 1
  generatedAt: string
  runtimeMs: number
  requests: number
  tickers: number
  failed: number
  rules: typeof BREADTH_RULES
  rows: BreadthRow[]
  /** Last price / change / 20d $vol per ticker from the same chart data (tape movers, group members). */
  quotes?: ChartQuote[]
  source: 'yahoo'
  /** Where the ticker list came from. */
  universeSource?: UniverseSource
  universeError?: string
}

/** Where the in-memory breadth cache was loaded from. Null when nothing was cached. */
export type BreadthRestoredFrom = 'kv' | 'tmp' | 'committed' | null

export interface BreadthJobState {
  status: 'idle' | 'running' | 'error'
  startedAt?: string
  done: number
  total: number
  failed: number
  /** Tickers finished per second over the run so far. */
  rate: number
  /** HTTP 429 responses seen by this run. */
  http429: number
  error?: string
  /** This run is recomputing today's ET session (it is not a frozen row). */
  calculatingToday: boolean
  /** A run is in progress and cached history is being updated. */
  updating: boolean
  /** Frozen sessions copied forward instead of accumulated. */
  reusedDays: number
  /** Dates this run is computing (today and any missing or still-partial sessions). */
  computingDates: string[]
  /** Boot cache source. Stays set after a later run replaces the rows. */
  restoredFrom: BreadthRestoredFrom
}

function idleJob(): BreadthJobState {
  return {
    status: 'idle',
    done: 0,
    total: 0,
    failed: 0,
    rate: 0,
    http429: 0,
    calculatingToday: false,
    updating: false,
    reusedDays: 0,
    computingDates: [],
    restoredFrom: null,
  }
}

let result: BreadthResult | null = null
/**
 * Epoch of the in-memory breadth result behind getBreadthQuotes().
 * Bumps only when that result object is replaced, not when the quote map is reread.
 */
let breadthQuotesVersion = 0
let job: BreadthJobState = idleJob()
let running: Promise<void> | null = null
/** Test-only defaults (fetch, tickers, clock) merged under each startBreadthJob call. */
let testHooks: StartBreadthJobOptions | null = null
/** Source of the cache currently in memory. */
let cacheOrigin: BreadthRestoredFrom = null
/** One boot restore. Bumped by reset so a late response cannot overwrite a newer run. */
let kvGeneration = 0
let kvApplied: Promise<void> | null = null
let kvRestoreDone = false

export function snapshotPath(): string {
  return process.env.BREADTH_SNAPSHOT_PATH
    ? resolve(process.env.BREADTH_SNAPSHOT_PATH)
    : resolve(process.cwd(), 'server/data/breadth-snapshot.json')
}

function runtimeCachePath(): string {
  return process.env.BREADTH_CACHE_PATH ? resolve(process.env.BREADTH_CACHE_PATH) : join(tmpdir(), 'qm-breadth-cache.json')
}

function readResult(path: string): BreadthResult | null {
  try {
    if (!existsSync(path)) return null
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as BreadthResult
    return parsed?.version === 1 && Array.isArray(parsed.rows) ? parsed : null
  } catch {
    return null
  }
}

export function writeResultAtomic(path: string, value: BreadthResult): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(value)}\n`)
  renameSync(tmp, path)
}

function generatedAtMs(value: BreadthResult | null): number | null {
  if (!value || typeof value.generatedAt !== 'string') return null
  const ms = Date.parse(value.generatedAt)
  return Number.isFinite(ms) ? ms : null
}

/** True when `candidate` has a parseable generatedAt strictly after `baseline`. */
function newer(candidate: BreadthResult | null, baseline: BreadthResult | null): boolean {
  const next = generatedAtMs(candidate)
  if (next == null) return false
  const prev = generatedAtMs(baseline)
  if (prev == null) return true
  return next > prev
}

/** Newest of the committed snapshot and the runtime cache, and which file won. */
function loadCachedFromDisk(): { result: BreadthResult | null; from: Exclude<BreadthRestoredFrom, 'kv'> } {
  const committed = readResult(snapshotPath())
  const tmp = readResult(runtimeCachePath())
  const candidates: { result: BreadthResult; from: 'tmp' | 'committed' }[] = []
  if (committed) candidates.push({ result: committed, from: 'committed' })
  if (tmp) candidates.push({ result: tmp, from: 'tmp' })
  candidates.sort((a, b) => b.result.generatedAt.localeCompare(a.result.generatedAt))
  return candidates[0] ?? { result: null, from: null }
}

/** Newest of the committed snapshot and the runtime cache. */
export function loadBestCached(): BreadthResult | null {
  return loadCachedFromDisk().result
}

function rememberOrigin(from: BreadthRestoredFrom): void {
  cacheOrigin = from
  if (job.restoredFrom !== from) job = { ...job, restoredFrom: from }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

export interface ComputeBreadthOptions {
  concurrency?: number
  days?: number
  onProgress?: (done: number, failed: number, http429: number) => void
  /** Test seam. Production uses global fetch, outside the shared Yahoo queue. */
  fetchImpl?: typeof fetch
  /** Test seam. Production waits on the real clock. */
  sleep?: SleepFn
  /** Test seam. Production reads Date.now. The backoff gate uses this, not the chart clock. */
  now?: NowFn
  /**
   * ET clock for freeze / partial decisions. Defaults to Date.now.
   * Independent of `now`, which only drives the backoff gate.
   */
  clock?: NowFn
  /** Cached rows from the previous result. Frozen dates are not accumulated. */
  priorRows?: readonly BreadthRow[]
  /** `generatedAt` of that previous result, for rows that have no `asOf`. */
  priorGeneratedAt?: string | null
  /** Ignore frozen rows and recompute every date in the window. */
  full?: boolean
  /** Dates the accumulator actually wrote (frozen dates excluded), ascending. */
  onComputedDates?: (dates: string[]) => void
}

export interface StartBreadthJobOptions {
  /** Ignore frozen rows. Set by POST /api/breadth/recompute?full=1. */
  full?: boolean
  fetchImpl?: typeof fetch
  /** Test seam. Production loads the listed-stock universe. */
  tickers?: readonly string[]
  clock?: NowFn
  sleep?: SleepFn
  now?: NowFn
  days?: number
}

/** Run the computation. `onProgress` is called after each ticker. Never throws per ticker. */
export async function computeBreadth(
  tickers: readonly string[],
  opts: ComputeBreadthOptions = {},
): Promise<BreadthResult> {
  const started = Date.now()
  const days = opts.days ?? BREADTH_DAYS
  const now = opts.now ?? (() => Date.now())
  const clock = opts.clock ?? (() => Date.now())
  const wait = opts.sleep ?? sleep
  const gate = createBreadthGate(breadthConcurrency(opts.concurrency), wait, now)
  const plan = planBreadthReuse(opts.priorRows, clock(), opts.priorGeneratedAt, opts.full === true)
  const acc = new Map<string, DayCounts>()
  const quotes: ChartQuote[] = []
  let done = 0
  let failed = 0
  let requests = 0
  let http429 = 0
  // Frozen dates are not folded in again. The 2y fetch itself is unchanged:
  // today's bar, the 252-session high/low and the 200-day average need it.
  const skip = plan.skip.size > 0 ? plan.skip : undefined
  await Promise.all(
    tickers.map(async (t) => {
      try {
        let attempt = 0
        while (attempt < BREADTH_MAX_ATTEMPTS) {
          attempt += 1
          await gate.acquire()
          try {
            requests += 1
            const series = await fetchBreadthDailySeries(t, '2y', { fetchImpl: opts.fetchImpl })
            gate.noteSuccess()
            // Ratios need 10 extra sessions beyond the rows kept.
            accumulateStock(series.bars, days + 10, acc, skip)
            const q = chartQuote(t, series)
            if (q) quotes.push(q)
            return
          } catch (err) {
            if (err instanceof YahooStatusError && err.status === 429) {
              http429 += 1
              gate.note429(err.retryAfterMs)
              if (attempt >= BREADTH_MAX_ATTEMPTS) failed += 1
              else continue
            } else if (err instanceof YahooStatusError && err.status >= 500) {
              gate.note5xx()
              if (attempt >= BREADTH_MAX_ATTEMPTS) failed += 1
              else continue
            } else {
              failed += 1
              return
            }
          } finally {
            gate.release()
          }
        }
      } finally {
        done += 1
        opts.onProgress?.(done, failed, http429)
      }
    }),
  )
  const produced = [...acc.keys()].sort()
  opts.onComputedDates?.(produced)
  const finishedAt = clock()
  // Fresh dates under half the max fresh universe are dropped inside the merge.
  // Frozen rows are exempt so a short today cannot erase completed history.
  const rows = mergeBreadthHistory(acc, plan.frozen, days, finishedAt)
  console.log(`breadth: reused ${plan.reusedDays} completed days, computed ${produced.length} (${produced.join(', ')})`)
  return {
    version: 1,
    generatedAt: new Date(finishedAt).toISOString(),
    runtimeMs: Date.now() - started,
    requests,
    tickers: tickers.length,
    failed,
    rules: BREADTH_RULES,
    rows,
    quotes: quotes.sort((a, b) => a.ticker.localeCompare(b.ticker)),
    source: 'yahoo',
  }
}

/** True while a breadth pass holds the Yahoo chart budget. */
export function isBreadthRunning(): boolean {
  return running != null
}

function assignBreadthResult(next: BreadthResult | null): void {
  if (next === result) return
  result = next
  breadthQuotesVersion += 1
}

/** Load the on-disk result once. A repeat call does not bump the quote epoch. */
function ensureBreadthResult(): void {
  if (!result) {
    const loaded = loadCachedFromDisk()
    assignBreadthResult(loaded.result)
    rememberOrigin(loaded.from)
    return
  }
  if (job.restoredFrom !== cacheOrigin) rememberOrigin(cacheOrigin)
}

/** Monotonic version of the data returned by getBreadthQuotes(). */
export function getBreadthQuotesVersion(): number {
  ensureBreadthResult()
  return breadthQuotesVersion
}

/** Test seam. Clears the in-memory result so the next read reloads the cache. */
export function resetBreadthMemory(): void {
  assignBreadthResult(null)
  running = null
  cacheOrigin = null
  job = idleJob()
  kvGeneration += 1
  kvApplied = null
  kvRestoreDone = false
}

/** Test seam. Drops KV fetch mocks, throttle state, and the in-flight restore. */
export function __resetBreadthKvForTest(): void {
  kvGeneration += 1
  kvApplied = null
  kvRestoreDone = false
  __resetBreadthKvStoreForTest()
}

/** Test seam. Production leaves this null. Explicit startBreadthJob options win. */
export function setBreadthJobTestHooks(hooks: StartBreadthJobOptions | null): void {
  testHooks = hooks
}

async function resolveUniverse(opts: StartBreadthJobOptions): Promise<{
  tickers: string[]
  source?: UniverseSource
  error?: string
}> {
  if (opts.tickers) return { tickers: [...opts.tickers] }
  const loaded = await loadBreadthUniverse(() => membershipUniverse().tickers)
  return { tickers: loaded.tickers, source: loaded.source, ...(loaded.error ? { error: loaded.error } : {}) }
}

function breadthKvNeedsRestore(): boolean {
  return breadthKvConfigured() && !kvRestoreDone
}

function ownRunning(work: Promise<void>): void {
  const mine = work.finally(() => {
    if (running === mine) running = null
  })
  running = mine
}

function failJob(err: unknown): void {
  job = {
    ...job,
    status: 'error',
    error: err instanceof Error ? err.message : 'breadth job failed',
    calculatingToday: false,
    updating: false,
    restoredFrom: cacheOrigin,
  }
}

/**
 * Install the Worker snapshot when it is strictly newer than the on-disk
 * cache and anything already in memory. Disk wins ties. Failures leave disk
 * in place. A bumped generation drops a late response.
 */
async function applyBreadthKvRestore(gen: number): Promise<void> {
  const disk = loadCachedFromDisk()
  const kv = await fetchStoredBreadth()
  if (gen !== kvGeneration) return
  const kvWins = kv != null && newer(kv, disk.result)
  const winner = kvWins && kv ? kv : disk.result
  const from: BreadthRestoredFrom = kvWins ? 'kv' : disk.from
  if (result && !newer(winner, result)) {
    if (job.restoredFrom !== cacheOrigin) rememberOrigin(cacheOrigin)
    return
  }
  if (winner !== result) assignBreadthResult(winner)
  rememberOrigin(from)
  if (from === 'kv' && winner) {
    console.log(
      JSON.stringify({
        breadth: 'restored-kv',
        rows: winner.rows.length,
        generatedAt: winner.generatedAt,
      }),
    )
  }
}

/** Start the boot restore. Repeated calls share one in-flight attempt. Unconfigured resolves immediately. */
export function restoreBreadthFromWorker(): Promise<void> {
  if (!breadthKvConfigured()) return Promise.resolve()
  if (kvApplied) return kvApplied
  const gen = kvGeneration
  kvRestoreDone = false
  kvApplied = applyBreadthKvRestore(gen)
    .catch((err: unknown) => {
      console.error(JSON.stringify({ breadth: 'error', error: err instanceof Error ? err.message : String(err) }))
    })
    .finally(() => {
      if (gen === kvGeneration) kvRestoreDone = true
    })
  return kvApplied
}

/** Fire-and-forget boot restore. Does not block the caller. */
export function kickBreadthKvRestore(): void {
  if (!breadthKvConfigured()) return
  void restoreBreadthFromWorker()
}

/** Write the runtime cache and queue the Worker upload. Disk errors are logged; the upload still runs. */
function publishBreadthCache(value: BreadthResult): void {
  try {
    writeResultAtomic(runtimeCachePath(), value)
  } catch (err) {
    console.warn(`breadth cache write failed: ${err instanceof Error ? err.message : err}`)
  }
  noteBreadthPersisted(value)
}

function executeBreadth(opts: StartBreadthJobOptions): Promise<void> {
  ensureBreadthResult()
  const clock = opts.clock ?? (() => Date.now())
  const plannedAt = clock()
  const plan = planBreadthReuse(result?.rows, plannedAt, result?.generatedAt, opts.full === true)
  const prior = result
  job = {
    status: 'running',
    startedAt: new Date(plannedAt).toISOString(),
    done: 0,
    total: opts.tickers?.length ?? 0,
    failed: 0,
    rate: 0,
    http429: 0,
    calculatingToday: plan.calculatingToday,
    updating: true,
    reusedDays: plan.reusedDays,
    computingDates: [...plan.computingDates],
    restoredFrom: cacheOrigin,
  }
  return resolveUniverse(opts)
    .then((universe) => {
      job = { ...job, total: universe.tickers.length }
      return computeBreadth(universe.tickers, {
        days: opts.days,
        fetchImpl: opts.fetchImpl,
        sleep: opts.sleep,
        now: opts.now,
        clock,
        priorRows: prior?.rows,
        priorGeneratedAt: prior?.generatedAt,
        full: opts.full === true,
        onProgress: (done, failed, http429) => {
          const startedMs = job.startedAt ? Date.parse(job.startedAt) : Date.now()
          const elapsed = Math.max(1, Date.now() - startedMs)
          job = { ...job, done, failed, http429, rate: tickersPerSecond(done, elapsed) }
        },
      }).then((computed) => ({ computed, universe }))
    })
    .then(({ computed, universe }) => {
      const r: BreadthResult = {
        ...computed,
        ...(universe.source ? { universeSource: universe.source } : {}),
        ...(universe.error ? { universeError: universe.error } : {}),
      }
      assignBreadthResult(r)
      publishBreadthCache(r)
      const rate = tickersPerSecond(r.tickers, Math.max(1, r.runtimeMs))
      job = {
        status: 'idle',
        done: job.done,
        total: job.total,
        failed: job.failed,
        http429: job.http429,
        rate,
        calculatingToday: false,
        updating: false,
        reusedDays: plan.reusedDays,
        computingDates: [],
        restoredFrom: cacheOrigin,
      }
      console.log(
        `breadth: ${r.rows.length} rows, universe ${r.tickers} (${r.universeSource}), ${r.requests} requests, ${r.failed} failed, ${job.http429} http429, ${rate}/s, ${r.runtimeMs}ms`,
      )
    })
    .catch((err: unknown) => {
      failJob(err)
    })
}

export function startBreadthJob(explicit: StartBreadthJobOptions = {}): BreadthJobState {
  if (running) return job
  const opts: StartBreadthJobOptions = { ...(testHooks ?? {}), ...explicit }
  if (breadthKvNeedsRestore()) {
    const gen = kvGeneration
    job = {
      status: 'running',
      startedAt: new Date().toISOString(),
      done: 0,
      total: 0,
      failed: 0,
      rate: 0,
      http429: 0,
      calculatingToday: false,
      updating: true,
      reusedDays: 0,
      computingDates: [],
      restoredFrom: cacheOrigin,
    }
    ownRunning(
      restoreBreadthFromWorker()
        .then(() => {
          if (gen !== kvGeneration) return
          return executeBreadth(opts)
        })
        .catch((err: unknown) => {
          if (gen !== kvGeneration) return
          failJob(err)
        }),
    )
    return job
  }
  ownRunning(executeBreadth(opts))
  return job
}

/** In-memory job status. Does not read disk, start a run, or call upstream. */
export function breadthJobStatus(): BreadthJobState['status'] {
  return job.status
}

export function getBreadth(): { result: BreadthResult | null; job: BreadthJobState } {
  ensureBreadthResult()
  if (!result && !running && process.env.BREADTH_AUTO !== '0') {
    if (breadthKvNeedsRestore()) {
      // A stored snapshot may already cover today. Decide after the restore, not from an empty disk.
      void restoreBreadthFromWorker().then(() => {
        if (result || running || process.env.BREADTH_AUTO === '0') return
        startBreadthJob()
      })
    } else {
      startBreadthJob()
    }
  }
  return { result, job }
}

/** Start a background refresh when the cached result is stale (see breadthNeedsRefresh). */
export function maybeRefreshBreadth(now = Date.now()): void {
  if (running || process.env.BREADTH_AUTO === '0') return
  if (breadthKvNeedsRestore()) {
    void restoreBreadthFromWorker().then(() => {
      if (running || process.env.BREADTH_AUTO === '0') return
      ensureBreadthResult()
      if (breadthNeedsRefresh(result?.generatedAt, now)) startBreadthJob()
    })
    return
  }
  ensureBreadthResult()
  if (breadthNeedsRefresh(result?.generatedAt, now)) startBreadthJob()
}

const quoteIndexMemo = new WeakMap<BreadthResult, { generatedAt: string; quotes: Map<string, ChartQuote> }>()

/**
 * Quote map for one breadth result. The same result object returns the same Map,
 * so callers that poll (themes, pulse) do not rebuild ~5,600 entries every time.
 */
export function breadthQuotesFrom(
  breadth: BreadthResult | null | undefined,
): { generatedAt: string; quotes: Map<string, ChartQuote> } | null {
  if (!breadth?.quotes?.length) return null
  const cached = quoteIndexMemo.get(breadth)
  if (cached) return cached
  const value = {
    generatedAt: breadth.generatedAt,
    quotes: new Map(breadth.quotes.map((q) => [q.ticker, q])),
  }
  quoteIndexMemo.set(breadth, value)
  return value
}

/** Chart-derived quotes from the latest breadth run, or null when none exist. */
export function getBreadthQuotes(): { generatedAt: string; quotes: Map<string, ChartQuote> } | null {
  ensureBreadthResult()
  return breadthQuotesFrom(result)
}

type MiniReq = { url?: string; method?: string }

/**
 * API payload. Quotes stay off the wire. While today is being recalculated,
 * an existing today row is copied with `stale: true` — the cached row is not
 * mutated and no today row is invented when history does not have one yet.
 */
function toPublicResult(value: BreadthResult | null, state: BreadthJobState): Omit<BreadthResult, 'quotes'> | null {
  if (!value) return null
  const { quotes: _quotes, ...light } = value
  if (state.status !== 'running' || !state.calculatingToday || state.computingDates.length === 0) return light
  let today = state.computingDates[0]!
  for (const date of state.computingDates) if (date > today) today = date
  let marked = false
  const rows = light.rows.map((row) => {
    if (row.date !== today) return row
    marked = true
    return { ...row, stale: true }
  })
  return marked ? { ...light, rows } : light
}

export function createBreadthMiddleware() {
  kickBreadthKvRestore()
  return async function breadthMiddleware(req: MiniReq, res: Parameters<typeof sendJson>[0], next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname.replace(/\/+$/, '')
    if (pathname === '/api/breadth') {
      const body = getBreadth()
      maybeRefreshBreadth()
      sendJson(res, 200, { result: toPublicResult(body.result, job), job })
      return
    }
    if (pathname === '/api/breadth/summary') {
      // Same as /api/breadth: load the cache, start the job when nothing is cached, refresh when stale.
      const current = getBreadth()
      maybeRefreshBreadth()
      const ai = url.searchParams.get('ai') === '1'
      const r = current.result
      const body = await getBreadthSummary(r ? { generatedAt: r.generatedAt, rows: r.rows } : null, { ai })
      sendJson(res, 200, { ...body, job })
      return
    }
    if (pathname === '/api/breadth/recompute') {
      if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
        sendJson(res, 405, { error: 'POST required' })
        return
      }
      ensureBreadthResult()
      const full = url.searchParams.get('full') === '1'
      const started = startBreadthJob({ full })
      sendJson(res, 202, { result: toPublicResult(result, started), job: started })
      return
    }
    next()
  }
}
