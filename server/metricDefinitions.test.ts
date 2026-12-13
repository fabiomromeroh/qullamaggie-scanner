import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  BAR_WINDOWS,
  BASE_LENGTH_PROXY,
  EARNINGS_PROXIMITY,
  KYLE_SCORE_CONFIG,
  NEAR_ATH_MAX_PCT,
  NEAR_ATH_PCT,
  PRIOR_RUN_PROXY,
  REGIME_CONFIG,
  TIGHT_DAYS_PROXY,
  kyleScoreHeuristic,
} from '../src/lib/metrics.ts'
import {
  METRIC_DEFS,
  getMetricDef,
  isMetricId,
  kyleScoreRuleText,
  metricTooltipText,
  tightRuleText,
  type MetricId,
} from '../src/lib/metricDefinitions.ts'
import { EXTENSION_ADR50_FORMULA } from '../src/lib/extensionAdr.ts'
import {
  DEFAULT_FILTERS,
  DEFAULT_MIN_AVG_DOLLAR_VOL,
  GROUP_VIEW_DEFAULT_FILTERS,
  GROUP_VIEW_MAX_EXTENSION_ADR50,
  MAX_EXTENSION_ADR50_PRESETS,
  NEAR_HIGHS_PRESETS,
} from '../src/types/index.ts'
import { CATALYST_CATEGORIES, CATALYST_WINDOW_HOURS } from '../src/lib/catalyst.ts'
import { TIGHT_CONFIG } from '../src/lib/tightConsolidation.ts'
import {
  FALLBACK_LEADER_NEAR_HIGH_PCT,
  MEMBERSHIP_STALE_DAYS,
} from '../src/lib/groupPeriod.ts'
import { LEADER_POOL_SIZE, PERIOD_SESSIONS } from '../src/lib/memberPerf.ts'
import {
  SCAN_MIN_AVG_VOL_DEFAULT,
  SCAN_MIN_PRICE_DEFAULT,
  SCAN_STAGE1_CAP_DEFAULT,
} from '../src/lib/scanDefaults.ts'
import {
  TOOLTIP_GAP,
  TOOLTIP_VIEWPORT_PAD,
  clampToViewport,
  placeTooltip,
} from '../src/lib/tooltipPosition.ts'
import { QUOTE_CACHE_TTL_MS } from '../src/lib/marketQuote.ts'
import { US_EQUITY_SYMBOL_PATTERN } from '../src/lib/tickerSymbol.ts'
import {
  USER_WATCHLIST_CAP,
  USER_WATCHLIST_STORAGE_KEY,
  USER_WATCHLIST_UNDO_MS,
} from '../src/lib/userWatchlistStore.ts'

/**
 * stage15Missing stays in the registry. The count is always 0, so the stats line does not print it.
 * sma200 stays defined, but the detail drawer no longer shows that price box.
 * The >200 / Below 200 chips and the vs 200 SMA % box still cover the average.
 */
const UNUSED_ALLOWLIST: readonly string[] = ['stage15Missing', 'sma200']

const ID_RE = /['"]([a-z][A-Za-z0-9]*)['"]/g

function quotedIds(chunk: string): string[] {
  return [...chunk.matchAll(ID_RE)].map((match) => match[1]!).filter((id) => isMetricId(id))
}

function balancedCallBodies(source: string, name: string): string[] {
  const bodies: string[] = []
  const re = new RegExp(`${name}\\s*\\(`, 'g')
  let match: RegExpExecArray | null
  while ((match = re.exec(source))) {
    let depth = 1
    let i = match.index + match[0].length
    for (; i < source.length && depth > 0; i++) {
      const ch = source[i]
      if (ch === '(') depth++
      else if (ch === ')') depth--
    }
    bodies.push(source.slice(match.index + match[0].length, i - 1))
  }
  return bodies
}

function openingTags(source: string, tag: string): string[] {
  const tags: string[] = []
  const re = new RegExp(`<${tag}\\b`, 'g')
  let match: RegExpExecArray | null
  while ((match = re.exec(source))) {
    let depth = 0
    let i = match.index + match[0].length
    for (; i < source.length; i++) {
      const ch = source[i]
      if (ch === '{') depth++
      else if (ch === '}') depth = Math.max(0, depth - 1)
      else if (ch === '>' && depth === 0) break
    }
    tags.push(source.slice(match.index, i))
  }
  return tags
}

function idsInAttribute(expr: string): string[] {
  const bare = expr.trim()
  if (/^[a-z][A-Za-z0-9]*$/.test(bare)) return [bare]
  return quotedIds(expr)
}

function idExpressions(tag: string): string[] {
  const attr = tag.match(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([\s\S]*)\})/)
  if (!attr) return []
  return [attr[1], attr[2], attr[3]].filter((part): part is string => Boolean(part))
}

