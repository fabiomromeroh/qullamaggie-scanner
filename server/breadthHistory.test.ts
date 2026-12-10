import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  accumulateStock,
  BREADTH_RULES,
  emptyCounts,
  etDate,
  etTime,
  type BreadthBar,
  type BreadthRow,
  type DayCounts,
} from '../src/lib/breadth.ts'
import { isFrozenRow, mergeBreadthHistory } from '../src/lib/breadthHistory.ts'
import { breadthViewModel, type BreadthClientJob } from '../src/lib/breadthState.ts'
import {
  computeBreadth,
  createBreadthMiddleware,
  getBreadth,
  getBreadthQuotes,
  isBreadthRunning,
  resetBreadthMemory,
  setBreadthJobTestHooks,
  startBreadthJob,
  type BreadthResult,
} from './breadthJob.ts'

const DAY = 86400
const LAST = Date.UTC(2026, 9, 21, 20, 0, 0) / 1000
const SESSION = Date.parse('2026-10-21T18:00:00.000Z') // Wed 14:00 ET
const AT_CLOSE = Date.parse('2026-10-21T20:05:00.000Z') // Wed 16:05 ET
const AFTER_CLOSE = Date.parse('2026-10-21T20:10:00.000Z') // Wed 16:10 ET
const BEFORE_CLOSE = Date.parse('2026-10-21T20:04:00.000Z') // Wed 16:04 ET

function row(date: string, partial = false): BreadthRow {
  return {
    ...emptyCounts(date),
    universe: 100,
    listed: 200,
    up4: 4,
    down4: 3,
    up4Price: 10,
    down4Price: 8,
    advancing: 60,
    declining: 40,
    newHighs: 5,
    newLows: 2,
    ratio5: 1.2,
    ratio10: 1.1,
    pctAbove50: 55,
    pctAbove200: 48,
    ...(partial ? { partial: true, asOf: '2026-10-21T18:00:00.000Z' } : {}),
  }
}

function job(partial: Partial<BreadthClientJob> & Pick<BreadthClientJob, 'status'>): BreadthClientJob {
  return { done: 0, total: 0, failed: 0, ...partial }
}

test('isFrozenRow: partial is never frozen, a finished session is, weekends are ordinary dates', () => {
  const wed = SESSION
  assert.equal(isFrozenRow({ date: '2026-10-21', partial: true, asOf: '2026-10-21T18:00:00.000Z' }, wed), false)
  assert.equal(isFrozenRow({ date: '2026-10-20', partial: true, asOf: '2026-10-20T18:00:00.000Z' }, wed), false)
  // Same-day partial whose asOf is after the close is still not frozen.
  assert.equal(isFrozenRow({ date: '2026-10-21', partial: true, asOf: '2026-10-21T20:10:00.000Z' }, AFTER_CLOSE), false)
  assert.equal(isFrozenRow({ date: '2026-10-20' }, wed), true)
  assert.equal(isFrozenRow({ date: '2026-10-21' }, BEFORE_CLOSE, '2026-10-21T20:04:00.000Z'), false)
  assert.equal(isFrozenRow({ date: '2026-10-21' }, AT_CLOSE, '2026-10-21T20:05:00.000Z'), true)
  assert.equal(isFrozenRow({ date: '2026-10-21', asOf: '2026-10-21T20:10:00.000Z' }, AFTER_CLOSE), true)
  // No timestamp for today's non-partial row: do not guess, recompute it.
  assert.equal(isFrozenRow({ date: '2026-10-21' }, wed), false)
  assert.equal(isFrozenRow({ date: '2026-10-22' }, wed), false)

  const sat = Date.parse('2026-10-24T15:00:00.000Z') // Sat 11:00 ET
  assert.equal(isFrozenRow({ date: '2026-10-23' }, sat), true)
  assert.equal(isFrozenRow({ date: '2026-10-23', partial: true, asOf: '2026-10-23T18:00:00.000Z' }, sat), false)
  assert.equal(isFrozenRow({ date: '2026-10-24' }, sat, '2026-10-24T15:00:00.000Z'), false)
  assert.equal(isFrozenRow({ date: '2026-10-24' }, Date.parse('2026-10-24T20:10:00.000Z'), '2026-10-24T20:10:00.000Z'), true)

  // Thanksgiving 2026 is not consulted. The next morning a completed row is frozen; a partial one is not.
  const fridayAfter = Date.parse('2026-11-27T16:00:00.000Z')
  assert.equal(isFrozenRow({ date: '2026-11-26' }, fridayAfter), true)
  assert.equal(isFrozenRow({ date: '2026-11-26', partial: true }, fridayAfter), false)
})

