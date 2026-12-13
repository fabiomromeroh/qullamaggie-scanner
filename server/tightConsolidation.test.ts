import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  TIGHT_DAYS_PROXY,
  computeIdeaMetrics,
  tightDaysProxy,
  type DailyBar,
} from '../src/lib/metrics.ts'
import {
  TIGHT_CONFIG,
  compactTightDetail,
  evaluateTightConsolidation,
  tightBadgeTitle,
  type TightConfig,
  type TightResult,
} from '../src/lib/tightConsolidation.ts'

const T0 = 1_700_000_000

interface BarIn {
  c: number
  h: number
  l: number
  v: number
}

/**
 * 260 sessions. History sits well under a flat base so price is above the
 * 50- and 200-day averages and the 52-week high is made by the window.
 * `pre` replaces the session immediately before the window (inside ADR and volume).
 */
function build(opts: {
  n?: number
  historyClose?: number
  baseClose?: number
  baseHalf?: number
  baseVolume?: number
  pre?: BarIn | null
  window: BarIn[]
}): DailyBar[] {
  const n = opts.n ?? 260
  const w = opts.window.length
  const historyClose = opts.historyClose ?? 60
  const baseClose = opts.baseClose ?? 100
  const baseHalf = opts.baseHalf ?? 2
  const baseVolume = opts.baseVolume ?? 1_000_000
  const bars: DailyBar[] = []
  for (let i = 0; i < n - w; i++) {
    const fromEnd = n - w - i
    if (opts.pre && fromEnd === 1) {
      bars.push({
        t: T0 + i * 86_400,
        o: opts.pre.c,
        h: opts.pre.h,
        l: opts.pre.l,
        c: opts.pre.c,
        v: opts.pre.v,
      })
      continue
    }
    const inBase = fromEnd <= 50
    const c = inBase ? baseClose : historyClose
    const half = inBase ? baseHalf : historyClose * 0.01
    bars.push({
      t: T0 + i * 86_400,
      o: c,
      h: c + half,
      l: c - half,
      c,
      v: baseVolume,
    })
  }
  for (let k = 0; k < w; k++) {
    const bar = opts.window[k]!
    const i = n - w + k
    bars.push({ t: T0 + i * 86_400, o: bar.c, h: bar.h, l: bar.l, c: bar.c, v: bar.v })
  }
  return bars
}

/** Comfortable pass: box well under 1.5× ADR, no NR7, no inside day. */
const PASS_PRE: BarIn = { c: 100, h: 100.1, l: 99.9, v: 1_000_000 }
const PASS_WINDOW: BarIn[] = [
  { l: 100, h: 102.2, c: 101.6, v: 600_000 },
  { l: 100.4, h: 102.6, c: 102, v: 600_000 },
  { l: 100.8, h: 102.8, c: 102.3, v: 600_000 },
  { l: 101.4, h: 102.9, c: 102.6, v: 500_000 },
  { l: 102, h: 103, c: 102.85, v: 150_000 },
]

/** Box exactly 6 points on a $100 low against a 4-point ADR (1.5×). */
const BOUNDARY_WINDOW: BarIn[] = [
  { l: 100, h: 102.6, c: 102.2, v: 500_000 },
  { l: 101, h: 104, c: 103.4, v: 500_000 },
  { l: 102.4, h: 105.2, c: 104.6, v: 500_000 },
  { l: 103.8, h: 105.6, c: 105.2, v: 400_000 },
  { l: 104.6, h: 106, c: 105.8, v: 100_000 },
]

function passingBars(): DailyBar[] {
  return build({ pre: PASS_PRE, window: PASS_WINDOW })
}

function boundaryBars(): DailyBar[] {
  return build({ pre: null, window: BOUNDARY_WINDOW })
}

function withCfg(patch: Partial<TightConfig>): TightConfig {
  return { ...TIGHT_CONFIG, ...patch }
}

function has(result: TightResult, needle: string): boolean {
  return result.failedReasons.some((reason) => reason.includes(needle))
}

