/**
 * Decide whether the dashboard keeps its "scanning" state after it reads the
 * dashboard payload. Pure so the refresh/poll flow can be tested without React.
 *
 * A refresh POST only asks the server to rescan. The dashboard read that follows
 * still returns the previous cache, so a successful read is not proof the scan
 * finished. The scan-status endpoint is the authority.
 */

export interface ScanStatusLike {
  scanning?: boolean
  hasCache?: boolean
  cacheAsOf?: string | null
  cacheAgeMs?: number | null
  lastError?: string | null
}

export type FollowPhase =
  /** Nothing to follow. */
  | 'idle'
  /** A refresh was sent (or the page loaded while the server was scanning). */
  | 'following'

export interface DashboardReadOutcome {
  /** Dashboard payload loaded and usable. */
  ok: boolean
  /** Dashboard read said the server is still scanning (202 cold start). */
  scanning: boolean
}

export type AfterDashboardRead =
  | { scanning: true; phase: 'following' }
  | { scanning: false; phase: 'idle'; replaceData: true }

/**
 * After `loadDashboardData()` returns.
 * `refreshRequested`: this reload sent a refresh POST.
 * `statusScanning`: server status says a scan is running, or null when the status read failed.
 */
export function afterDashboardRead(input: {
  phase: FollowPhase
  refreshRequested: boolean
  outcome: DashboardReadOutcome
  statusScanning: boolean | null
}): AfterDashboardRead {
  if (input.outcome.scanning) return { scanning: true, phase: 'following' }
  if (input.refreshRequested) {
    // Only a definite "not scanning" from the status endpoint ends the follow.
    if (input.statusScanning === false) return { scanning: false, phase: 'idle', replaceData: true }
    return { scanning: true, phase: 'following' }
  }
  if (input.statusScanning === true) return { scanning: true, phase: 'following' }
  if (input.phase === 'following') {
    if (input.statusScanning === null && input.outcome.ok) {
      // Status unreadable: keep following, the poll loop retries and is capped.
      return { scanning: true, phase: 'following' }
    }
  }
  return { scanning: false, phase: 'idle', replaceData: true }
}

export type PollDecision =
  | { kind: 'continue' }
  | { kind: 'load-results' }
  | { kind: 'failed'; message: string | null }
  | { kind: 'empty' }
  | { kind: 'capped' }

/** One poll of the status endpoint while following a scan. */
export function decidePoll(input: {
  status: ScanStatusLike | null
  elapsedMs: number
  capMs: number
}): PollDecision {
  if (input.elapsedMs >= input.capMs) return { kind: 'capped' }
  const status = input.status
  if (!status) return { kind: 'continue' }
  if (status.scanning) return { kind: 'continue' }
  const hasCache = Boolean(status.hasCache || (status.cacheAsOf && status.cacheAgeMs != null))
  if (status.lastError) return { kind: 'failed', message: status.lastError }
  if (hasCache) return { kind: 'load-results' }
  return { kind: 'empty' }
}