test('accumulateStock skip leaves other sessions unchanged and defaults to counting every date', () => {
  const bars: BreadthBar[] = []
  const start = Date.UTC(2026, 0, 2, 21) / 1000
  for (let i = 0; i < 300; i++) {
    const c = 20 + i * 0.15
    bars.push({ t: start + i * DAY, o: c, h: c * 1.01, l: c * 0.99, c, v: 1_000_000 })
  }
  const all = new Map<string, DayCounts>()
  accumulateStock(bars, 40, all)
  const plain = new Map<string, DayCounts>()
  accumulateStock(bars, 40, plain, undefined)
  const emptySkip = new Map<string, DayCounts>()
  accumulateStock(bars, 40, emptySkip, new Set())
  assert.deepEqual([...plain], [...all])
  assert.deepEqual([...emptySkip], [...all])

  const dates = [...all.keys()].sort()
  const skipDate = dates[Math.floor(dates.length / 2)]!
  const filtered = new Map<string, DayCounts>()
  accumulateStock(bars, 40, filtered, new Set([skipDate]))
  assert.equal(filtered.has(skipDate), false)
  assert.equal(filtered.size, all.size - 1)
  for (const [date, counts] of filtered) assert.deepEqual(counts, all.get(date))

  const byPredicate = new Map<string, DayCounts>()
  accumulateStock(bars, 40, byPredicate, (date) => date === skipDate)
  assert.equal(byPredicate.has(skipDate), false)
  assert.equal(byPredicate.size, filtered.size)
})

test('fresh dates under half the max universe are dropped and frozen rows stay byte-identical', () => {
  const fresh = new Map<string, DayCounts>()
  fresh.set('2026-10-21', { ...emptyCounts('2026-10-21'), universe: 100, up4Price: 7, down4Price: 3 })
  fresh.set('2026-10-17', { ...emptyCounts('2026-10-17'), universe: 10, up4Price: 1, down4Price: 1 })
  const kept = {
    ...emptyCounts('2026-10-20'),
    universe: 80,
    up4Price: 4,
    down4Price: 2,
    ratio5: 1.5,
    ratio10: 1.25,
    pctAbove50: 51,
    pctAbove200: 42,
  }
  const rows = mergeBreadthHistory(fresh, [kept], 60, SESSION)
  assert.equal(rows.some((r) => r.date === '2026-10-17'), false)
  assert.equal(rows.find((r) => r.date === '2026-10-20'), kept)
  const today = rows.find((r) => r.date === '2026-10-21')
  assert.ok(today)
  assert.equal(today!.partial, true)
  assert.equal(today!.up4Price, 7)
  // ratio5 uses today + the frozen prior session only (the sparse date is gone).
  assert.equal(today!.ratio5, null)
})

function closes(opts: { last?: number; spikeAt?: number; spike?: number } = {}): number[] {
  const px: number[] = []
  for (let i = 0; i < 40; i++) {
    const prev = i === 0 ? 50 : px[i - 1]!
    let c = prev
    if (i !== 0 && i % 5 === 0) c = prev * 1.06
    else if (i % 5 === 2) c = prev * 0.94
    if (opts.spikeAt === i && opts.spike != null) c = prev * opts.spike
    if (i === 39 && opts.last != null) c = prev * opts.last
    px.push(c)
  }
  return px
}

function barTime(i: number, n = 40): number {
  return LAST - (n - 1 - i) * 86400
}

