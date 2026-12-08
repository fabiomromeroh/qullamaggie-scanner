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
 *
 *   GET  /api/breadth            latest result + job state (starts a job if nothing is cached)
 *   POST /api/breadth/recompute  force a new run
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  accumulateStock,
  BREADTH_RULES,
  breadthNeedsRefresh,
  chartQuote,
  finalizeRows,
  markPartial,
  type BreadthRow,
  type ChartQuote,
  type DayCounts,
} from '../src/lib/breadth.ts'
import { sendJson, membershipUniverse } from './pulseShared.ts'
import { fetchBreadthDailySeries, YahooStatusError } from './yahooClient.ts'
import { getBreadthSummary } from './breadthSummary.ts'
import { loadBreadthUniverse, type UniverseSource } from './breadthUniverse.ts'
import { setBreadthJobRunning } from './jobActivity.ts'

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
}

let result: BreadthResult | null = null
let job: BreadthJobState = { status: 'idle', done: 0, total: 0, failed: 0, rate: 0, http429: 0 }
let running: Promise<void> | null = null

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

/** Newest of the committed snapshot and the runtime cache. */
export function loadBestCached(): BreadthResult | null {
  const candidates = [readResult(snapshotPath()), readResult(runtimeCachePath())].filter(
    (r): r is BreadthResult => r != null,
  )
  candidates.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
  return candidates[0] ?? null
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
}

/** Run the full computation. `onProgress` is called after each ticker. Never throws per ticker. */
export async function computeBreadth(
  tickers: readonly string[],
  opts: ComputeBreadthOptions = {},
): Promise<BreadthResult> {
  const started = Date.now()
  const days = opts.days ?? BREADTH_DAYS
  const now = opts.now ?? (() => Date.now())
  const wait = opts.sleep ?? sleep
  const gate = createBreadthGate(breadthConcurrency(opts.concurrency), wait, now)
  const acc = new Map<string, DayCounts>()
  const quotes: ChartQuote[] = []
  let done = 0
  let failed = 0
  let requests = 0
  let http429 = 0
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
            accumulateStock(series.bars, days + 10, acc)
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
  // Drop partial dates (e.g. a ticker list straddling a holiday) with < 50% of the max universe.
  const maxU = Math.max(0, ...[...acc.values()].map((r) => r.universe))
  const nowMs = Date.now()
  return {
    version: 1,
    generatedAt: new Date(nowMs).toISOString(),
    runtimeMs: Date.now() - started,
    requests,
    tickers: tickers.length,
    failed,
    rules: BREADTH_RULES,
    rows: markPartial(finalizeRows(acc, days, Math.ceil(maxU * 0.5)), nowMs),
    quotes: quotes.sort((a, b) => a.ticker.localeCompare(b.ticker)),
    source: 'yahoo',
  }
}

/** True while a breadth pass holds the Yahoo chart budget. */
export function isBreadthRunning(): boolean {
  return running != null
}

export function startBreadthJob(): BreadthJobState {
  if (running) return job
  job = { status: 'running', startedAt: new Date().toISOString(), done: 0, total: 0, failed: 0, rate: 0, http429: 0 }
  setBreadthJobRunning(true)
  let universe: Awaited<ReturnType<typeof loadBreadthUniverse>> | null = null
  running = loadBreadthUniverse(() => membershipUniverse().tickers)
    .then((u) => {
      universe = u
      job = { ...job, total: u.tickers.length }
      return computeBreadth(u.tickers, {
        onProgress: (done, failed, http429) => {
          const startedMs = job.startedAt ? Date.parse(job.startedAt) : Date.now()
          const elapsed = Math.max(1, Date.now() - startedMs)
          job = { ...job, done, failed, http429, rate: tickersPerSecond(done, elapsed) }
        },
      })
    })
    .then((computed) => {
      const r: BreadthResult = {
        ...computed,
        universeSource: universe?.source,
        ...(universe?.error ? { universeError: universe.error } : {}),
      }
      result = r
      try {
        writeResultAtomic(runtimeCachePath(), r)
      } catch (err) {
        console.warn(`breadth cache write failed: ${err instanceof Error ? err.message : err}`)
      }
      const rate = tickersPerSecond(r.tickers, Math.max(1, r.runtimeMs))
      job = { status: 'idle', done: job.done, total: job.total, failed: job.failed, http429: job.http429, rate }
      console.log(
        `breadth: ${r.rows.length} rows, universe ${r.tickers} (${r.universeSource}), ${r.requests} requests, ${r.failed} failed, ${job.http429} http429, ${rate}/s, ${r.runtimeMs}ms`,
      )
    })
    .catch((err: unknown) => {
      job = { ...job, status: 'error', error: err instanceof Error ? err.message : 'breadth job failed' }
    })
    .finally(() => {
      running = null
      setBreadthJobRunning(false)
    })
  return job
}

export function getBreadth(): { result: BreadthResult | null; job: BreadthJobState } {
  if (!result) result = loadBestCached()
  if (!result && !running && process.env.BREADTH_AUTO !== '0') startBreadthJob()
  return { result, job }
}

/** Start a background refresh when the cached result is stale (see breadthNeedsRefresh). */
export function maybeRefreshBreadth(now = Date.now()): void {
  if (running || process.env.BREADTH_AUTO === '0') return
  if (!result) result = loadBestCached()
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
  if (!result) result = loadBestCached()
  return breadthQuotesFrom(result)
}

type MiniReq = { url?: string; method?: string }

export function createBreadthMiddleware() {
  return async function breadthMiddleware(req: MiniReq, res: Parameters<typeof sendJson>[0], next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname.replace(/\/+$/, '')
    if (pathname === '/api/breadth') {
      const body = getBreadth()
      maybeRefreshBreadth()
      const { quotes: _quotes, ...light } = body.result ?? {}
      sendJson(res, 200, { result: body.result ? light : null, job })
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
      if (!result) result = loadBestCached()
      const started = startBreadthJob()
      const { quotes: _q, ...light } = result ?? {}
      sendJson(res, 202, { result: result ? light : null, job: started })
      return
    }
    next()
  }
}
