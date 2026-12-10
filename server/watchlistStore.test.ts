import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createWatchlistMiddleware,
  createWorkerBackend,
  parseSnapshot,
  readWatchlistConfig,
  type FetchLike,
  type WatchlistBackend,
} from './watchlistStore.ts'

function memoryBackend(initial: string[] = [], updatedAt: string | null = null) {
  let snap = { tickers: initial, updatedAt }
  const writes: string[][] = []
  const backend: WatchlistBackend = {
    read: async () => ({ ...snap }),
    write: async (tickers) => {
      writes.push(tickers)
      snap = { tickers, updatedAt: '2026-01-01T00:00:00.000Z' }
      return { ...snap }
    },
  }
  return { backend, writes }
}

async function call(
  mw: ReturnType<typeof createWatchlistMiddleware>,
  method: string,
  body?: unknown,
  url = '/api/watchlist',
) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Object.assign(
    (async function* () {
      for (const c of chunks) yield c
    })(),
    { url, method },
  )
  const out = { status: 0, body: '', nexted: false }
  const res = {
    statusCode: 200,
    setHeader() {},
    end(b?: string) {
      out.status = this.statusCode
      out.body = b ?? ''
    },
  }
  await mw(req, res, () => {
    out.nexted = true
  })
  return { ...out, json: out.body ? JSON.parse(out.body) : null }
}

test('readWatchlistConfig needs both env vars and an https url', () => {
  assert.equal(readWatchlistConfig({}), null)
  assert.equal(readWatchlistConfig({ WATCHLIST_SYNC_URL: 'https://x.dev/watchlist' }), null)
  assert.equal(readWatchlistConfig({ WATCHLIST_SYNC_TOKEN: 't' }), null)
  assert.equal(readWatchlistConfig({ WATCHLIST_SYNC_URL: 'http://x.dev/watchlist', WATCHLIST_SYNC_TOKEN: 't' }), null)
  assert.equal(readWatchlistConfig({ WATCHLIST_SYNC_URL: 'not a url', WATCHLIST_SYNC_TOKEN: 't' }), null)
  assert.deepEqual(
    readWatchlistConfig({ WATCHLIST_SYNC_URL: ' https://x.dev/watchlist ', WATCHLIST_SYNC_TOKEN: ' t ' }),
    { url: 'https://x.dev/watchlist', token: 't' },
  )
})

test('parseSnapshot normalises tickers and rejects wrong shapes', () => {
  assert.deepEqual(parseSnapshot({ tickers: ['aapl', '$msft', 'bad!!', 'AAPL'], updatedAt: 'x' }), {
    tickers: ['AAPL', 'MSFT'],
    updatedAt: 'x',
  })
  assert.deepEqual(parseSnapshot({ tickers: [] }), { tickers: [], updatedAt: null })
  assert.throws(() => parseSnapshot(null))
  assert.throws(() => parseSnapshot({ tickers: 'AAPL' }))
})

test('unconfigured backend degrades gracefully (GET and PUT)', async () => {
  const mw = createWatchlistMiddleware({ env: {} })
  const get = await call(mw, 'GET')
  assert.equal(get.status, 200)
  assert.deepEqual(get.json, { configured: false, tickers: [], updatedAt: null })
  const put = await call(mw, 'PUT', { tickers: ['AAPL'] })
  assert.equal(put.status, 200)
  assert.equal(put.json.configured, false)
})

test('GET returns the stored list and flags configured', async () => {
  const { backend } = memoryBackend(['AAPL', 'NVDA'], '2026-01-01T00:00:00.000Z')
  const res = await call(createWatchlistMiddleware({ backend }), 'GET')
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, { configured: true, tickers: ['AAPL', 'NVDA'], updatedAt: '2026-01-01T00:00:00.000Z' })
})

test('PUT normalises, dedupes and caps before writing', async () => {
  const { backend, writes } = memoryBackend()
  const mw = createWatchlistMiddleware({ backend })
  const res = await call(mw, 'PUT', { tickers: ['aapl', ' $nvda ', 'AAPL', 'nope!', 'brk.b'] })
  assert.equal(res.status, 200)
  assert.deepEqual(writes[0], ['AAPL', 'NVDA', 'BRK.B'])
  assert.deepEqual(res.json.tickers, ['AAPL', 'NVDA', 'BRK.B'])

  const many = Array.from({ length: 260 }, (_, i) => {
    let s = ''
    let x = i
    do {
      s = String.fromCharCode(65 + (x % 26)) + s
      x = Math.floor(x / 26) - 1
    } while (x >= 0)
    return s.padEnd(2, 'A').slice(0, 3)
  })
  await call(mw, 'POST', { tickers: many })
  assert.ok(writes[1]!.length <= 200)
})