function assertFiniteResult(result: TightResult) {
  const numbers = [
    result.boxPct,
    result.boxAdrMultiple,
    result.atrRatio,
    result.volumeRatio,
    result.closePosInBox,
    result.closeSpreadPct,
    result.days,
  ]
  for (const value of numbers) assert.equal(Number.isFinite(value), true)
  const text = JSON.stringify(result)
  assert.equal(text.includes('NaN'), false)
  assert.equal(text.includes('Infinity'), false)
  assert.equal(text.includes('null'), false)
}

function meanTrueRange(bars: DailyBar[], start: number, end: number): number {
  let sum = 0
  for (let i = start; i < end; i++) {
    const bar = bars[i]!
    const prev = bars[i - 1]!.c
    sum += Math.max(bar.h - bar.l, Math.abs(bar.h - prev), Math.abs(bar.l - prev))
  }
  return sum / (end - start)
}

test('TIGHT_CONFIG documents the 5-session box', () => {
  assert.equal(TIGHT_CONFIG.recentWindow, 5)
  assert.equal(TIGHT_CONFIG.adrSessions, 20)
  assert.equal(TIGHT_CONFIG.boxAdrMultipleMax, 1.5)
  assert.equal(TIGHT_CONFIG.atrSessions, 20)
  assert.equal(TIGHT_CONFIG.atrRatioMax, 0.7)
  assert.equal(TIGHT_CONFIG.shrinkRecent, 2)
  assert.equal(TIGHT_CONFIG.shrinkFirst, 3)
  assert.equal(TIGHT_CONFIG.volumeBaselineSessions, 50)
  assert.equal(TIGHT_CONFIG.volumeRatioMax, 0.8)
  assert.equal(TIGHT_CONFIG.volumeLowLookback, 10)
  assert.equal(TIGHT_CONFIG.closePosMin, 0.667)
  assert.equal(TIGHT_CONFIG.nearHighMaxPct, 10)
  assert.equal(TIGHT_CONFIG.highLookback, 252)
  assert.equal(TIGHT_CONFIG.sma50Period, 50)
  assert.equal(TIGHT_CONFIG.sma200Period, 200)
  assert.equal(TIGHT_CONFIG.nr7Sessions, 7)
  assert.equal('baselineSessions' in TIGHT_CONFIG, false)
  assert.equal('rangeRatioMax' in TIGHT_CONFIG, false)
  assert.equal('closeSpreadAbsMaxPct' in TIGHT_CONFIG, false)
  assert.equal('smaFast' in TIGHT_CONFIG, false)
})

test('a fully passing series is ok and close spread is not a pass rule', () => {
  const bars = passingBars()
  const result = evaluateTightConsolidation(bars)
  assert.equal(result.ok, true, result.failedReasons.join('; '))
  assert.equal(result.days, 5)
  assert.equal(result.shrinking, true)
  assert.equal(result.volDryUpLowInWindow, true)
  assert.equal(result.nearHigh, true)
  assert.equal(result.aboveSma50, true)
  assert.equal(result.aboveSma200, true)
  assert.ok(result.boxAdrMultiple <= TIGHT_CONFIG.boxAdrMultipleMax)
  assert.ok(result.atrRatio <= TIGHT_CONFIG.atrRatioMax)
  assert.ok(result.volumeRatio <= TIGHT_CONFIG.volumeRatioMax)
  assert.ok(result.closePosInBox >= TIGHT_CONFIG.closePosMin)
  assert.equal(result.nr7OrInside, false)
  assert.equal(result.nr7OrInsideKind, undefined)
  assertFiniteResult(result)
  const detail = compactTightDetail(result)
  assert.equal(detail.boxPct, result.boxPct)
  assert.equal(detail.atrRatio, result.atrRatio)
  assert.equal(detail.days, 5)
  assert.equal('rangeRatio' in detail, false)
  assert.equal('nr7OrInsideKind' in detail, false)

  const closes = bars.slice(-5).map((bar) => bar.c)
  const minClose = Math.min(...closes)
  const maxClose = Math.max(...closes)
  const spread = Math.round((((maxClose - minClose) / minClose) * 100) * 100) / 100
  assert.equal(result.closeSpreadPct, spread)
  assert.equal(has(result, 'close'), false)
})

