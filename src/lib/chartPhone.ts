/**
 * Phone chart rules ported from the trading journal (maximize.ts / chart-touch.ts).
 * Pure helpers only. Desktop layout does not call the touch classifier.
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