function chartResponse(px: readonly number[]): Response {
  const timestamp: number[] = []
  const open: number[] = []
  const high: number[] = []
  const low: number[] = []
  const close: number[] = []
  const volume: number[] = []
  for (let i = 0; i < px.length; i++) {
    const c = px[i]!
    timestamp.push(barTime(i, px.length))
    open.push(c)
    high.push(c * 1.01)
    low.push(c * 0.99)
    close.push(c)
    volume.push(1_000_000)
  }
  const body = JSON.stringify({
    chart: {
      result: [
        {
          meta: { regularMarketPrice: px[px.length - 1], previousClose: px[px.length - 2], shortName: 'Fixture' },
          timestamp,
          indicators: { quote: [{ open, high, low, close, volume }] },
        },
      ],
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
}

async function runBreadth(
  px: readonly number[],
  opts: { priorRows?: readonly BreadthRow[]; priorGeneratedAt?: string; full?: boolean; clock: () => number },
): Promise<{ result: BreadthResult; produced: string[]; logs: string[] }> {
  const logs: string[] = []
  const orig = console.log
  console.log = ((...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
  }) as typeof console.log
  const produced: string[] = []
  try {
    const result = await computeBreadth(['AAA'], {
      concurrency: 2,
      days: 30,
      fetchImpl: async () => chartResponse(px),
      clock: opts.clock,
      priorRows: opts.priorRows,
      priorGeneratedAt: opts.priorGeneratedAt,
      full: opts.full,
      onComputedDates: (dates) => {
        produced.splice(0, produced.length, ...dates)
      },
    })
    return { result, produced, logs }
  } finally {
    console.log = orig
  }
}

test('completed days are reused, today is refreshed, and a full rebuild recomputes every day', async () => {
  const today = etDate(LAST)
  const spikeAt = 31
  const spikeDate = etDate(barTime(spikeAt))
  assert.notEqual(spikeDate, today)

  const first = await runBreadth(closes({ last: 1.05 }), { clock: () => SESSION })
  assert.equal(first.result.rows[0]!.date, today)
  assert.equal(first.result.rows[0]!.partial, true)
  const frozen = first.result.rows.filter((r) => isFrozenRow(r, SESSION, first.result.generatedAt))
  assert.ok(frozen.length >= 10)
  assert.equal(frozen.some((r) => r.date === today), false)
  const spikeBefore = frozen.find((r) => r.date === spikeDate)
  assert.ok(spikeBefore)
  assert.equal(spikeBefore!.up4Price, 0)

  const second = await runBreadth(closes({ last: 0.94, spikeAt, spike: 1.12 }), {
    clock: () => SESSION,
    priorRows: first.result.rows,
    priorGeneratedAt: first.result.generatedAt,
  })
  assert.deepEqual(second.produced, [today])
  assert.ok(second.logs.some((line) => line === `breadth: reused ${frozen.length} completed days, computed 1 (${today})`))
  for (const prev of frozen) {
    const again = second.result.rows.find((r) => r.date === prev.date)
    assert.deepEqual(again, prev)
  }
  const todayAgain = second.result.rows.find((r) => r.date === today)!
  assert.equal(todayAgain.partial, true)
  assert.notEqual(todayAgain.up4Price, first.result.rows[0]!.up4Price)
  assert.equal(todayAgain.down4Price > 0, true)
  assert.equal(second.result.rows.find((r) => r.date === spikeDate)!.up4Price, 0)

  const rebuilt = await runBreadth(closes({ last: 0.94, spikeAt, spike: 1.12 }), {
    clock: () => SESSION,
    full: true,
    priorRows: first.result.rows,
    priorGeneratedAt: first.result.generatedAt,
  })
  const scratch = await runBreadth(closes({ last: 0.94, spikeAt, spike: 1.12 }), { clock: () => SESSION })
  assert.deepEqual(rebuilt.result.rows, scratch.result.rows)
  assert.equal(rebuilt.result.rows.find((r) => r.date === spikeDate)!.up4Price, 1)
  assert.ok(rebuilt.produced.includes(spikeDate))
  assert.ok(rebuilt.produced.includes(today))
  assert.ok(rebuilt.produced.length > 2)
  assert.ok(rebuilt.logs.some((line) => line.startsWith('breadth: reused 0 completed days, computed ')))

  // Computed at/after 16:05 ET, today is frozen and a later run does not touch it.
  const closed = await runBreadth(closes({ last: 1.05 }), { clock: () => AFTER_CLOSE })
  assert.equal(closed.result.rows[0]!.partial, undefined)
  assert.equal(isFrozenRow(closed.result.rows[0]!, AFTER_CLOSE, closed.result.generatedAt), true)
  const later = await runBreadth(closes({ last: 0.9, spikeAt, spike: 1.12 }), {
    clock: () => AFTER_CLOSE,
    priorRows: closed.result.rows,
    priorGeneratedAt: closed.result.generatedAt,
  })
  assert.deepEqual(later.produced, [])
  assert.deepEqual(later.result.rows, closed.result.rows)
})

test('a missing past session is computed and ratio5/ratio10 are rebuilt from the merged counts', async () => {
  const today = etDate(LAST)
  const full = await runBreadth(closes({ last: 1.05 }), { clock: () => SESSION })
  const asc = [...full.result.rows].sort((a, b) => a.date.localeCompare(b.date))
  assert.ok(asc.length >= 16, `rows ${asc.length}`)
  const missing = asc[asc.length - 12]!
  const affected = asc[asc.length - 3]!
  const early = asc[0]!
  assert.notEqual(missing.date, today)
  assert.notEqual(affected.date, today)
  const prior = full.result.rows.filter((r) => r.date !== missing.date)
  const second = await runBreadth(closes({ last: 1.05 }), {
    clock: () => SESSION,
    priorRows: prior,
    priorGeneratedAt: full.result.generatedAt,
  })
  assert.deepEqual(second.produced, [missing.date, today].sort())
  const filled = second.result.rows.find((r) => r.date === missing.date)!
  assert.equal(filled.up4Price, missing.up4Price)
  assert.equal(filled.down4Price, missing.down4Price)
  const again = second.result.rows.find((r) => r.date === affected.date)!
  assert.equal(again.up4Price, affected.up4Price)
  assert.equal(again.ratio5, affected.ratio5)
  assert.equal(again.ratio10, affected.ratio10)
  assert.ok(again.ratio10 != null && Number.isFinite(again.ratio10))
  assert.deepEqual(
    second.result.rows.find((r) => r.date === early.date),
    early,
  )
  // The gap changes ratio10 for the affected row versus the prior object, which was
  // computed with that day present — the recomputed value matches the full run.
  assert.equal(again.ratio10, full.result.rows.find((r) => r.date === affected.date)!.ratio10)
})

test('breadth view model keeps history, placeholders only a missing today, and blocks when there is nothing', () => {
  assert.equal(breadthViewModel(null).phase, 'loading')

  const running = job({
    status: 'running',
    done: 0,
    total: 100,
    calculatingToday: true,
    updating: true,
    computingDates: ['2026-10-21'],
  })
  const building = breadthViewModel({ result: null, job: running })
  assert.equal(building.phase, 'building')
  assert.equal(building.rows.length, 0)
  assert.equal(building.barRow, null)

  const empty = breadthViewModel({ result: { rows: [] }, job: job({ status: 'idle' }) })
  assert.equal(empty.phase, 'empty')
  assert.equal(empty.showBadge, false)

  const older = row('2026-10-20')
  const prior = row('2026-10-19')
  const history = breadthViewModel({
    result: { rows: [older, prior] },
    job: job({
      status: 'running',
      done: 1234,
      total: 5587,
      calculatingToday: true,
      updating: true,
      reusedDays: 40,
      computingDates: ['2026-10-21'],
    }),
  })
  assert.equal(history.phase, 'ready')
  assert.equal(history.showBadge, true)
  assert.equal(history.progressPct, 22)
  assert.equal(history.badgeText, 'Calculating today… 22% (1,234/5,587)')
  assert.equal(history.badgeTitle, '40 completed days reused')
  assert.equal(history.rows[0]!.placeholder, true)
  assert.equal(history.rows[0]!.data, null)
  assert.equal(history.rows[0]!.date, '2026-10-21')
  assert.equal(history.rows[0]!.note, 'Calculating today… 1,234/5,587')
  assert.equal(history.rows[1]!.data, older)
  assert.equal(history.rows[2]!.data, prior)
  assert.equal(history.barRow, older)

  const today = { ...row('2026-10-21', true), stale: true, up4Price: 40 }
  const stale = breadthViewModel({
    result: { rows: [today, older] },
    job: job({
      status: 'running',
      done: 100,
      total: 400,
      calculatingToday: true,
      updating: true,
      reusedDays: 12,
      computingDates: ['2026-10-21'],
    }),
  })
  assert.equal(stale.phase, 'ready')
  assert.equal(stale.rows.length, 2)
  assert.equal(stale.rows[0]!.placeholder, false)
  assert.equal(stale.rows[0]!.data, today)
  assert.equal(stale.rows[0]!.note, `intraday · as of ${etTime(today.asOf!)} · updating…`)
  assert.equal(stale.barRow, today)
  assert.equal(stale.badgeTitle, '12 completed days reused')

  const idle = breadthViewModel({
    result: { rows: [older] },
    job: job({ status: 'idle', reusedDays: 12 }),
  })
  assert.equal(idle.phase, 'ready')
  assert.equal(idle.showBadge, false)
  assert.equal(idle.rows.length, 1)
  assert.equal(idle.rows[0]!.placeholder, false)
  assert.equal(idle.rows[0]!.note, null)
})

function capture() {
  const out: { status: number; body: { result: BreadthResult | null; job: BreadthClientJob & { status: string } } | null } = {
    status: 0,
    body: null,
  }
  const res = {
    statusCode: 0,
    setHeader() {},
    end(body?: string) {
      out.status = this.statusCode
      out.body = body ? (JSON.parse(body) as typeof out.body) : null
    },
  }
  return { res, out }
}

async function waitFor(pred: () => boolean, label: string): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > 2000) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('GET /api/breadth returns history immediately while a job runs and does not start a second job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'breadth-hist-'))
  const cachePath = join(dir, 'cache.json')
  const snapshotPath = join(dir, 'missing-snapshot.json')
  const prevCache = process.env.BREADTH_CACHE_PATH
  const prevSnap = process.env.BREADTH_SNAPSHOT_PATH
  const prevAuto = process.env.BREADTH_AUTO
  process.env.BREADTH_CACHE_PATH = cachePath
  process.env.BREADTH_SNAPSHOT_PATH = snapshotPath
  process.env.BREADTH_AUTO = '0'

  let release = (): void => {}
  let unlock = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  unlock = () => release()
  let fetches = 0
  const fetchImpl: typeof fetch = async () => {
    fetches += 1
    await gate
    return chartResponse(closes({ last: 1.05 }))
  }

  const writeCache = (rows: BreadthRow[], generatedAt: string) => {
    const payload: BreadthResult = {
      version: 1,
      generatedAt,
      runtimeMs: 5,
      requests: 1,
      tickers: 2,
      failed: 0,
      rules: BREADTH_RULES,
      rows,
      source: 'yahoo',
    }
    writeFileSync(cachePath, `${JSON.stringify(payload)}\n`)
  }

  const restoreEnv = () => {
    if (prevCache == null) delete process.env.BREADTH_CACHE_PATH
    else process.env.BREADTH_CACHE_PATH = prevCache
    if (prevSnap == null) delete process.env.BREADTH_SNAPSHOT_PATH
    else process.env.BREADTH_SNAPSHOT_PATH = prevSnap
    if (prevAuto == null) delete process.env.BREADTH_AUTO
    else process.env.BREADTH_AUTO = prevAuto
  }

  try {
    resetBreadthMemory()
    setBreadthJobTestHooks(null)
    writeCache([row('2026-10-20'), row('2026-10-19')], '2026-10-20T20:10:00.000Z')
    const mw = createBreadthMiddleware()
    const started = startBreadthJob({
      tickers: ['AAA', 'BBB'],
      fetchImpl,
      clock: () => SESSION,
      days: 30,
    })
    assert.equal(started.status, 'running')
    assert.equal(started.calculatingToday, true)
    assert.equal(started.updating, true)
    assert.equal(started.reusedDays, 2)
    assert.deepEqual(started.computingDates, ['2026-10-21'])
    assert.equal(getBreadthQuotes(), null)

    const first = capture()
    const raced = await Promise.race([
      mw({ url: '/api/breadth', method: 'GET' }, first.res, () => {}).then(() => 'done' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 400)),
    ])
    assert.equal(raced, 'done')
    assert.equal(first.out.status, 200)
    const body = first.out.body!
    assert.ok(body.result)
    assert.deepEqual(
      body.result!.rows.map((r) => r.date),
      ['2026-10-20', '2026-10-19'],
    )
    assert.equal(body.result!.rows.some((r) => r.date === '2026-10-21'), false)
    assert.equal(body.job.calculatingToday, true)
    assert.equal(body.job.updating, true)
    assert.equal(body.job.reusedDays, 2)
    assert.equal(body.job.status, 'running')
    assert.equal(body.job.total, 2)
    assert.equal(typeof body.job.done, 'number')

    await waitFor(() => fetches === 2, 'first fetch wave')
    const seen = fetches
    const again = capture()
    await mw({ url: '/api/breadth', method: 'GET' }, again.res, () => {})
    const post = capture()
    await mw({ url: '/api/breadth/recompute', method: 'POST' }, post.res, () => {})
    const full = capture()
    await mw({ url: '/api/breadth/recompute?full=1', method: 'POST' }, full.res, () => {})
    assert.equal(post.out.status, 202)
    assert.equal(full.out.status, 202)
    assert.equal(again.out.body!.job.status, 'running')
    assert.equal(isBreadthRunning(), true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(fetches, seen)

    release()
    await waitFor(() => !isBreadthRunning(), 'job idle')

    // A partial today row stays in the payload with its real counts, marked stale, and the cache is not mutated.
    resetBreadthMemory()
    const today = { ...row('2026-10-21', true), up4Price: 40, down4Price: 9 }
    writeCache([today, row('2026-10-20')], '2026-10-21T18:00:00.000Z')
    let release2 = (): void => {}
    const gate2 = new Promise<void>((resolve) => {
      release2 = resolve
    })
    unlock = () => release2()
    fetches = 0
    const fetch2: typeof fetch = async () => {
      fetches += 1
      await gate2
      return chartResponse(closes({ last: 1.05 }))
    }
    const restarted = startBreadthJob({
      tickers: ['AAA'],
      fetchImpl: fetch2,
      clock: () => SESSION,
      days: 30,
    })
    assert.equal(restarted.calculatingToday, true)
    assert.equal(restarted.reusedDays, 1)
    const live = capture()
    await mw({ url: '/api/breadth', method: 'GET' }, live.res, () => {})
    const shown = live.out.body!.result!.rows[0]!
    assert.equal(shown.date, '2026-10-21')
    assert.equal(shown.stale, true)
    assert.equal(shown.partial, true)
    assert.equal(shown.up4Price, 40)
    assert.equal(shown.down4Price, 9)
    assert.equal(getBreadth().result!.rows[0]!.stale, undefined)
    assert.equal(getBreadth().result!.rows[0]!.up4Price, 40)
    await waitFor(() => fetches === 1, 'second fetch wave')
    const during = fetches
    await mw({ url: '/api/breadth/recompute', method: 'POST' }, capture().res, () => {})
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(fetches, during)
    release2()
    await waitFor(() => !isBreadthRunning(), 'second job idle')
  } finally {
    unlock()
    setBreadthJobTestHooks(null)
    for (let i = 0; i < 50 && isBreadthRunning(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    resetBreadthMemory()
    restoreEnv()
    rmSync(dir, { recursive: true, force: true })
  }
})
