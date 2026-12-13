import assert from 'node:assert/strict'
import { test } from 'node:test'
import worker, { SCAN_SNAPSHOT_MAX_BYTES } from '../cloudflare/watchlist-worker/worker.js'

interface FakeKv {
  get(key: string, type?: string): Promise<unknown>
  put(key: string, value: string): Promise<void>
  dump(): Map<string, string>
}

function fakeKv(): FakeKv {
  const map = new Map<string, string>()
  return {
    dump: () => map,
    async get(key: string, type?: string) {
      const value = map.get(key)
      if (value == null) return null
      if (type === 'json') return JSON.parse(value) as unknown
      return value
    },
    async put(key: string, value: string) {
      map.set(key, value)
    },
  }
}

function envFor(kv: FakeKv, token: string | undefined = 'secret') {
  return { SYNC_TOKEN: token, WATCHLIST: kv }
}

async function call(
  kv: FakeKv,
  url: string,
  init?: { method?: string; body?: string; token?: string | null },
  token: string | undefined = 'secret',
) {
  const headers = new Headers()
  if (init?.token !== null) headers.set('Authorization', `Bearer ${init?.token ?? 'secret'}`)
  if (init?.body != null) headers.set('Content-Type', 'application/json')
  const res = await worker.fetch(
    new Request(url, { method: init?.method ?? 'GET', headers, body: init?.body }),
    envFor(kv, token),
  )
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, text, json, type: res.headers.get('Content-Type') }
}

test('scan snapshot requires the same bearer token and rejects bad sources', async () => {
  const kv = fakeKv()
  const missing = await call(kv, 'https://w.dev/scan-snapshot?source=groups', { token: null })
  assert.equal(missing.status, 401)
  const wrong = await call(kv, 'https://w.dev/scan-snapshot?source=groups', { token: 'nope' })
  assert.equal(wrong.status, 401)
  const bad = await call(kv, 'https://w.dev/scan-snapshot?source=yahoo')
  assert.equal(bad.status, 400)
  assert.deepEqual(bad.json, { error: 'Invalid source' })
  const missingSource = await call(kv, 'https://w.dev/scan-snapshot')
  assert.equal(missingSource.status, 400)
  const post = await call(kv, 'https://w.dev/scan-snapshot?source=groups', { method: 'POST', body: '{}' })
  assert.equal(post.status, 405)
})

test('PUT stores the raw body and GET returns it unchanged', async () => {
  const kv = fakeKv()
  const raw = '{\n  "asOf": "2026-12-10T21:12:00.000Z",\n  "ideas": [{"ticker":"AAA"}]\n}\n'
  const put = await call(kv, 'https://w.dev/scan-snapshot?source=groups', { method: 'PUT', body: raw })
  assert.equal(put.status, 200)
  const saved = put.json as { ok: boolean; source: string; bytes: number; savedAt: string }
  assert.equal(saved.ok, true)
  assert.equal(saved.source, 'groups')
  assert.equal(saved.bytes, new TextEncoder().encode(raw).length)
  assert.equal(Number.isNaN(Date.parse(saved.savedAt)), false)
  assert.equal(kv.dump().get('scan-snapshot:groups'), raw)

  const got = await call(kv, 'https://w.dev/scan-snapshot?source=groups')
  assert.equal(got.status, 200)
  assert.match(got.type ?? '', /application\/json/)
  assert.equal(got.text, raw)

  const themes = await call(kv, 'https://w.dev/scan-snapshot?source=themes')
  assert.equal(themes.status, 404)
  assert.deepEqual(themes.json, { error: 'Not found' })
})

