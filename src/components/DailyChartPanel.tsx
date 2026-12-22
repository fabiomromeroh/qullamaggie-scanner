import { useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2, RotateCcw } from 'lucide-react'
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  createChart,
  createSeriesMarkers,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LineData,
  type MouseEventParams,
  type SeriesMarker,
  type Logical,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import {
  CHART_RIGHT_OFFSET_BARS,
  VOLUME_SMA_PERIOD,
  measurePctChange,
  smaSeries,
  toCandles,
  toVolume,
  volumeSmaSeries,
  type OhlcvBar,
} from '../lib/chartData'
import {
  defaultChartSmaPrefs,
  loadChartSmaPrefs,
  parseSmaColors,
  saveChartSmaPrefs,
  type ChartSmaPrefs,
  type SmaColorKey,
  type SmaColorMap,
} from '../lib/chartSmaColors'
import { defaultRange, rangeForTickerSwitch } from '../lib/chartZoom'
import { SMA_PERIODS } from '../lib/metrics'
import { metricTipAttrs } from '../lib/metricDefinitions'
import {
  COARSE_POINTER_MQ,
  PHONE_MQ,
  coarseChartHandleOptions,
  formatVisibleLogicalRange,
  readChartDebugFlag,
} from '../lib/chartPhone'
import { applyOverlayBox, clearOverlayBox, lockPageScroll, readOverlayBox } from '../lib/chartOverlay'
import { useChartTouch } from '../hooks/useChartTouch'
import { fmtPct, fmtPrice, pctClass } from '../utils/format'
import type { TickerEarnings } from '../lib/earningsEvents'
import { chartEarningsEvents, placeEarningsOnBars, resolveBadgeX } from '../lib/earningsChart'
import { EarningsBadges } from './EarningsBadges'
import { InfoTip } from './InfoTip'
import { MetricTip } from './MetricTip'

interface BarsResponse {
  symbol: string
  name?: string
  provider?: string
  asOf?: string
  bars?: OhlcvBar[]
  price?: number
  error?: string
}

interface Props {
  symbol: string
  name?: string
  price?: number | null
  dayPct?: number | null
}

const SMA_META = [
  { n: SMA_PERIODS.sma10, key: '10' as const, label: 'SMA 10', defaultOn: true },
  { n: SMA_PERIODS.sma20, key: '20' as const, label: 'SMA 20', defaultOn: true },
  { n: SMA_PERIODS.sma50, key: '50' as const, label: 'SMA 50', defaultOn: true },
  { n: SMA_PERIODS.sma200, key: '200' as const, label: 'SMA 200', defaultOn: true },
] as const

type SmaN = (typeof SMA_META)[number]['n']

const COLOR_INPUT_CLASS =
  'h-10 w-10 shrink-0 cursor-pointer rounded-md border border-terminal-border bg-terminal-bg p-0.5'

interface HoverState {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number | null
  sma: Partial<Record<SmaN, number | null>>
  volumeSma: number | null
}

interface MeasurePoint {
  time: number
  date: string
  close: number
}

interface MeasurePoints {
  a: MeasurePoint | null
  b: MeasurePoint | null
}

const EMPTY_MEASURE: MeasurePoints = { a: null, b: null }
const EARNINGS_TOGGLE_KEY = 'qm.chartEarnings'

function loadEarningsOn(): boolean {
  try {
    return localStorage.getItem(EARNINGS_TOGGLE_KEY) !== '0'
  } catch {
    return true
  }
}

function storeEarningsOn(on: boolean): void {
  try {
    localStorage.setItem(EARNINGS_TOGGLE_KEY, on ? '1' : '0')
  } catch {
    /* private mode */
  }
}

interface EarningsGeom {
  key: string
  x: number
  bottom: number
}

function geomEqual(prev: readonly EarningsGeom[], next: readonly EarningsGeom[]): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    const left = prev[i]!
    const right = next[i]!
    if (left.key !== right.key || left.bottom !== right.bottom || Math.abs(left.x - right.x) > 0.5) return false
  }
  return true
}

