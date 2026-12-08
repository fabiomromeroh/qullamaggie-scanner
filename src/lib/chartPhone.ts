/**
 * Phone chart rules ported from the trading journal (maximize.ts / chart-touch.ts).
 * Pure helpers only. Desktop layout does not call these touch helpers.
 */

/** Phones, including a short landscape phone. A 1024px-wide desktop matches neither clause. */
export const PHONE_MQ = '(max-width: 767.98px), (max-height: 500px) and (hover: none)'

/** Touch devices. The chart hook attaches only when this matches. */
export const COARSE_POINTER_MQ = '(pointer: coarse)'

/** Journal chart-touch.ts: movement inside this box is still a hold, not a drag. */
export const TOUCH_SLOP_PX = 10

/** Journal chart-touch.ts: a still finger this long starts a press. */
export const TOUCH_HOLD_MS = 350

/** Plot min size on phones. The toolbar sits outside this box. */
export const PHONE_CHART_PLOT_MIN = 'max(360px, 58dvh)'

/** Parent of the plot: the plot minimum plus room for one toolbar row. */
export const PHONE_CHART_BOX_MIN = 'calc(max(360px, 58dvh) + 96px)'

export interface ViewportSize {
  offsetTop: number
  offsetLeft: number
  width: number
  height: number
}

export interface OverlayBox {
  top: number
  left: number
  width: number
  height: number
}

/**
 * Full-screen chart box from window.visualViewport, with the layout viewport as fallback.
 * Width and height are rounded and never negative. Offsets are kept so a pinch-zoom
 * visual viewport still covers the visible page.
 */
export function overlayBox(
  viewport: Partial<ViewportSize> | null | undefined,
  fallback: { width: number; height: number },
): OverlayBox {
  const top = viewport?.offsetTop ?? 0
  const left = viewport?.offsetLeft ?? 0
  const width = viewport?.width ?? fallback.width
  const height = viewport?.height ?? fallback.height
  return {
    top,
    left,
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  }
}

export type TouchGesture = 'undecided' | 'press' | 'horizontal' | 'vertical'

export interface TouchSample {
  dx: number
  dy: number
  elapsedMs: number
}

/**
 * One sample of a touch.
 * Inside the slop, a hold of `holdMs` is a press and anything shorter is undecided.
 * Past the slop, the larger axis wins. Equal axes are horizontal (a sideways scrub).
 * A long hold does not turn a drag into a press.
 */
export function classifyTouchGesture(
  sample: TouchSample,
  slop = TOUCH_SLOP_PX,
  holdMs = TOUCH_HOLD_MS,
): TouchGesture {
  const dx = Math.abs(sample.dx)
  const dy = Math.abs(sample.dy)
  if (dx < slop && dy < slop) {
    return sample.elapsedMs >= holdMs ? 'press' : 'undecided'
  }
  return dy > dx ? 'vertical' : 'horizontal'
}

/**
 * Chart host and canvases on a coarse pointer.
 * `manipulation` keeps one-finger pan and pinch, and disables the browser double-tap zoom.
 * It is not applied on a fine pointer.
 */
export const CHART_TOUCH_ACTION = 'manipulation'

export interface CoarseChartHandleOptions {
  handleScroll: {
    mouseWheel: boolean
    pressedMouseMove: boolean
    horzTouchDrag: boolean
    vertTouchDrag: boolean
  }
  handleScale: {
    pinch: boolean
  }
}

/**
 * Touch pan and pinch for a coarse pointer.
 * The desktop `createChart` options stay as written; this object is applied only when
 * `(pointer: coarse)` matches.
 */
export function coarseChartHandleOptions(): CoarseChartHandleOptions {
  return {
    handleScroll: {
      mouseWheel: true,
      pressedMouseMove: true,
      horzTouchDrag: true,
      vertTouchDrag: true,
    },
    handleScale: {
      pinch: true,
    },
  }
}

/** Journal maximize.ts. A second tap inside this window and distance is a double tap. */
export const DBLTAP_MS = 320
export const DBLTAP_PX = 32

/** A down+up that moves farther than this is a drag, not a tap. */
export const DBLTAP_MOVE = 16

/** Buttons and fields keep their own double-tap. Drawing layers do not. */
export const DBLTAP_IGNORE = 'button, a, input, textarea, select, [data-no-dbltap]'

export interface TapPoint {
  t: number
  x: number
  y: number
}

export function isDoubleTap(
  prev: TapPoint | null,
  next: TapPoint,
  ms = DBLTAP_MS,
  px = DBLTAP_PX,
): boolean {
  if (!prev) return false
  const dt = next.t - prev.t
  if (!(dt > 0) || dt > ms) return false
  return Math.hypot(next.x - prev.x, next.y - prev.y) <= px
}

export function createTapTracker(ms = DBLTAP_MS, px = DBLTAP_PX) {
  let last: TapPoint | null = null
  return {
    peek(now: TapPoint): boolean {
      return isDoubleTap(last, now, ms, px)
    },
    recognize(now: TapPoint): boolean {
      const hit = isDoubleTap(last, now, ms, px)
      last = hit ? null : now
      return hit
    },
    reset() {
      last = null
    },
  }
}

export type TapTracker = ReturnType<typeof createTapTracker>

/**
 * True when the event target is a control. A missing DOM still returns false so
 * the tracker can be tested in node.
 */
export function ignoreDoubleTapTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { closest?: (selector: string) => unknown }
  if (typeof el.closest !== 'function') return false
  return Boolean(el.closest(DBLTAP_IGNORE))
}

export interface TapNoteOptions {
  enabled?: boolean
  ignored?: boolean
  moveLimit?: number
}

/**
 * Record a completed tap (pointer up).
 * Movement past `DBLTAP_MOVE`, a disabled surface, or a control clears the tracker
 * and is not a double tap. Two quick taps inside the window return true on the second.
 */
export function noteTap(
  tracker: TapTracker,
  point: TapPoint,
  movementPx: number,
  opts: TapNoteOptions = {},
): boolean {
  const limit = opts.moveLimit ?? DBLTAP_MOVE
  if (movementPx > limit || opts.enabled === false || opts.ignored === true) {
    tracker.reset()
    return false
  }
  return tracker.recognize(point)
}

/** Prevent the browser double-tap zoom on the second tap's start, when the event can be cancelled. */
export function shouldCancelSecondTapStart(
  tracker: TapTracker,
  point: TapPoint,
  opts: { enabled: boolean; ignored: boolean; cancelable: boolean },
): boolean {
  if (!opts.enabled || opts.ignored || !opts.cancelable) return false
  return tracker.peek(point)
}

/** `?chartDebug=1` publishes the visible logical range for the phone touch script. */
export function readChartDebugFlag(search: string): boolean {
  const q = search.startsWith('?') ? search.slice(1) : search
  return new URLSearchParams(q).get('chartDebug') === '1'
}

/** Attribute text for `data-visible-logical-range`. Empty when the chart has no range yet. */
export function formatVisibleLogicalRange(
  range: { from: number; to: number } | null | undefined,
): string {
  if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return ''
  return `${range.from},${range.to}`
}
