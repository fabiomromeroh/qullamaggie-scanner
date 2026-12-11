import { useCallback, useEffect, useState } from 'react'
import type { ThemesResponse } from '../lib/themePerformance'
import type { GroupPeriod } from '../types'

const IDLE_MS = 5 * 60 * 1000
const COMPUTING_MS = 3_000
const ERROR_MS = 15_000

/**
 * Poll `GET /api/market/themes`. While the server is still filling member
 * returns, poll every few seconds. Otherwise match the groups panel cadence.
 * `reload` fetches immediately and restarts that cadence. Callers that ignore
 * it (Leading Themes) keep the previous poll behaviour.
 */
export function useThemePerformance(period: GroupPeriod, enabled: boolean) {
  const [data, setData] = useState<ThemesResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fetchedKey, setFetchedKey] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const requestKey = enabled ? period : null
  const loading = (requestKey != null && fetchedKey !== requestKey) || (enabled && refreshing)

  const reload = useCallback(() => {
    if (!enabled) return
    setRefreshing(true)
    setReloadNonce((n) => n + 1)
  }, [enabled])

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
      } finally {
        if (!cancelled) setRefreshing(false)
      }
    }

    void load()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [period, enabled, reloadNonce])

  return {
    data: data?.period === period ? data : null,
    loading,
    error: fetchedKey === requestKey ? error : null,
    reload,
  }
}
