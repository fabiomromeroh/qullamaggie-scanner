import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { KeyValueStore } from '../src/lib/persist.ts'
import {
  getDashboardIdeasSnapshot,
  publishDashboardIdeas,
  resetDashboardIdeasForTests,
  ensureDashboardIdeas,
} from '../src/lib/dashboardIdeas.ts'
import { resolvePulseIdea, type PulseLookupState } from '../src/lib/pulseIdea.ts'
import { USER_WATCHLIST_STORAGE_KEY } from '../src/lib/userWatchlistStore.ts'
import {
  getUserWatchlistState,
  pinUserWatchlist,
  removeUserWatchlist,
  resetUserWatchlistForTests,
  subscribeUserWatchlist,
  toggleUserWatchlist,
} from '../src/lib/userWatchlistLive.ts'
import type { TradingIdea } from '../src/types/index.ts'

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

function idea(ticker: string, name = ticker): TradingIdea {
  return { ticker, name } as TradingIdea
}

const idleLookup: PulseLookupState = { symbol: null, status: 'idle', idea: null }

test('two watchlist subscribers share one list and the v2 storage shape', () => {
  const store = memoryStore()
  resetUserWatchlistForTests(store)
  const first: string[][] = []
  const second: string[][] = []
  const unsubA = subscribeUserWatchlist(() => {
    first.push([...getUserWatchlistState().tickers])
  })
  const unsubB = subscribeUserWatchlist(() => {
    second.push([...getUserWatchlistState().tickers])
  })

  pinUserWatchlist('nvda')
  assert.deepEqual(getUserWatchlistState().tickers, ['NVDA'])
  assert.deepEqual(first.at(-1), ['NVDA'])
  assert.deepEqual(second.at(-1), ['NVDA'])

  toggleUserWatchlist('amd')
  assert.deepEqual(getUserWatchlistState().tickers, ['NVDA', 'AMD'])
  assert.deepEqual(first.at(-1), ['NVDA', 'AMD'])
  assert.deepEqual(second.at(-1), ['NVDA', 'AMD'])

  removeUserWatchlist('NVDA')
  assert.deepEqual(getUserWatchlistState().tickers, ['AMD'])
  assert.deepEqual(first.at(-1), ['AMD'])
  assert.deepEqual(second.at(-1), ['AMD'])

  const saved = JSON.parse(store.getItem(USER_WATCHLIST_STORAGE_KEY) ?? 'null') as {
    version: number
    tickers: string[]
  }
  assert.deepEqual(saved, { version: 2, tickers: ['AMD'] })
  assert.deepEqual(Object.keys(saved).sort(), ['tickers', 'version'])

  unsubA()
  unsubB()
  resetUserWatchlistForTests(null)
})

test('the watchlist hook reads the shared store instead of a private list', () => {
  const hook = readFileSync('src/hooks/useUserWatchlist.ts', 'utf8')
  assert.match(hook, /useSyncExternalStore/)
  assert.match(hook, /subscribeUserWatchlist/)
  assert.match(hook, /getUserWatchlistState/)
  assert.doesNotMatch(hook, /useState<UserWatchlistState>/)
})

test('a pulse ticker in the current scan uses that idea and ignores a failed lookup', () => {
  const scan = idea('NVDA', 'NVIDIA')
  const other = idea('NVDA', 'Not this one')
  const resolved = resolvePulseIdea({
    ticker: 'nvda',
    scanIdeas: [scan, idea('AMD')],
    scanStatus: 'ready',
    lookup: { symbol: 'NVDA', status: 'error', idea: other },
  })
  assert.equal(resolved.kind, 'scan')
  assert.equal(resolved.idea, scan)
  assert.equal(resolved.idea.name, 'NVIDIA')
})

test('a pulse ticker missing from the scan uses the lookup idea', () => {
  const looked = idea('AMD', 'Advanced Micro Devices')
  const resolved = resolvePulseIdea({
    ticker: 'amd',
    scanIdeas: [idea('NVDA')],
    scanStatus: 'ready',
    lookup: { symbol: 'AMD', status: 'ok', idea: looked },
  })
  assert.equal(resolved.kind, 'lookup')
  assert.equal(resolved.idea, looked)
})

test('a failed or missing lookup leaves the panel without invented metrics', () => {
  for (const status of ['not-found', 'error'] as const) {
    const resolved = resolvePulseIdea({
      ticker: 'ZZZZ',
      scanIdeas: [idea('NVDA')],
      scanStatus: 'ready',
      lookup: { symbol: 'ZZZZ', status, idea: null },
    })
    assert.equal(resolved.kind, 'unavailable')
    assert.equal(resolved.idea, null)
    assert.equal(Object.hasOwn(resolved, 'price'), false)
  }

  const waiting = resolvePulseIdea({
    ticker: 'AMD',
    scanIdeas: null,
    scanStatus: 'loading',
    lookup: idleLookup,
  })
  assert.equal(waiting.kind, 'loading')
  assert.equal(waiting.idea, null)
})

