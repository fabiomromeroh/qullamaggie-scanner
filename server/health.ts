/**
 * GET /api/health. Local status only: no Yahoo, Finnhub, or other upstream calls.
 * `commit` / `version` are set only when RENDER_GIT_COMMIT is already in the environment.
 */

export interface HealthScanCache {
  hasCache: boolean
  asOf: string | null
}

export interface HealthBody {
  ok: true
  uptimeSec: number
  /** Git commit from RENDER_GIT_COMMIT, when the host provided it. */
  commit?: string
  /** Same value as `commit`, when present. */
  version?: string
  scanCache: HealthScanCache
  breadth: { status: string }
}

export function buildHealthBody(
  uptimeSec: number,
  env: NodeJS.ProcessEnv,
  scanCache: HealthScanCache,
  breadthStatus: string,
): HealthBody {
  const commit = env.RENDER_GIT_COMMIT?.trim()
  const body: HealthBody = {
    ok: true,
    uptimeSec,
    scanCache: {
      hasCache: scanCache.hasCache,
      asOf: scanCache.asOf,
    },
    breadth: { status: breadthStatus },
  }
  if (commit) {
    body.commit = commit
    body.version = commit
  }
  return body
}
