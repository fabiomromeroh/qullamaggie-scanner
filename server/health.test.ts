import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildHealthBody } from './health.ts'
import { breadthJobStatus } from './breadthJob.ts'
import { createRequestListener } from './requestGuard.ts'
import { getScanRuntimeStatus } from './scanCache.ts'

test('health body reports uptime, scan cache, and breadth without inventing a commit', () => {
  const plain = buildHealthBody(12, {}, { hasCache: false, asOf: null }, 'idle')
  assert.deepEqual(plain, {
    ok: true,
    uptimeSec: 12,
    scanCache: { hasCache: false, asOf: null },
    breadth: { status: 'idle' },
  })
  assert.equal('commit' in plain, false)
  assert.equal('version' in plain, false)

  const stamped = buildHealthBody(3, { RENDER_GIT_COMMIT: ' abc123 ' }, { hasCache: true, asOf: '2026-12-13T15:27:00.000Z' }, 'running')
  assert.equal(stamped.commit, 'abc123')
  assert.equal(stamped.version, 'abc123')
  assert.equal(stamped.scanCache.hasCache, true)
  assert.equal(stamped.scanCache.asOf, '2026-12-13T15:27:00.000Z')
  assert.equal(stamped.breadth.status, 'running')
  assert.equal(breadthJobStatus(), 'idle')
})

test('GET /api/health is local JSON and does not start breadth or read upstream', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'qs-health-'))
  const dist = path.join(root, 'dist')
  mkdirSync(dist)
  writeFileSync(path.join(dist, 'index.html'), 'INDEX')
  const server = http.createServer(
    createRequestListener({
      distDir: dist,
      handleApi(_req, res, _url, pathname) {
        if (pathname !== '/api/health') return false
        const scan = getScanRuntimeStatus()
        const body = buildHealthBody(
          Math.round(process.uptime()),
          process.env,
          { hasCache: scan.hasCache, asOf: scan.cacheAsOf },
          breadthJobStatus(),
        )
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(body))
        return true
      },
    }),
  )
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') reject(new Error('no port'))
      else resolve(addr.port)
    })
  })
  try {
    const health = await new Promise<{ status: number; body: string; cache: string | undefined }>((resolve, reject) => {
      http
        .get({ hostname: '127.0.0.1', port, path: '/api/health' }, (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
              cache: res.headers['cache-control'],
            })
          })
        })
        .on('error', reject)
    })
    assert.equal(health.status, 200)
    assert.equal(health.cache, 'no-store')
    const json = JSON.parse(health.body) as {
      ok: boolean
      uptimeSec: number
      scanCache: { hasCache: boolean; asOf: string | null }
      breadth: { status: string }
    }
    assert.equal(json.ok, true)
    assert.equal(typeof json.uptimeSec, 'number')
    assert.equal(typeof json.scanCache.hasCache, 'boolean')
    assert.equal(json.breadth.status, 'idle')
    assert.notEqual(health.body, 'INDEX')

    const prod = readFileSync('server/prod.ts', 'utf8')
    const healthSrc = readFileSync('server/health.ts', 'utf8')
    const healthAt = prod.indexOf("pathname === '/api/health'")
    assert.ok(healthAt > 0)
    const slice = prod.slice(healthAt, healthAt + 900)
    assert.match(slice, /buildHealthBody/)
    assert.match(slice, /breadthJobStatus/)
    assert.match(slice, /getScanRuntimeStatus/)
    assert.match(healthSrc, /RENDER_GIT_COMMIT/)
    assert.doesNotMatch(slice, /getBreadth\(/)
    assert.doesNotMatch(slice, /maybeRefreshBreadth/)
    assert.doesNotMatch(slice, /fetch\(/)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