test('box passes at 1.5× ADR and fails just above it', () => {
  const at = evaluateTightConsolidation(boundaryBars())
  assert.equal(at.ok, true, at.failedReasons.join('; '))
  assert.equal(at.boxAdrMultiple, 1.5)
  assert.ok(at.closeSpreadPct > 3, 'spread is recorded and is not a tight gate')

  const over = boundaryBars()
  const last = over[over.length - 1]!
  over[over.length - 1] = { ...last, h: 107 }
  const fail = evaluateTightConsolidation(over)
  assert.equal(fail.ok, false)
  assert.ok(fail.boxAdrMultiple > TIGHT_CONFIG.boxAdrMultipleMax)
  assert.equal(has(fail, 'box'), true)
  assert.equal(has(fail, 'atr-ratio'), false)
  assert.equal(has(fail, 'shrinking'), false)
  assert.equal(has(fail, 'volume-ratio'), false)
  assert.equal(has(fail, 'close-pos'), false)
})

test('ATR ratio passes at 0.70 and fails above it', () => {
  const window: BarIn[] = [
    { l: 96, h: 105, c: 102, v: 400_000 },
    { l: 97, h: 106, c: 103, v: 400_000 },
    { l: 98, h: 107, c: 104, v: 400_000 },
    { l: 100, h: 104, c: 103, v: 400_000 },
    { l: 101, h: 105, c: 104, v: 100_000 },
  ]
  const at = evaluateTightConsolidation(build({ baseHalf: 5, pre: null, window }))
  assert.equal(at.atrRatio, 0.7)
  assert.equal(at.ok, true, at.failedReasons.join('; '))

  const wider = window.map((bar, index) => (index === 4 ? { ...bar, h: 106, c: 105 } : bar))
  const fail = evaluateTightConsolidation(build({ baseHalf: 5, pre: null, window: wider }))
  assert.ok(fail.atrRatio > TIGHT_CONFIG.atrRatioMax)
  assert.equal(fail.ok, false)
  assert.equal(has(fail, 'atr-ratio'), true)
  assert.equal(has(fail, 'box'), false)
  assert.equal(has(fail, 'shrinking'), false)
})

test('a gap day makes true range larger than high-low', () => {
  const bars = passingBars()
  const n = bars.length
  const prev = bars[n - 2]!
  bars[n - 2] = { ...prev, c: 80 }
  const last = bars[n - 1]!
  const highLow = last.h - last.l
  const tr = Math.max(highLow, Math.abs(last.h - 80), Math.abs(last.l - 80))
  assert.ok(tr > highLow)
  const result = evaluateTightConsolidation(bars)
  const atr5 = meanTrueRange(bars, n - 5, n)
  const atr20 = meanTrueRange(bars, n - 25, n - 5)
  assert.ok(Math.abs(result.atrRatio - Math.round((atr5 / atr20) * 10000) / 10000) < 1e-9)
  let hl5 = 0
  let hl20 = 0
  for (let i = n - 5; i < n; i++) hl5 += bars[i]!.h - bars[i]!.l
  for (let i = n - 25; i < n - 5; i++) hl20 += bars[i]!.h - bars[i]!.l
  assert.ok(result.atrRatio > hl5 / 5 / (hl20 / 20))
  assertFiniteResult(result)
})

