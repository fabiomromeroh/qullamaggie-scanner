import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { loadDashboardData } from '../adapters/marketData'
import { fetchScanStatus, requestScanRefresh } from '../adapters/providers/liveFetch'
import {
  applyClearGroup,
  applyFilterChange,
  applyFilterReset,
  applyShowAllGroup,
  cloneIdeaFilters,
  loadStoredScanFilters,
  passesFilters,
  saveStoredScanFilters,
  selectVisibleIdeas,
} from '../lib/ideaFilters'
import { GROUP_PERIODS, isGroupPeriod, isGroupSlug } from '../lib/groupPeriod'
import { selectGroupViewRows } from '../lib/groupView'
import { resetLiquidityFilters, useLiquidityFilters } from '../lib/liquidityFilters'
import { formatScanProgressBanner } from '../lib/scanProgress'
import { afterDashboardRead, decidePoll, type FollowPhase } from '../lib/scanFollowState'
import type { ScanProgress } from '../lib/scanProgress'
import { loadScanPeriod, loadScanSource, saveScanSource, SCAN_PERIOD_KEY, type ScanSource } from '../lib/scanSource'
import { publishDashboardIdeas } from '../lib/dashboardIdeas'
import {
  dashboardWhileScanning,
  loadDashboardSnapshot,
  saveDashboardSnapshot,
  type ShownOrigin,
} from '../lib/dashboardSnapshotStore'
import type { KeyValueStore } from '../lib/persist'
import { scanResultSourceName } from '../lib/scanResultsLabel'
import { reconcileScanSource, sourceMismatchNotice } from '../lib/scanSourceSync'
import { useEffectiveThemeFilters } from '../lib/themeCatalog'
import { resetThemeFilters } from '../lib/themeFilters'
import type {
  DashboardData,
  GroupPeriod,
  GroupStocksResponse,
  IdeaFilters,
} from '../types'
import { DEFAULT_FILTERS, GROUP_VIEW_DEFAULT_FILTERS } from '../types'
import { useGroups } from './useGroups'
import { useTickerLookup } from './useTickerLookup'
import { useUserWatchlist } from './useUserWatchlist'

const PERIOD_SCAN_DEBOUNCE_MS = 400
/** One themes scan waits on the server (cap 120s) and then scores. Keep polling through that. */
const THEME_POLL_CAP_MS = 8 * 60 * 1000

function readStoredPeriod(): GroupPeriod {
  return loadScanPeriod(browserStore())
}

function readStoredScanSource(): ScanSource {
  try {
    if (typeof localStorage === 'undefined') return 'groups'
    return loadScanSource(localStorage)
  } catch {
    return 'groups'
  }
}

function errorText(value: unknown, status: number): string {
  if (value && typeof value === 'object' && 'error' in value) {
    const message = (value as { error?: unknown }).error
    if (typeof message === 'string' && message.trim()) return message
  }
  return status ? `HTTP ${status}` : 'group request failed'
}

function isGroupStocksResponse(value: unknown): value is GroupStocksResponse {
  if (!value || typeof value !== 'object') return false
  const body = value as Partial<GroupStocksResponse>
  return (
    (body.source === 'finviz' || body.source === 'snapshot') &&
    typeof body.slug === 'string' &&
    typeof body.label === 'string' &&
    typeof body.period === 'string' &&
    isGroupPeriod(body.period) &&
    typeof body.fetchedAt === 'string' &&
    typeof body.stale === 'boolean' &&
    Array.isArray(body.ideas) &&
    Array.isArray(body.failed) &&
    typeof body.parsedCount === 'number' &&
    body.finvizPerf != null &&
    typeof body.finvizPerf === 'object'
  )
}

const SCAN_POLL_MS = 3000
const SCAN_POLL_CAP_MS = 3 * 60 * 1000
const CATALYST_BACKOFF_MS = [4000, 8000, 12000, 20000, 30000, 45000]

function browserStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function readBootSnapshot(): DashboardData | null {
  const store = browserStore()
  if (!store) return null
  try {
    return loadDashboardSnapshot(store, readStoredScanSource(), readStoredPeriod())?.payload ?? null
  } catch {
    return null
  }
}

