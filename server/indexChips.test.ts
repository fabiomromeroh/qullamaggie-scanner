import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  loadDashboardSnapshot,
  saveDashboardSnapshot,
} from '../src/lib/dashboardSnapshotStore.ts'
import {
  format10gt20,
  formatIndexChip,
  INDEX_BLANK,
  indexChipSelection,
  indexQuotePollDelay,
} from '../src/lib/indexChips.ts'
import { dayPctFromQuote, shapeQuotePayload } from '../src/lib/marketQuote.ts'
import {
  attachSpy10gt20,
  computeMarketRegime,
  index10gt20,
  REGIME_CONFIG,
  type DailyBar,
} from '../src/lib/metrics.ts'
import { resolveScannerDetail } from '../src/lib/scannerDetail.ts'
import type { DashboardData, MarketRegime, TradingIdea } from '../src/types/index.ts'
import type { KeyValueStore } from '../src/lib/persist.ts'

function barsFromCloses(closes: number[]): DailyBar[] {
  return closes.map((c, i) => ({
    t: 1_700_000_000 + i * 86_400,
    o: c,
    h: c + 1,
    l: Math.max(0.01, c - 1),
    c,
    v: 1_000_000,
  }))
}

function rising(n = 60): DailyBar[] {
  return barsFromCloses(Array.from({ length: n }, (_, i) => 100 + i))
}

function falling(n = 60): DailyBar[] {
  return barsFromCloses(Array.from({ length: n }, (_, i) => 200 - i))
}

function flat(n = 60): DailyBar[] {
  return barsFromCloses(Array.from({ length: n }, () => 100))
}

function idea(ticker: string, extra: Partial<TradingIdea> = {}): TradingIdea {
  return { ticker, name: extra.name ?? ticker, ...extra } as TradingIdea
}

