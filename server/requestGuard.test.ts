import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  catchMiddleware,
  createRequestListener,
  logProcessFault,
  requestPathname,
  resolveStatic,
  safeDecodePath,
} from './requestGuard.ts'

const SECRET = 'TOP-SECRET-OUTSIDE-DIST'

function get(port: number, urlPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method: 'GET' },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') reject(new Error('no port'))
      else resolve(addr.port)
    })
  })
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

test('safeDecodePath decodes normal paths and rejects malformed percent sequences', () => {
  assert.equal(safeDecodePath('/index.html'), '/index.html')
  assert.equal(safeDecodePath('/foo%20bar'), '/foo bar')
  assert.equal(safeDecodePath('/assets/app%2Ejs'), '/assets/app.js')
  assert.equal(safeDecodePath('/%E0%A4%A'), null)
  assert.equal(safeDecodePath('/%'), null)
  assert.equal(safeDecodePath('/%ZZ'), null)
  assert.equal(requestPathname('/%E0%A4%A?x=1'), '/%E0%A4%A')
})

test('path traversal is forbidden and never leaves dist', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'qs-guard-'))
  const dist = path.join(root, 'dist')
  try {
    mkdirSync(dist)
    writeFileSync(path.join(root, 'secret.txt'), SECRET)
    writeFileSync(path.join(dist, 'index.html'), 'INDEX')
    writeFileSync(path.join(dist, 'app.js'), 'JS')

    for (const raw of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/../etc/passwd',
      '/%2e%2e/x',
      '/foo/../../secret.txt',
    ]) {
      const resolved = resolveStatic(dist, raw)
      if (resolved.kind === 'file') {
        assert.equal(readFileSync(resolved.filePath, 'utf8').includes(SECRET), false, raw)
      }
      assert.equal(resolved.kind, 'forbidden', raw)
    }
    const index = resolveStatic(dist, '/index.html')
    assert.equal(index.kind, 'file')
    if (index.kind === 'file') {
      assert.equal(readFileSync(index.filePath, 'utf8'), 'INDEX')
      assert.equal(index.filePath.startsWith(dist + path.sep), true)
    }
    const js = resolveStatic(dist, '/app%2Ejs')
    assert.equal(js.kind, 'file')
    assert.equal(resolveStatic(dist, '/%E0%A4%A').kind, 'bad-request')
    assert.equal(resolveStatic(dist, '/missing').kind, 'missing')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('logProcessFault is one line and does not exit', () => {
  const errors: string[] = []
  const orig = console.error
  console.error = (line?: unknown) => {
    errors.push(String(line))
  }
  try {
    logProcessFault('unhandledRejection', new Error('boom\nstack line'))
    assert.deepEqual(errors, ['unhandledRejection: boom'])
    assert.equal(errors[0]?.includes('\n'), false)
  } finally {
    console.error = orig
  }
})

test('the real listener answers 400 for a bad URL, then still serves the next request', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'qs-guard-http-'))
  const dist = path.join(root, 'dist')
  mkdirSync(dist)
  writeFileSync(path.join(root, 'secret.txt'), SECRET)
  writeFileSync(path.join(dist, 'index.html'), 'INDEX')
  writeFileSync(path.join(dist, 'app.js'), 'JS')

  const errors: string[] = []
  const orig = console.error
  console.error = (line?: unknown) => {
    errors.push(String(line))
  }

  const server = http.createServer(
    createRequestListener({
      distDir: dist,
      handleApi(req, res) {
        const pathname = requestPathname(req.url ?? '/')
        if (pathname === '/throw') throw new Error('handler blew up')
        if (pathname === '/reject') {
          catchMiddleware(Promise.reject(new Error('middleware rejected')), res)
          return true
        }
        return false
      },
    }),
  )

  try {
    const port = await listen(server)

    const bad = await get(port, '/%E0%A4%A')
    assert.equal(bad.status, 400)
    assert.match(bad.body, /Bad request/)

    const home = await get(port, '/')
    assert.equal(home.status, 200)
    assert.equal(home.body, 'INDEX')

    const file = await get(port, '/app.js')
    assert.equal(file.status, 200)
    assert.equal(file.body, 'JS')

    for (const raw of ['/../etc/passwd', '/%2e%2e/x', '/../secret.txt', '/%2e%2e/secret.txt']) {
      const blocked = await get(port, raw)
      assert.ok(blocked.status === 403 || blocked.status === 404, `${raw} -> ${blocked.status}`)
      assert.equal(blocked.body.includes(SECRET), false)
      assert.notEqual(blocked.body, SECRET)
    }

    const spa = await get(port, '/scanner')
    assert.equal(spa.status, 200)
    assert.equal(spa.body, 'INDEX')

    const thrown = await get(port, '/throw')
    assert.equal(thrown.status, 500)
    assert.deepEqual(JSON.parse(thrown.body), { error: 'Internal server error' })

    const rejected = await get(port, '/reject')
    assert.equal(rejected.status, 502)
    assert.deepEqual(JSON.parse(rejected.body), { error: 'Bad gateway' })

    const again = await get(port, '/')
    assert.equal(again.status, 200)
    assert.equal(again.body, 'INDEX')

    assert.ok(errors.length >= 2)
    assert.ok(errors.every((line) => !line.includes('\n')))
  } finally {
    console.error = orig
    await close(server)
    rmSync(root, { recursive: true, force: true })
  }
})

test('prod.ts installs process fault hooks and does not exit on unhandledRejection', () => {
  const prod = readFileSync(path.join(process.cwd(), 'server/prod.ts'), 'utf8')
  assert.match(prod, /process\.on\('unhandledRejection'/)
  assert.match(prod, /process\.on\('uncaughtException'/)
  assert.match(prod, /logProcessFault\('unhandledRejection'/)
  assert.equal(prod.includes('process.exit'), true)
  const rejection = prod.slice(prod.indexOf("process.on('unhandledRejection'"))
  const nextHook = rejection.indexOf("process.on('uncaughtException'")
  assert.equal(rejection.slice(0, nextHook).includes('process.exit'), false)
})