test('shrinking ranges pass, fail when the last two are wider, and fail when equal', () => {
  const pass = evaluateTightConsolidation(passingBars())
  assert.equal(pass.shrinking, true)
  assert.equal(pass.ok, true, pass.failedReasons.join('; '))

  const wider = passingBars()
  const n = wider.length
  wider[n - 2] = { ...wider[n - 2]!, l: 101, h: 104, c: 103 }
  wider[n - 1] = { ...wider[n - 1]!, l: 101.5, h: 104.5, c: 104 }
  const fail = evaluateTightConsolidation(wider)
  assert.equal(fail.shrinking, false)
  assert.equal(fail.ok, false)
  assert.equal(has(fail, 'shrinking'), true)

  const equalWindow: BarIn[] = [
    { l: 101, h: 103, c: 102.8, v: 400_000 },
    { l: 101, h: 103, c: 102.8, v: 400_000 },
    { l: 101, h: 103, c: 102.8, v: 400_000 },
    { l: 101, h: 103, c: 102.8, v: 400_000 },
    { l: 101, h: 103, c: 102.8, v: 100_000 },
  ]
  const equal = evaluateTightConsolidation(build({ pre: PASS_PRE, window: equalWindow }))
  assert.equal(equal.shrinking, false)
  assert.equal(equal.ok, false)
  assert.equal(has(equal, 'shrinking'), true)
  assert.equal(has(equal, 'box'), false)
  assert.equal(has(equal, 'atr-ratio'), false)
  assert.equal(has(equal, 'close-pos'), false)
})

test('volume dry-up fails on the ratio and on a low day outside the window', () => {
  const ratioBars = passingBars()
  const n = ratioBars.length
  const loud = [2_000_000, 2_000_000, 2_000_000, 2_000_000, 50_000]
  for (let k = 0; k < 5; k++) {
    ratioBars[n - 5 + k] = { ...ratioBars[n - 5 + k]!, v: loud[k]! }
  }
  const ratio = evaluateTightConsolidation(ratioBars)
  assert.ok(ratio.volumeRatio > TIGHT_CONFIG.volumeRatioMax)
  assert.equal(ratio.volDryUpLowInWindow, true)
  assert.equal(ratio.ok, false)
  assert.equal(has(ratio, 'volume-ratio'), true)
  assert.equal(has(ratio, 'volume-dryup'), false)

  const outside = passingBars()
  outside[outside.length - 7] = { ...outside[outside.length - 7]!, v: 1 }
  const dry = evaluateTightConsolidation(outside)
  assert.ok(dry.volumeRatio <= TIGHT_CONFIG.volumeRatioMax)
  assert.equal(dry.volDryUpLowInWindow, false)
  assert.equal(dry.ok, false)
  assert.equal(has(dry, 'volume-dryup'), true)
  assert.equal(has(dry, 'volume-ratio'), false)

  const tie = passingBars()
  const minVol = Math.min(...tie.slice(-5).map((bar) => bar.v))
  tie[tie.length - 7] = { ...tie[tie.length - 7]!, v: minVol }
  const tied = evaluateTightConsolidation(tie)
  assert.equal(tied.volDryUpLowInWindow, true)
  assert.equal(tied.ok, true, tied.failedReasons.join('; '))
})

test('close position passes in the top third, fails below it, and a flat box passes', () => {
  const pass = evaluateTightConsolidation(passingBars())
  assert.ok(pass.closePosInBox >= TIGHT_CONFIG.closePosMin)
  assert.equal(has(pass, 'close-pos'), false)

  const low = passingBars()
  const price = low[low.length - 1]!.c
  low[low.length - 1] = { ...low[low.length - 1]!, c: 101 }
  const fail = evaluateTightConsolidation(low, price)
  assert.ok(fail.closePosInBox < TIGHT_CONFIG.closePosMin)
  assert.equal(fail.ok, false)
  assert.equal(has(fail, 'close-pos'), true)
  assert.equal(fail.aboveSma50, true)
  assert.equal(fail.nearHigh, true)

  const flatWindow: BarIn[] = [
    { l: 105, h: 105, c: 105, v: 200_000 },
    { l: 105, h: 105, c: 105, v: 200_000 },
    { l: 105, h: 105, c: 105, v: 200_000 },
    { l: 105, h: 105, c: 105, v: 200_000 },
    { l: 105, h: 105, c: 105, v: 100_000 },
  ]
  const flat = evaluateTightConsolidation(build({ pre: null, window: flatWindow }))
  assert.equal(flat.closePosInBox, 1)
  assert.equal(has(flat, 'close-pos'), false)
  assertFiniteResult(flat)
})