function memoryStore(): KeyValueStore {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

test('SPY 10>20 uses the same SMA10 vs SMA20 rule as QQQ', () => {
  const up = rising()
  const down = falling()
  const tied = flat()
  const short = rising(REGIME_CONFIG.minBars - 1)
  const enough = flat(REGIME_CONFIG.minBars)

  assert.equal(index10gt20(up), true)
  assert.equal(index10gt20(down), false)
  assert.equal(index10gt20(tied), false)
  assert.equal(index10gt20(short), null)
  assert.equal(index10gt20(enough), false)

  const qqqUp = computeMarketRegime(up)
  const qqqDown = computeMarketRegime(down)
  const qqqTied = computeMarketRegime(tied)
  assert.ok(qqqUp && qqqDown && qqqTied)
  assert.equal(qqqUp.qqq10gt20, index10gt20(up))
  assert.equal(qqqDown.qqq10gt20, index10gt20(down))
  assert.equal(qqqTied.qqq10gt20, false)
  assert.equal(computeMarketRegime(short), null)
  assert.equal(index10gt20([...up].reverse()), index10gt20(up))

  const withSpy = attachSpy10gt20(qqqUp, down)
  assert.ok(withSpy)
  assert.notEqual(withSpy, qqqUp)
  assert.equal(withSpy.qqq10gt20, true)
  assert.equal(withSpy.stDirection, qqqUp.stDirection)
  assert.equal(withSpy.spy10gt20, false)
  assert.equal(withSpy.spy10gt20, index10gt20(down))
  assert.equal(qqqUp.spy10gt20, undefined)

  assert.equal(attachSpy10gt20(qqqUp, short)?.spy10gt20, null)
  assert.equal(attachSpy10gt20(qqqUp, null)?.spy10gt20, null)
  assert.equal(attachSpy10gt20(qqqUp, undefined)?.spy10gt20, null)
  assert.equal(attachSpy10gt20(null, up), null)
  assert.equal(format10gt20(null), INDEX_BLANK)
  assert.equal(format10gt20(undefined), INDEX_BLANK)
  assert.equal(format10gt20(false), 'OFF')
  assert.equal(format10gt20(true), 'ON')
})

test('an older snapshot without spy10gt20 still loads and stays blank', () => {
  const regime: MarketRegime = {
    qqq10gt20: true,
    stDirection: 'Uptrend',
    detail: 'saved before SPY',
  }
  assert.equal(regime.spy10gt20, undefined)
  assert.equal(format10gt20(regime.spy10gt20), INDEX_BLANK)

  const payload: DashboardData = {
    source: 'live',
    asOf: '2026-12-11T21:00:00.000Z',
    groups: [],
    ideas: [{ ticker: 'GRP' } as DashboardData['ideas'][number]],
    marketRegime: regime,
    stage1Source: 'leading-groups-top12',
    leadingGroupsMeta: { period: '1m', groups: [], symbolCount: 1, snapshotGeneratedAt: null },
  }
  const store = memoryStore()
  assert.equal(saveDashboardSnapshot(store, payload, '2026-12-12T00:00:00.000Z'), true)
  const loaded = loadDashboardSnapshot(store, 'groups', '1m')
  assert.ok(loaded)
  assert.equal(loaded.payload.marketRegime?.qqq10gt20, true)
  assert.equal(loaded.payload.marketRegime?.spy10gt20, undefined)
  assert.equal(format10gt20(loaded.payload.marketRegime?.spy10gt20), INDEX_BLANK)
  assert.notEqual(format10gt20(loaded.payload.marketRegime?.spy10gt20), 'OFF')
})

test('quote payload formats chip text and blanks when the quote is missing', () => {
  const upPrev = 612.34 / 1.0042
  const up = shapeQuotePayload({
    symbol: 'qqq',
    price: 612.34,
    prevClose: upPrev,
    source: 'yahoo',
    asOf: '2026-12-12T15:00:00.000Z',
  })
  assert.ok(up)
  assert.equal(up.dayPct, dayPctFromQuote(612.34, upPrev))
  assert.equal(up.dayPct, 0.42)
  const upChip = formatIndexChip('qqq', up)
  assert.equal(upChip.symbol, 'QQQ')
  assert.equal(upChip.dayPctText, '+0.42%')
  assert.equal(upChip.priceText, '612.34')
  assert.equal(upChip.dayPctClass, 'text-terminal-green')
  assert.equal(upChip.ready, true)
  assert.match(upChip.ariaLabel, /QQQ/)
  assert.match(upChip.ariaLabel, /\+0\.42%/)
  assert.match(upChip.ariaLabel, /612\.34/)

  const downPrev = 100 / 0.989
  const down = shapeQuotePayload({
    symbol: 'spy',
    price: 100,
    prevClose: downPrev,
    source: 'yahoo',
  })
  assert.ok(down)
  assert.equal(down.dayPct, -1.1)
  const downChip = formatIndexChip('SPY', down)
  assert.equal(downChip.dayPctText, '-1.10%')
  assert.equal(downChip.priceText, '100.00')
  assert.equal(downChip.dayPctClass, 'text-terminal-red')

  const flatQuote = shapeQuotePayload({
    symbol: 'QQQ',
    price: 50,
    prevClose: 50,
    source: 'yahoo',
  })
  assert.ok(flatQuote)
  const flatChip = formatIndexChip('QQQ', flatQuote)
  assert.equal(flatChip.dayPctText, '0.00%')
  assert.equal(flatChip.dayPctClass, 'text-terminal-muted')

  for (const missing of [null, undefined, { price: Number.NaN, dayPct: 1 }, { price: 10, dayPct: Number.NaN }, { price: 0, dayPct: 1 }]) {
    const chip = formatIndexChip('QQQ', missing)
    assert.equal(chip.symbol, 'QQQ')
    assert.equal(chip.dayPctText, INDEX_BLANK)
    assert.equal(chip.priceText, INDEX_BLANK)
    assert.equal(chip.ready, false)
    assert.equal(chip.dayPctClass, '')
    assert.doesNotMatch(chip.dayPctText, /[0-9]/)
    assert.doesNotMatch(chip.priceText, /[0-9]/)
  }

  assert.equal(shapeQuotePayload({ symbol: 'QQQ', price: 1 }), null)
  const failed = formatIndexChip('SPY', null)
  assert.equal(failed.dayPctText, INDEX_BLANK)
  assert.equal(failed.priceText, INDEX_BLANK)
})

test('clicking an index chip selects that symbol on the off-scan detail path', () => {
  for (const raw of ['qqq', 'SPY'] as const) {
    const ticker = indexChipSelection(raw)
    assert.ok(ticker)
    const loading = resolveScannerDetail({
      selectedTicker: ticker,
      selectedIdea: null,
      lookup: { kind: 'loading', ticker, idea: null },
    })
    assert.equal(loading.open, true)
    assert.equal(loading.status, 'loading')
    if (!loading.open) assert.fail('chip click should open the sheet')
    assert.equal(loading.pendingTicker, ticker)
    assert.equal(loading.idea, null)

    const failed = resolveScannerDetail({
      selectedTicker: ticker,
      selectedIdea: null,
      lookup: { kind: 'unavailable', ticker, idea: null },
    })
    assert.equal(failed.open, true)
    assert.equal(failed.status, 'unavailable')
    if (!failed.open) assert.fail('failed lookup should stay open')
    assert.equal(failed.idea, null)
  }

  const row = idea('QQQ', { name: 'Invesco QQQ', price: 612.34 })
  const inScan = resolveScannerDetail({
    selectedTicker: indexChipSelection('QQQ'),
    selectedIdea: row,
    lookup: { kind: 'loading', ticker: '', idea: null },
  })
  assert.equal(inScan.open, true)
  assert.equal(inScan.status, 'ready')
  if (inScan.open && inScan.status === 'ready') assert.equal(inScan.idea, row)

  assert.equal(indexChipSelection('NVDA'), null)
  assert.equal(indexChipSelection('  '), null)
  assert.equal(indexQuotePollDelay('hidden'), null)
  assert.equal(indexQuotePollDelay('visible'), 60_000)
  assert.equal(indexQuotePollDelay(undefined), 60_000)

  const header = readFileSync('src/components/Header.tsx', 'utf8')
  const scanner = readFileSync('src/modules/ScannerModule.tsx', 'utf8')
  const hook = readFileSync('src/hooks/useIndexQuotes.ts', 'utf8')
  const engine = readFileSync('server/scanEngine.ts', 'utf8')
  const css = readFileSync('src/index.css', 'utf8')

  assert.match(scanner, /onSelectTicker=\{setSelectedTicker\}/)
  assert.match(scanner, /usePulseIdea\(lookupTicker\)/)
  assert.match(scanner, /resolveScannerDetail/)
  assert.match(header, /type="button"/)
  assert.match(header, /data-index-chip=\{symbol\}/)
  assert.match(header, /indexChipSelection\(symbol\)/)
  assert.match(header, /onSelectTicker\(next\)/)
  assert.match(header, /id="marketRegimeSpy10gt20"/)

  const desktop = header.indexOf('qm-header-stats')
  const mobile = header.indexOf('qm-header-mobile-stats')
  assert.ok(desktop >= 0 && mobile > desktop)
  const chipAt = [...header.matchAll(/<IndexChipRow/g)].map((match) => match.index ?? -1)
  assert.equal(chipAt.length, 2)
  assert.ok(chipAt[0]! > desktop && chipAt[0]! < mobile)
  assert.ok(chipAt[1]! > mobile)
  const spyAt = [...header.matchAll(/<SpyTenTwenty/g)].map((match) => match.index ?? -1)
  assert.equal(spyAt.length, 2)
  assert.ok(spyAt[0]! > desktop && spyAt[0]! < mobile)
  assert.ok(spyAt[1]! > mobile)

  assert.match(hook, /fetchMarketQuote/)
  assert.match(hook, /visibilitychange/)
  assert.match(hook, /indexQuotePollDelay/)
  assert.match(readFileSync('src/lib/watchlistQuotes.ts', 'utf8'), /\/api\/market\/quote\//)
  assert.match(engine, /fetchSymbolSnapshot\('SPY', \{ preferYahoo: true \}\)/)
  assert.match(engine, /attachSpy10gt20\(marketRegime, spy\.bars\)/)
  assert.match(engine, /attachSpy10gt20\(marketRegime, null\)/)
  assert.match(css, /\.qm-header-mobile-stats > \* \{[\s\S]*?min-width: 0/)
})
