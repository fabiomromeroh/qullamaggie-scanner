/**
 * Production server for Render (and similar hosts).
 * Serves Vite dist/ and exposes /api/market/* (Finnhub→Yahoo→Stooq cascade).
 * Binds process.env.PORT || 5173 on 0.0.0.0 (Render requirement).
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGroupsMiddleware } from './finvizGroups.ts'
import { startGroupWarmup } from './groupWarmup.ts'
import { startScanPrecompute } from './scanPrecompute.ts'
import { createPulseMiddleware } from './marketPulse.ts'
import { startPulseWarmup } from './pulseWarmup.ts'
import { createTickerMiddleware } from './tickerDetail.ts'
import { breadthJobStatus, createBreadthMiddleware } from './breadthJob.ts'
import { buildHealthBody } from './health.ts'
import { getScanRuntimeStatus } from './scanCache.ts'
import { createWatchlistMiddleware } from './watchlistStore.ts'
import {
  createMarketMiddleware,
  getFinnhubKey,
  startBackgroundScanIfNeeded,
} from './marketProxy.ts'
import {
  catchMiddleware,
  createRequestListener,
  logProcessFault,
  sendJsonError,
} from './requestGuard.ts'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

function projectRoot(): string {
  // Bundled to server/prod.mjs → parent is repo root
  return path.resolve(__dirname, '..')
}

function loadEnvFrom(root: string): void {
  const envPath = path.join(root, '.env')
  if (!fs.existsSync(envPath)) return
  const text = fs.readFileSync(envPath, 'utf8')
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) process.env[key] = val
  }
}

async function main(): Promise<void> {
  process.on('unhandledRejection', (err) => {
    logProcessFault('unhandledRejection', err)
  })
  process.on('uncaughtException', (err) => {
    logProcessFault('uncaughtException', err)
  })

  const root = projectRoot()
  process.chdir(root)
  loadEnvFrom(root)

  const distDir = path.join(root, 'dist')
  if (!fs.existsSync(distDir)) {
    console.error(`Missing dist folder at ${distDir} — run npm run build first`)
    process.exit(1)
  }

  const market = createMarketMiddleware()
  const groupsMw = createGroupsMiddleware()
  const pulseMw = createPulseMiddleware()
  const tickerMw = createTickerMiddleware()
  const breadthMw = createBreadthMiddleware()
  const watchlistMw = createWatchlistMiddleware()
  const host = '0.0.0.0'
  const port = Number(process.env.PORT) || 5173

  const server = http.createServer(
    createRequestListener({
      distDir,
      host,
      port,
      handleApi(req, res, url, pathname) {
        const method = (req.method ?? 'GET').toUpperCase()
        if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
          let scanCache: { hasCache: boolean; asOf: string | null } = { hasCache: false, asOf: null }
          try {
            const scan = getScanRuntimeStatus()
            scanCache = { hasCache: scan.hasCache, asOf: scan.cacheAsOf }
          } catch (err) {
            logProcessFault('health', err)
          }
          const body = buildHealthBody(Math.round(process.uptime()), process.env, scanCache, breadthJobStatus())
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(method === 'HEAD' ? undefined : JSON.stringify(body))
          return true
        }
        if (
          pathname !== '/api/groups' &&
          !pathname.startsWith('/api/groups/') &&
          !pathname.startsWith('/api/pulse/') &&
          !pathname.startsWith('/api/ticker/') &&
          pathname !== '/api/watchlist' &&
          pathname !== '/api/breadth' &&
          !pathname.startsWith('/api/breadth/') &&
          !url.pathname.startsWith('/api/market')
        ) {
          return false
        }
        const handler = pathname.startsWith('/api/groups')
          ? groupsMw
          : pathname.startsWith('/api/pulse/')
            ? pulseMw
            : pathname.startsWith('/api/ticker/')
              ? tickerMw
              : pathname.startsWith('/api/breadth')
                ? breadthMw
                : pathname === '/api/watchlist'
                  ? watchlistMw
                  : market
        catchMiddleware(
          handler(
            req,
            {
              get statusCode() {
                return res.statusCode
              },
              set statusCode(v: number) {
                res.statusCode = v
              },
              setHeader: (k: string, v: string) => {
                res.setHeader(k, v)
              },
              end: (body?: string) => {
                res.end(body)
              },
            },
            () => {
              sendJsonError(res, 404, 'Not found')
            },
          ),
          res,
        )
        return true
      },
    }),
  )

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })

  const keyPresent = Boolean(getFinnhubKey())
  startBackgroundScanIfNeeded()
  startGroupWarmup()
  startPulseWarmup()
  startScanPrecompute()

  console.log(
    JSON.stringify({
      ready: true,
      url: `http://${host}:${port}/`,
      host,
      port,
      finnhubKeyPresent: keyPresent,
      dist: distDir,
      root,
    }),
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
