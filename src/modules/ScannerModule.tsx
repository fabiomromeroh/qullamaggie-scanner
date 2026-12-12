import { useCallback, useMemo, useState } from 'react'
import { FiltersBar } from '../components/FiltersBar'
import { GroupStrength } from '../components/GroupStrength'
import { ThemeStrength } from '../components/ThemeStrength'
import { Header } from '../components/Header'
import { IdeasTable } from '../components/IdeasTable'
import { ResizeHandle } from '../components/ResizeHandle'
import { ScanStatsLine } from '../components/ScanStatsLine'
import { SplitDetailSheet } from '../components/SplitDetailSheet'
import { StatusBanner } from '../components/StatusBanner'
import { WatchlistPanel } from '../components/WatchlistPanel'
import { useDashboard } from '../hooks/useDashboard'
import { usePulseIdea } from '../hooks/usePulseIdea'
import { useThemePerformance } from '../hooks/useThemePerformance'
import { resolveScannerDetail } from '../lib/scannerDetail'
import { groupViewFilterNote } from '../lib/groupView'
import { ideaGroupRank } from '../lib/groupPeriod'
import { formatScanClock, scanResultSourceName, scanResultsLabel } from '../lib/scanResultsLabel'
import { shownScanCopy } from '../lib/refreshingScanLabel'
import { formatScanProgressShort } from '../lib/scanProgress'
import { countCatalystUnchecked, searchQuery } from '../lib/ideaFilters'
import { useResizablePanels } from '../hooks/useResizablePanels'
import { formatCatalystCoverage } from '../lib/scanStatsText'
import type { TradingIdea } from '../types'
import { InfoTip } from '../components/InfoTip'