test('PUT can store an empty list (clear)', async () => {
  const { backend, writes } = memoryBackend(['AAPL'])
  const res = await call(createWatchlistMiddleware({ backend }), 'PUT', { tickers: [] })
  assert.equal(res.status, 200)
  assert.deepEqual(writes, [[]])
})

test('PUT rejects bad bodies and oversize payloads', async () => {
  const { backend, writes } = memoryBackend()
  const mw = createWatchlistMiddleware({ backend })
  assert.equal((await call(mw, 'PUT', 'not json')).status, 400)
  assert.equal((await call(mw, 'PUT', { tickers: 'AAPL' })).status, 400)
  assert.equal((await call(mw, 'PUT', {})).status, 400)
  assert.equal((await call(mw, 'PUT', { tickers: ['A'.repeat(20_000)] })).status, 413)
  assert.equal(writes.length, 0)
})

test('other paths fall through and other methods are refused', async () => {
  const mw = createWatchlistMiddleware({ backend: null })
  assert.equal((await call(mw, 'GET', undefined, '/api/other')).nexted, true)
  assert.equal((await call(mw, 'DELETE')).status, 405)
  assert.equal((await call(mw, 'GET', undefined, '/api/watchlist/')).status, 200)
})

test('backend failure answers 502 without leaking details', async () => {
  const backend: WatchlistBackend = {
    read: async () => {
      throw new Error('secret-token-123 exploded')
    },
    write: async () => {
      throw new Error('secret-token-123 exploded')
    },
  }
  const mw = createWatchlistMiddleware({ backend })
  const origError = console.error
  console.error = () => {}
  try {
    const get = await call(mw, 'GET')
    const put = await call(mw, 'PUT', { tickers: ['AAPL'] })
    assert.equal(get.status, 502)
    assert.equal(put.status, 502)
    assert.ok(!get.body.includes('secret-token-123'))
  } finally {
    console.error = origError
  }
})

test('worker backend sends the bearer token and parses replies', async () => {
  const seen: Array<{ url: string; method?: string; auth?: string; body?: string }> = []
  const fetchImpl: FetchLike = async (url, init) => {
    seen.push({ url, method: init?.method, auth: init?.headers?.Authorization, body: init?.body })
    return { ok: true, status: 200, json: async () => ({ tickers: ['aapl'], updatedAt: 'u' }) }
  }
  const backend = createWorkerBackend({ url: 'https://w.dev/watchlist', token: 'tok' }, fetchImpl)
  assert.deepEqual(await backend.read(), { tickers: ['AAPL'], updatedAt: 'u' })
  await backend.write(['nvda', 'NVDA'])
  assert.equal(seen[0]!.auth, 'Bearer tok')
  assert.equal(seen[1]!.method, 'PUT')
  assert.equal(seen[1]!.body, JSON.stringify({ tickers: ['NVDA'] }))
})

test('worker backend rejects non-2xx replies', async () => {
  const fetchImpl: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) })
  const backend = createWorkerBackend({ url: 'https://w.dev/watchlist', token: 'tok' }, fetchImpl)
  await assert.rejects(backend.read(), /HTTP 401/)
})

test('middleware wires env vars to the worker backend', async () => {
  let called = ''
  const fetchImpl: FetchLike = async (url) => {
    called = url
    return { ok: true, status: 200, json: async () => ({ tickers: ['TSLA'], updatedAt: null }) }
  }
  const mw = createWatchlistMiddleware({
    env: { WATCHLIST_SYNC_URL: 'https://w.dev/watchlist', WATCHLIST_SYNC_TOKEN: 't' },
    fetchImpl,
  })
  const res = await call(mw, 'GET')
  assert.equal(called, 'https://w.dev/watchlist')
  assert.deepEqual(res.json, { configured: true, tickers: ['TSLA'], updatedAt: null })
})
