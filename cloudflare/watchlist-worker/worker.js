/**
 * Qullamaggie scanner watchlist sync worker.
 *
 * Bindings (configured on Cloudflare, never committed):
 *   WATCHLIST  KV namespace. Keys: "watchlist", "scan-snapshot:groups",
 *              "scan-snapshot:themes", "scan-snapshot:breadth"
 *   SYNC_TOKEN secret: the Bearer token the scanner server presents
 *
 *   GET  /watchlist  -> { tickers: string[], updatedAt: string | null }
 *   PUT  /watchlist  body { tickers: string[] } -> same shape (updatedAt = now)
 *
 *   GET  /scan-snapshot?source=groups|themes|breadth -> stored JSON, or 404
 *   PUT  /scan-snapshot?source=groups|themes|breadth -> { ok, source, bytes, savedAt }
 *        Body is the raw JSON (up to 10 MB). Rejected with 413 above that.
 *        Same Bearer auth as /watchlist. No extra bindings.
 *        groups and themes are scan caches. breadth is the breadth snapshot.
 *        /watchlist and groups|themes responses are unchanged.
 */
const KEY = 'watchlist'
const CAP = 200
const SYMBOL_RE = /^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/
export const SCAN_SNAPSHOT_MAX_BYTES = 10 * 1024 * 1024
const SNAPSHOT_SOURCES = new Set(['groups', 'themes', 'breadth'])

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

/** Constant-time comparison of two secrets (compares fixed-length SHA-256 digests). */
async function tokenMatches(presented, expected) {
  const [a, b] = await Promise.all([digest(presented), digest(expected)])
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function clean(raw) {
  if (!Array.isArray(raw)) return null
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const t = item.trim().replace(/^\$/, '').toUpperCase()
    if (!SYMBOL_RE.test(t) || seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= CAP) break
  }
  return out
}

function byteLength(text) {
  return new TextEncoder().encode(text).length
}

function snapshotKey(source) {
  return `scan-snapshot:${source}`
}

async function handleWatchlist(request, env) {
  if (request.method === 'GET') {
    const stored = await env.WATCHLIST.get(KEY, 'json')
    return json({
      tickers: clean(stored && stored.tickers) ?? [],
      updatedAt: stored && typeof stored.updatedAt === 'string' ? stored.updatedAt : null,
    })
  }
  if (request.method === 'PUT') {
    const text = await request.text()
    if (text.length > 16_384) return json({ error: 'Body too large' }, 413)
    let body
    try {
      body = JSON.parse(text)
    } catch {
      return json({ error: 'Invalid JSON' }, 400)
    }
    const tickers = clean(body && body.tickers)
    if (!tickers) return json({ error: 'tickers must be an array' }, 400)
    const updatedAt = new Date().toISOString()
    await env.WATCHLIST.put(KEY, JSON.stringify({ version: 2, tickers, updatedAt }))
    return json({ tickers, updatedAt })
  }
  return json({ error: 'Method not allowed' }, 405)
}

async function handleSnapshot(request, env, url) {
  const source = url.searchParams.get('source')
  if (!SNAPSHOT_SOURCES.has(source)) return json({ error: 'Invalid source' }, 400)
  if (request.method === 'GET') {
    const stored = await env.WATCHLIST.get(snapshotKey(source), 'text')
    if (stored == null) return json({ error: 'Not found' }, 404)
    return new Response(stored, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  }
  if (request.method === 'PUT') {
    const declared = Number(request.headers.get('Content-Length'))
    if (Number.isFinite(declared) && declared > SCAN_SNAPSHOT_MAX_BYTES) {
      return json({ error: 'Body too large' }, 413)
    }
    const text = await request.text()
    const bytes = byteLength(text)
    if (bytes > SCAN_SNAPSHOT_MAX_BYTES) return json({ error: 'Body too large' }, 413)
    try {
      JSON.parse(text)
    } catch {
      return json({ error: 'Invalid JSON' }, 400)
    }
    await env.WATCHLIST.put(snapshotKey(source), text)
    return json({ ok: true, source, bytes, savedAt: new Date().toISOString() })
  }
  return json({ error: 'Method not allowed' }, 405)
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '')
    if (path !== '/watchlist' && path !== '/scan-snapshot') return json({ error: 'Not found' }, 404)
    if (!env.SYNC_TOKEN || !env.WATCHLIST) return json({ error: 'Worker not configured' }, 500)
    const auth = request.headers.get('Authorization') ?? ''
    if (!(await tokenMatches(auth, 'Bearer ' + env.SYNC_TOKEN))) return json({ error: 'Unauthorized' }, 401)
    if (path === '/watchlist') return handleWatchlist(request, env)
    return handleSnapshot(request, env, url)
  },
}