function usedMetricIds(dir: string): Set<string> {
  const ids = new Set<string>()
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.tsx')) continue
    const source = readFileSync(resolve(dir, name), 'utf8')
    for (const name of ['metricTipAttrs', 'metricTooltipText', 'getMetricDef']) {
      for (const body of balancedCallBodies(source, name)) {
        for (const id of quotedIds(body)) ids.add(id)
      }
    }
    for (const hit of source.matchAll(/\btip="([a-z][A-Za-z0-9]*)"/g)) {
      if (isMetricId(hit[1]!)) ids.add(hit[1]!)
    }
    for (const tagName of ['MetricTip', 'MetricCell', 'CheckChip', 'InfoTip']) {
      for (const tag of openingTags(source, tagName)) {
        for (const expr of idExpressions(tag)) {
          for (const id of idsInAttribute(expr)) {
            if (isMetricId(id)) ids.add(id)
          }
        }
      }
    }
    for (const hit of source.matchAll(/\bmetric="([a-z][A-Za-z0-9]*)"/g)) ids.add(hit[1]!)
    for (const hit of source.matchAll(/\bdata-metric="([a-z][A-Za-z0-9]*)"/g)) ids.add(hit[1]!)
  }
  return ids
}

function includes(id: MetricId, needle: string): void {
  assert.ok(
    metricTooltipText(id).includes(needle),
    `${id} tooltip should include ${JSON.stringify(needle)}`,
  )
}

test('every metric definition has label, short, and how', () => {
  const ids = Object.keys(METRIC_DEFS) as MetricId[]
  assert.ok(ids.length > 0)
  for (const id of ids) {
    const def = getMetricDef(id)
    assert.equal(def.label.trim().length > 0, true, id)
    assert.equal(def.short.trim().length > 0, true, id)
    assert.equal(def.how.trim().length > 0, true, id)
    assert.equal(isMetricId(id), true)
    assert.ok(metricTooltipText(id).includes(def.label))
    assert.ok(metricTooltipText(id, { extra: 'row detail' }).includes('row detail'))
  }
})

