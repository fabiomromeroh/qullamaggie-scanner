import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  earningsStatusLabel,
  earningsTimingLabel,
  type ChartEarningsEvent,
} from '../lib/earningsChart'
import { fmtPct, pctClass } from '../utils/format'

export interface EarningsBadgeBox {
  key: string
  x: number
  bottom: number
  event: ChartEarningsEvent
}

interface Props {
  symbol: string
  boxes: readonly EarningsBadgeBox[]
  plotRef: RefObject<HTMLDivElement | null>
}

function coarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
}

function fmtEps(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return value.toFixed(2)
}

function fmtRev(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`
  return `${sign}$${abs.toFixed(0)}`
}

function badgeClass(beat: ChartEarningsEvent['beat']): string {
  const base =
    'flex h-[18px] w-[18px] items-center justify-center rounded-[4px] border bg-terminal-bg/80 font-mono text-[11px] font-bold leading-none shadow-[0_1px_2px_rgb(0_0_0/0.55)]'
  if (beat === 'beat') return `${base} border-terminal-green text-terminal-green`
  if (beat === 'miss') return `${base} border-terminal-red text-terminal-red`
  if (beat === 'upcoming') return `${base} border-dashed border-terminal-amber text-terminal-amber`
  return `${base} border-terminal-muted text-terminal-muted`
}

function statusClass(beat: ChartEarningsEvent['beat']): string {
  if (beat === 'beat') return 'text-terminal-green'
  if (beat === 'miss') return 'text-terminal-red'
  if (beat === 'upcoming') return 'text-terminal-amber'
  return 'text-terminal-muted'
}

function EarningsPopover({
  event,
  anchorX,
  plotRef,
}: {
  event: ChartEarningsEvent
  anchorX: number
  plotRef: RefObject<HTMLDivElement | null>
}) {
  const popRef = useRef<HTMLDivElement | null>(null)
  const [shift, setShift] = useState(0)
  useLayoutEffect(() => {
    const pop = popRef.current
    const plot = plotRef.current
    const badge = pop?.parentElement
    if (!pop || !plot || !badge) return
    const pad = 6
    const plotBox = plot.getBoundingClientRect()
    const badgeBox = badge.getBoundingClientRect()
    const width = pop.offsetWidth
    const unshiftedLeft = badgeBox.left + badgeBox.width / 2 - width / 2
    let next = 0
    if (unshiftedLeft < plotBox.left + pad) next = plotBox.left + pad - unshiftedLeft
    if (unshiftedLeft + width + next > plotBox.right - pad) next = plotBox.right - pad - (unshiftedLeft + width)
    if (unshiftedLeft + next < plotBox.left + pad) next = plotBox.left + pad - unshiftedLeft
    setShift((prev) => (Math.abs(prev - next) < 0.5 ? prev : next))
  }, [event, anchorX, plotRef])

  const timing = earningsTimingLabel(event.timing)
  const showRevenue = event.revenueActual != null || event.revenueEstimate != null
  const surprise = event.surprisePct
  return (
    <div
      ref={popRef}
      role="tooltip"
      className="absolute bottom-full left-1/2 z-30 mb-0 w-max max-w-[260px] pb-1"
      style={{ transform: `translateX(calc(-50% + ${shift}px))` }}
    >
      <div className="rounded-md border border-terminal-border bg-terminal-panel/95 px-2.5 py-2 font-mono text-[11px] leading-snug text-terminal-fg shadow-[0_8px_24px_rgb(0_0_0/0.45)]">
        <div>{event.date}</div>
        {event.fiscalLabel ? <div className="text-terminal-muted">{event.fiscalLabel}</div> : null}
        <div className={statusClass(event.beat)}>{earningsStatusLabel(event.beat)}</div>
        <div>
          EPS {fmtEps(event.epsActual)} vs {fmtEps(event.epsEstimate)}
        </div>
        {event.role === 'past' ? (
          <div className={surprise == null ? 'text-terminal-muted' : pctClass(surprise)}>
            Surprise {surprise == null ? '—' : fmtPct(surprise, 1)}
          </div>
        ) : null}
        {showRevenue ? (
          <div>
            Revenue {fmtRev(event.revenueActual)} vs {fmtRev(event.revenueEstimate)}
          </div>
        ) : null}
        {timing ? <div className="text-terminal-muted">{timing}</div> : null}
      </div>
    </div>
  )
}

/** DOM "E" badges along the bottom of the plot. The layer ignores pointers except on a badge. */
export function EarningsBadges({ symbol, boxes, plotRef }: Props) {
  const layerRef = useRef<HTMLDivElement | null>(null)
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [pinnedKey, setPinnedKey] = useState<string | null>(null)
  const openKey = pinnedKey ?? hoverKey

  useEffect(() => {
    setHoverKey(null)
    setPinnedKey(null)
  }, [symbol])

  useEffect(() => {
    if (!openKey) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && layerRef.current?.contains(target)) return
      setHoverKey(null)
      setPinnedKey(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [openKey])

  if (!boxes.length) return null
  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-20">
      {boxes.map((box) => {
        const open = openKey === box.key
        const label = `${earningsStatusLabel(box.event.beat)} ${box.event.date}${
          box.event.fiscalLabel ? ` ${box.event.fiscalLabel}` : ''
        }`
        return (
          <div
            key={box.key}
            className="pointer-events-auto absolute"
            style={{ left: box.x, bottom: box.bottom, transform: 'translateX(-50%)' }}
            onMouseEnter={() => {
              if (!coarsePointer()) setHoverKey(box.key)
            }}
            onMouseLeave={() => {
              if (!coarsePointer()) setHoverKey((current) => (current === box.key ? null : current))
            }}
          >
            <button
              type="button"
              className={badgeClass(box.event.beat)}
              aria-label={label}
              aria-expanded={open}
              data-testid="earnings-badge"
              data-earnings-date={box.event.date}
              data-earnings-beat={box.event.beat}
              onClick={() => setPinnedKey((current) => (current === box.key ? null : box.key))}
              onFocus={() => {
                if (!coarsePointer()) setHoverKey(box.key)
              }}
              onBlur={() => setHoverKey((current) => (current === box.key ? null : current))}
            >
              E
            </button>
            {open ? <EarningsPopover event={box.event} anchorX={box.x} plotRef={plotRef} /> : null}
          </div>
        )
      })}
    </div>
  )
}
