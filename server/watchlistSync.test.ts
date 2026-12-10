import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { KeyValueStore } from '../src/lib/persist.ts'
import {
  decideSync,
  loadSyncMeta,
  pushWatchlist,
  syncWatchlist,
  WATCHLIST_SYNC_META_KEY,
  type SyncFetch,
} from '../src/lib/watchlistSync.ts'

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k)! : null),
    setItem: (k, v) => {
      data.set(k, v)
    },
    removeItem: (k) => {
      data.delete(k)
    },
  }
}

/** Fake /api/watchlist server shared by several "devices". */
function fakeServer(opts: { configured?: boolean; tickers?: string[]; updatedAt?: string | null } = {}) {
  const state = {
    configured: opts.configured ?? true,
    tickers: opts.tickers ?? [],
    updatedAt: opts.updatedAt ?? null,
    puts: [] as string[][],
    fail: false,
  }
  const fetchImpl: SyncFetch = async (_url, init) => {
    if (state.fail) throw new Error('offline')
    if (!state.configured) return { ok: true, status: 200, json: async () => ({ configured: false, tickers: [], updatedAt: null }) }
    if (init?.method === 'PUT') {
      state.tickers = (JSON.parse(init.body!) as { tickers: string[] }).tickers
      state.puts.push(state.tickers)
      state.updatedAt = 'T' + state.puts.length
    }
    return { ok: true, status: 200, json: async () => ({ configured: true, tickers: state.tickers, updatedAt: state.updatedAt }) }
  }
  return { state, fetchImpl }
}

test('decideSync: first sync with empty remote pushes local (migration)', () => {
  const d = decideSync(['AAPL', 'NVDA'], { configured: true, tickers: [], updatedAt: null }, { synced: false, dirty: false })
  assert.deepEqual(d, { action: 'push', tickers: ['AAPL', 'NVDA'] })
})

test('decideSync: first sync unions remote and local instead of wiping either', () => {
  const d = decideSync(['LCLX', 'AAPL'], { configured: true, tickers: ['AAPL', 'RMT'], updatedAt: 'T1' }, { synced: false, dirty: false })
  assert.deepEqual(d, { action: 'push', tickers: ['AAPL', 'RMT', 'LCLX'] })
})

test('decideSync: first sync, local subset of remote adopts remote', () => {
  const d = decideSync(['AAPL'], { configured: true, tickers: ['AAPL', 'NVDA'], updatedAt: 'T1' }, { synced: false, dirty: false })
  assert.deepEqual(d, { action: 'adopt', tickers: ['AAPL', 'NVDA'] })
})

test('decideSync: synced device follows remote, including a deliberate clear', () => {
  const meta = { synced: true, dirty: false }
  assert.deepEqual(decideSync(['AAPL'], { configured: true, tickers: ['AAPL', 'NVDA'], updatedAt: 'T2' }, meta), {
    action: 'adopt',
    tickers: ['AAPL', 'NVDA'],
  })
  assert.deepEqual(decideSync(['AAPL'], { configured: true, tickers: [], updatedAt: 'T2' }, meta), { action: 'adopt', tickers: [] })
  assert.deepEqual(decideSync(['AAPL'], { configured: true, tickers: ['AAPL'], updatedAt: 'T2' }, meta), { action: 'keep' })
})

test('decideSync: a never-written remote does not wipe a synced device', () => {
  const d = decideSync(['AAPL'], { configured: true, tickers: [], updatedAt: null }, { synced: true, dirty: false })
  assert.deepEqual(d, { action: 'push', tickers: ['AAPL'] })
})

test('decideSync: unsent local edits are pushed, not overwritten', () => {
  const d = decideSync(['AAPL', 'NEW'], { configured: true, tickers: ['AAPL'], updatedAt: 'T2' }, { synced: true, dirty: true })
  assert.deepEqual(d, { action: 'push', tickers: ['AAPL', 'NEW'] })
})

test('sync: empty remote + local tickers uploads local and keeps local', async () => {
  const server = fakeServer()
  const store = memoryStore()
  const res = await syncWatchlist(['AAPL', 'NVDA'], server.fetchImpl, store)
  assert.equal(res.status, 'ok')
  assert.deepEqual(res.tickers, ['AAPL', 'NVDA'])
  assert.deepEqual(server.state.tickers, ['AAPL', 'NVDA'])
  assert.deepEqual(loadSyncMeta(store), { synced: true, dirty: false })
})

test('sync: non-empty remote replaces local once synced', async () => {
  const server = fakeServer({ tickers: ['TSLA'], updatedAt: 'T9' })
  const store = memoryStore()
  store.setItem(WATCHLIST_SYNC_META_KEY, JSON.stringify({ synced: true, dirty: false }))
  const res = await syncWatchlist(['AAPL'], server.fetchImpl, store)
  assert.deepEqual(res.tickers, ['TSLA'])
  assert.equal(server.state.puts.length, 0)
})

