import { useEffect, useState } from 'react'
import type { ThemesResponse } from '../lib/themePerformance'
import type { GroupPeriod } from '../types'

const IDLE_MS = 5 * 60 * 1000
const COMPUTING_MS = 3_000
const ERROR_MS = 15_000

/**
 * Poll `GET /api/market/themes`. While the server is still filling member
 * returns, poll every few seconds. Otherwise match the groups panel cadence.
 */
export function useThemePerformance(period: GroupPeriod, enabled: boolean) {
  const [data, setData] = useState<ThemesResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fetchedKey, setFetchedKey] = useState<string | null>(null)
  const requestKey = enabled ? period : null
  const loading = requestKey != null && fetchedKey !== requestKey

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const load = async () => {
      try {
        const res = await fetch(`/api/market/themes?period=${encodeURIComponent(period)}`)
        let body: ThemesResponse & { error?: string } | null = null
        try {
          body = (await res.json()) as ThemesResponse & { error?: string }
        } catch {
          body = null
        }
        if (cancelled) return
        if (!res.ok || !body || !Array.isArray(body.themes)) {
          setError(body?.error || `HTTP ${res.status}`)
          setFetchedKey(period)
          timer = setTimeout(() => void load(), ERROR_MS)
          return
        }
        setData(body)
        setError(body.error ?? null)
        setFetchedKey(period)
        timer = setTimeout(() => void load(), body.computing ? COMPUTING_MS : IDLE_MS)
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'themes request failed')
        setFetchedKey(period)
        timer = setTimeout(() => void load(), ERROR_MS)
      }
    }

    void load()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [period, enabled])

  return {
    data: data?.period === period ? data : null,
    loading,
    error: fetchedKey === requestKey ? error : null,
  }
}