test('dashboard read feeds the scan list, and a lookup is the fallback when that read fails', async () => {
  const original = globalThis.fetch
  try {
    resetDashboardIdeasForTests()
    globalThis.fetch = (async () => ({
      status: 200,
      json: async () => ({ ideas: [idea('NVDA', 'NVIDIA'), { ticker: '' }, null] }),
    })) as unknown as typeof fetch
    await ensureDashboardIdeas()
    const snap = getDashboardIdeasSnapshot()
    assert.equal(snap.status, 'ready')
    assert.deepEqual(
      snap.ideas?.map((row) => row.ticker),
      ['NVDA'],
    )
    const fromScan = resolvePulseIdea({
      ticker: 'NVDA',
      scanIdeas: snap.ideas,
      scanStatus: 'ready',
      lookup: { symbol: 'NVDA', status: 'not-found', idea: null },
    })
    assert.equal(fromScan.kind, 'scan')
    assert.equal(fromScan.idea?.name, 'NVIDIA')

    const missing = resolvePulseIdea({
      ticker: 'AMD',
      scanIdeas: snap.ideas,
      scanStatus: 'ready',
      lookup: { symbol: 'AMD', status: 'not-found', idea: null },
    })
    assert.equal(missing.kind, 'unavailable')
    assert.equal(missing.idea, null)

    resetDashboardIdeasForTests()
    globalThis.fetch = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    await ensureDashboardIdeas()
    assert.equal(getDashboardIdeasSnapshot().status, 'error')
    const looked = idea('AMD', 'Advanced Micro Devices')
    const fromLookup = resolvePulseIdea({
      ticker: 'AMD',
      scanIdeas: null,
      scanStatus: 'error',
      lookup: { symbol: 'AMD', status: 'ok', idea: looked },
    })
    assert.equal(fromLookup.kind, 'lookup')
    assert.equal(fromLookup.idea, looked)
    const failed = resolvePulseIdea({
      ticker: 'AMD',
      scanIdeas: null,
      scanStatus: 'error',
      lookup: { symbol: 'AMD', status: 'error', idea: null },
    })
    assert.equal(failed.kind, 'unavailable')
    assert.equal(failed.idea, null)

    publishDashboardIdeas([idea('SMCI', 'Super Micro')], 'demo')
    const published = getDashboardIdeasSnapshot()
    assert.equal(published.status, 'ready')
    assert.equal(published.source, 'demo')
    const fromPublish = resolvePulseIdea({
      ticker: 'smci',
      scanIdeas: published.ideas,
      scanStatus: 'ready',
      lookup: idleLookup,
    })
    assert.equal(fromPublish.kind, 'scan')
    assert.equal(fromPublish.idea?.name, 'Super Micro')
  } finally {
    globalThis.fetch = original
    resetDashboardIdeasForTests()
  }
})

test('market pulse pins tickers and opens the scanner sheet without a scan list', () => {
  const pulse = readFileSync('src/modules/MarketPulseModule.tsx', 'utf8')
  const detail = readFileSync('src/components/pulse/PulseDetailSheet.tsx', 'utf8')
  const members = readFileSync('src/components/pulse/MemberList.tsx', 'utf8')
  const etf = readFileSync('src/components/pulse/EtfTable.tsx', 'utf8')
  const pin = readFileSync('src/components/WatchlistPinButton.tsx', 'utf8')
  const link = readFileSync('src/components/TickerModal.tsx', 'utf8')
  const sheet = readFileSync('src/components/SplitDetailSheet.tsx', 'utf8')
  const hook = readFileSync('src/hooks/usePulseIdea.ts', 'utf8')

  assert.match(pulse, /PulseDetailSheet/)
  assert.match(pulse, /useUserWatchlist/)
  assert.match(detail, /scanList=\{false\}/)
  assert.match(detail, /usePulseIdea/)
  assert.match(detail, /loadStoredScanFilters/)
  assert.match(detail, /useLiquidityFilters/)
  assert.match(detail, /groupRank=\{null\}/)
  assert.match(members, /WatchlistPinButton/)
  assert.match(etf, /WatchlistPinButton/)
  assert.match(pin, /aria-label=\{pinned \? 'Remove from watchlist' : 'Pin to watchlist'\}/)
  assert.match(pin, /stopPropagation/)
  assert.match(link, /e\.stopPropagation\(\)/)
  assert.match(sheet, /Metrics unavailable/)
  assert.match(sheet, /Loading metrics…/)
  assert.match(hook, /resolvePulseIdea/)
  assert.match(hook, /fetchIdeaBySymbol/)
  assert.match(hook, /ensureDashboardIdeas/)
  assert.match(hook, /peekClientIdeaLookup/)
})
