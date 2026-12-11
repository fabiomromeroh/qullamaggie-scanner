import { useEffect, useState, useSyncExternalStore } from 'react'
import { fetchIdeaBySymbol, IdeaLookupNotFoundError } from '../adapters/providers/liveFetch'
import {
  ensureDashboardIdeas,
  getDashboardIdeasSnapshot,
  subscribeDashboardIdeas,
} from '../lib/dashboardIdeas'
import { peekClientIdeaLookup, rememberClientIdeaLookup } from '../lib/ideaLookup'
import {
  findScanIdea,
  resolvePulseIdea,
  type PulseIdeaResolution,
  type PulseLookupState,
} from '../lib/pulseIdea'

export type PulseIdeaView = PulseIdeaResolution & { source: 'live' | 'demo' }

const IDLE_LOOKUP: PulseLookupState = { symbol: null, status: 'idle', idea: null }

function cachedLookup(symbol: string): PulseLookupState | null {
  const cached = peekClientIdeaLookup(symbol)
  if (!cached) return null
  return cached.ok
    ? { symbol, status: 'ok', idea: { ...cached.idea, outsideScan: true } }
    : { symbol, status: 'not-found', idea: null }
}

/**
 * Scan idea when the ticker is in the current dashboard list, otherwise
 * GET /api/market/idea/:symbol (same client cache as the scanner search lookup).
 */
export function usePulseIdea(ticker: string | null): PulseIdeaView {
  const snap = useSyncExternalStore(
    subscribeDashboardIdeas,
    getDashboardIdeasSnapshot,
    getDashboardIdeasSnapshot,
  )
  const key = ticker?.trim().toUpperCase() || null
  const [lookup, setLookup] = useState<PulseLookupState>(IDLE_LOOKUP)

  useEffect(() => {
    if (!key) return
    void ensureDashboardIdeas()
  }, [key])

  const scanSettled = snap.status === 'ready' || snap.status === 'error'
  const scanHit = snap.status === 'ready' && key ? findScanIdea(snap.ideas, key) : null

  useEffect(() => {
    if (!key || !scanSettled || scanHit) return
    if (peekClientIdeaLookup(key)) return
    const ac = new AbortController()
    let cancelled = false
    void fetchIdeaBySymbol(key, { signal: ac.signal })
      .then((body) => {
        rememberClientIdeaLookup(key, { ok: true, idea: body.idea })
        if (cancelled) return
        setLookup({
          symbol: key,
          status: 'ok',
          idea: { ...body.idea, outsideScan: true },
        })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        if (err instanceof Error && err.name === 'AbortError') return
        const notFound = err instanceof IdeaLookupNotFoundError
        if (notFound) rememberClientIdeaLookup(key, { ok: false })
        setLookup({
          symbol: key,
          status: notFound ? 'not-found' : 'error',
          idea: null,
        })
      })
    return () => {
      cancelled = true
      ac.abort()
    }
  }, [key, scanSettled, scanHit])

  if (!key) return { kind: 'loading', ticker: '', idea: null, source: 'live' }

  const scanStatus = snap.status === 'ready' || snap.status === 'error' ? snap.status : 'loading'
  const lookupForKey = lookup.symbol === key ? lookup : (cachedLookup(key) ?? IDLE_LOOKUP)
  const resolved = resolvePulseIdea({
    ticker: key,
    scanIdeas: snap.status === 'ready' ? snap.ideas : null,
    scanStatus,
    lookup: lookupForKey,
  })
  return { ...resolved, source: resolved.kind === 'scan' ? snap.source : 'live' }
}