test('far from the 52-week high fails, and a price under SMA10/20 still passes', () => {
  const farBars = passingBars()
  farBars[farBars.length - 30] = { ...farBars[farBars.length - 30]!, h: 400 }
  const far = evaluateTightConsolidation(farBars)
  assert.equal(far.ok, false)
  assert.equal(far.nearHigh, false)
  assert.equal(has(far, 'far-from-high'), true)

  const bars = passingBars()
  const closes = bars.map((bar) => bar.c)
  const sma10 = closes.slice(-10).reduce((a, b) => a + b, 0) / 10
  const sma20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20
  const sma50 = closes.slice(-50).reduce((a, b) => a + b, 0) / 50
  const sma200 = closes.slice(-200).reduce((a, b) => a + b, 0) / 200
  const between = (sma50 + Math.min(sma10, sma20)) / 2
  assert.ok(between < sma10)
  assert.ok(between < sma20)
  assert.ok(between > sma50)
  assert.ok(between > sma200)
  const dipped = evaluateTightConsolidation(bars, between)
  assert.equal(dipped.ok, true, dipped.failedReasons.join('; '))
  assert.equal(dipped.aboveSma50, true)
  assert.equal(dipped.aboveSma200, true)
  assert.equal(has(dipped, 'below-sma'), false)
})

test('below the 50 SMA fails and below the 200 SMA fails', () => {
  const bars = passingBars()
  const closes = bars.map((bar) => bar.c)
  const sma50 = closes.slice(-50).reduce((a, b) => a + b, 0) / 50
  const under50 = evaluateTightConsolidation(bars, sma50 - 0.5)
  assert.equal(under50.ok, false)
  assert.equal(under50.aboveSma50, false)
  assert.ok(under50.failedReasons.includes('below-sma50'))

  const under200 = evaluateTightConsolidation(bars, 10)
  assert.equal(under200.ok, false)
  assert.equal(under200.aboveSma200, false)
  assert.ok(under200.failedReasons.includes('below-sma200'))
  assertFiniteResult(under200)
})

test('NR7 and inside day are tags and do not decide ok', () => {
  const neither = evaluateTightConsolidation(passingBars())
  assert.equal(neither.nr7OrInside, false)
  assert.equal(neither.ok, true, neither.failedReasons.join('; '))

  const nr7Bars = passingBars()
  const last = nr7Bars[nr7Bars.length - 1]!
  nr7Bars[nr7Bars.length - 1] = { ...last, l: 102.9, h: 103, c: 102.95 }
  const nr7 = evaluateTightConsolidation(nr7Bars)
  assert.equal(nr7.ok, true, nr7.failedReasons.join('; '))
  assert.equal(nr7.nr7OrInside, true)
  assert.equal(nr7.nr7OrInsideKind, 'NR7')

  const insideBars = passingBars()
  insideBars[insideBars.length - 1] = { ...insideBars[insideBars.length - 1]!, l: 101.6, h: 102.7, c: 102.6 }
  const inside = evaluateTightConsolidation(insideBars)
  assert.equal(inside.ok, true, inside.failedReasons.join('; '))
  assert.equal(inside.nr7OrInside, true)
  assert.equal(inside.nr7OrInsideKind, 'Inside')

  const bothBars = passingBars()
  bothBars[bothBars.length - 1] = { ...bothBars[bothBars.length - 1]!, l: 102.5, h: 102.55, c: 102.54 }
  const both = evaluateTightConsolidation(bothBars)
  assert.equal(both.ok, true, both.failedReasons.join('; '))
  assert.equal(both.nr7OrInsideKind, 'Both')

  const taggedButFar = nr7Bars.map((bar) => ({ ...bar }))
  taggedButFar[taggedButFar.length - 30] = { ...taggedButFar[taggedButFar.length - 30]!, h: 400 }
  const failed = evaluateTightConsolidation(taggedButFar)
  assert.equal(failed.ok, false)
  assert.equal(failed.nr7OrInside, true)
  assert.equal(failed.nr7OrInsideKind, 'NR7')
  assert.equal(has(failed, 'far-from-high'), true)
})

