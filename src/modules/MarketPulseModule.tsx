import { useCallback, useEffect, useMemo, useState } from 'react'
import { PulseDetailSheet } from '../components/pulse/PulseDetailSheet'
import { EtfTable } from '../components/pulse/EtfTable'
import { GroupTracker } from '../components/pulse/GroupTracker'
import { ThemesTable } from '../components/pulse/ThemesTable'
import { TickerTape } from '../components/pulse/TickerTape'
import { useUserWatchlist } from '../hooks/useUserWatchlist'
import { PULSE_TABS, pulseTabFromHash, type PulseTab } from '../lib/pulseTabs'
import { normalizeTickerList } from '../lib/tickerListNav'
import { TickerModalContext, type TickerModalTarget } from '../lib/tickerModalContext'

function tabFromHash(): PulseTab {
  if (typeof window === 'undefined') return 'themes'
  return pulseTabFromHash(window.location.hash)
}

export function MarketPulseModule() {
  const [tab, setTab] = useState<PulseTab>(tabFromHash)
  const [target, setTarget] = useState<TickerModalTarget | null>(null)
  // Keeps the shared watchlist sync alive while Pulse is open, including before a list expands.
  useUserWatchlist()

  useEffect(() => {
    const onHash = () => setTab(tabFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const open = useCallback((t: TickerModalTarget) => {
    const ticker = t.ticker.trim().toUpperCase()
    const list = normalizeTickerList(t.list)
    const names: Record<string, string> = {}
    if (t.names) {
      for (const [key, value] of Object.entries(t.names)) {
        if (!value) continue
        names[key.trim().toUpperCase()] = value
      }
    }
    if (t.name) names[ticker] = t.name
    setTarget({
      ticker,
      name: names[ticker] ?? t.name,
      ...(list.length ? { list } : {}),
      ...(Object.keys(names).length ? { names } : {}),
    })
  }, [])

  const close = useCallback(() => setTarget(null), [])

  const onSelectTicker = useCallback((ticker: string) => {
    const key = ticker.trim().toUpperCase()
    setTarget((current) => {
      if (!current) return current
      return { ...current, ticker: key, name: current.names?.[key] }
    })
  }, [])

  const select = (id: PulseTab) => {
    window.history.replaceState(null, '', `#pulse/${id}`)
    setTab(id)
  }
  const api = useMemo(() => ({ open, close }), [open, close])
  const table =
    tab === 'themes' ? (
      <ThemesTable />
    ) : tab === 'groups' ? (
      <GroupTracker />
    ) : (
      <EtfTable key={tab} list={tab} />
    )

  return (
    <TickerModalContext.Provider value={api}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {/* contents below 1024px so the phone stack matches the undocked module.
            At lg this is a row: list (tape, tabs, tables) | detail. */}
        <div className="qm-pulse-split">
          <div className="qm-pulse-main">
            <TickerTape />
            <div
              role="tablist"
              className="flex shrink-0 gap-1 overflow-x-auto border-b border-terminal-border px-2 pt-1"
            >
              {PULSE_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => select(t.id)}
                  className={`whitespace-nowrap rounded-t px-3 py-1 text-xs ${
                    tab === t.id
                      ? 'border border-b-0 border-terminal-border-bright bg-terminal-elevated text-terminal-fg'
                      : 'text-terminal-muted hover:text-terminal-fg'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex min-h-0 flex-1 flex-col bg-terminal-panel">
              <div className="contents">{table}</div>
            </div>
            <footer className="shrink-0 border-t border-terminal-border px-2 py-1 text-center text-[10px] text-terminal-dim">
              Market Pulse · Finviz groups + Yahoo (unofficial, delayed) · Not investment advice
            </footer>
          </div>
          {target ? (
            <PulseDetailSheet target={target} onClose={close} onSelectTicker={onSelectTicker} />
          ) : null}
        </div>
      </div>
    </TickerModalContext.Provider>
  )
}
