/**
 * Latest GET /api/market/dashboard idea list for this tab.
 * The scanner publishes the payload it already holds. Market Pulse reads
 * that list and only fetches when nothing has been published yet.
 * The fetch sends the saved source and period, same as the scanner.
 */
import { fetchDashboardCache } from '../adapters/providers/liveFetch'
import type { TradingIdea } from '../types'

export type DashboardIdeasStatus = 'empty' | 'loading' | 'ready' | 'error'

export interface DashboardIdeasSnapshot {
  ideas: readonly TradingIdea[] | null
  status: DashboardIdeasStatus
  source: 'live' | 'demo'
}

type Listener = () => void

let ideas: readonly TradingIdea[] | null = null
let status: DashboardIdeasStatus = 'empty'
let source: 'live' | 'demo' = 'live'
let version = 0
let inflight: Promise<void> | null = null
let snapshot: DashboardIdeasSnapshot = { ideas, status, source }
const listeners = new Set<Listener>()

function emit(): void {
  snapshot = { ideas, status, source }
  for (const listener of listeners) listener()
}

export function subscribeDashboardIdeas(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getDashboardIdeasSnapshot(): DashboardIdeasSnapshot {
  return snapshot
}

export function publishDashboardIdeas(
  next: readonly TradingIdea[],
  nextSource: 'live' | 'demo' = 'live',
): void {
  if (status === 'ready' && ideas === next && source === nextSource) return
  version += 1
  ideas = next
  source = nextSource
  status = 'ready'
  emit()
}

function ideasFromBody(body: unknown): TradingIdea[] {
  if (!body || typeof body !== 'object') return []
  const raw = (body as { ideas?: unknown }).ideas
  if (!Array.isArray(raw)) return []
  const out: TradingIdea[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const ticker = (row as { ticker?: unknown }).ticker
    if (typeof ticker !== 'string' || !ticker.trim()) continue
    out.push(row as TradingIdea)
  }
  return out
}

/** Read-only dashboard fetch. A publish that lands first is kept. */
export function ensureDashboardIdeas(): Promise<void> {
  if (status === 'ready') return Promise.resolve()
  if (inflight) return inflight
  const started = version
  status = 'loading'
  emit()
  inflight = fetchDashboardCache()
    .then((result) => {
      if (version !== started) return
      ideas = result.kind === 'ready' ? ideasFromBody(result.body) : []
      source = 'live'
      status = 'ready'
      emit()
    })
    .catch(() => {
      if (version !== started) return
      ideas = null
      status = 'error'
      emit()
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function resetDashboardIdeasForTests(): void {
  version += 1
  ideas = null
  source = 'live'
  status = 'empty'
  inflight = null
  emit()
}