test('insufficient bars, a zero ADR, and a non-positive price fail with finite zeros', () => {
  const empty = evaluateTightConsolidation([])
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.failedReasons, ['insufficient-bars'])
  assert.equal(empty.boxPct, 0)
  assert.equal(empty.boxAdrMultiple, 0)
  assert.equal(empty.atrRatio, 0)
  assert.equal(empty.volumeRatio, 0)
  assert.equal(empty.closePosInBox, 0)
  assert.equal(empty.closeSpreadPct, 0)
  assert.equal(empty.shrinking, false)
  assert.equal(empty.volDryUpLowInWindow, false)
  assert.equal(empty.nr7OrInside, false)
  assert.equal(empty.nearHigh, false)
  assert.equal(empty.aboveSma50, false)
  assert.equal(empty.aboveSma200, false)
  assert.equal(empty.days, 5)
  assertFiniteResult(empty)
  assert.deepEqual(evaluateTightConsolidation(null).failedReasons, ['insufficient-bars'])
  assert.deepEqual(evaluateTightConsolidation(undefined).failedReasons, ['insufficient-bars'])

  const full = passingBars()
  const short = evaluateTightConsolidation(full.slice(-199))
  assert.deepEqual(short.failedReasons, ['insufficient-bars'])
  assert.equal(short.boxPct, 0)
  const enough = evaluateTightConsolidation(full.slice(-200))
  assert.equal(enough.failedReasons.includes('insufficient-bars'), false)
  assert.equal(enough.ok, true, enough.failedReasons.join('; '))

  const atrBound = withCfg({ sma200Period: 10, volumeBaselineSessions: 10, volumeLowLookback: 5 })
  assert.deepEqual(evaluateTightConsolidation(full.slice(-25), undefined, atrBound).failedReasons, [
    'insufficient-bars',
  ])
  assert.equal(
    evaluateTightConsolidation(full.slice(-26), undefined, atrBound).failedReasons.includes('insufficient-bars'),
    false,
  )

  const zeroAdr = passingBars()
  const n = zeroAdr.length
  for (let i = n - 25; i < n - 5; i++) {
    const close = zeroAdr[i]!.c
    zeroAdr[i] = { ...zeroAdr[i]!, h: close, l: close }
  }
  const adr = evaluateTightConsolidation(zeroAdr)
  assert.equal(adr.ok, false)
  assert.equal(has(adr, 'adr20'), true)
  assert.equal(adr.boxAdrMultiple, 0)
  assertFiniteResult(adr)

  const bad = passingBars()
  bad[bad.length - 1] = { ...bad[bad.length - 1]!, c: 0 }
  const priced = evaluateTightConsolidation(bad)
  assert.deepEqual(priced.failedReasons, ['bad-price'])
  assert.equal(priced.boxPct, 0)
  assert.equal(priced.atrRatio, 0)
  assertFiniteResult(priced)

  const zeroPrice = evaluateTightConsolidation(passingBars(), 0)
  assert.deepEqual(zeroPrice.failedReasons, ['bad-price'])
  assert.equal(zeroPrice.ok, false)
  assertFiniteResult(zeroPrice)
  assert.doesNotThrow(() => evaluateTightConsolidation([{ t: 1, o: 1, h: 1, l: 1, c: 1 } as DailyBar]))
})

