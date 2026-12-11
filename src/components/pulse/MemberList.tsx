import { useMemo } from 'react'
import { useJson } from '../../hooks/useJson'
import { useUserWatchlist } from '../../hooks/useUserWatchlist'
import { memberCountLabel } from '../../lib/membershipFootnote'
import { fmtCompact, fmtPct, fmtPrice, pctClass } from '../../lib/pulseFormat'
import { normalizeTickerList, tickerNamesMap } from '../../lib/tickerListNav'
import { TickerLink } from '../TickerModal'
import { WatchlistPinButton } from '../WatchlistPinButton'

interface MembersResponse {
  slug: string
  name: string
  generatedAt: string
  filters?: { minPrice: number; minAvgVolume: number }
  totalMembers?: number
  members: {
    ticker: string
    company?: string
    themes?: string[]
    subthemes?: string[]
    price?: number
    changePct?: number
    volume?: number
    avgVolume?: number
    marketCap?: number
    dollarVolume20?: number
  }[]
  quotesSource?: string
  quotesError?: string
}

function UnknownMark() {
  return (
    <span className="text-terminal-dim" title="Unknown — not guessed">
      ?
    </span>
  )
}

/** Expanded group or theme row: every snapshot member, sorted by day % descending. */
export function MemberList({ url }: { url: string }) {
  const { data, error, loading } = useJson<MembersResponse>(url)
  const visible = useMemo(() => {
    if (!data) return []
    return [...data.members].sort((a, b) => (b.changePct ?? -1e9) - (a.changePct ?? -1e9))
  }, [data])
  const list = useMemo(() => normalizeTickerList(visible.map((m) => m.ticker)), [visible])
  const names = useMemo(
    () => tickerNamesMap(visible.map((m) => ({ ticker: m.ticker, name: m.company }))),
    [visible],
  )
  const watchlist = useUserWatchlist()
  if (loading && !data) return <span className="text-[11px] text-terminal-muted">Loading members…</span>
  if (error) return <span className="text-[11px] text-terminal-red">Members unavailable: {error}</span>
  if (!data) return null
  return (
    <div>
      <div className="mb-1 text-[10px] text-terminal-dim">
        {memberCountLabel(visible.length)} · Finviz snapshot {data.generatedAt.slice(0, 10)} (size floor only) ·{' '}
        {data.quotesSource ?? 'Yahoo quotes'}
        {data.quotesError ? <span className="text-terminal-red"> · quotes unavailable: {data.quotesError}</span> : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-x-4 gap-y-0.5 text-[11px]">
        {visible.map((m) => (
          <div key={m.ticker} className="flex items-center gap-2">
            <WatchlistPinButton
              ticker={m.ticker}
              isPinned={watchlist.isPinned}
              isOnWatchlist={watchlist.isOnWatchlist}
              onTogglePin={watchlist.toggle}
            />
            <TickerLink ticker={m.ticker} name={m.company} list={list} names={names} className="w-14 text-left" />
            <span className={`w-16 text-right font-mono ${pctClass(m.changePct)}`}>{fmtPct(m.changePct)}</span>
            <span className="w-14 text-right font-mono text-terminal-muted">
              {m.price != null && Number.isFinite(m.price) ? fmtPrice(m.price) : <UnknownMark />}
            </span>
            <span className="min-w-0 flex-1 truncate text-terminal-dim" title={m.company}>
              {m.company}
              {m.marketCap ? ` · ${fmtCompact(m.marketCap)}` : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