function fmtVol(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`
  return v.toFixed(0)
}

function fmtDollarChange(n: number): string {
  const sign = n > 0 ? '+' : n < 0 ? '-' : ''
  return `${sign}$${fmtPrice(Math.abs(n))}`
}

function barDate(t: number): string {
  return new Date(t * 1000).toISOString().slice(0, 10)
}

function eventTime(time: Time, fallback = 0): number {
  if (typeof time === 'number') return Number.isFinite(time) ? time : fallback
  if (typeof time === 'string') {
    const parsed = Date.parse(time)
    return Number.isFinite(parsed) ? parsed / 1000 : fallback
  }
  const parsed = Date.UTC(time.year, time.month - 1, time.day) / 1000
  return Number.isFinite(parsed) ? parsed : fallback
}

function chipClass(on: boolean): string {
  return `min-h-10 cursor-help rounded-full border px-3 text-[11px] font-mono ${
    on
      ? 'border-terminal-border-bright bg-terminal-elevated text-terminal-fg'
      : 'border-terminal-border text-terminal-dim'
  }`
}

function hoverFromLastBar(
  bars: OhlcvBar[],
  enabled: Record<SmaN, boolean>,
  volSmaOn: boolean,
): HoverState | null {
  const last = bars[bars.length - 1]
  if (!last) return null
  const sma: HoverState['sma'] = {}
  for (const meta of SMA_META) {
    if (!enabled[meta.n]) continue
    const pts = smaSeries(bars, meta.n)
    sma[meta.n] = pts[pts.length - 1]?.value ?? null
  }
  let volumeSma: number | null = null
  if (volSmaOn) {
    const pts = volumeSmaSeries(bars, VOLUME_SMA_PERIOD)
    volumeSma = pts[pts.length - 1]?.value ?? null
  }
  return {
    time: last.t,
    open: last.o,
    high: last.h,
    low: last.l,
    close: last.c,
    volume: last.v,
    sma,
    volumeSma,
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

/** Volume stays in the bottom band, on its own scale, under the candles. */
function applyVolumeScale(chart: IChartApi) {
  chart.priceScale('volume').applyOptions({
    scaleMargins: { top: 0.78, bottom: 0 },
    borderVisible: false,
  })
}

/** Price-axis zoom turns autoScale off and leaves it off. Turn it back on. */
function frameRightScale(chart: IChartApi) {
  chart.priceScale('right').applyOptions({ autoScale: true })
}

function buildMeasureMarkers(points: MeasurePoints): SeriesMarker<Time>[] {
  const rows: { time: number; text: string; color: string }[] = []
  const a = points.a
  const b = points.b
  if (a && b && a.time === b.time) {
    rows.push({ time: a.time, text: 'A B', color: '#e6edf3' })
  } else {
    if (a) rows.push({ time: a.time, text: 'A', color: '#38bdf8' })
    if (b) rows.push({ time: b.time, text: 'B', color: '#ffcc66' })
  }
  rows.sort((x, y) => x.time - y.time)
  return rows.map((row) => ({
    time: row.time as UTCTimestamp,
    position: 'aboveBar',
    shape: 'circle',
    color: row.color,
    text: row.text,
    size: 1,
  }))
}

function MeasureReadout({
  points,
  preview,
  onClear,
}: {
  points: MeasurePoints
  preview: MeasurePoint | null
  onClear: () => void
}) {
  const a = points.a
  if (!a) {
    return (
      <div className="pointer-events-none absolute right-2 top-2 z-10 rounded-md border border-terminal-border bg-terminal-panel/95 px-2.5 py-2 font-mono text-[11px] text-terminal-muted">
        Click a candle for point A
      </div>
    )
  }
  const b = points.b ?? preview
  const live = points.b == null && preview != null
  if (!b) {
    return (
      <div className="pointer-events-none absolute right-2 top-2 z-10 max-w-[18rem] rounded-md border border-terminal-border bg-terminal-panel/95 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-terminal-fg">
        <div>
          A {a.date} {fmtPrice(a.close)}
        </div>
        <div className="text-terminal-muted">Click a second candle for point B</div>
        <button
          type="button"
          onClick={onClear}
          className="pointer-events-auto mt-1 min-h-10 rounded-md border border-terminal-border px-3 text-[11px] text-terminal-muted"
        >
          Clear
        </button>
      </div>
    )
  }
  const move = measurePctChange(a.close, b.close)
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute right-2 top-2 z-10 max-w-[18rem] rounded-md border border-terminal-border bg-terminal-panel/95 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-terminal-fg shadow-[0_8px_24px_rgb(0_0_0/0.45)]"
    >
      <div>
        A {a.date} {fmtPrice(a.close)}
      </div>
      <div>
        {live ? 'Preview' : 'B'} {b.date} {fmtPrice(b.close)}
      </div>
      {move ? (
        <div className={pctClass(move.pct)}>
          {fmtPct(move.pct, 2)} {fmtDollarChange(move.abs)}
        </div>
      ) : (
        <div className="text-terminal-dim">Percent needs a start close above 0</div>
      )}
      <button
        type="button"
        onClick={onClear}
        className="pointer-events-auto mt-1 min-h-10 rounded-md border border-terminal-border px-3 text-[11px] text-terminal-muted"
      >
        Clear
      </button>
    </div>
  )
}

function enabledRecord(prefs: ChartSmaPrefs): Record<SmaN, boolean> {
  return {
    [SMA_PERIODS.sma10]: prefs.enabled['10'],
    [SMA_PERIODS.sma20]: prefs.enabled['20'],
    [SMA_PERIODS.sma50]: prefs.enabled['50'],
    [SMA_PERIODS.sma200]: prefs.enabled['200'],
  }
}

function prefsFromState(
  colors: SmaColorMap,
  enabled: Record<SmaN, boolean>,
  volSmaOn: boolean,
): ChartSmaPrefs {
  return {
    colors,
    enabled: {
      '10': enabled[SMA_PERIODS.sma10],
      '20': enabled[SMA_PERIODS.sma20],
      '50': enabled[SMA_PERIODS.sma50],
      '200': enabled[SMA_PERIODS.sma200],
      vol20: volSmaOn,
    },
  }
}

/**
 * Daily candlestick chart that fills its parent. Previous bars stay on screen
 * while a newer symbol loads. Responses from an older request are ignored.
 */
export default function DailyChartPanel({
  symbol,
  name,
  price,
  dayPct,
}: Props) {
  const [loadedPrefs] = useState(() => loadChartSmaPrefs())
  const [enabled, setEnabled] = useState<Record<SmaN, boolean>>(() => enabledRecord(loadedPrefs))
  const [volSmaOn, setVolSmaOn] = useState(loadedPrefs.enabled.vol20)
  const [colors, setColors] = useState<SmaColorMap>(loadedPrefs.colors)
  const [measureMode, setMeasureMode] = useState(false)
  const [measurePoints, setMeasurePoints] = useState<MeasurePoints>(EMPTY_MEASURE)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [bars, setBars] = useState<OhlcvBar[]>([])
  const [barsSymbol, setBarsSymbol] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [crosshair, setCrosshair] = useState<{ token: string; hover: HoverState } | null>(null)
  const [activeSymbol, setActiveSymbol] = useState(symbol)
  const [earningsOn, setEarningsOn] = useState(loadEarningsOn)
  const [earnings, setEarnings] = useState<TickerEarnings | null>(null)
  const [earningsGeom, setEarningsGeom] = useState<EarningsGeom[]>([])
  const barsToken = `${symbol}:${bars.length}:${bars[bars.length - 1]?.t ?? 0}`
  const tokenRef = useRef(barsToken)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const plotRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const [maximized, setMaximized] = useState(false)
  const [legendOpen, setLegendOpen] = useState(false)
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const volSmaRef = useRef<ISeriesApi<'Line'> | null>(null)
  const smaRef = useRef<Map<SmaN, ISeriesApi<'Line'>>>(new Map())
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null)
  const requestRef = useRef(0)
  /** Symbol whose bars were last drawn. Null until the first series. */
  const fittedSymbol = useRef<string | null>(null)
  const measureModeRef = useRef(false)

  const barsMatch = barsSymbol === symbol && bars.length > 0
  const showError = Boolean(error) && !loading
  const showSkeleton = !showError && bars.length === 0
  const showStale = !showError && !barsMatch && bars.length > 0
  const hideCanvas = showError || showSkeleton

  const lastHover = useMemo(
    () => hoverFromLastBar(bars, enabled, volSmaOn),
    [bars, enabled, volSmaOn],
  )
  const liveCrosshair = crosshair && crosshair.token === barsToken ? crosshair.hover : null
  const hover = barsMatch && !showError ? (liveCrosshair ?? lastHover) : null
  const earningsPlacements = useMemo(() => {
    if (!earningsOn || showError || barsSymbol !== symbol || bars.length === 0 || !earnings) return []
    return placeEarningsOnBars(chartEarningsEvents(earnings), bars)
  }, [earningsOn, showError, barsSymbol, symbol, bars, earnings])
  const measurePreview =
    measureMode && measurePoints.a && !measurePoints.b && liveCrosshair && barsMatch && !showError
      ? {
          time: liveCrosshair.time,
          date: barDate(liveCrosshair.time),
          close: liveCrosshair.close,
        }
      : null
  if (symbol !== activeSymbol) {
    setActiveSymbol(symbol)
    setLoading(true)
    setError(null)
    setMeasurePoints(EMPTY_MEASURE)
  }

  useEffect(() => {
    tokenRef.current = barsToken
  }, [barsToken])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !measureModeRef.current) return
      const target = e.target
      if (target instanceof HTMLInputElement && target.type === 'color') return
      e.preventDefault()
      measureModeRef.current = false
      setMeasureMode(false)
      setMeasurePoints(EMPTY_MEASURE)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  useEffect(() => {
    if (!maximized) return
    const node = rootRef.current
    if (node) applyOverlayBox(node, readOverlayBox())
    const unlock = lockPageScroll()
    const place = () => {
      const el = rootRef.current
      if (el) applyOverlayBox(el, readOverlayBox())
    }
    const vv = window.visualViewport
    vv?.addEventListener('resize', place)
    vv?.addEventListener('scroll', place)
    window.addEventListener('orientationchange', place)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (measureModeRef.current) return
      const target = e.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
      if (target instanceof HTMLElement && target.isContentEditable) return
      e.preventDefault()
      setMaximized(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      unlock()
      vv?.removeEventListener('resize', place)
      vv?.removeEventListener('scroll', place)
      window.removeEventListener('orientationchange', place)
      window.removeEventListener('keydown', onKey, true)
      if (node) clearOverlayBox(node)
    }
  }, [maximized])

  useChartTouch(plotRef, () => {
    setMaximized((open) => !open)
  })

  useEffect(() => {
    const id = ++requestRef.current
    const ac = new AbortController()
    void (async () => {
      try {
        const res = await fetch(`/api/market/bars/${encodeURIComponent(symbol)}`, {
          signal: ac.signal,
        })
        const body = (await res.json()) as BarsResponse
        if (ac.signal.aborted || id !== requestRef.current) return
        if (!res.ok) {
          throw new Error(body.error || `Chart data failed (${res.status})`)
        }
        const next = Array.isArray(body.bars) ? body.bars : []
        if (!next.length) throw new Error('No daily bars returned')
        setBars(next)
        setBarsSymbol(symbol)
        setError(null)
      } catch (err) {
        if (ac.signal.aborted || id !== requestRef.current || isAbort(err)) return
        setError(err instanceof Error ? err.message : 'Chart data unavailable')
      } finally {
        if (!ac.signal.aborted && id === requestRef.current) setLoading(false)
      }
    })()
    return () => {
      ac.abort()
    }
  }, [symbol, retry])

  useEffect(() => {
    setEarnings(null)
    if (!earningsOn) return
    const ac = new AbortController()
    void (async () => {
      try {
        const res = await fetch(`/api/ticker/${encodeURIComponent(symbol)}/earnings`, {
          signal: ac.signal,
        })
        if (!res.ok || ac.signal.aborted) return
        const body = (await res.json()) as TickerEarnings
        if (ac.signal.aborted || !body || !Array.isArray(body.past)) return
        setEarnings(body)
      } catch (err) {
        if (ac.signal.aborted || isAbort(err)) return
      }
    })()
    return () => ac.abort()
  }, [symbol, earningsOn])

  useEffect(() => {
    const el = hostRef.current
    if (!el) return

    // Drop series tied to a chart this effect is about to replace (strict-mode remount).
    candleRef.current = null
    volumeRef.current = null
    volSmaRef.current = null
    smaRef.current = new Map()
    markersRef.current = null

    const chart: IChartApi = createChart(el, {
      autoSize: false,
      width: Math.max(el.clientWidth, 0),
      height: Math.max(el.clientHeight, 0),
      layout: {
        background: { type: ColorType.Solid, color: '#0a0e14' },
        textColor: '#8b9cb3',
        fontFamily: 'JetBrains Mono, SF Mono, ui-monospace, monospace',
      },
      grid: {
        vertLines: { color: '#1e2733' },
        horzLines: { color: '#1e2733' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#2a3544' },
      timeScale: {
        borderColor: '#2a3544',
        timeVisible: false,
        rightOffset: CHART_RIGHT_OFFSET_BARS,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    })
    chartRef.current = chart

    if (typeof matchMedia === 'function' && matchMedia(COARSE_POINTER_MQ).matches) {
      // Touch only. A mouse desktop keeps the createChart handleScroll block above.
      // One-finger drag pans the time scale and pinch zooms. The page still scrolls
      // when the finger starts outside this chart.
      chart.applyOptions(coarseChartHandleOptions())
    }

    const debug = readChartDebugFlag(window.location.search)
    const publishRange = () => {
      const range = chart.timeScale().getVisibleLogicalRange()
      const text = formatVisibleLogicalRange(range)
      hostRef.current?.setAttribute('data-visible-logical-range', text)
      const w = window as Window & { __qmChartRange?: { from: number; to: number } | null }
      w.__qmChartRange = text && range ? { from: range.from, to: range.to } : null
    }
    if (debug) {
      chart.timeScale().subscribeVisibleLogicalRangeChange(publishRange)
      publishRange()
    }

    const applySize = () => {
      const node = hostRef.current
      if (!node) return
      const width = node.clientWidth
      const height = node.clientHeight
      if (width <= 0 || height <= 0) return
      chart.applyOptions({ width, height })
    }
    // Desktop resizes stay synchronous. Phones batch in one frame so a toolbar
    // reflow and the plot min-height land as a single applyOptions.
    let frame = 0
    const onResize = () => {
      const phone = typeof matchMedia === 'function' && matchMedia(PHONE_MQ).matches
      if (!phone) {
        if (frame) {
          cancelAnimationFrame(frame)
          frame = 0
        }
        applySize()
        return
      }
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        applySize()
      })
    }
    applySize()
    const ro = new ResizeObserver(onResize)
    ro.observe(el)

    const onCrosshair = (param: MouseEventParams<Time>) => {
      const candleSeries = candleRef.current
      const volumeSeries = volumeRef.current
      if (!param.time || !candleSeries) {
        setCrosshair(null)
        return
      }
      const candle = param.seriesData.get(candleSeries) as CandlestickData | undefined
      if (!candle || typeof candle.open !== 'number') {
        setCrosshair(null)
        return
      }
      const vol = volumeSeries
        ? (param.seriesData.get(volumeSeries) as HistogramData | undefined)
        : undefined
      const sma: HoverState['sma'] = {}
      for (const [n, api] of smaRef.current) {
        const pt = param.seriesData.get(api) as LineData | undefined
        sma[n] = pt && typeof pt.value === 'number' ? pt.value : null
      }
      const volSmaSeries = volSmaRef.current
      const volSmaPt = volSmaSeries
        ? (param.seriesData.get(volSmaSeries) as LineData | undefined)
        : undefined
      const time = eventTime(
        param.time,
        typeof candle.time === 'number' ? candle.time : 0,
      )
      setCrosshair({
        token: tokenRef.current,
        hover: {
          time,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: typeof vol?.value === 'number' ? vol.value : null,
          sma,
          volumeSma: volSmaPt && typeof volSmaPt.value === 'number' ? volSmaPt.value : null,
        },
      })
    }

    // Measure uses the clicked bar's close, not coordinateToPrice(cursor Y).
    // The close stays on a real print when the cursor sits between prices.
    const onChartClick = (param: MouseEventParams<Time>) => {
      if (!measureModeRef.current) return
      const candleSeries = candleRef.current
      if (!candleSeries || param.time == null) return
      const candle = param.seriesData.get(candleSeries) as CandlestickData | undefined
      if (!candle || typeof candle.close !== 'number' || !Number.isFinite(candle.close)) return
      const time = eventTime(param.time, typeof candle.time === 'number' ? candle.time : 0)
      const point: MeasurePoint = { time, date: barDate(time), close: candle.close }
      setMeasurePoints((prev) => {
        if (prev.a && prev.b) return prev
        if (!prev.a) return { a: point, b: null }
        return { a: prev.a, b: point }
      })
    }

    chart.subscribeCrosshairMove(onCrosshair)
    chart.subscribeClick(onChartClick)

    return () => {
      if (frame) cancelAnimationFrame(frame)
      ro.disconnect()
      if (debug) chart.timeScale().unsubscribeVisibleLogicalRangeChange(publishRange)
      chart.unsubscribeClick(onChartClick)
      chart.unsubscribeCrosshairMove(onCrosshair)
      chart.remove()
      if (chartRef.current === chart) chartRef.current = null
      candleRef.current = null
      volumeRef.current = null
      volSmaRef.current = null
      smaRef.current = new Map()
      markersRef.current = null
    }
  }, [])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || bars.length === 0) return
    const previousSymbol = fittedSymbol.current
    const symbolChanged =
      previousSymbol != null && barsSymbol != null && previousSymbol !== barsSymbol
    let createdCandle = false
    let candle = candleRef.current
    if (!candle) {
      createdCandle = true
      candle = chart.addSeries(CandlestickSeries, {
        upColor: '#3dd68c',
        downColor: '#f07178',
        borderVisible: false,
        wickUpColor: '#3dd68c',
        wickDownColor: '#f07178',
      })
      candle.priceScale().applyOptions({
        scaleMargins: { top: 0.08, bottom: 0.28 },
      })
      candleRef.current = candle
    }
    // Read before setData. setData shifts indexes, and a price-axis zoom leaves
    // the right scale's autoScale off, so the next ticker can draw off screen.
    const keptRange =
      symbolChanged && !createdCandle ? chart.timeScale().getVisibleLogicalRange() : null
    candle.setData(
      toCandles(bars).map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    )

    let volume = volumeRef.current
    if (!volume) {
      volume = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
      })
      applyVolumeScale(chart)
      volumeRef.current = volume
    }
    volume.setData(
      toVolume(bars).map((v) => ({
        time: v.time as UTCTimestamp,
        value: v.value,
        color: v.color,
      })),
    )

    let volSma = volSmaRef.current
    if (volSmaOn) {
      if (!volSma) {
        volSma = chart.addSeries(LineSeries, {
          color: colors.vol20,
          lineWidth: 2,
          priceScaleId: 'volume',
          priceFormat: { type: 'volume' },
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        })
        volSmaRef.current = volSma
      }
      volSma.applyOptions({ color: colors.vol20 })
      volSma.setData(
        volumeSmaSeries(bars, VOLUME_SMA_PERIOD)
          .filter((p): p is { time: number; value: number } => p.value != null)
          .map((p) => ({ time: p.time as UTCTimestamp, value: p.value })),
      )
    } else if (volSma) {
      chart.removeSeries(volSma)
      volSmaRef.current = null
    }

    const live = new Set<SmaN>()
    for (const meta of SMA_META) {
      if (!enabled[meta.n]) continue
      live.add(meta.n)
      let series = smaRef.current.get(meta.n)
      if (!series) {
        series = chart.addSeries(LineSeries, {
          color: colors[meta.key],
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: false,
        })
        smaRef.current.set(meta.n, series)
      }
      series.applyOptions({
        color: colors[meta.key],
        priceLineVisible: false,
        lastValueVisible: true,
      })
      const points = smaSeries(bars, meta.n)
        .filter((p): p is { time: number; value: number } => p.value != null)
        .map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
      series.setData(points)
    }
    for (const [n, series] of smaRef.current) {
      if (live.has(n)) continue
      chart.removeSeries(series)
      smaRef.current.delete(n)
    }

    if (barsSymbol) fittedSymbol.current = barsSymbol

    if (createdCandle) {
      // v5 fitContent includes options.rightOffset in the fitted range when
      // rightOffsetPixels is unset, then restores the scroll offset to that
      // option. Set it before the fit so the empty margin is part of the bar
      // spacing, and re-apply the same value after. Do not set rightOffsetPixels
      // (it overrides the bar count). Skip this on SMA toggles so a pan is kept.
      // applyOptions({ rightOffset }) also assigns the current scroll offset, so
      // it stays inside this fit path. A different ticker keeps the span via
      // rangeForTickerSwitch; a refetch of this symbol leaves the view alone.
      chart.timeScale().applyOptions({ rightOffset: CHART_RIGHT_OFFSET_BARS })
      chart.timeScale().fitContent()
      chart.timeScale().applyOptions({ rightOffset: CHART_RIGHT_OFFSET_BARS })
    } else if (symbolChanged) {
      chart.timeScale().setVisibleLogicalRange(
        rangeForTickerSwitch(
          keptRange ? { from: keptRange.from, to: keptRange.to } : null,
          bars.length,
        ),
      )
      if (volumeRef.current) applyVolumeScale(chart)
      frameRightScale(chart)
    }
    // updateSmaColor / resetColors also call applyOptions immediately. `colors`
    // is a dependency so a saved colour is reapplied with the series data.
  }, [bars, barsSymbol, enabled, volSmaOn, colors])

  useEffect(() => {
    const candle = candleRef.current
    if (!candle) return
    let plugin = markersRef.current
    if (!plugin) {
      plugin = createSeriesMarkers(candle, [], { autoScale: false })
      markersRef.current = plugin
    }
    plugin.setMarkers(buildMeasureMarkers(measureMode ? measurePoints : EMPTY_MEASURE))
  }, [measureMode, measurePoints, bars])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || earningsPlacements.length === 0) {
      setEarningsGeom((prev) => (prev.length === 0 ? prev : []))
      return
    }
    const place = () => {
      const live = chartRef.current
      if (!live) return
      const width = live.timeScale().width()
      const axis = live.timeScale().height()
      const bottom = (axis > 0 ? axis : 26) + 3
      const next = earningsPlacements.flatMap((marker) => {
        const raw =
          marker.mode === 'bar'
            ? live.timeScale().timeToCoordinate(marker.time as UTCTimestamp)
            : live.timeScale().logicalToCoordinate(marker.logicalIndex as Logical)
        const coordinate = raw == null || !Number.isFinite(Number(raw)) ? null : Number(raw)
        const resolved = resolveBadgeX(marker.mode, coordinate, width)
        if (!resolved.visible) return []
        return [{ key: marker.key, x: resolved.x, bottom }]
      })
      setEarningsGeom((prev) => (geomEqual(prev, next) ? prev : next))
    }
    place()
    const frame = requestAnimationFrame(place)
    const scale = chart.timeScale()
    scale.subscribeVisibleLogicalRangeChange(place)
    scale.subscribeSizeChange(place)
    const node = plotRef.current
    const observer = node ? new ResizeObserver(place) : null
    if (node && observer) observer.observe(node)
    return () => {
      cancelAnimationFrame(frame)
      scale.unsubscribeVisibleLogicalRangeChange(place)
      scale.unsubscribeSizeChange(place)
      observer?.disconnect()
    }
  }, [earningsPlacements])

  function toggleSma(n: SmaN) {
    setEnabled((prev) => ({ ...prev, [n]: !prev[n] }))
  }

  function paintColor(key: SmaColorKey, color: string) {
    if (key === 'vol20') {
      volSmaRef.current?.applyOptions({ color })
      return
    }
    smaRef.current.get(Number(key) as SmaN)?.applyOptions({ color })
  }

  function updateSmaColor(key: SmaColorKey, value: string) {
    const next = parseSmaColors({ ...colors, [key]: value })
    setColors(next)
    paintColor(key, next[key])
  }

  function saveAsDefault() {
    saveChartSmaPrefs(prefsFromState(colors, enabled, volSmaOn))
  }

  function resetChartView() {
    const chart = chartRef.current
    if (!chart || bars.length === 0) return
    // Same edges as the first-load fitContent range (defaultRange).
    chart.timeScale().applyOptions({ rightOffset: CHART_RIGHT_OFFSET_BARS })
    chart.timeScale().setVisibleLogicalRange(defaultRange(bars.length))
    chart.timeScale().applyOptions({ rightOffset: CHART_RIGHT_OFFSET_BARS })
    if (volumeRef.current) applyVolumeScale(chart)
    frameRightScale(chart)
  }

  function resetPrefs() {
    const next = defaultChartSmaPrefs()
    setColors(next.colors)
    setEnabled(enabledRecord(next))
    setVolSmaOn(next.enabled.vol20)
    saveChartSmaPrefs(next)
    for (const meta of SMA_META) paintColor(meta.key, next.colors[meta.key])
    paintColor('vol20', next.colors.vol20)
  }

  function toggleEarnings() {
    setEarningsOn((on) => {
      const next = !on
      storeEarningsOn(next)
      return next
    })
  }

  function toggleMeasure() {
    const next = !measureModeRef.current
    measureModeRef.current = next
    setMeasurePoints(EMPTY_MEASURE)
    setMeasureMode(next)
  }

  function clearMeasure() {
    setMeasurePoints(EMPTY_MEASURE)
  }

  const priceLabel = price != null && Number.isFinite(price) ? fmtPrice(price) : null
  const dayLabel = dayPct != null && Number.isFinite(dayPct) ? fmtPct(dayPct) : null
  const chartInteractive = !hideCanvas && !showStale

  return (
    <div
      ref={rootRef}
      className={`qm-chart-root flex h-full min-h-0 w-full flex-col bg-terminal-bg${maximized ? ' qm-chart-overlay' : ''}`}
    >
      <button
        type="button"
        className="qm-chart-close"
        aria-label="Close chart"
        onClick={() => setMaximized(false)}
      >
        Close
      </button>
      <header className="shrink-0 px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <MetricTip id="ticker" className="font-mono text-lg font-bold text-terminal-fg">
            {symbol}
          </MetricTip>
          {name ? (
            <MetricTip id="name" className="truncate text-xs text-terminal-muted">
              {name}
            </MetricTip>
          ) : null}
          {priceLabel ? (
            <MetricTip id="price" className="font-mono text-sm text-terminal-fg">
              {priceLabel}
            </MetricTip>
          ) : null}
          {dayLabel ? (
            <MetricTip id="dayPct" className={`font-mono text-sm ${pctClass(dayPct ?? 0)}`}>
              {dayLabel}
            </MetricTip>
          ) : null}
          <MetricTip id="chartDaily" className="text-[10px] uppercase tracking-wide text-terminal-dim">
            Daily
          </MetricTip>
          <InfoTip id="chartCredit" />
        </div>
        <div className="qm-chart-toolbar mt-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="qm-chart-max"
            aria-label="Maximize chart"
            onClick={() => setMaximized(true)}
          >
            <Maximize2 className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={resetChartView}
            aria-label="Reset chart view"
            data-testid="chart-reset-view"
            className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-full border border-terminal-border px-2.5 text-[11px] font-mono text-terminal-dim"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden />
            Reset view
          </button>
          {SMA_META.map((meta) => {
            const on = enabled[meta.n]
            const color = colors[meta.key]
            return (
              <span key={meta.n} className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => toggleSma(meta.n)}
                  aria-pressed={on}
                  {...metricTipAttrs(
                    meta.n === SMA_PERIODS.sma10
                      ? 'chartSma10'
                      : meta.n === SMA_PERIODS.sma20
                        ? 'chartSma20'
                        : meta.n === SMA_PERIODS.sma50
                          ? 'chartSma50'
                          : 'chartSma200',
                  )}
                  className={chipClass(on)}
                  style={on ? { boxShadow: `inset 0 -2px 0 ${color}` } : undefined}
                >
                  {meta.label}
                </button>
                <input
                  type="color"
                  aria-label={`${meta.label} colour`}
                  value={color}
                  onChange={(e) => updateSmaColor(meta.key, e.target.value)}
                  className={COLOR_INPUT_CLASS}
                />
              </span>
            )
          })}
          <span className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => setVolSmaOn((on) => !on)}
              aria-pressed={volSmaOn}
              {...metricTipAttrs('chartVolSma20')}
              className={chipClass(volSmaOn)}
              style={volSmaOn ? { boxShadow: `inset 0 -2px 0 ${colors.vol20}` } : undefined}
            >
              Vol SMA 20
            </button>
            <input
              type="color"
              aria-label="Vol SMA 20 colour"
              value={colors.vol20}
              onChange={(e) => updateSmaColor('vol20', e.target.value)}
              className={COLOR_INPUT_CLASS}
            />
          </span>
          <button
            type="button"
            onClick={toggleMeasure}
            aria-pressed={measureMode}
            {...metricTipAttrs('chartMeasure')}
            className={chipClass(measureMode)}
          >
            Measure
          </button>
          <button
            type="button"
            onClick={toggleEarnings}
            aria-pressed={earningsOn}
            aria-label="Earnings"
            className={chipClass(earningsOn)}
          >
            <span className="sm:hidden">E</span>
            <span className="hidden sm:inline">Earnings</span>
          </button>
          <button
            type="button"
            onClick={saveAsDefault}
            {...metricTipAttrs('chartSmaColors')}
            className="min-h-10 cursor-help rounded-full border border-terminal-border px-3 text-[11px] font-mono text-terminal-dim"
          >
            Save as default
          </button>
          <button
            type="button"
            onClick={resetPrefs}
            {...metricTipAttrs('chartSmaColors')}
            className="min-h-10 cursor-help rounded-full border border-terminal-border px-3 text-[11px] font-mono text-terminal-dim"
          >
            Reset
          </button>
        </div>
      </header>

      {hover ? (
        <div
          className={`qm-chart-legend shrink-0 px-3 py-1 font-mono text-[11px] text-terminal-muted sm:px-4${legendOpen ? ' is-open' : ''}`}
          onClick={() => {
            if (typeof matchMedia === 'function' && matchMedia(PHONE_MQ).matches) {
              setLegendOpen((open) => !open)
            }
          }}
        >
          <MetricTip id="chartOhlc" className="text-terminal-fg">
            {barDate(hover.time)}
            {'  '}O {fmtPrice(hover.open)} H {fmtPrice(hover.high)} L {fmtPrice(hover.low)} C{' '}
            {fmtPrice(hover.close)}
          </MetricTip>
          {hover.volume != null ? (
            <MetricTip id="chartVolume"> V {fmtVol(hover.volume)}</MetricTip>
          ) : null}
          {volSmaOn && hover.volumeSma != null ? (
            <MetricTip id="chartVolSma20" style={{ color: colors.vol20 }}>
              {'  '}
              V20:{fmtVol(hover.volumeSma)}
            </MetricTip>
          ) : null}
          {SMA_META.filter((m) => enabled[m.n] && hover.sma[m.n] != null).map((m) => (
            <MetricTip
              key={m.n}
              id={
                m.n === SMA_PERIODS.sma10
                  ? 'chartSma10'
                  : m.n === SMA_PERIODS.sma20
                    ? 'chartSma20'
                    : m.n === SMA_PERIODS.sma50
                      ? 'chartSma50'
                      : 'chartSma200'
              }
              style={{ color: colors[m.key] }}
            >
              {'  '}
              {m.n}:{fmtPrice(hover.sma[m.n]!)}
            </MetricTip>
          ))}
        </div>
      ) : null}

      <div ref={plotRef} className="qm-chart-plot relative min-h-0 flex-1">
        <div
          ref={hostRef}
          className={`qm-chart-host h-full w-full ${hideCanvas || showStale ? 'pointer-events-none' : ''} ${
            hideCanvas ? 'invisible' : ''
          }`}
        />
        {chartInteractive && measureMode ? (
          <MeasureReadout points={measurePoints} preview={measurePreview} onClear={clearMeasure} />
        ) : null}
        {chartInteractive ? (
          <EarningsBadges
            symbol={symbol}
            plotRef={plotRef}
            boxes={earningsGeom.flatMap((geom) => {
              const marker = earningsPlacements.find((row) => row.key === geom.key)
              if (!marker) return []
              return [{ ...geom, event: marker.event }]
            })}
          />
        ) : null}
        {showSkeleton ? (
          <div
            className="absolute inset-0 flex flex-col gap-3 p-4"
            aria-busy="true"
            aria-live="polite"
          >
            <div className="flex-1 animate-pulse rounded bg-terminal-elevated" />
            <p className="text-center text-sm text-terminal-muted">Loading daily bars…</p>
          </div>
        ) : null}
        {showStale ? (
          <div className="pointer-events-none absolute inset-0 bg-terminal-bg/35" aria-busy="true">
            <div className="absolute left-3 top-3 rounded-full border border-terminal-border bg-terminal-panel/95 px-3 py-1 text-[11px] text-terminal-muted">
              Loading {symbol}…
            </div>
          </div>
        ) : null}
        {loading && barsMatch ? (
          <div className="pointer-events-none absolute left-3 top-3 rounded-full border border-terminal-border bg-terminal-panel/95 px-3 py-1 text-[11px] text-terminal-muted">
            Refreshing…
          </div>
        ) : null}
        {showError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-terminal-bg px-4 text-center">
            <p className="text-sm text-terminal-red">{error}</p>
            <button
              type="button"
              onClick={() => {
                setError(null)
                setLoading(true)
                setRetry((n) => n + 1)
              }}
              className="min-h-10 rounded-md border border-terminal-border-bright bg-terminal-elevated px-4 text-xs text-terminal-fg"
            >
              Retry
            </button>
          </div>
        ) : null}
      </div>

    </div>
  )
}