test('each TIGHT_CONFIG threshold is read', () => {
  const bars = boundaryBars()
  assert.equal(evaluateTightConsolidation(bars).ok, true)
  assert.equal(evaluateTightConsolidation(bars, undefined, withCfg({ boxAdrMultipleMax: 1.49 })).ok, false)
  assert.equal(has(evaluateTightConsolidation(bars, undefined, withCfg({ atrRatioMax: 0.01 })), 'atr-ratio'), true)
  assert.equal(
    has(evaluateTightConsolidation(passingBars(), undefined, withCfg({ volumeRatioMax: 0.01 })), 'volume-ratio'),
    true,
  )
  assert.equal(has(evaluateTightConsolidation(bars, undefined, withCfg({ closePosMin: 0.999 })), 'close-pos'), true)
  assert.equal(has(evaluateTightConsolidation(bars, undefined, withCfg({ nearHighMaxPct: 0.01 })), 'far-from-high'), true)
  assert.equal(evaluateTightConsolidation(bars, undefined, withCfg({ recentWindow: 4 })).days, 4)
  const shortAdr = evaluateTightConsolidation(passingBars(), undefined, withCfg({ adrSessions: 5 }))
  assert.notEqual(shortAdr.boxAdrMultiple, evaluateTightConsolidation(passingBars()).boxAdrMultiple)
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ atrSessions: 10 })).atrRatio, 'number')
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ shrinkRecent: 1 })).shrinking, 'boolean')
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ shrinkFirst: 2 })).shrinking, 'boolean')
  assert.equal(
    typeof evaluateTightConsolidation(bars, undefined, withCfg({ volumeBaselineSessions: 30 })).volumeRatio,
    'number',
  )
  assert.equal(
    typeof evaluateTightConsolidation(bars, undefined, withCfg({ volumeLowLookback: 5 })).volDryUpLowInWindow,
    'boolean',
  )
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ highLookback: 30 })).nearHigh, 'boolean')
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ sma50Period: 20 })).aboveSma50, 'boolean')
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ sma200Period: 40 })).aboveSma200, 'boolean')
  assert.equal(typeof evaluateTightConsolidation(bars, undefined, withCfg({ nr7Sessions: 3 })).nr7OrInside, 'boolean')
})

test('tightBadgeTitle shows the new numbers and survives an old or empty detail', () => {
  assert.equal(
    tightBadgeTitle({
      boxPct: 3.1,
      boxAdrMultiple: 1.2,
      atrRatio: 0.55,
      volumeRatio: 0.62,
      closePosInBox: 0.85,
      closeSpreadPct: 2.4,
      days: 5,
      nr7OrInside: true,
      nr7OrInsideKind: 'NR7',
    }),
    'Tight 5d: box 3.1% (1.2x ADR), ATR 0.55x, vol 0.62x, close 85% of box, spread 2.4% · NR7',
  )
  assert.match(
    tightBadgeTitle({ nr7OrInside: true, nr7OrInsideKind: 'Inside', days: 5, boxPct: 2 }),
    / · Inside$/,
  )
  assert.match(tightBadgeTitle({ nr7OrInside: true, nr7OrInsideKind: 'Both', days: 5, boxPct: 2 }), /NR7 · Inside/)

  const old = tightBadgeTitle({
    rangeRatio: 0.44,
    closeSpreadPct: 2.1,
    volumeRatio: 0.7,
    days: 7,
    nearHigh: true,
    aboveSma50: true,
    aboveSma200: true,
  })
  assert.equal(old, 'Tight 7d: vol 0.70x, spread 2.1%')
  assert.doesNotMatch(old, /undefined|NaN|Infinity/)
  assert.match(tightBadgeTitle(null), /Tight consolidation/)
  assert.match(tightBadgeTitle(undefined), /Tight consolidation/)
  assert.match(tightBadgeTitle({}), /Tight consolidation/)
  assert.doesNotMatch(tightBadgeTitle({}), /undefined|NaN/)
  assert.doesNotMatch(tightBadgeTitle({ rangeRatio: 0.44, days: 7 }), /undefined|NaN/)
})

