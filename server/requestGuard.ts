/**
 * Request safety for the production HTTP server.
 * Malformed percent-encoding must answer 400. A handler that throws, or a
 * middleware promise that rejects, must answer 5xx without leaving the process.
 */
import fs from 'node:fs'
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import path from 'node:path'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
}

/** One line, no stack. Shared by the request wrapper and the process hooks. */
export function logProcessFault(kind: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  console.error(`${kind}: ${(message.split('\n')[0] ?? kind).trim()}`)
}

/** `decodeURIComponent` result, or null when the path is not valid UTF-8 percent-encoding. */
export function safeDecodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return null
  }
}

/** Path and query/hash stripped. Empty becomes `/`. */
export function requestPathname(url: string): string {
  const noHash = url.split('#')[0] ?? ''
  const pathOnly = noHash.split('?')[0] ?? ''
  return pathOnly === '' ? '/' : pathOnly
}

/** True when `candidate` is `root` or a file inside it. Prefix tricks (`root-evil`) are outside. */
export function pathInsideRoot(root: string, candidate: string): boolean {
  const base = path.resolve(root)
  const target = path.resolve(candidate)
  if (target === base) return true
  const rel = path.relative(base, target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false
  return true
}

export type StaticResolution =
  | { kind: 'bad-request' }
  | { kind: 'forbidden' }
  | { kind: 'file'; filePath: string }
  | { kind: 'missing' }

/**
 * Map a raw request path onto a file under `distDir`.
 * `..` is resolved against that directory and rejected when it leaves.
 * A missing file is `missing` here; the server still falls back to index.html.
 */
export function resolveStatic(distDir: string, rawPathname: string): StaticResolution {
  const decoded = safeDecodePath(requestPathname(rawPathname))
  if (decoded == null) return { kind: 'bad-request' }
  let rel = decoded
  if (rel === '' || rel === '/') rel = '/index.html'
  const root = path.resolve(distDir)
  // Do not `path.normalize` first: on POSIX `/../etc/passwd` collapses to `/etc/passwd`
  // and would look like a file inside dist. Keep the `..` segments and resolve them.
  const pieces = rel.split(/[/\\]+/).filter((part) => part.length > 0)
  const resolved = path.resolve(root, ...pieces)
  if (!pathInsideRoot(root, resolved)) return { kind: 'forbidden' }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    let real = resolved
    try {
      real = fs.realpathSync(resolved)
    } catch {
      return { kind: 'forbidden' }
    }
    if (!pathInsideRoot(root, real)) return { kind: 'forbidden' }
    return { kind: 'file', filePath: real }
  }
  return { kind: 'missing' }
}

function canWrite(res: ServerResponse): boolean {
  return !res.headersSent && !res.writableEnded
}

function sendText(res: ServerResponse, status: number, body: string): void {
  if (!canWrite(res)) return
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(body)
}

export function sendJsonError(res: ServerResponse, status: number, error: string): void {
  if (!canWrite(res)) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ error }))
}

/** Bytes of hashed /assets files. dist is immutable for a deploy, so the first read sticks. */
const assetBytes = new Map<string, Buffer>()

export function clearStaticAssetCache(): void {
  assetBytes.clear()
}

function isAssetFile(distDir: string, filePath: string): boolean {
  const assetsRoot = path.resolve(distDir, 'assets')
  const target = path.resolve(filePath)
  return target !== assetsRoot && pathInsideRoot(assetsRoot, target)
}

/** Cache-Control for one file under dist. index.html is never immutable. */
export function staticCacheControl(distDir: string, filePath: string): string {
  if (path.basename(filePath) === 'index.html') return 'no-store'
  if (isAssetFile(distDir, filePath)) return 'public, max-age=31536000, immutable'
  return 'public, max-age=86400'
}

function readStaticBytes(distDir: string, filePath: string): Buffer {
  const memory = staticCacheControl(distDir, filePath).includes('immutable')
  if (memory) {
    const hit = assetBytes.get(filePath)
    if (hit) return hit
  }
  const data = fs.readFileSync(filePath)
  if (memory) assetBytes.set(filePath, data)
  return data
}

function sendFile(res: ServerResponse, distDir: string, filePath: string): void {
  const ext = path.extname(filePath).toLowerCase()
  const mime = MIME[ext] ?? 'application/octet-stream'
  const data = readStaticBytes(distDir, filePath)
  if (!canWrite(res)) return
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': staticCacheControl(distDir, filePath),
  })
  res.end(data)
}

/** Static files under dist, with the SPA index.html fallback. Never reads outside dist. */
export function serveStatic(res: ServerResponse, distDir: string, rawPathname: string): void {
  const resolved = resolveStatic(distDir, rawPathname)
  if (resolved.kind === 'bad-request') {
    sendText(res, 400, 'Bad request')
    return
  }
  if (resolved.kind === 'forbidden') {
    sendText(res, 403, 'Forbidden')
    return
  }
  if (resolved.kind === 'file') {
    sendFile(res, distDir, resolved.filePath)
    return
  }
  const indexPath = path.join(path.resolve(distDir), 'index.html')
  if (fs.existsSync(indexPath) && fs.statSync(indexPath).isFile()) {
    sendFile(res, distDir, indexPath)
    return
  }
  sendText(res, 404, 'Not found')
}

/**
 * Attach `.catch` to a middleware promise.
 * A rejection becomes 502 JSON when the response has not started.
 * A sync throw is left for {@link guardListener} (500).
 */
export function catchMiddleware(result: unknown, res: ServerResponse): void {
  if (!result || typeof (result as Promise<unknown>).then !== 'function') return
  void (result as Promise<unknown>).catch((err: unknown) => {
    logProcessFault('middleware', err)
    sendJsonError(res, 502, 'Bad gateway')
  })
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

/** Run `listener` and turn a throw or a rejected return value into 500 JSON. */
export function guardListener(listener: RequestListener): RequestListener {
  return (req, res) => {
    try {
      // RequestListener is typed as void, but an async listener still returns a promise.
      const result: unknown = listener(req, res)
      if (isThenable(result)) {
        void result.catch((err: unknown) => {
          logProcessFault('request', err)
          sendJsonError(res, 500, 'Internal server error')
        })
      }
    } catch (err) {
      logProcessFault('request', err)
      sendJsonError(res, 500, 'Internal server error')
    }
  }
}

export interface RequestListenerOptions {
  distDir: string
  host?: string
  port?: number
  /**
   * Return true when the request was an API route.
   * Middleware promises must be passed through {@link catchMiddleware}.
   */
  handleApi?: (req: IncomingMessage, res: ServerResponse, url: URL, pathname: string) => boolean
}

/** Production request listener: API dispatch, then static files, never throws out. */
export function createRequestListener(opts: RequestListenerOptions): RequestListener {
  return guardListener((req, res) => {
    const headerHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : ''
    const base = `http://${headerHost || `${opts.host ?? '127.0.0.1'}:${opts.port ?? 80}`}`
    let url: URL
    try {
      url = new URL(req.url ?? '/', base)
    } catch {
      sendText(res, 400, 'Bad request')
      return
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    if (opts.handleApi?.(req, res, url, pathname)) return
    // Unknown API paths must not fall through to the SPA shell.
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      sendJsonError(res, 404, 'Not found')
      return
    }
    serveStatic(res, opts.distDir, req.url ?? '/')
  })
}