/** Scanner view: groups, results, watchlist, and the chart sheet. */
export function ScannerModule() {
  const {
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
    lookupStatus,
    selectedIdea,
    selectedTicker,
    setSelectedTicker,
    reload,
    userWatchlist,
    groups,
    groupsMeta,
    groupsLoading,
    period,
    setPeriod,
    scanSource,
    setScanSource,
    resetGroup,
    retryGroup,
    showAllGroupStocks,
    groupView,
    liquidity,
  } = useDashboard()
  const themePerf = useThemePerformance(period, scanSource === 'themes')
  // A watchlist ticker missing from the scan is not a selectedIdea. Look it up
  // the same way Market Pulse does, and still open the sheet while that runs.
  const lookupTicker = selectedIdea || !selectedTicker ? null : selectedTicker
  const lookupView = usePulseIdea(lookupTicker)
  const detail = resolveScannerDetail({
    selectedTicker,
    selectedIdea,
    lookup: lookupView,
  })
  const detailIdea = detail.open ? detail.idea : null

  const { widths: panelWidths, resizeGroups, resizeWatchlist, resetGroupsWidth } = useResizablePanels()
  const [tableOrder, setTableOrder] = useState<TradingIdea[] | null>(null)
  const onDisplayedChange = useCallback((next: TradingIdea[]) => {
    setTableOrder((prev) => {
      if (prev && prev.length === next.length && prev.every((row, index) => row === next[index])) {
        return prev
      }
      return next
    })
  }, [])
  const orderedIdeas = tableOrder ?? filteredIdeas

  // Same ranking as the Leading groups panel (rankGroups on the selected period).
  const selectedGroupRank = useMemo(
    () => (detailIdea ? ideaGroupRank(detailIdea, groups, period) : null),
    [detailIdea, groups, period],
  )

  const catalystMeta = groupView?.catalystMeta ?? data?.catalystMeta ?? null
  const catalystIdeas = groupView?.ideas ?? data?.ideas ?? []
  const uncheckedCatalysts = countCatalystUnchecked(catalystIdeas, filters, {
    groupView: Boolean(groupView),
    liquidity,
  })

  const selectedGroupUnmatched = useMemo(() => {
    if (!data || !filters.groupId) return false
    // Finviz selection loads that group's screener into the table, not a name filter.
    if (groupsMeta?.source === 'finviz') return false
    const group = groups.find((g) => g.id === filters.groupId)
    if (!group) return true
    return !data.ideas.some((idea) => idea.groupId === group.id)
  }, [data, filters.groupId, groups, groupsMeta])

  const ideasByTicker = useMemo(() => {
    const map = new Map<string, (typeof filteredIdeas)[number]>()
    for (const idea of data?.ideas ?? []) {
      map.set(idea.ticker, idea)
    }
    return map
  }, [data?.ideas])

  const scanCopy = useMemo(
    () =>
      shownScanCopy({
        asOf: data?.asOf,
        scanning,
        hasData: Boolean(data),
        restoredSnapshot: data?.restoredSnapshot,
        servedStale: data?.servedStale,
        savedOnDevice,
      }),
    [data, scanning, savedOnDevice],
  )

  const asOfExtra = savedOnDevice
    ? 'Saved on this device'
    : data?.restoredSnapshot || data?.servedStale
      ? 'Previous scan'
      : data?.source === 'live'
        ? 'Live'
        : data?.source

  const resultsLabel = useMemo(
    () =>
      scanResultsLabel({
        scanning,
        failed: Boolean(error) && !scanning,
        displayedSource: scanResultSourceName(data),
        displayedClock: formatScanClock(data?.asOf),
        activeSource: scanSource,
        progressText: formatScanProgressShort(scanProgress),
      }),
    [scanning, error, data, scanSource, scanProgress],
  )

  const panelStyle = {
    ['--panel-groups' as string]: `${panelWidths.groups}px`,
    ['--panel-watchlist' as string]: `${panelWidths.watchlist}px`,
  }

  return (
    /* Mobile: min-h-dvh + document scroll. Desktop (lg): locked h-dvh panel layout. */
    <>
    <div className="flex min-h-0 flex-1 flex-col lg:overflow-hidden">
      <StatusBanner
        mode={mode}
        source={data?.source}
        error={error}
        scanning={scanning}
        scanMessage={scanMessage}
        refreshingBadge={scanCopy.refreshingBadge}
      />
      <Header
        asOfText={scanCopy.asOfText}
        asOfExtra={asOfExtra}
        ideaCount={filteredIdeas.length}
        onRefresh={() => void reload({ refreshScan: true })}
        loading={loading}
        source={data?.source ?? (error ? 'live' : undefined)}
        marketRegime={data?.marketRegime}
        scanUniverseSize={data?.scanUniverseSize}
        stage1Count={data?.stage1Count}
        stage15Count={data?.stage15Count}
        shortlistCount={data?.shortlistCount}
        emergencyFallback={data?.emergencyFallback}
        selectedTicker={selectedTicker}
        onSelectTicker={setSelectedTicker}
      />

      {data ? (
        <div className="shrink-0 border-b border-terminal-border bg-terminal-bg px-2 py-1 sm:px-3 sm:py-2">
          <FiltersBar
            filters={filters}
            baseline={filtersBaseline}
            onChange={setFilters}
            onReset={resetFilters}
            onClearGroup={resetGroup}
            groups={groups}
            dense
            catalystMeta={catalystMeta}
            uncheckedCount={uncheckedCatalysts}
            lookupStatus={lookupStatus}
          />
          <div className="mt-1.5 hidden items-center gap-2 sm:flex">
            <InfoTip
              id="scanWorkflow"
              extra={formatCatalystCoverage(
                catalystMeta,
                uncheckedCatalysts,
                filters.hasCatalyst,
              )}
              label="Scan workflow"
            />
            <ScanStatsLine data={data} />
          </div>
        </div>
      ) : null}

      <main className="mx-auto flex w-full max-w-none flex-1 flex-col p-2 sm:p-3 lg:min-h-0">
        {(loading || scanning) && !data ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-sm text-terminal-muted lg:py-0">
            <span className="inline-flex items-center gap-1">
              {scanMessage || 'Scanning US market…'}
              <InfoTip id="scanColdStart" />
            </span>
          </div>
        ) : data ? (
          <div className="dashboard-body flex-1 lg:min-h-0" style={panelStyle}>
            {/* Results first in DOM on mobile via CSS grid areas; groups stay above visually */}
            <aside className="dashboard-groups lg:h-full lg:min-h-0">
              {scanSource === 'themes' ? (
                <ThemeStrength
                  payload={themePerf.data}
                  loading={themePerf.loading}
                  error={themePerf.error}
                  period={period}
                  onPeriodChange={setPeriod}
                  scanSource={scanSource}
                  onScanSourceChange={setScanSource}
                />
              ) : (
                <GroupStrength
                  groups={groups}
                  meta={groupsMeta}
                  loading={groupsLoading}
                  selectedGroupId={filters.groupId}
                  onSelectGroup={(id) => setFilters({ ...filters, groupId: id })}
                  onReset={resetGroup}
                  period={period}
                  onPeriodChange={setPeriod}
                  scanSource={scanSource}
                  onScanSourceChange={setScanSource}
                />
              )}
            </aside>

            <ResizeHandle
              variant="panel"
              label={scanSource === 'themes' ? 'Resize leading themes panel' : 'Resize leading groups panel'}
              onDelta={resizeGroups}
              onReset={resetGroupsWidth}
            />

            <section className="dashboard-results flex min-w-0 flex-col lg:h-full lg:min-h-0">
              <IdeasTable
                ideas={filteredIdeas}
                selectedTicker={selectedTicker}
                onSelect={setSelectedTicker}
                source={data.source}
                isPinned={userWatchlist.isPinned}
                isOnWatchlist={userWatchlist.isOnWatchlist}
                onTogglePin={userWatchlist.toggle}
                emptyMessage={
                  selectedGroupUnmatched
                    ? 'No scan ideas match this group.'
                    : groupView && !groupView.loading && !groupView.error
                      ? (groupViewFilterNote(
                          groupView.shownCount,
                          groupView.total,
                          groupView.hiddenCount,
                        ) ?? undefined)
                      : undefined
                }
                groupBanner={
                  groupView
                    ? {
                        label: groupView.label,
                        periodLabel: groupView.periodLabel,
                        loading: groupView.loading,
                        error: groupView.error,
                        stale: groupView.stale,
                        failed: groupView.failed,
                        parsedCount: groupView.parsedCount,
                        onReset: resetGroup,
                        onRetry: retryGroup,
                        onShowAll: showAllGroupStocks,
                        shownCount: groupView.shownCount,
                        hiddenCount: groupView.hiddenCount,
                        total: groupView.total,
                        source: groupView.source,
                        membershipGeneratedAt: groupView.membershipGeneratedAt,
                        membershipStale: groupView.membershipStale,
                      }
                    : null
                }
                finvizPerf={groupView?.finvizPerf ?? null}
                searchNote={Boolean(searchQuery(filters))}
                onDisplayedChange={onDisplayedChange}
                resultsChip={resultsLabel.chip}
                resultsNotice={resultsLabel.notice}
                resultsDimmed={resultsLabel.dim}
              />
            </section>

            <ResizeHandle
              variant="panel"
              label="Resize Watchlist panel"
              invert
              onDelta={resizeWatchlist}
            />

            <aside className="dashboard-watchlist lg:h-full lg:min-h-0">
              <WatchlistPanel
                tickers={userWatchlist.tickers}
                ideasByTicker={ideasByTicker}
                selectedTicker={selectedTicker}
                onSelect={setSelectedTicker}
                onRemove={userWatchlist.remove}
                onAdd={userWatchlist.addFromInput}
                onClearAll={userWatchlist.clearAll}
                onUndoClear={userWatchlist.undoClear}
                feedback={userWatchlist.feedback}
                undoCount={userWatchlist.undoCount}
                regimeDowntrend={data.marketRegime?.stDirection === 'Downtrend'}
              />
            </aside>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-terminal-border bg-terminal-panel p-8 text-center">
            <p className="text-sm font-medium text-terminal-red">Could not load live data</p>
            <p className="max-w-lg text-xs text-terminal-muted">
              {error ?? 'All market providers failed. No demo rows were loaded.'}
            </p>
            <button
              type="button"
              onClick={() => void reload({ refreshScan: true })}
              disabled={loading}
              className="rounded-md border border-terminal-border-bright bg-terminal-elevated px-3 py-1.5 text-xs text-terminal-fg hover:border-terminal-blue disabled:opacity-50"
            >
              Retry
            </button>
          </div>
        )}
      </main>

      <footer className="shrink-0 border-t border-terminal-border px-2 py-1 text-center text-[9px] text-terminal-dim sm:px-4 sm:py-1.5 sm:text-[10px]">
        Not investment advice · Kyle-style reference only
      </footer>

      {detail.open ? (
        <SplitDetailSheet
          idea={detail.idea}
          ideas={orderedIdeas}
          pendingTicker={detail.pendingTicker}
          detailStatus={detail.status === 'ready' ? undefined : detail.status}
          onSelectTicker={setSelectedTicker}
          onClose={() => setSelectedTicker(null)}
          source={detail.idea === selectedIdea ? data?.source : lookupView.source}
          isPinned={userWatchlist.isPinned}
          onTogglePin={userWatchlist.toggle}
          groupRank={selectedGroupRank}
          filters={filters}
          liquidity={liquidity}
        />
      ) : null}
    </div>
    </>
  )
}