test('tight days use 0.6× the prior ADR and ignore SMA proximity', () => {
  assert.equal(TIGHT_DAYS_PROXY.lookback, 15)
  assert.equal(TIGHT_DAYS_PROXY.adrSessions, 20)
  assert.equal(TIGHT_DAYS_PROXY.historyExtra, 20)
  assert.equal(TIGHT_DAYS_PROXY.rangeFactor, 0.6)
  assert.equal('maProximityPct' in TIGHT_DAYS_PROXY, false)

  const flat = (priorRange: number, windowRange: number, n = 35): DailyBar[] => {
    const bars: DailyBar[] = []
    for (let i = 0; i < n; i++) {
      const span = i >= n - 15 ? windowRange : priorRange
      bars.push({
        t: T0 + i * 86_400,
        o: 100,
        h: 100 + span / 2,
        l: 100 - span / 2,
        c: 100,
        v: 1_000_000,
      })
    }
    return bars
  }
  // Flat and within 1.5% of SMA10/20, but range% 1.5 is not under 0.6× ADR 2.
  assert.equal(tightDaysProxy(flat(2, 1.5)), 0)
  assert.equal(tightDaysProxy(flat(2, 1)), 15)
  assert.equal(tightDaysProxy(flat(2, 1, 34)), 0)

  const prior = flat(4, 4, 20)
  let close = 100
  const drifted: DailyBar[] = prior.map((bar) => ({ ...bar }))
  for (let i = 0; i < 15; i++) {
    close *= 1.02
    const span = close * 0.02
    drifted.push({
      t: T0 + (20 + i) * 86_400,
      o: close,
      h: close + span / 2,
      l: close - span / 2,
      c: close,
      v: 1_000_000,
    })
  }
  const closes = drifted.map((bar) => bar.c)
  for (let i = 20; i < 35; i++) {
    const sma10 = closes.slice(i - 9, i + 1).reduce((a, b) => a + b, 0) / 10
    const sma20 = closes.slice(i - 19, i + 1).reduce((a, b) => a + b, 0) / 20
    const dist10 = Math.abs((closes[i]! / sma10 - 1) * 100)
    const dist20 = Math.abs((closes[i]! / sma20 - 1) * 100)
    assert.ok(dist10 > 1.5, `day ${i} is ${dist10}% from SMA10`)
    assert.ok(dist20 > 1.5, `day ${i} is ${dist20}% from SMA20`)
  }
  // Window mean is about 2, so 0.6× that mean would count nothing. Prior ADR is 4.
  assert.equal(tightDaysProxy(drifted), 15)
  assert.equal(tightDaysProxy(flat(4, 3)), 0)
  assert.equal(tightDaysProxy(flat(0, 0.1)), 0)
})

test('real Yahoo daily bars produce internally consistent tight results', () => {
  const fixture = JSON.parse(
    readFileSync(resolve(process.cwd(), 'server/fixtures/yahoo-daily-nvda-amd-aapl-smci.json'), 'utf8'),
  ) as {
    label: string
    symbols: Record<string, { bars: DailyBar[] }>
  }
  assert.match(fixture.label, /real-data sample/)
  for (const sym of ['NVDA', 'AMD', 'AAPL', 'SMCI'] as const) {
    const bars = fixture.symbols[sym]!.bars
    const result = evaluateTightConsolidation(bars)
    assertFiniteResult(result)
    assert.equal(result.days, TIGHT_CONFIG.recentWindow)
    if (result.ok) {
      assert.equal(result.failedReasons.length, 0)
      assert.ok(result.boxAdrMultiple <= TIGHT_CONFIG.boxAdrMultipleMax)
      assert.ok(result.atrRatio <= TIGHT_CONFIG.atrRatioMax)
      assert.equal(result.shrinking, true)
      assert.ok(result.volumeRatio <= TIGHT_CONFIG.volumeRatioMax)
      assert.equal(result.volDryUpLowInWindow, true)
      assert.ok(result.closePosInBox >= TIGHT_CONFIG.closePosMin)
      assert.equal(result.nearHigh, true)
      assert.equal(result.aboveSma50, true)
      assert.equal(result.aboveSma200, true)
    } else {
      assert.ok(result.failedReasons.length >= 1)
    }
    const idea = computeIdeaMetrics(
      { ticker: sym, name: sym, groupId: 'test', groupName: 'Test' },
      { symbol: sym, bars, provider: 'yahoo-fixture' },
    )
    assert.ok(idea)
    assert.equal(idea!.tightConsolidation, result.ok)
    assert.equal(idea!.tightDetail?.days, result.days)
    assert.equal(idea!.tightDetail?.boxPct, result.boxPct)
    assert.equal(idea!.tightDetail?.atrRatio, result.atrRatio)
    assert.equal(idea!.tightDetail?.nr7OrInside, result.nr7OrInside)
    assert.equal(idea!.tightDetail?.closeSpreadPct, result.closeSpreadPct)
    assert.equal(idea!.tightDays, tightDaysProxy(bars))
  }
})