export function useDashboard() {
  const [bootData] = useState<DashboardData | null>(() => readBootSnapshot())

  const [data, setData] = useState<DashboardData | null>(bootData)
  const [loading, setLoading] = useState(!bootData)
  const [error, setError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(Boolean(bootData))
  const [savedOnDevice, setSavedOnDevice] = useState(Boolean(bootData))
  const [scanMessage, setScanMessage] = useState<string | null>(null)
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null)
  const [mode, setMode] = useState<'live' | 'demo'>('live')
  const [scanFilters, setScanFilters] = useState<IdeaFilters>(() => loadStoredScanFilters())
  const [groupFilters, setGroupFilters] = useState<IdeaFilters>(() =>
    cloneIdeaFilters(GROUP_VIEW_DEFAULT_FILTERS),
  )
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null)
  const [period, setPeriodState] = useState<GroupPeriod>(readStoredPeriod)
  const [scanSource, setScanSourceState] = useState<ScanSource>(readStoredScanSource)
  const [groupRetry, setGroupRetry] = useState(0)
  const [groupStocks, setGroupStocks] = useState<{
    slug: string
    period: GroupPeriod
    error: string | null
    data: GroupStocksResponse | null
  } | null>(null)
  const groupReq = useRef(0)
  const [catalystAttempt, setCatalystAttempt] = useState(0)
  const [groupCatalystPoll, setGroupCatalystPoll] = useState(0)

  const userWatchlist = useUserWatchlist()
  const { filters: liquidity } = useLiquidityFilters()
  const themeFilters = useEffectiveThemeFilters()
  const { payload: groupsPayload, loading: groupsFetchLoading } = useGroups()
  const pollStartedAt = useRef<number | null>(null)
  const periodRef = useRef<GroupPeriod>(period)
  const dataRef = useRef<DashboardData | null>(bootData)
  const originRef = useRef<ShownOrigin>(bootData ? 'device' : null)
  const sourceRef = useRef<ScanSource>(scanSource)
  /**
   * One restore after the first settled load. Dashboard and status requests
   * already send the saved source and period. This still corrects a payload
   * whose rows are the other source (legacy cache, or a failed switch).
   */
  const sourceRestoreTried = useRef(false)
  const modeRef = useRef<'live' | 'demo'>(mode)
  const periodRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 'following' from a refresh POST (or a load while the server scans) until the server finishes. */
  const followPhase = useRef<FollowPhase>('idle')
  const reloadRef = useRef<
    (opts?: {
      refreshScan?: boolean
      soft?: boolean
      period?: GroupPeriod
      source?: ScanSource
      /** Source switches only. Refresh and period changes always scan. */
      reuse?: boolean
    }) => Promise<void>
  >(async () => undefined)

  const rememberOrigin = (next: ShownOrigin) => {
    originRef.current = next
    setSavedOnDevice(next === 'device')
  }

  const readSaved = (): DashboardData | null => {
    const store = browserStore()
    if (!store) return null
    try {
      return loadDashboardSnapshot(store, sourceRef.current, periodRef.current)?.payload ?? null
    } catch {
      return null
    }
  }

  const showKept = (kept: { data: DashboardData | null; origin: ShownOrigin }) => {
    dataRef.current = kept.data
    setData(kept.data)
    rememberOrigin(kept.origin)
    if (!kept.data) setSelectedTicker(null)
  }

  /** Server scanning flag, or null when the status read failed. */
  const readServerScanning = async (): Promise<boolean | null> => {
    try {
      const status = await fetchScanStatus({
        source: sourceRef.current,
        period: periodRef.current,
      })
      return Boolean(status.scanning)
    } catch {
      return null
    }
  }

  const reload = useCallback(
    async (opts?: {
      refreshScan?: boolean
      soft?: boolean
      period?: GroupPeriod
      source?: ScanSource
      reuse?: boolean
    }) => {
      let refreshRequested = false
      if (opts?.refreshScan && periodRefreshTimer.current) {
        clearTimeout(periodRefreshTimer.current)
        periodRefreshTimer.current = null
      }
      if (!opts?.soft) setLoading(true)
      if (!opts?.soft) setError(null)
      // Initial page load reads cache only. Explicit Refresh asks the server to rescan.
      if (opts?.refreshScan) {
        const scanPeriod = opts.period ?? periodRef.current
        const activeSource = opts.source ?? sourceRef.current
        const periodLabel = GROUP_PERIODS[scanPeriod].label
        setScanning(true)
        setScanProgress(null)
        setScanMessage(
          activeSource === 'themes'
            ? `Scanning ${periodLabel} leading themes…`
            : `Scanning ${periodLabel} leading groups…`,
        )
        if (pollStartedAt.current == null) pollStartedAt.current = Date.now()
        followPhase.current = 'following'
        refreshRequested = true
        try {
          // Source switches may activate a warm slot. Refresh and period changes always scan.
          const body = opts?.reuse
            ? await requestScanRefresh(scanPeriod, activeSource, { reuse: true })
            : await requestScanRefresh(scanPeriod, activeSource)
          if (body?.status === 'error') {
            const message = body.error?.trim() || 'Scan failed'
            followPhase.current = 'idle'
            setScanning(false)
            setScanProgress(null)
            setScanMessage(null)
            setError(message)
            if (!opts?.soft) setLoading(false)
            pollStartedAt.current = null
            return
          }
          // served-cached already activated the slot. Load that dashboard below.
          if (body?.status === 'already-scanning') {
            // Another scan holds the lock. Follow it until it finishes.
            if (!opts?.soft) setLoading(false)
            await new Promise((r) => setTimeout(r, 300))
          } else if (body?.status !== 'served-cached') {
            await new Promise((r) => setTimeout(r, 300))
          }
        } catch {
          // The cache read below reports the real problem. The source sync effect
          // reverts the toggle if the rows did not switch.
        }
      }
      const result = await loadDashboardData({
        source: opts?.source ?? sourceRef.current,
        period: opts?.period ?? periodRef.current,
      })
      modeRef.current = result.mode
      setMode(result.mode)
      if (result.ok) {
        dataRef.current = result.data
        setData(result.data)
        rememberOrigin('server')
        setError(null)
        if (result.mode === 'live') saveDashboardSnapshot(browserStore(), result.data)
        // The dashboard read returns the previous cache while a refresh runs, so it
        // does not prove the scan finished. Ask the status endpoint.
        // Also on first load: a boot scan can be running while the previous cache is served.
        const needsStatus = true
        const statusScanning = needsStatus ? await readServerScanning() : null
        const next = afterDashboardRead({
          phase: followPhase.current,
          refreshRequested,
          outcome: { ok: true, scanning: false },
          statusScanning,
        })
        followPhase.current = next.phase
        if (next.scanning) {
          setScanning(true)
          if (pollStartedAt.current == null) pollStartedAt.current = Date.now()
        } else {
          setScanning(false)
          setScanProgress(null)
          setScanMessage(null)
          pollStartedAt.current = null
        }
      } else if (result.scanning) {
        // Cold start: keep the last rows (server or this device). The full-page
        // scoring state is only for when there is nothing to show.
        const kept = dashboardWhileScanning({
          onScreen: dataRef.current,
          onScreenOrigin: originRef.current,
          saved: readSaved(),
        })
        showKept(kept)
        setError(null)
        setScanning(true)
        followPhase.current = 'following'
        setScanMessage(result.error || 'Scanning US market…')
        if (pollStartedAt.current == null) {
          pollStartedAt.current = Date.now()
        }
      } else if (!opts?.refreshScan) {
        const kept = dashboardWhileScanning({
          onScreen: originRef.current === 'server' ? null : dataRef.current,
          onScreenOrigin: originRef.current === 'server' ? null : originRef.current,
          saved: readSaved(),
        })
        if (kept.data && kept.origin === 'device') {
          showKept(kept)
          setError(null)
          setScanning(true)
          followPhase.current = 'following'
          setScanMessage('Refreshing…')
          if (pollStartedAt.current == null) pollStartedAt.current = Date.now()
        } else {
          showKept({ data: null, origin: null })
          setError(result.error)
          followPhase.current = 'idle'
          setScanning(false)
          setScanProgress(null)
          setScanMessage(null)
          pollStartedAt.current = null
        }
      } else {
        showKept({ data: null, origin: null })
        setError(result.error)
        followPhase.current = 'idle'
        setScanning(false)
        setScanProgress(null)
        setScanMessage(null)
        pollStartedAt.current = null
      }
      if (!opts?.soft) setLoading(false)
    },
    [],
  )

  reloadRef.current = reload

  useEffect(() => {
    // Device rows are already on screen. Don't flip the page into a blocking load.
    if (bootData && pollStartedAt.current == null) pollStartedAt.current = Date.now()
    void reload(bootData ? { soft: true } : undefined)
  }, [reload, bootData])

  // Poll scan status while warming; cap ~3 min then surface a clear retry.
  useEffect(() => {
    if (!scanning) return

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const tick = async () => {
      if (cancelled) return
      const started = pollStartedAt.current ?? Date.now()
      if (pollStartedAt.current == null) pollStartedAt.current = started
      const elapsed = Date.now() - started
      const waitCap = sourceRef.current === 'themes' ? THEME_POLL_CAP_MS : SCAN_POLL_CAP_MS

      if (elapsed >= waitCap) {
        if (periodRefreshTimer.current) {
          clearTimeout(periodRefreshTimer.current)
          periodRefreshTimer.current = null
        }
        followPhase.current = 'idle'
        setScanning(false)
        setScanProgress(null)
        setScanMessage(null)
        setError(
          sourceRef.current === 'themes'
            ? 'Theme scan is taking longer than expected. Click Retry if the results do not update.'
            : 'Market scan is taking longer than expected. Click Retry — the server may still be warming on a free-tier cold start.',
        )
        pollStartedAt.current = null
        return
      }

      try {
        const status = await fetchScanStatus({
          source: sourceRef.current,
          period: periodRef.current,
        })
        if (cancelled) return
        if (status.hasCache && originRef.current !== 'server') {
          await reloadRef.current({ soft: true })
          if (cancelled) return
        }
        const decision = decidePoll({ status, elapsedMs: 0, capMs: Number.POSITIVE_INFINITY })
        if (decision.kind === 'load-results') {
          followPhase.current = 'idle'
          await reloadRef.current()
          return
        }
        if (decision.kind === 'failed') {
          if (periodRefreshTimer.current) {
            clearTimeout(periodRefreshTimer.current)
            periodRefreshTimer.current = null
          }
          followPhase.current = 'idle'
          setScanning(false)
          setScanProgress(null)
          setScanMessage(null)
          setError(decision.message ?? 'Scan failed')
          pollStartedAt.current = null
          return
        }
        if (decision.kind === 'empty') {
          followPhase.current = 'idle'
          setScanning(false)
          setScanProgress(null)
          setScanMessage(null)
          setError('Scan finished but cache is still empty. Click Retry to try again.')
          pollStartedAt.current = null
          return
        }
        if (status.scanning) {
          setScanProgress(status.progress ?? null)
          const banner = formatScanProgressBanner(status.progress, status.stage1Count)
          setScanMessage(
            banner ??
              (status.stage1Count != null
                ? `Scanning US market… Stage 1 found ${status.stage1Count} names`
                : 'Scanning US market…'),
          )
        }
      } catch {
        // Keep polling through transient status failures.
      }

      if (!cancelled) {
        timer = setTimeout(() => {
          void tick()
        }, SCAN_POLL_MS)
      }
    }

    timer = setTimeout(() => {
      void tick()
    }, SCAN_POLL_MS)

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [scanning])

  const groupsView = useMemo(() => {
    if (!data) return []
    if (mode === 'demo' || !groupsPayload) {
      if (mode !== 'demo' && groupsFetchLoading) return []
      return data.groups
    }
    return groupsPayload.groups
  }, [data, mode, groupsPayload, groupsFetchLoading])

  const groupsMeta = useMemo(() => {
    if (!data) return null
    if (mode !== 'demo' && groupsPayload) {
      return {
        source: groupsPayload.source,
        stale: groupsPayload.stale,
        fetchedAt: groupsPayload.fetchedAt,
        sourceUrl: groupsPayload.sourceUrl,
        membership: groupsPayload.membership,
      }
    }
    if (mode !== 'demo' && groupsFetchLoading) return null
    return {
      source: 'fallback' as const,
      stale: false,
      fetchedAt: data.asOf,
      sourceUrl: '',
    }
  }, [data, mode, groupsPayload, groupsFetchLoading])

  const groupsLoading = Boolean(data) && mode !== 'demo' && groupsFetchLoading

  // Drop a selection that the current group list cannot honor, without a setState effect.
  const resolvedGroupId = useMemo(() => {
    const id = scanFilters.groupId
    if (!id || groupsLoading) return id
    if (groupsView.some((group) => group.id === id)) return id
    return null
  }, [scanFilters.groupId, groupsLoading, groupsView])

  const groupSlug = resolvedGroupId
  const groupViewActive =
    scanSource === 'groups' &&
    mode !== 'demo' &&
    groupsMeta?.source === 'finviz' &&
    Boolean(groupSlug) &&
    isGroupSlug(groupSlug ?? '')

  const filters = useMemo(() => {
    if (groupViewActive) return { ...groupFilters, groupId: resolvedGroupId }
    return { ...scanFilters, groupId: resolvedGroupId }
  }, [groupViewActive, groupFilters, scanFilters, resolvedGroupId])

  const filtersBaseline = groupViewActive ? GROUP_VIEW_DEFAULT_FILTERS : DEFAULT_FILTERS

  useEffect(() => {
    if (!groupViewActive || !groupSlug) return
    const req = ++groupReq.current
    const ac = new AbortController()
    const requestedPeriod = period
    const slug = groupSlug
    void (async () => {
      try {
        const res = await fetch(`/api/groups/${slug}/stocks?period=${requestedPeriod}`, {
          signal: ac.signal,
        })
        let body: unknown = null
        try {
          body = await res.json()
        } catch {
          body = null
        }
        if (req !== groupReq.current) return
        if (!res.ok || !isGroupStocksResponse(body)) {
          setGroupStocks({
            slug,
            period: requestedPeriod,
            error: errorText(body, res.status),
            data: null,
          })
          return
        }
        setGroupStocks({ slug, period: requestedPeriod, error: null, data: body })
      } catch (err) {
        if (req !== groupReq.current) return
        if (err instanceof Error && err.name === 'AbortError') return
        setGroupStocks({
          slug,
          period: requestedPeriod,
          error: err instanceof Error ? err.message : 'group request failed',
          data: null,
        })
      }
    })()
    return () => {
      groupReq.current += 1
      ac.abort()
    }
  }, [groupViewActive, groupSlug, period, groupRetry, groupCatalystPoll])

  const groupView = useMemo(() => {
    if (!groupViewActive || !groupSlug) return null
    const group = groupsView.find((item) => item.id === groupSlug)
    const label = group?.name ?? groupSlug
    const match =
      groupStocks && groupStocks.slug === groupSlug && groupStocks.period === period
        ? groupStocks
        : null
    return {
      label,
      periodLabel: GROUP_PERIODS[period].label,
      loading: !match,
      error: match?.error ?? null,
      stale: Boolean(match?.data?.stale),
      failed: match?.data?.failed ?? [],
      parsedCount: match?.data?.parsedCount ?? null,
      finvizPerf: match?.data?.finvizPerf ?? null,
      ideas: match?.data?.ideas ?? null,
      catalystMeta: match?.data?.catalystMeta ?? null,
      source: match?.data?.source ?? null,
      membershipGeneratedAt: match?.data?.membership?.generatedAt ?? null,
      membershipStale: Boolean(match?.data?.membership?.stale),
    }
  }, [groupViewActive, groupSlug, groupsView, groupStocks, period])

  const groupRows = useMemo(() => {
    if (!groupView?.ideas) return null
    return selectGroupViewRows(groupView.ideas, filters, groupView.finvizPerf, liquidity, themeFilters)
  }, [groupView, filters, liquidity, themeFilters])

  const poolTickers = useMemo(() => {
    const set = new Set<string>()
    const list = groupView?.ideas ?? data?.ideas ?? []
    for (const idea of list) set.add(idea.ticker.toUpperCase())
    return set
  }, [groupView?.ideas, data?.ideas])

  const tickerLookup = useTickerLookup({
    search: filters.search,
    poolTickers,
    enabled: mode !== 'demo',
  })

  const filteredIdeas = useMemo(() => {
    const groupSource = groupsMeta?.source ?? null
    const filterOpts = groupView
      ? { groupView: true as const, liquidity, themeFilters }
      : { groupSource, groups: groupsView, liquidity, themeFilters }
    const rows = groupView
      ? (groupRows?.rows ?? [])
      : !data
        ? []
        : selectVisibleIdeas(data.ideas, filters, filterOpts).sort((a, b) => {
            const ea = a.earningsStatus === 'avoid' ? 1 : 0
            const eb = b.earningsStatus === 'avoid' ? 1 : 0
            if (ea !== eb) return ea - eb
            if (a.kyleScore !== b.kyleScore) return b.kyleScore - a.kyleScore
            if (a.aboveSma50 !== b.aboveSma50) return a.aboveSma50 ? -1 : 1
            return b.rvol - a.rvol
          })
    const extra = tickerLookup.idea
    if (!extra) return rows
    const key = extra.ticker.toUpperCase()
    if (rows.some((row) => row.ticker.toUpperCase() === key)) return rows
    const override = !passesFilters(extra, filters, filterOpts)
    return [
      ...rows,
      { ...extra, outsideScan: true, searchOverride: override },
    ]
  }, [data, filters, groupsMeta, groupsView, groupView, groupRows, tickerLookup.idea, liquidity, themeFilters])

  const selectedIdea = useMemo(() => {
    if (!selectedTicker) return null
    const fromVisible = filteredIdeas.find((idea) => idea.ticker === selectedTicker)
    if (fromVisible) return fromVisible
    if (groupView?.ideas) {
      return groupView.ideas.find((idea) => idea.ticker === selectedTicker) ?? null
    }
    if (!data) return null
    return data.ideas.find((i) => i.ticker === selectedTicker) ?? null
  }, [data, selectedTicker, groupView, filteredIdeas])

  const catalystPending = groupViewActive
    ? (groupStocks?.data?.catalystMeta?.pending ?? 0)
    : (data?.catalystMeta?.pending ?? 0)
  const prevCatalystPending = useRef(0)

  useEffect(() => {
    if (catalystPending > 0 && prevCatalystPending.current === 0 && catalystAttempt !== 0) {
      setCatalystAttempt(0)
    }
    prevCatalystPending.current = catalystPending
  }, [catalystPending, catalystAttempt])

  useEffect(() => {
    if (catalystPending <= 0) return
    if (catalystAttempt >= CATALYST_BACKOFF_MS.length) return
    const delay = CATALYST_BACKOFF_MS[catalystAttempt] ?? 45000
    const timer = setTimeout(() => {
      setCatalystAttempt((n) => n + 1)
      if (groupViewActive) setGroupCatalystPoll((n) => n + 1)
      else void reloadRef.current({ soft: true })
    }, delay)
    return () => clearTimeout(timer)
  }, [catalystPending, catalystAttempt, groupViewActive])

  const setPeriod = useCallback((next: GroupPeriod) => {
    if (next === periodRef.current) return
    periodRef.current = next
    setPeriodState(next)
    try {
      localStorage.setItem(SCAN_PERIOD_KEY, next)
    } catch {
      /* ignore */
    }
    if (modeRef.current === 'demo') return
    if (periodRefreshTimer.current) clearTimeout(periodRefreshTimer.current)
    const periodLabel = GROUP_PERIODS[next].label
    setScanning(true)
    setScanProgress(null)
    setScanMessage(
      sourceRef.current === 'themes'
        ? `Rebuilding theme universe for ${periodLabel}…`
        : `Rebuilding universe for ${periodLabel}…`,
    )
    if (pollStartedAt.current == null) pollStartedAt.current = Date.now()
    periodRefreshTimer.current = setTimeout(() => {
      periodRefreshTimer.current = null
      void reloadRef.current({ refreshScan: true, period: next })
    }, PERIOD_SCAN_DEBOUNCE_MS)
  }, [])

  /** Toggle to `next` and either serve its warm slot or start a real scan with a banner. */
  const startSourceSwitch = useCallback((next: ScanSource) => {
    sourceRef.current = next
    setScanSourceState(next)
    saveScanSource(typeof localStorage === 'undefined' ? null : localStorage, next)
    if (next === 'themes') {
      setScanFilters((prev) => (prev.groupId == null ? prev : { ...prev, groupId: null }))
      setGroupFilters(() => cloneIdeaFilters(GROUP_VIEW_DEFAULT_FILTERS))
      setGroupStocks(null)
    }
    if (modeRef.current === 'demo') return
    if (periodRefreshTimer.current) clearTimeout(periodRefreshTimer.current)
    const periodLabel = GROUP_PERIODS[periodRef.current].label
    setScanning(true)
    setScanProgress(null)
    setScanMessage(
      next === 'themes'
        ? `Rebuilding theme universe for ${periodLabel}…`
        : `Rebuilding universe for ${periodLabel}…`,
    )
    pollStartedAt.current = Date.now()
    periodRefreshTimer.current = setTimeout(() => {
      periodRefreshTimer.current = null
      void reloadRef.current({ refreshScan: true, source: next, reuse: true })
    }, PERIOD_SCAN_DEBOUNCE_MS)
  }, [])

  const setScanSource = useCallback(
    (next: ScanSource) => {
      if (next === sourceRef.current) return
      sourceRestoreTried.current = true
      startSourceSwitch(next)
    },
    [startSourceSwitch],
  )

  // Invariant: with no scan running, the toggle shows the source of the rows on screen.
  const displayedSource = scanResultSourceName(data)
  useEffect(() => {
    if (mode === 'demo') return
    const action = reconcileScanSource({
      selected: scanSource,
      displayed: displayedSource,
      scanning,
      loading,
      switchPending: periodRefreshTimer.current != null,
      restoreTried: sourceRestoreTried.current,
    })
    if (action.kind === 'none') return
    if (action.kind === 'restore') {
      // Stored choice differs from what the server booted with. Switch once.
      sourceRestoreTried.current = true
      startSourceSwitch(action.source)
      return
    }
    sourceRef.current = action.source
    setScanSourceState(action.source)
    saveScanSource(typeof localStorage === 'undefined' ? null : localStorage, action.source)
    setError(sourceMismatchNotice(scanSource, action.source))
  }, [scanSource, displayedSource, scanning, loading, mode, startSourceSwitch])

  useEffect(() => {
    return () => {
      if (periodRefreshTimer.current) clearTimeout(periodRefreshTimer.current)
    }
  }, [])

  useEffect(() => {
    saveStoredScanFilters(scanFilters)
  }, [scanFilters])

  useEffect(() => {
    if (!data || !Array.isArray(data.ideas)) return
    publishDashboardIdeas(data.ideas, data.source === 'demo' ? 'demo' : 'live')
  }, [data])

  const setFilters = useCallback((next: IdeaFilters) => {
    const result = applyFilterChange(
      { scan: scanFilters, group: groupFilters },
      next,
      groupViewActive,
    )
    setScanFilters(result.scan)
    setGroupFilters(result.group)
  }, [scanFilters, groupFilters, groupViewActive])

  const resetFilters = useCallback(() => {
    const result = applyFilterReset({ scan: scanFilters, group: groupFilters })
    setScanFilters(result.scan)
    setGroupFilters(result.group)
    resetLiquidityFilters()
    resetThemeFilters()
  }, [scanFilters, groupFilters])

  const resetGroup = useCallback(() => {
    const result = applyClearGroup({ scan: scanFilters, group: groupFilters })
    setScanFilters(result.scan)
    setGroupFilters(result.group)
    setGroupStocks(null)
  }, [scanFilters, groupFilters])

  const showAllGroupStocks = useCallback(() => {
    const result = applyShowAllGroup({ scan: scanFilters, group: groupFilters })
    setScanFilters(result.scan)
    setGroupFilters(result.group)
  }, [scanFilters, groupFilters])

  const retryGroup = useCallback(() => {
    setGroupStocks(null)
    setGroupRetry((n) => n + 1)
  }, [])

  return {
    data,
    loading,
    error,
    scanning,
    scanMessage,
    scanProgress,
    savedOnDevice,
    mode,
    filters,
    filtersBaseline,
    setFilters,
    resetFilters,
    filteredIdeas,
    lookupStatus:
      tickerLookup.status === 'loading' || tickerLookup.status === 'not-found'
        ? { symbol: tickerLookup.symbol ?? '', state: tickerLookup.status }
        : null,
    selectedIdea,
    selectedTicker,
    setSelectedTicker,
    reload,
    userWatchlist,
    groups: groupsView,
    groupsMeta,
    groupsLoading,
    period,
    setPeriod,
    scanSource,
    setScanSource,
    resetGroup,
    retryGroup,
    showAllGroupStocks,
    liquidity,
    groupView: groupView
      ? {
          ...groupView,
          shownCount: groupRows?.rows.length ?? 0,
          hiddenCount: groupRows?.hiddenCount ?? 0,
          total: groupRows?.total ?? 0,
        }
      : null,
  }
}