test('sync: unconfigured backend degrades gracefully and never writes', async () => {
  const server = fakeServer({ configured: false })
  const store = memoryStore()
  const res = await syncWatchlist(['AAPL'], server.fetchImpl, store)
  assert.deepEqual(res, { status: 'unconfigured', tickers: ['AAPL'] })
  assert.deepEqual(loadSyncMeta(store), { synced: false, dirty: false })
  assert.equal(await pushWatchlist(['AAPL'], server.fetchImpl, store), 'deferred')
})

test('sync: network failure keeps local untouched', async () => {
  const server = fakeServer({ tickers: ['TSLA'], updatedAt: 'T1' })
  server.state.fail = true
  const res = await syncWatchlist(['AAPL'], server.fetchImpl, memoryStore())
  assert.deepEqual(res, { status: 'error', tickers: ['AAPL'] })
})

test('sync: HTTP error keeps local untouched', async () => {
  const fetchImpl: SyncFetch = async () => ({ ok: false, status: 502, json: async () => ({}) })
  assert.deepEqual(await syncWatchlist(['AAPL'], fetchImpl, memoryStore()), { status: 'error', tickers: ['AAPL'] })
})

test('push: before the first sync only marks dirty (never overwrites remote)', async () => {
  const server = fakeServer({ tickers: ['RMT'], updatedAt: 'T1' })
  const store = memoryStore()
  assert.equal(await pushWatchlist(['LCL'], server.fetchImpl, store), 'deferred')
  assert.equal(server.state.puts.length, 0)
  assert.deepEqual(loadSyncMeta(store), { synced: false, dirty: true })
  const res = await syncWatchlist(['LCL'], server.fetchImpl, store)
  assert.deepEqual(res.tickers, ['RMT', 'LCL'])
  assert.deepEqual(server.state.tickers, ['RMT', 'LCL'])
})

test('push: after a sync every mutation is sent to the server', async () => {
  const server = fakeServer()
  const store = memoryStore()
  await syncWatchlist([], server.fetchImpl, store)
  assert.equal(await pushWatchlist(['AAPL'], server.fetchImpl, store), 'ok')
  assert.equal(await pushWatchlist(['AAPL', 'NVDA'], server.fetchImpl, store), 'ok')
  assert.equal(await pushWatchlist([], server.fetchImpl, store), 'ok') // clear
  assert.equal(await pushWatchlist(['AAPL', 'NVDA'], server.fetchImpl, store), 'ok') // undo
  assert.deepEqual(server.state.puts, [['AAPL'], ['AAPL', 'NVDA'], [], ['AAPL', 'NVDA']])
  assert.deepEqual(loadSyncMeta(store), { synced: true, dirty: false })
})

test('push: a failed push stays dirty and the next sync retries it', async () => {
  const server = fakeServer({ tickers: ['AAPL'], updatedAt: 'T1' })
  const store = memoryStore()
  await syncWatchlist(['AAPL'], server.fetchImpl, store)
  server.state.fail = true
  assert.equal(await pushWatchlist(['AAPL', 'NVDA'], server.fetchImpl, store), 'error')
  assert.deepEqual(loadSyncMeta(store), { synced: true, dirty: true })
  server.state.fail = false
  const res = await syncWatchlist(['AAPL', 'NVDA'], server.fetchImpl, store)
  assert.deepEqual(res.tickers, ['AAPL', 'NVDA'])
  assert.deepEqual(server.state.tickers, ['AAPL', 'NVDA'])
  assert.deepEqual(loadSyncMeta(store), { synced: true, dirty: false })
})

test('two devices: phone pins, desktop with its own legacy list sees all of it', async () => {
  const server = fakeServer()
  const phone = memoryStore()
  const desktop = memoryStore()
  // phone pinned names offline last night, first sync uploads them
  await syncWatchlist(['PHNA', 'PHNB'], server.fetchImpl, phone)
  // desktop has its own older local list; it merges instead of wiping the phone's pins
  const d = await syncWatchlist(['DSK'], server.fetchImpl, desktop)
  assert.deepEqual(d.tickers, ['PHNA', 'PHNB', 'DSK'])
  // phone picks the union up on its next sync
  const p = await syncWatchlist(['PHNA', 'PHNB'], server.fetchImpl, phone)
  assert.deepEqual(p.tickers, ['PHNA', 'PHNB', 'DSK'])
  // desktop unpins one; phone follows
  await pushWatchlist(['PHNB', 'DSK'], server.fetchImpl, desktop)
  const p2 = await syncWatchlist(p.tickers, server.fetchImpl, phone)
  assert.deepEqual(p2.tickers, ['PHNB', 'DSK'])
})

test('two devices: a clear on one device clears the other (not resurrected)', async () => {
  const server = fakeServer()
  const a = memoryStore()
  const b = memoryStore()
  await syncWatchlist(['AAPL'], server.fetchImpl, a)
  await syncWatchlist(['AAPL'], server.fetchImpl, b)
  await pushWatchlist([], server.fetchImpl, a)
  const res = await syncWatchlist(['AAPL'], server.fetchImpl, b)
  assert.deepEqual(res.tickers, [])
  assert.deepEqual(server.state.tickers, [])
})