test('tooltip text is built from the live scanner constants', () => {
  assert.equal(isMetricId('surfer10'), false)
  assert.equal(isMetricId('setupStage'), false)
  assert.equal(isMetricId('qualityA'), false)
  assert.equal(isMetricId('aPlus'), false)
  assert.equal(isMetricId('aPlusPlus'), false)
  assert.equal(isMetricId('rangeBase'), false)
  assert.equal(isMetricId('setupRangeBreakout'), false)
  assert.equal(isMetricId('filterShowAllSetups'), false)
  assert.equal(metricTooltipText('filterActiveCount').includes('Show all setups'), false)
  assert.equal(metricTooltipText('filterReset').includes('Range Breakout only'), false)

  assert.ok(metricTooltipText('tightConsolidation').includes(tightRuleText()))
  includes('tightConsolidation', `${TIGHT_CONFIG.recentWindow}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.adrSessions}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.boxAdrMultipleMax}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.atrSessions}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.atrRatioMax}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.shrinkRecent}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.shrinkFirst}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.volumeRatioMax}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.volumeBaselineSessions}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.volumeLowLookback}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.closePosMin}`)
  includes('tightConsolidation', `${TIGHT_CONFIG.nearHighMaxPct}`)
  includes('tightAboveSma50', `${TIGHT_CONFIG.sma50Period}`)
  includes('tightAboveSma200', `${TIGHT_CONFIG.sma200Period}`)
  assert.match(tightRuleText(), /50-day SMA/)
  assert.match(tightRuleText(), /200-day SMA/)
  assert.doesNotMatch(tightRuleText(), /SMA10|SMA20|10-day|20-day/)

  includes('hasCatalyst', `${CATALYST_WINDOW_HOURS}`)
  includes('catalyst', `${CATALYST_WINDOW_HOURS}`)
  for (const category of CATALYST_CATEGORIES) {
    includes('hasCatalyst', category.label)
  }
  includes('catalystStatus', 'pending')
  includes('catalystStatus', 'unchecked')

  assert.equal(getMetricDef('aboveSma10').label, '> 10 SMA')
  assert.equal(getMetricDef('aboveSma20').label, '> 20 SMA')
  assert.equal(getMetricDef('aboveSma50').label, '> 50 SMA')
  assert.equal(NEAR_ATH_MAX_PCT, NEAR_ATH_PCT)
  includes('nearAth', `${NEAR_ATH_PCT}`)

  assert.ok(metricTooltipText('kyleScore').includes(kyleScoreRuleText()))
  const kyleBullets = kyleScoreRuleText().split('\n').filter((line) => line.startsWith('• '))
  assert.ok(kyleBullets.length >= 5, 'kyle score tooltip should be a bullet list')
  assert.match(kyleScoreRuleText(), /heuristic, not the official Kyle rating/)
  assert.match(kyleScoreRuleText(), /not above the 200 SMA/)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.below200Score}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.base}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.aboveSma50}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.rvolHigh}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.priorRunHigh}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.adrMin}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.adrMax}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.clampMin}`)
  includes('kyleScore', `${KYLE_SCORE_CONFIG.clampMax}`)

  includes('rvol', 'last completed session')
  includes('rvol', '10 sessions')
  includes('rvol', 'daily number')
  assert.equal(isMetricId('rvolTod'), false)
  assert.equal(isMetricId('rvolDaily10'), false)
  includes('rvol20', `${BAR_WINDOWS.rvolSessions}`)
  includes('rvol20', 'completed session')
  includes('adrPct', `${BAR_WINDOWS.adrSessions}`)
  includes('extensionAdr50', EXTENSION_ADR50_FORMULA)
  includes('extensionAdr50', `${BAR_WINDOWS.adrSessions}`)
  includes('filterMaxExtensionAdr50', EXTENSION_ADR50_FORMULA)
  includes('filterMaxExtensionAdr50', `${BAR_WINDOWS.adrSessions}`)
  includes('filterMaxExtensionAdr50', `${MAX_EXTENSION_ADR50_PRESETS[0]}`)
  includes('filterMaxExtensionAdr50', `${GROUP_VIEW_MAX_EXTENSION_ADR50}`)
  includes('filterMaxExtensionAdr50', 'Any')
  assert.equal(DEFAULT_FILTERS.maxExtensionAdr50, 5)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, GROUP_VIEW_MAX_EXTENSION_ADR50)
  assert.equal(GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50, 4)
  includes('filterMaxExtensionAdr50', `< ${GROUP_VIEW_DEFAULT_FILTERS.maxExtensionAdr50} ADR`)
  includes('dolVol', `$${GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol / 1_000_000}M`)
  includes('filterMinDollarVol', `$${DEFAULT_MIN_AVG_DOLLAR_VOL / 1_000_000}M`)
  includes('filterMinDollarVol', `$${GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol / 1_000_000}M`)
  includes('filterMinDollarVol', `${GROUP_VIEW_DEFAULT_FILTERS.minAvgDollarVol}`)
  includes('filterMaxPctFromHigh', `${BAR_WINDOWS.high52Sessions}`)
  includes('filterMaxPctFromHigh', 'Any')
  for (const preset of NEAR_HIGHS_PRESETS) {
    includes('filterMaxPctFromHigh', `${preset}%`)
  }
  assert.equal(getMetricDef('filterMaxPctFromHigh').label, 'Near highs ≤')
  assert.equal(DEFAULT_FILTERS.maxPctFromHigh, null)
  assert.doesNotMatch(metricTooltipText('filterMaxPctFromHigh'), /Max % from high/)
  includes('dolVol', `${BAR_WINDOWS.dolVolSessions}`)
  includes('pctFrom52wHigh', `${BAR_WINDOWS.high52Sessions}`)
  includes('perf1m', `${BAR_WINDOWS.perf1mSessions}`)
  includes('perf3m', `${BAR_WINDOWS.perf3mSessions}`)
  includes('perf6m', `${BAR_WINDOWS.perf6mSessions}`)
  includes('sparkline', `${BAR_WINDOWS.sparkSessions}`)
  includes('priorRunPct', `${PRIOR_RUN_PROXY.runLookback}`)
  includes('priorRunPct', `${PRIOR_RUN_PROXY.baseLookback}`)
  includes('priorRunPct', `${PRIOR_RUN_PROXY.shortHistoryOffset}`)
  includes('tightDays', `${TIGHT_DAYS_PROXY.lookback}`)
  includes('tightDays', `${TIGHT_DAYS_PROXY.rangeFactor}`)
  includes('tightDays', `${TIGHT_DAYS_PROXY.adrSessions}`)
  assert.equal('maProximityPct' in TIGHT_DAYS_PROXY, false)
  includes('baseLengthDays', `${BASE_LENGTH_PROXY.maxLookback}`)
  includes('baseLengthDays', `${BASE_LENGTH_PROXY.rangeFactor}`)
  includes('earningsAvoid', `${EARNINGS_PROXIMITY.avoidMaxTradingDays}`)
  includes('earningsAlert', `${EARNINGS_PROXIMITY.alertTradingDays}`)
  includes('marketRegime10gt20', `${REGIME_CONFIG.minBars}`)
  includes('marketRegimeSpy10gt20', `${REGIME_CONFIG.minBars}`)
  includes('marketRegimeSpy10gt20', 'SPY')
  includes('marketRegimeSt', `${REGIME_CONFIG.upSlopeMinPct}`)
  includes('marketRegimeSt', `${REGIME_CONFIG.downSlopeMaxPct}`)
  includes('marketRegimeSt', `${REGIME_CONFIG.slopeLookbackSessions}`)
  includes('nearAth', `${NEAR_ATH_PCT}`)
  includes('groupPerf1d', `${PERIOD_SESSIONS['1w']}`)
  includes('groupPerf1w', `${PERIOD_SESSIONS['1w']}`)
  includes('groupPerf1m', `${PERIOD_SESSIONS['1m']}`)
  includes('groupPerf3m', `${PERIOD_SESSIONS['3m']}`)
  includes('groupPerf6m', `${PERIOD_SESSIONS['6m']}`)
  includes('groupLeaders', `${LEADER_POOL_SIZE}`)
  includes('groupLeaders', `${FALLBACK_LEADER_NEAR_HIGH_PCT}`)
  includes('groupLeaders', 'client-side UI toggles')
  includes('groupMembershipSnapshot', 'size floor')
  includes('groupMembershipStale', `${MEMBERSHIP_STALE_DAYS}`)
  includes('scanUniverse', `${SCAN_MIN_PRICE_DEFAULT}`)
  includes('scanUniverse', `${SCAN_MIN_AVG_VOL_DEFAULT}`)
  includes('scanUniverse', `${SCAN_STAGE1_CAP_DEFAULT}`)
  includes('filterPriceGt5', 'Price > $5')
  includes('filterAvgVol100k', '100K')
  includes('filterDollarVol20m', '$20M')
})

test('component metric ids match the registry', () => {
  const dir = resolve(process.cwd(), 'src/components')
  const used = usedMetricIds(dir)
  // Module screens use MetricTip too; their ids sit in typed `Record<…, MetricId>` maps.
  const modulesDir = resolve(process.cwd(), 'src/modules')
  for (const id of usedMetricIds(modulesDir)) used.add(id)
  for (const name of readdirSync(modulesDir)) {
    if (!name.endsWith('.tsx')) continue
    const source = readFileSync(resolve(modulesDir, name), 'utf8')
    const map = source.match(/Record<[^>]*MetricId>\s*=\s*\{([\s\S]*?)\n\}/)
    if (map) for (const id of quotedIds(map[1]!)) used.add(id)
  }
  const unknown = [...used].filter((id) => !isMetricId(id))
  assert.deepEqual(unknown, [])
  const unused = (Object.keys(METRIC_DEFS) as string[]).filter(
    (id) => !used.has(id) && !UNUSED_ALLOWLIST.includes(id),
  )
  assert.deepEqual(unused, [])
})

test('tooltip placement clamps and flips', () => {
  const viewport = { width: 400, height: 300 }
  const below = placeTooltip({ top: 10, left: 100, right: 160, bottom: 30 }, 120, 40, viewport)
  assert.equal(below.placement, 'below')
  assert.equal(below.top, 30 + TOOLTIP_GAP)
  assert.equal(below.left, 70)

  const above = placeTooltip({ top: 250, left: 100, right: 180, bottom: 280 }, 80, 40, viewport)
  assert.equal(above.placement, 'above')
  assert.equal(above.top, 250 - TOOLTIP_GAP - 40)

  const clamped = placeTooltip({ top: 20, left: 0, right: 12, bottom: 36 }, 200, 40, viewport)
  assert.equal(clamped.left, TOOLTIP_VIEWPORT_PAD)

  const huge = clampToViewport(-40, -40, 1000, 1000, { width: 200, height: 180 })
  assert.equal(huge.left, TOOLTIP_VIEWPORT_PAD)
  assert.equal(huge.top, TOOLTIP_VIEWPORT_PAD)

  const neither = placeTooltip(
    { top: 140, left: 180, right: 220, bottom: 160 },
    80,
    200,
    viewport,
  )
  assert.equal(neither.placement, 'below')
})

test('kyle score boundaries stay on the exported constants', () => {
  const stacked = {
    aboveSma200: true,
    aboveSma50: true,
    aboveSma10: true,
    aboveSma20: true,
    pctFrom52wHigh: -3,
    rvol: 1.6,
    adrPct: 3,
    priorRunPct: 40,
  }
  assert.equal(kyleScoreHeuristic(stacked), KYLE_SCORE_CONFIG.clampMax)
  assert.equal(
    kyleScoreHeuristic({ ...stacked, aboveSma200: false }),
    KYLE_SCORE_CONFIG.below200Score,
  )
  const bare = {
    aboveSma200: true,
    aboveSma50: false,
    aboveSma10: false,
    aboveSma20: false,
    pctFrom52wHigh: -40,
    rvol: 0.5,
    adrPct: 1,
    priorRunPct: 0,
  }
  assert.equal(kyleScoreHeuristic(bare), KYLE_SCORE_CONFIG.base)
})

test('MetricTip source keeps one shared portal and a focusable trigger', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/components/MetricTip.tsx'), 'utf8')
  assert.match(source, /data-metric=\{id\}/)
  assert.match(source, /tabIndex=\{0\}/)
  assert.match(source, /role="tooltip"/)
  assert.match(source, /aria-describedby/)
  assert.match(source, /createPortal/)
  assert.match(source, /document\.body/)
  assert.match(source, /Escape/)
  assert.match(source, /<ul/)
  assert.match(source, /list-disc/)
  assert.equal(source.includes('stopPropagation'), true)
})

test('detail drawer drops the SMA200 price box and keeps the 200 SMA chips', () => {
  const drawer = readFileSync(resolve(process.cwd(), 'src/components/DetailDrawer.tsx'), 'utf8')
  assert.doesNotMatch(drawer, /id="sma200"/)
  assert.match(drawer, /id="aboveSma200"/)
  assert.match(drawer, /id="belowSma200"/)
  assert.match(drawer, /id="pctAboveSma200"/)
  assert.match(drawer, /label="vs 200 SMA"/)
})

test('watchlist metric ids exist, cite cap/pattern/TTL, and have no auto-add copy', () => {
  for (const id of [
    'watchlistPin',
    'watchlistAdd',
    'watchlistClear',
    'watchlistUndo',
    'watchlistRemove',
    'watchlistOrder',
    'watchlistMissing',
    'watchlistQuoteLoading',
    'watchlistQuoteUnavailable',
    'watchlistNoData',
  ] as const) {
    assert.equal(isMetricId(id), true, id)
  }
  includes('watchlistAdd', `${USER_WATCHLIST_CAP}`)
  includes('watchlistAdd', US_EQUITY_SYMBOL_PATTERN)
  includes('watchlistPin', `${USER_WATCHLIST_CAP}`)
  includes('watchlistPin', USER_WATCHLIST_STORAGE_KEY)
  includes('watchlistOrder', `${USER_WATCHLIST_CAP}`)
  includes('watchlistClear', USER_WATCHLIST_STORAGE_KEY)
  includes('watchlistUndo', `${USER_WATCHLIST_UNDO_MS / 1000}`)
  includes('watchlistMissing', `${QUOTE_CACHE_TTL_MS / 1000}`)
  includes('watchlistQuoteLoading', `${QUOTE_CACHE_TTL_MS / 1000}`)
  for (const id of Object.keys(METRIC_DEFS) as MetricId[]) {
    const text = metricTooltipText(id)
    assert.equal(/auto-?add/i.test(text), false, `${id} tooltip still mentions auto-add`)
    assert.equal(/autoAdd/.test(text), false, `${id} tooltip still mentions autoAdd`)
  }
})

test('Min ADR% filter and group 1W column tooltips', () => {
  includes('filterMinAdrPct', 'adrPct >= N')
  includes('filterMinAdrPct', '> 3')
  includes('filterMinAdrPct', '> 6')
  includes('filterMinAdrPct', 'high − low')
  includes('groupPerf1w', 'perfW')
  includes('groupPerf1w', '1W is a sortable table column')
})

test('Leading groups table has a sortable 1W column fed by weekPct', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/components/GroupStrength.tsx'), 'utf8')
  assert.match(src, /colKey="w1"[\s\S]*?sortKey="1w"[\s\S]*?metric="groupPerf1w"/)
  assert.match(src, /<MetricTip id="groupPerf1w">\{fmtCell\(g\.weekPct\)\}<\/MetricTip>/)
  assert.match(src, /<td colSpan=\{8\}/)
})

test('breadth header tooltips carry the live rules and universe filter', () => {
  for (const id of ['breadthUp4', 'breadthAbove50', 'breadthUniverse'] as const) {
    includes(id, '≥ $5,')
    includes(id, '≥ $5M')
  }
  includes('breadthUp4', '+4%')
  includes('breadthUp4', 'scaled')
  includes('breadthUp25q', '65 sessions')
  includes('breadthUp13x34', '34 calendar days')
  includes('breadthUp4', 'price only')
  includes('breadthUniverse', 'nasdaqlisted.txt')
  includes('breadthAtrExt', 'ATR14 ≥ 10')
  includes('breadthRatio5', '≤ 0.5')
})