test('snapshot body over 10 MB is 413 and invalid JSON is 400', async () => {
  const kv = fakeKv()
  const over = await call(kv, 'https://w.dev/scan-snapshot?source=themes', {
    method: 'PUT',
    body: 'x'.repeat(SCAN_SNAPSHOT_MAX_BYTES + 1),
  })
  assert.equal(over.status, 413)
  assert.equal(kv.dump().size, 0)

  const bad = await call(kv, 'https://w.dev/scan-snapshot?source=themes', { method: 'PUT', body: '{' })
  assert.equal(bad.status, 400)
  assert.equal(kv.dump().size, 0)

  const wrapper = '{"ok":true,"pad":"'
  const tail = '"}'
  const pad = SCAN_SNAPSHOT_MAX_BYTES - wrapper.length - tail.length
  const exact = `${wrapper}${'a'.repeat(pad)}${tail}`
  assert.equal(new TextEncoder().encode(exact).length, SCAN_SNAPSHOT_MAX_BYTES)
  const atLimit = await call(kv, 'https://w.dev/scan-snapshot?source=themes', { method: 'PUT', body: exact })
  assert.equal(atLimit.status, 200)
  assert.equal((atLimit.json as { bytes: number }).bytes, SCAN_SNAPSHOT_MAX_BYTES)
})

test('source=breadth uses scan-snapshot:breadth, the same cap, and does not touch groups', async () => {
  const kv = fakeKv()
  const raw = '{"version":1,"generatedAt":"2026-12-10T19:48:51.301Z","rows":[{"date":"2026-12-09"}]}\n'
  const put = await call(kv, 'https://w.dev/scan-snapshot?source=breadth', { method: 'PUT', body: raw })
  assert.equal(put.status, 200)
  const saved = put.json as { ok: boolean; source: string; bytes: number; savedAt: string }
  assert.equal(saved.ok, true)
  assert.equal(saved.source, 'breadth')
  assert.equal(saved.bytes, new TextEncoder().encode(raw).length)
  assert.equal(Number.isNaN(Date.parse(saved.savedAt)), false)
  assert.equal(kv.dump().get('scan-snapshot:breadth'), raw)

  const got = await call(kv, 'https://w.dev/scan-snapshot?source=breadth')
  assert.equal(got.status, 200)
  assert.equal(got.text, raw)
  assert.match(got.type ?? '', /application\/json/)

  const groups = await call(kv, 'https://w.dev/scan-snapshot?source=groups')
  assert.equal(groups.status, 404)
  assert.deepEqual(groups.json, { error: 'Not found' })

  const over = await call(kv, 'https://w.dev/scan-snapshot?source=breadth', {
    method: 'PUT',
    body: 'x'.repeat(SCAN_SNAPSHOT_MAX_BYTES + 1),
  })
  assert.equal(over.status, 413)
  assert.equal(kv.dump().get('scan-snapshot:breadth'), raw)
  assert.equal(kv.dump().has('scan-snapshot:groups'), false)

  const unauth = await call(kv, 'https://w.dev/scan-snapshot?source=breadth', { token: null })
  assert.equal(unauth.status, 401)
})

test('watchlist routes stay the same when snapshots share the namespace', async () => {
  const kv = fakeKv()
  const putList = await call(kv, 'https://w.dev/watchlist', {
    method: 'PUT',
    body: JSON.stringify({ tickers: ['aapl', '$msft', 'AAPL'] }),
  })
  assert.equal(putList.status, 200)
  assert.deepEqual((putList.json as { tickers: string[] }).tickers, ['AAPL', 'MSFT'])
  assert.equal(typeof (putList.json as { updatedAt: string }).updatedAt, 'string')

  await call(kv, 'https://w.dev/scan-snapshot?source=groups', {
    method: 'PUT',
    body: JSON.stringify({ asOf: '2026-12-10T21:12:00.000Z', ideas: [{ ticker: 'NVDA' }] }),
  })

  const got = await call(kv, 'https://w.dev/watchlist')
  assert.equal(got.status, 200)
  assert.deepEqual(got.json, {
    tickers: ['AAPL', 'MSFT'],
    updatedAt: (putList.json as { updatedAt: string }).updatedAt,
  })
  assert.equal(kv.dump().has('watchlist'), true)
  assert.equal(kv.dump().has('scan-snapshot:groups'), true)

  const unauth = await call(kv, 'https://w.dev/watchlist', { token: 'nope' })
  assert.equal(unauth.status, 401)
  const missing = await call(kv, 'https://w.dev/nope')
  assert.equal(missing.status, 404)
  const huge = await call(kv, 'https://w.dev/watchlist', { method: 'PUT', body: 'x'.repeat(16_385) })
  assert.equal(huge.status, 413)
})
